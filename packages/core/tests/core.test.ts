import { describe, expect, test } from "bun:test";
import { crc32 } from "node:zlib";
import {
  addressEnding,
  classifyVaultItems,
  computeTriageCounts,
  createSampleDemoVault,
  differentEndings,
  exportBitwardenJson,
  exportCleanCsv,
  exportCloseFirstChecklistHtml,
  exportOnePasswordCliScript,
  getCanonicalDomain,
  getClosureDirectoryCount,
  isSafeHttpUrl,
  lookupClosureGuide,
  parseBitwardenJson,
  parseCsvExport,
  parseOnePassword1pux,
  parseStoredDecisions,
  parseVaultFile,
  serializeDecisions,
  sha256FallbackBytes,
  shellQuote,
  type DecisionRecord,
} from "../src/index";

/** Helper to construct a real valid ZIP (method 8 deflate-raw) for .1pux testing. */
async function buildZipWithFile(fileName: string, content: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const nameBytes = enc.encode(fileName);
  const rawBytes = enc.encode(content);

  const cs = new CompressionStream("deflate-raw");
  const writer = cs.writable.getWriter();
  writer.write(rawBytes);
  writer.close();
  const compBytes = new Uint8Array(await new Response(cs.readable).arrayBuffer());

  // Local file header (30 + nameLen)
  const localHeader = new Uint8Array(30 + nameBytes.length);
  const lv = new DataView(localHeader.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(8, 8, true); // deflate-raw
  lv.setUint32(18, compBytes.length, true);
  lv.setUint32(22, rawBytes.length, true);
  lv.setUint16(26, nameBytes.length, true);
  localHeader.set(nameBytes, 30);

  const centralOffset = localHeader.length + compBytes.length;

  // Central directory header (46 + nameLen)
  const cdHeader = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(cdHeader.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(10, 8, true);
  cv.setUint32(16, crc32(rawBytes), true);
  cv.setUint32(20, compBytes.length, true);
  cv.setUint32(24, rawBytes.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(42, 0, true);
  cdHeader.set(nameBytes, 46);

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cdHeader.length, true);
  ev.setUint32(16, centralOffset, true);

  const out = new Uint8Array(localHeader.length + compBytes.length + cdHeader.length + eocd.length);
  out.set(localHeader, 0);
  out.set(compBytes, localHeader.length);
  out.set(cdHeader, centralOffset);
  out.set(eocd, centralOffset + cdHeader.length);
  return out;
}

describe("domain normalisation", () => {
  test("handles UK multi-part TLDs and auth subdomains", () => {
    expect(getCanonicalDomain("https://www.amazon.co.uk/ap/signin")).toBe("amazon.co.uk");
    expect(getCanonicalDomain("https://m.amazon.co.uk/gp/login")).toBe("amazon.co.uk");
    expect(getCanonicalDomain("https://accounts.spotify.com/en/login")).toBe("spotify.com");
    expect(getCanonicalDomain("https://login.xero.com/identity")).toBe("xero.com");
    // Names every plain object answers to. These once stopped the whole board from loading.
    for (const odd of ["constructor", "toString", "__proto__", "valueOf"]) expect(getCanonicalDomain(odd)).toBe(odd.toLowerCase());
    expect(getCanonicalDomain("http://localhost:3000/login")).toBe("localhost");
    expect(getCanonicalDomain("http://192.168.1.1/")).toBe("192.168.1.1");
  });
});

describe("CSV parsers (Chrome & Apple Passwords)", () => {
  test("parses Chrome CSV with quoted commas and embedded newlines", () => {
    const csv = [
      'name,url,username,password,note',
      '"Acme, Ltd",https://www.acme.co.uk/login,sam@example.com,"p""ass,1","Line 1',
      'Line 2"',
      'Local Dev,http://localhost:5173/admin,dev,secret,',
    ].join("\n");

    const res = parseCsvExport(csv, "chrome-passwords.csv");
    expect(res.source).toBe("chrome_csv");
    expect(res.items.length).toBe(2);
    expect(res.items[0]!.title).toBe("Acme, Ltd");
    expect(res.items[0]!._secretPassword).toBe('p"ass,1');
    expect(res.items[0]!.notesPreview).toContain("Line 1");
    expect(res.items[1]!.canonicalDomain).toBe("localhost");
  });

  test("parses Apple Passwords CSV and preserves OTPAuth 2FA column", () => {
    const csv = [
      "Title,URL,Username,Password,Notes,OTPAuth",
      "GitHub,https://github.com/login,sam@example.com,super-secret,,otpauth://totp/GitHub?secret=ABCDEF",
      "Old Shop,https://www.asos.com/,sam@example.com,old-pass,,",
    ].join("\r\n");

    const res = parseCsvExport(csv, "apple-passwords.csv");
    expect(res.source).toBe("apple_csv");
    expect(res.items[0]!.hasTotp).toBe(true);
    expect(res.items[0]!._secretTotp).toBe("otpauth://totp/GitHub?secret=ABCDEF");

    const decisions: Record<string, DecisionRecord> = {
      [res.items[1]!.id]: { action: "bin" },
    };
    const exported = exportCleanCsv(res.items, decisions, "apple");
    expect(exported.keptCount).toBe(1);
    expect(exported.binnedCount).toBe(1);
    expect(exported.csv).toContain("otpauth://totp/GitHub?secret=ABCDEF");
    expect(exported.csv).not.toContain("asos.com");
  });
});

describe("Bitwarden JSON parser & lossless export", () => {
  test("preserves TOTP secrets, custom fields, and folder moves", () => {
    const bwJson = JSON.stringify({
      encrypted: false,
      folders: [{ id: "f1", name: "Personal" }],
      items: [
        {
          id: "bw-1",
          folderId: "f1",
          type: 1,
          name: "Monzo",
          notes: "Main UK bank",
          fields: [{ name: "PIN hint", value: "none", type: 0 }],
          login: {
            uris: [{ uri: "https://web.monzo.com/" }],
            username: "sam@example.com",
            password: "bw-secret-password",
            totp: "JBSWY3DPEHPK3PXP",
          },
        },
        {
          id: "bw-2",
          folderId: "f1",
          type: 1,
          name: "Old Work Slack",
          login: {
            uris: [{ uri: "https://oldco.slack.com/" }],
            username: "sam@oldco.co.uk",
            password: "work-password",
          },
        },
        {
          id: "bw-3",
          type: 2,
          name: "Wi-Fi Note",
          notes: "Should be skipped cleanly",
        },
      ],
    });

    const parsed = parseBitwardenJson(bwJson, "bitwarden_export.json");
    expect(parsed.items.length).toBe(2);
    expect(parsed.items[0]!.hasTotp).toBe(true);
    expect(parsed.bitwardenPassthroughItems?.length).toBe(1);
    expect(parsed.warnings[0]).toContain("Preserving 1 non-login item");

    const decisions: Record<string, DecisionRecord> = {
      [parsed.items[1]!.id]: { action: "move", targetVault: "Old Employer Archive" },
    };

    const exported = exportBitwardenJson(parsed.items, decisions, parsed.bitwardenFolders, parsed.bitwardenPassthroughItems);
    expect(exported.keptCount).toBe(2);
    expect(exported.passthroughCount).toBe(1);
    expect(exported.totpPreservedCount).toBe(1);

    const reparsed = JSON.parse(exported.json);
    expect(reparsed.items.length).toBe(3);
    expect(reparsed.items[2].type).toBe(2);
    expect(reparsed.items[2].name).toBe("Wi-Fi Note");
    expect(reparsed.items[0].login.totp).toBe("JBSWY3DPEHPK3PXP");
    expect(reparsed.items[0].fields[0].name).toBe("PIN hint");
    const archiveFolder = reparsed.folders.find((f: { name: string }) => f.name === "Old Employer Archive");
    expect(archiveFolder).toBeDefined();
    expect(reparsed.items[1].folderId).toBe(archiveFolder.id);
  });
});

describe("1Password .1pux native ZIP parser & safe CLI export", () => {
  test("a CSV with a heading that starts with PK isn't taken for a zip", async () => {
    const bytes = new TextEncoder().encode("PK,url,username,password\n1,https://shop.example,sam,pw\n");
    const { items } = await parseVaultFile({ name: "logins.csv", bytes });
    expect(items.map((i) => i.username)).toEqual(["sam"]);
  });

  test("decompresses genuine .1pux archive, detects TOTP, and escapes hostile CLI inputs", async () => {
    const exportData = JSON.stringify({
      accounts: [
        {
          vaults: [
            {
              attrs: { name: "Mine'; $(id)" },
              items: [
                {
                  uuid: "uuid-safe-1",
                  categoryUuid: "001",
                  updatedAt: 1734000000,
                  overview: { title: "Stripe UK", url: "https://dashboard.stripe.com/login" },
                  details: {
                    loginFields: [
                      { designation: "username", value: "sam@example.com" },
                      { designation: "password", value: "stripe-secret-999" },
                    ],
                    sections: [
                      { fields: [{ value: { totp: "otpauth://totp/Stripe?secret=XYZ" } }] },
                    ],
                  },
                },
                {
                  uuid: "uuid-hostile'; $(rm -rf /)",
                  categoryUuid: "001",
                  overview: { title: "Bad ID", url: "https://bad.example" },
                  details: {},
                },
                {
                  uuid: "evil",
                  categoryUuid: "001",
                  overview: { title: "Evil's $(whoami) Site", url: "http://localhost:3000/login" },
                  details: {
                    loginFields: [
                      { designation: "username", value: "dev@test.local" },
                      { designation: "password", value: "do-not-leak-me" },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    });

    const zipBytes = await buildZipWithFile("export.data", exportData);
    const parsed = await parseVaultFile({ name: "my-vault.1pux", bytes: zipBytes });

    expect(parsed.source).toBe("1password_1pux");
    expect(parsed.items.length).toBe(3);
    expect(parsed.items[0]!.hasTotp).toBe(true);
    expect(parsed.items[0]!.sourceItemId).toBe("uuid-safe-1");

    const decisions: Record<string, DecisionRecord> = {
      [parsed.items[1]!.id]: { action: "bin" },
      [parsed.items[2]!.id]: { action: "bin" },
    };

    const cli = exportOnePasswordCliScript(parsed.items, decisions);
    expect(cli.archiveCount).toBe(1);
    expect(cli.script).toContain("--archive");
    expect(cli.script).toContain("APPLY=0");
    // Raw passwords must NEVER appear in CLI script
    expect(cli.script).not.toContain("do-not-leak-me");
    expect(cli.script).not.toContain("stripe-secret-999");
    // A made up ID never gets in, and hostile names must be strictly single-quoted
    expect(cli.script).not.toContain("uuid-hostile");
    expect(cli.script).not.toContain("rm -rf");
    expect(cli.script).toContain(`if_same 'evil' ${shellQuote("Evil's $(whoami) Site")} 'dev@test.local'`);
    expect(cli.script).toContain(`--vault=${shellQuote("Mine'; $(id)")} --archive -- 'evil'`);
  });

  test("says so when a 1Password login holds more than a clean file can", async () => {
    const login = (uuid: string, more: { overview?: object; details?: object; state?: string } = {}) => ({
      uuid,
      categoryUuid: "001",
      ...(more.state ? { state: more.state } : {}),
      overview: { title: uuid, url: "https://shop.example", urls: [{ url: "https://shop.example" }], ...more.overview },
      details: {
        sections: [{ fields: [{ value: { totp: "ABC" } }, { value: { string: "" } }] }],
        ...more.details,
      },
    });
    const read = async (items: object[]) =>
      (
        await parseOnePassword1pux(
          new TextEncoder().encode(JSON.stringify({ accounts: [{ vaults: [{ attrs: { name: "Personal" }, items }] }] })),
          "extras.1pux",
        )
      ).warnings;

    expect(await read([login("plain")])).toEqual([]);
    const extras = [
      login("two addresses", { overview: { urls: [{ url: "https://a.example" }, { url: "https://b.example" }] } }),
      login("tag", { overview: { tags: ["home"] } }),
      login("old password", { details: { passwordHistory: [{ value: "old" }] } }),
      login("extra field", { details: { sections: [{ fields: [{ value: { concealed: "1234" } }] }] } }),
      login("second code", { details: { sections: [{ fields: [{ value: { totp: "A" } }, { value: { totp: "B" } }] }] } }),
    ];
    for (const one of extras) expect((await read([one])).join()).toContain("1 1Password login has extras");
    expect((await read([...extras, login("plain")])).join()).toContain("5 1Password logins have extras");
    expect(await read([login("old", { state: "archived" })])).toEqual(["Left out 1 archived 1Password item."]);
  });

  test("parseOnePassword1pux reports clean warning on invalid binary", async () => {
    const res = await parseOnePassword1pux(new Uint8Array([0x50, 0x4b, 0x00, 0x00]), "broken.1pux");
    expect(res.items.length).toBe(0);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});

describe("classification, deduplication, privacy & offline closure bundle", () => {
  test("classifies 48-account UK demo vault cleanly across all 4 Smart Tabs", async () => {
    const demo = createSampleDemoVault();
    expect(demo.length).toBe(48);

    const classified = await classifyVaultItems(demo);
    expect(classified.totalItems).toBe(48);
    expect(classified.byTab.duplicates.length).toBeGreaterThanOrEqual(14);
    expect(classified.duplicateGroups.length).toBeGreaterThanOrEqual(7);
    expect(classified.byTab.old_employer.length).toBeGreaterThanOrEqual(10);
    expect(classified.detectedEmployerDomains.some((d) => d.domain === "northgate-studio.example")).toBe(true);
    expect(classified.byTab.junk_urls.length).toBeGreaterThanOrEqual(8);
    expect(classified.byTab.everyday.length).toBeGreaterThanOrEqual(12);
    expect(classified.totpCount).toBeGreaterThanOrEqual(6);

    // Verify Amazon UK duplicate group catches mismatched passwords via SHA-256 fingerprint
    const amazonGroup = classified.duplicateGroups.find((g) => g.canonicalDomain === "amazon.co.uk");
    expect(amazonGroup).toBeDefined();
    expect(amazonGroup!.items.length).toBe(3);
    expect(amazonGroup!.allPasswordsIdentical).toBe(false);

    // Verify Netflix duplicate group detects identical passwords via SHA-256 fingerprint
    const netflixGroup = classified.duplicateGroups.find((g) => g.canonicalDomain === "netflix.com");
    expect(netflixGroup).toBeDefined();
    expect(netflixGroup!.allPasswordsIdentical).toBe(true);
  });

  test("serializeDecisions never writes raw passwords or secrets", async () => {
    const demo = createSampleDemoVault();
    const decisions: Record<string, DecisionRecord> = {
      [demo[0]!.id]: { action: "bin" },
      [demo[15]!.id]: { action: "move", targetVault: "Old Employer Archive" },
      [demo[39]!.id]: { action: "close_first" },
    };

    const serialised = serializeDecisions(decisions);
    for (const item of demo) {
      if (item._secretPassword) {
        expect(serialised).not.toContain(item._secretPassword);
      }
    }

    const classified = await classifyVaultItems(demo);
    const counts = computeTriageCounts(classified.items, decisions);
    expect(counts.bin).toBe(1);
    expect(counts.move).toBe(1);
    expect(counts.close_first).toBe(1);
    expect(counts.keep).toBe(45);

    const checklist = exportCloseFirstChecklistHtml(classified.items, decisions);
    expect(checklist.count).toBe(1);
    expect(checklist.html).toContain("Accounts to close (1)");
  });

  test("offline closure directory resolves UK and global services without network", () => {
    expect(getClosureDirectoryCount()).toBeGreaterThanOrEqual(80);
    expect(lookupClosureGuide("amazon.co.uk")?.difficulty).toBe("medium");
    expect(lookupClosureGuide("lastpass.com")?.url).toContain("lastpass.com");
    expect(lookupClosureGuide("spotify.com")?.difficulty).toBe("easy");
    expect(lookupClosureGuide("unknown-madeup-site.example")).toBeUndefined();
  });
});

describe("security & data-preservation regressions", () => {
  test("preserves notes longer than 140 chars (e.g. 2FA recovery codes) on CSV export", () => {
    const longRecovery = "Recovery codes: " + Array.from({ length: 20 }, (_, i) => `CODE-${1000 + i}`).join(" ");
    expect(longRecovery.length).toBeGreaterThan(200);
    const csv = `Title,URL,Username,Password,Notes,OTPAuth\nBank,https://monzo.com/,sam@example.com,  spaced pass  ,"${longRecovery}",otpauth://totp/Monzo`;
    const parsed = parseCsvExport(csv, "apple.csv");
    expect(parsed.items[0]!._secretPassword).toBe("  spaced pass  ");
    expect(parsed.items[0]!._fullNotes).toBe(longRecovery);
    const exported = exportCleanCsv(parsed.items, {}, "apple");
    expect(exported.csv).toContain(longRecovery);
    expect(exported.csv).toContain("  spaced pass  ");
  });

  test("does not swallow rows on unquoted mid-field double quotes in CSV", () => {
    const csv = [
      "name,url,username,password,note",
      'Site1,https://a.example/,u1,abc"def,ok',
      "Site2,https://b.example/,u2,pw2,ok",
      "Site3,https://c.example/,u3,pw3,ok",
    ].join("\n");
    const parsed = parseCsvExport(csv, "chrome.csv");
    expect(parsed.items.length).toBe(3);
    expect(parsed.items[0]!._secretPassword).toBe('abc"def');
  });

  test("writes every cell out exactly as it came in", () => {
    const csv = 'name,url,username,password,note\n@home,https://a.example/, u1 ,=secret+pw,- ring Sam about this';
    const items = parseCsvExport(csv, "chrome.csv").items;
    expect(exportCleanCsv(items, {}, "chrome").csv).toBe(csv + "\n");
    expect(exportCleanCsv(items, {}, "apple").csv).toContain("@home,https://a.example/, u1 ,=secret+pw,- ring Sam about this,");
  });

  test("never marks a duplicate group same_password when one copy has a blank password", async () => {
    const csv = [
      "name,url,username,password,note",
      "Site A,https://example.co.uk/,sam@example.com,real-pass-1,",
      "Site A copy,https://www.example.co.uk/,sam@example.com,real-pass-1,",
      "Site A blank,https://m.example.co.uk/,sam@example.com,,",
    ].join("\n");
    const parsed = parseCsvExport(csv, "chrome.csv");
    const classified = await classifyVaultItems(parsed.items);
    expect(classified.duplicateGroups.length).toBe(1);
    expect(classified.duplicateGroups[0]!.allPasswordsIdentical).toBe(false);
  });

  test("1Password CLI script guards positional args with -- and skips Chrome items", () => {
    const chrome = parseCsvExport("name,url,username,password,note\nChromeOnly,https://x.com/,u,p,", "chrome.csv");
    const onePassItem = {
      ...chrome.items[0]!,
      id: "kt_op_1",
      title: "OnePassItem",
      source: "1password_1pux" as const,
      sourceItemId: "op1",
      vaultOrFolder: "Personal",
    };
    const looksLikeAnOption = { ...onePassItem, id: "kt_op_2", sourceItemId: "--archive=false" };
    const decisions: Record<string, DecisionRecord> = {
      [chrome.items[0]!.id]: { action: "bin" },
      [onePassItem.id]: { action: "bin" },
      [looksLikeAnOption.id]: { action: "bin" },
    };
    const cli = exportOnePasswordCliScript([chrome.items[0]!, onePassItem, looksLikeAnOption], decisions);
    expect(cli.archiveCount).toBe(1);
    expect(cli.leftOut).toEqual([
      expect.stringContaining("Left out 1 that did not come from a 1Password .1pux file."),
      expect.stringContaining("without a proper 1Password ID"),
    ]);
    expect(cli.script).toContain("-- 'op1'");
    expect(cli.script).not.toContain("--archive=false");
    expect(cli.script).not.toContain("ChromeOnly");
  });

  test("handles malformed JSON, out-of-range timestamps, and unsafe URLs without crashing", async () => {
    expect(parseBitwardenJson("null", "bad.json").warnings.length).toBeGreaterThan(0);
    expect(parseBitwardenJson("[]", "bad2.json").warnings.length).toBeGreaterThan(0);

    const badDateExport = JSON.stringify({
      accounts: [{ vaults: [{ attrs: { name: "Personal" }, items: [{ uuid: "u1", categoryUuid: "001", updatedAt: 9e15, overview: { title: "Bad Date", url: "https://ok.com" }, details: {} }] }] }],
    });
    const res = await parseOnePassword1pux(new TextEncoder().encode(badDateExport), "weird.1pux");
    expect(res.items.length).toBe(1);
    expect(res.items[0]!.updatedAt).toBeUndefined();

    expect(isSafeHttpUrl("https://example.com")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);

    const hydrated = parseStoredDecisions('{"__proto__":{"action":"bin"},"valid_id":{"action":"move","targetVault":"Work"},"bad":{"action":"hack"}}');
    expect(Object.keys(hydrated)).toEqual(["valid_id"]);
  });

  test("pure-TS SHA-256 fallback matches Web Crypto SHA-256 exactly", async () => {
    // Every length up to a few blocks, with the biggest bytes there are, because that's where a sum could go wrong
    const inputs = Array.from({ length: 300 }, (_, length) => [new Uint8Array(length).fill(255), new Uint8Array(length).map((_, i) => (i * 151 + length) % 256)]).flat();
    for (const input of [new TextEncoder().encode("keytidy-offline-sha256-test-2026"), ...inputs]) {
      const webDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
      expect(Array.from(sha256FallbackBytes(input))).toEqual(Array.from(webDigest));
    }
  });

  test("Close-First checklist HTML includes strict CSP meta tag", async () => {
    const demo = createSampleDemoVault();
    const classified = await classifyVaultItems(demo);
    const out = exportCloseFirstChecklistHtml(classified.items, { [demo[0]!.id]: { action: "close_first" } });
    expect(out.html).toContain("default-src 'none'");
    expect(out.html).toContain(".badge-limited");
  });

  test("detects cross-site reused passwords and weak passwords 100% offline", async () => {
    const demo = createSampleDemoVault();
    const classified = await classifyVaultItems(demo);
    expect(classified.reusedAcrossSitesTotal).toBeGreaterThanOrEqual(3);
    expect(classified.weakPasswordTotal).toBeGreaterThanOrEqual(2);
    const evernote = classified.items.find((c) => c.item.canonicalDomain === "evernote.com");
    expect(evernote?.reusedAcrossSitesCount).toBe(2);
    const localhost = classified.items.find((c) => c.item.canonicalDomain === "localhost");
    expect(localhost?.weakPasswordReason).toBe("One of the most common passwords");
  });
});

describe("logins that would look the same on screen", () => {
  const login = (id: string, url: string, username = "sam@example.com") => ({ id, url, username });

  test("says what's different on the end of the address", () => {
    const found = differentEndings([
      login("a", "https://portal.example.org/login?tenant=acme"),
      login("b", "https://www.portal.example.org/login?tenant=beta", "SAM@example.com"),
      login("c", "https://portal.example.org/login"),
      login("d", "https://portal.example.org/login?tenant=acme", "someone-else"),
      login("e", "https://shop.example.org/#/north"),
    ]);
    expect([...found]).toEqual([["a", "?tenant=acme"], ["b", "?tenant=beta"], ["c", ""]]);
  });

  test("leaves alone addresses that match", () => {
    expect(differentEndings([login("a", "https://x.example/?a=1"), login("b", "http://www.x.example?a=1")]).size).toBe(0);
  });

  test("never shows a reset code, but still says there's a difference", () => {
    for (const [url, shown] of [
      ["https://x.example/r?token=abc", "?token=(hidden)"],
      ["https://x.example/r?u=4f9a77c21be0", "?u=(hidden)"],
      ["https://x.example/invite?c2VjcmV0MTIzNA==", "?(hidden)"],
      ["https://x.example/invite?aGVsbG8=x;YTQSM=&redirect_uri=y", "?(hidden);(hidden)&redirect_uri=(hidden)"],
      ["https://x.example/#/reset/abc", "#(hidden)"],
      ["https://x.example/?team=north&code=1234", "?team=north&code=(hidden)"],
      ["https://x.example/a.cgi?loginuse=admin&loginpas=abc", "?loginuse=(hidden)&loginpas=(hidden)"],
      ["https://x.example/a;user=sam;pin=1", ";user=(hidden);pin=(hidden)"],
      ["https://x.example/a/pin=1", "/pin=(hidden)"],
      ["https://x.example/a?abc=", "?(hidden)"],
      ["https://x.example/a?abc", "?(hidden)"],
      ["https://x.example/a?team=sam:abc", "?team=(hidden)"],
      ["https://x.example/a?team=sam@abc", "?team=(hidden)"],
      ["https://x.example/a?abc=sam:abc@y", "(hidden)"],
      ["https://x.example/#/north", "#/north"],
      ["https://x.example/#/x/4f9a77c21be04f9a", "#(hidden)"],
      ["https://x.example/?averyveryverylongcodewithnonumbersinit", "?(hidden)"],
    ] as const) expect(addressEnding(url)).toBe(shown);
    expect(differentEndings([login("a", "https://x.example/r?token=abc"), login("b", "https://x.example/r?token=def")]).size).toBe(2);
  });
});
