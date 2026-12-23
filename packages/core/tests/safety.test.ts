import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  choicesThatStand,
  classifyVaultItems,
  copyAddsNothing,
  createSampleDemoVault,
  detectJunkReasons,
  differentEndings,
  exportBitwardenJson,
  exportCloseFirstChecklistHtml,
  exportOnePasswordCliScript,
  getCanonicalDomain,
  HIDDEN_SIGN_IN,
  parseBitwardenJson,
  parseCsvExport,
  parseStoredDecisions,
  parseVaultFile,
  planCopyBins,
  planJunkBins,
  recordChoices,
  sameLoginHost,
  serializeDecisions,
  shownAddress,
  whatIsLeftOut,
  type DecisionRecord,
  type VaultItem,
} from "../src/index";
import { MOST_ADDRESSES } from "../src/utils/limits";

// Some of these run the script for real several times, which is slow on a busy computer
setDefaultTimeout(60_000);

const bytes = (text: string) => new TextEncoder().encode(text);
const load = (name: string, text: string) => parseVaultFile({ name, bytes: bytes(text) });
const HEAD = "name,url,username,password,note\n";
const chrome = (...rows: string[]) => parseCsvExport(HEAD + rows.join("\n"), "chrome.csv").items;

interface Login {
  id?: string;
  uri?: string | string[];
  username?: string;
  password?: string;
  totp?: string;
  [more: string]: unknown;
}
const bitwarden = (logins: Login[], more: object = {}) =>
  JSON.stringify({
    encrypted: false,
    folders: [],
    items: logins.map(({ uri = "https://shop.example", username = "sam", password = "pw-1", totp, passkeys, ...rest }, i) => ({
      id: `id-${i}`,
      type: 1,
      name: "Shop",
      ...rest,
      login: {
        uris: [uri].flat().map((u) => ({ uri: u })),
        username,
        password,
        totp: totp ?? null,
        ...(passkeys ? { fido2Credentials: passkeys } : {}),
      },
    })),
    ...more,
  });
const onePassword = (items: object[], vault = "Personal") =>
  JSON.stringify({ accounts: [{ vaults: [{ attrs: { name: vault }, items }] }] });
const opLogin = (more: { overview?: object; details?: object } = {}) => ({
  uuid: "u1",
  categoryUuid: "001",
  overview: { title: "Shop", url: "https://shop.example", urls: [{ url: "https://shop.example" }], ...more.overview },
  details: {
    loginFields: [
      { designation: "username", value: "sam" },
      { designation: "password", value: "pw-1" },
    ],
    ...more.details,
  },
});

/** Presses the button that bins every exact copy, and says how many logins are left. */
async function binCopies(items: VaultItem[], decisions: Record<string, DecisionRecord> = {}) {
  const plan = planCopyBins((await classifyVaultItems(items)).duplicateGroups, decisions);
  return { ...plan, left: items.filter((i) => !plan.bins.includes(i.id)) };
}

/** Random numbers that come out the same every time, so a failure can be repeated. */
function dice(seed: number) {
  let state = seed;
  return (sides: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % sides;
  };
}

test("two pages on one website count as two addresses, because a .csv only holds one", () => {
  const [item] = parseBitwardenJson(bitwarden([{ uri: ["https://portal.example/company-a", "https://portal.example/company-b"] }]), "a.json").items;
  expect(whatIsLeftOut([item!], {}, 0, "apple")).toEqual(["1 login with extra details"]);
  const [plain] = parseBitwardenJson(bitwarden([{ uri: ["https://shop.example", "https://www.shop.example/login"] }]), "a.json").items;
  expect(whatIsLeftOut([plain!], {}, 0, "apple")).toEqual([]);
});

describe("choices that come back", () => {
  const saved: Record<string, DecisionRecord> = {
    a: { action: "bin", withFiles: ["one", "two"] },
    b: { action: "bin", withFiles: ["one"] },
    c: { action: "move", targetVault: "" },
    d: { action: "close_first", closedConfirmed: true },
    e: { action: "bin" },
  };
  const opened = (...files: string[]) => choicesThatStand(parseStoredDecisions(serializeDecisions(saved)), new Set(files));

  test("a bin waits until every file it was made with is open again", () => {
    expect(Object.keys(opened("one").standing)).toEqual(["b", "c", "d"]);
    expect([...opened("one").onHold]).toEqual(["a", "e"]);
    expect(Object.keys(opened("two").standing)).toEqual(["c", "d"]);
    expect(opened("one", "two", "three").standing.a).toEqual({ action: "bin", withFiles: ["one", "two"] });
  });

  test("a bin that doesn't say which files it was made with never counts", () => {
    expect([...opened("one", "two").onHold]).toEqual(["e"]);
  });

  test("a new bin forgets the ones on hold in the open files, because it may be relying on them", () => {
    const before: Record<string, DecisionRecord> = {
      kt_one_0: { action: "bin", withFiles: ["kt_one", "kt_two"] },
      kt_two_0: { action: "bin", withFiles: ["kt_two", "kt_three"] },
      kt_one_1: { action: "bin", withFiles: ["kt_one"] },
      kt_one_2: { action: "move", targetVault: "Old" },
    };
    const open = new Set(["kt_one"]);
    expect(recordChoices(before, { kt_one_3: { action: "bin" } }, open)).toEqual({
      kt_two_0: before.kt_two_0!,
      kt_one_1: before.kt_one_1!,
      kt_one_2: before.kt_one_2!,
      kt_one_3: { action: "bin", withFiles: ["kt_one"] },
    });
    expect(recordChoices(before, { kt_one_3: { action: "close_first" } }, open)).toEqual({ ...before, kt_one_3: { action: "close_first" } });
    expect(Object.keys(recordChoices(before, { kt_one_1: { action: "keep" } }, open))).toEqual(["kt_one_0", "kt_two_0", "kt_one_2"]);
  });

  test("coming back again and again with different files, one tap never loses a login", async () => {
    const random = dice(7);
    const files: { key: string; items: VaultItem[] }[] = [];
    for (const [name, sites] of [["a", "123"], ["b", "124"], ["c", "134"], ["d", "2345"]] as const) {
      const { fileKey, items } = await load(`${name}.csv`, HEAD + [...sites].map((n) => `${name}${n},https://site${n}.example,sam,pw-${n},`).join("\n"));
      files.push({ key: fileKey!, items });
    }
    for (let round = 0; round < 150; round++) {
      let savedChoices = "{}";
      for (let session = 0; session < 4; session++) {
        const open = new Set<string>();
        const items: VaultItem[] = [];
        let choices = parseStoredDecisions(savedChoices);
        for (const file of [...files].sort(() => random(2) - 0.5).slice(0, 1 + random(4))) {
          open.add(file.key);
          items.push(...file.items);
          if (random(2) === 0) {
            const { bins } = planCopyBins((await classifyVaultItems(items)).duplicateGroups, choicesThatStand(choices, open).standing);
            choices = recordChoices(choices, Object.fromEntries(bins.map((id) => [id, { action: "bin" as const }])), open);
          }
          const { standing } = choicesThatStand(choices, open);
          const left = new Set(items.filter((i) => standing[i.id]?.action !== "bin").map((i) => i.canonicalDomain));
          expect(left).toEqual(new Set(items.map((i) => i.canonicalDomain)));
        }
        savedChoices = serializeDecisions(choices);
      }
    }
  });

  test("a renamed file is still the same file", async () => {
    const [a, b] = [await load("a.csv", `${HEAD}A,https://a.example,sam,pw,`), await load("a (1).csv", `${HEAD}A,https://a.example,sam,pw,`)];
    expect(b.fileKey).toBe(a.fileKey!);
  });

  test("an empty vault name stays empty, so it can be reported", () => {
    expect(opened().standing.c).toEqual({ action: "move", targetVault: "" });
  });
});

describe("two files never share an id", () => {
  const formats: [string, string, string][] = [
    ["export.csv", `${HEAD}Shop,https://shop.example,sam,old-pw,`, `${HEAD}Shop,https://shop.example,sam,new-pw,`],
    ["export.json", bitwarden([{ password: "old-pw" }]), bitwarden([{ password: "new-pw" }])],
    [
      "export.1pux",
      onePassword([opLogin()]),
      onePassword([opLogin({ details: { loginFields: [{ designation: "username", value: "sam" }, { designation: "password", value: "new-pw" }] } })]),
    ],
  ];

  test.each(formats)("an old and a new %s stay apart, and neither is called identical", async (name, before, after) => {
    const items = [...(await load(name, before)).items, ...(await load(name, after)).items];
    expect(new Set(items.map((i) => i.id)).size).toBe(2);
    const sorted = await classifyVaultItems(items);
    expect(sorted.duplicateGroups[0]!.allPasswordsIdentical).toBe(false);
    expect((await binCopies(items)).bins).toEqual([]);
  });

  test("the same login in two files leaves one behind", async () => {
    const text = `${HEAD}Shop,https://shop.example,sam,pw-1,`;
    const items = [...(await load("a.csv", text)).items, ...(await load("b.csv", `${text}\n`)).items];
    expect((await binCopies(items)).left).toHaveLength(1);
  });

  test("two rows that look the same in one file have different ids", async () => {
    for (const [name, text] of [
      ["a.csv", `${HEAD}Shop,https://shop.example,sam,pw-1,\nShop,https://shop.example,sam,pw-1,`],
      ["a.json", bitwarden([{ id: "same" }, { id: "same" }])],
      ["a.1pux", onePassword([opLogin(), opLogin()])],
    ] as const) {
      const direct = await load(name, text);
      expect(new Set(direct.items.map((i) => i.id)).size).toBe(2);
    }
  });

  test("the same file gets the same ids again, and a newer one doesn't", async () => {
    const id = async (password: string) => (await load("a.csv", `${HEAD}Shop,https://shop.example,sam,${password},`)).items[0]!.id;
    expect(await id("pw-1")).toBe(await id("pw-1"));
    expect(await id("pw-1")).not.toBe(await id("pw-2"));
  });

  test("sorting stops if two logins ever do share an id", async () => {
    const [one] = chrome("Shop,https://shop.example,sam,pw-1,");
    expect(classifyVaultItems([one!, one!])).rejects.toThrow();
  });
});

describe("binning copies loses nothing", () => {
  test.each([
    ["a note", { notes: "Backup codes 1234" }],
    ["another page on the website", { uri: "https://shop.example/company-a/login" }],
    ["an extra field", { fields: [{ name: "PIN", value: "1234", type: 1 }] }],
    ["a passkey", { passkeys: [{ credentialId: "abc" }] }],
    ["an old password", { passwordHistory: [{ password: "older" }] }],
    ["a second address", { uri: ["https://shop.example", "https://shop-help.example"] }],
    ["a 2FA code", { totp: "ABC" }],
  ])("keeps both when each has something different, and one is %s", async (_what, extra) => {
    const other = "totp" in extra ? { notes: "Only here" } : { totp: "ABC" };
    const items = parseBitwardenJson(bitwarden([extra, other]), "a.json").items;
    const { bins, heldBack } = await binCopies(items);
    expect(bins).toEqual([]);
    expect(heldBack).toBe(1);
  });

  test("keeps the fuller copy, whichever comes first", async () => {
    for (const logins of [[{}, { notes: "Backup codes" }], [{ notes: "Backup codes" }, {}]]) {
      const { left } = await binCopies(parseBitwardenJson(bitwarden(logins), "a.json").items);
      expect(left.map((i) => i._fullNotes)).toEqual(["Backup codes"]);
    }
  });

  test("never bins a 1Password login that holds more than a clean file can", async () => {
    const plain = chrome("Shop,https://shop.example,sam,pw-1,");
    const full = (await load("a.1pux", onePassword([opLogin({ details: { ...opLogin().details, documentAttributes: { fileName: "a.pdf" } } })]))).items;
    const { left } = await binCopies([...plain, ...full]);
    expect(left).toHaveLength(1);
    expect(left[0]!.source).toBe("1password_1pux");
    expect(copyAddsNothing(full[0]!, plain[0]!)).toBe(false);
  });

  test("leaves blank usernames, blank passwords and earlier choices alone", async () => {
    expect((await binCopies(chrome("A,https://shop.example,,pw-1,", "B,https://shop.example,,pw-1,"))).bins).toEqual([]);
    expect((await binCopies(chrome("A,https://shop.example,sam,,", "B,https://shop.example,sam,,"))).bins).toEqual([]);
    const items = chrome("A,https://shop.example,sam,pw-1,", "B,https://shop.example,sam,pw-1,");
    const decided = { [items[0]!.id]: { action: "bin" as const } };
    expect((await binCopies(items, decided)).bins).toEqual([]);
    expect((await binCopies(items, { [items[0]!.id]: { action: "close_first" } })).bins).toEqual([]);
    expect((await binCopies(items, { [items[0]!.id]: { action: "move", targetVault: "Old" } })).bins).toEqual([items[1]!.id]);
  });

  test("a short note inside a longer one still counts as a different note", async () => {
    for (const [a, b] of [["PIN 123456", "PIN 1234"], ["Code 12\n34", "2\n34"], ["PIN\n9999\nCode\n1234", "PIN\n1234"]]) {
      expect((await binCopies(parseBitwardenJson(bitwarden([{ notes: a }, { notes: b }]), "a.json").items)).bins).toEqual([]);
    }
    const items = parseBitwardenJson(bitwarden([{ notes: "PIN 1234\r\nAsk Jo" }, { notes: "PIN 1234 " }]), "a.json").items;
    expect((await binCopies(items)).bins).toEqual([items[1]!.id]);
  });

  test.each([
    ["https://portal.example/company-a", "https://portal.example/company-b"],
    ["https://portal.example/company-a/login", "https://portal.example/login"],
    ["https://portal.example/login?org=a", "https://portal.example/login?org=b"],
    ["https://portal.example/#/company-a", "https://portal.example/#/company-b"],
  ])("%s and %s could be two accounts, so both stay", async (a, b) => {
    expect((await binCopies(chrome(`A,${a},sam,pw-1,`, `B,${b},sam,pw-1,`))).left.map((i) => i.url)).toContain(a);
    expect((await binCopies(chrome(`A,${b},sam,pw-1,`, `B,${a},sam,pw-1,`))).left.map((i) => i.url)).toContain(a);
  });

  test("a plain sign in page is no reason to keep a copy", async () => {
    for (const url of ["https://shop.example/", "https://shop.example/en-gb/sign-in.html?next=/basket", "https://shop.example/account/login/"]) {
      expect((await binCopies(chrome(`A,https://shop.example/company-a,sam,pw-1,`, `B,${url},sam,pw-1,`))).left.map((i) => i.title)).toEqual(["A"]);
    }
  });

  test("extra details in a list have to be in the same list", () => {
    const { items } = parseBitwardenJson(bitwarden([{}, {}, {}, {}, {}, {}, {}, {}]), "a.json");
    const holding = [{ a: ["x", "y"] }, { a: ["y", "x", "z"] }, { b: ["x", "y"] }, { a: "x", b: "y" }, { "0": "x", "1": "y" }, { a: "x" }, { a: ["x"] }, { a: [], c: null }];
    const logins = items.map((item, i) => ({ ...item, _rawBitwardenItem: { ...item._rawBitwardenItem, ...holding[i] } }));
    expect(logins.map((kept) => copyAddsNothing(logins[0]!, kept))).toEqual([true, true, false, false, false, false, false, false]);
    // One thing isn't the same as a list with only that in it, and an empty list holds nothing
    expect([3, 5, 6, 7].map((copy) => copyAddsNothing(logins[copy]!, logins[0]!))).toEqual([false, false, true, true]);
  });

  test("an address that can't work never stands in for one that does", () => {
    const [works, broken, same] = parseBitwardenJson(
      bitwarden([{}, { uri: "https://shop.example:99999", notes: "More" }, { uri: "https://shop.example:99999" }]),
      "a.json",
    ).items;
    expect([copyAddsNothing(works!, broken!), copyAddsNothing(broken!, works!)]).toEqual([false, false]);
    expect(copyAddsNothing(same!, broken!)).toBe(true);
  });

  test("a copy needs the 2FA code to be in the one that stays", () => {
    const [code, plain] = parseBitwardenJson(bitwarden([{ totp: "ABC" }, {}]), "a.json").items;
    expect(copyAddsNothing(code!, plain!)).toBe(false);
    expect(copyAddsNothing(plain!, code!)).toBe(true);
  });
});

describe("different places are never one login", () => {
  test.each([
    ["https://aco.com.hk", "https://bco.com.hk"],
    ["https://aco.co.kr", "https://bco.co.kr"],
    ["https://aco.com.tr", "https://bco.com.tr"],
    ["https://aco.co.il", "https://bco.co.il"],
    ["https://aco.leeds.sch.uk", "https://bco.leeds.sch.uk"],
    ["https://aco.myshopify.com", "https://bco.myshopify.com"],
    ["https://aco.github.io", "https://bco.github.io"],
    ["android://k@uk.co.aco.app/", "android://k@uk.co.bco.app/"],
  ])("%s and %s are different websites", async (a, b) => {
    expect(getCanonicalDomain(a)).not.toBe(getCanonicalDomain(b));
    expect((await classifyVaultItems(chrome(`A,${a},sam,pw-1,`, `B,${b},sam,pw-1,`))).duplicateGroups).toEqual([]);
  });

  test.each([
    ["https://team-a.slack.com", "https://team-b.slack.com"],
    ["https://aco.atlassian.net", "https://bco.atlassian.net"],
    ["https://aco.wordpress.com", "https://bco.wordpress.com"],
    ["https://signin.aws.amazon.com", "https://www.amazon.com"],
    ["http://localhost:3000", "http://localhost:8080"],
    ["https://nas.example:5001", "https://nas.example"],
    ["android://k@com.spotify/", "https://spotify.com"],
    ["android://sam:4921@com.shop.app", "android://bob:4921@com.bank.app"],
    ["https://nas.example\u00ada.example", "https://nas.example\u00adb.example"],
    ["https://sam:P@one", "https://sam:P@two"],
  ])("one tap never bins %s as a copy of %s", async (a, b) => {
    expect((await binCopies(chrome(`A,${a},sam,pw-1,`, `B,${b},sam,pw-1,`))).bins).toEqual([]);
  });

  test("the same place written differently still matches", async () => {
    expect(getCanonicalDomain("android://hash==@com.spotify.music/")).toBe("spotify.com");
    expect(getCanonicalDomain("androidapp://uk.co.bbc.iplayer")).toBe("bbc.co.uk");
    expect(getCanonicalDomain("android://sam:4921@com.shop.app")).toBe("");
    expect(getCanonicalDomain("https://www.wordpress.com")).toBe("wordpress.com");
    expect(sameLoginHost("https://m.shop.co.uk/a")).toBe(sameLoginHost("shop.co.uk"));
    expect((await binCopies(chrome("A,https://accounts.shop.example/x,sam,pw-1,", "B,https://www.shop.example,Sam,pw-1,"))).bins).toHaveLength(1);
  });
});

describe("the junk pile", () => {
  test("only real sign up, reset and test pages go in it", () => {
    for (const url of [
      "https://shop.example/joinery-courses",
      "https://bank.example/activate-card",
      "https://shop.example/registered-nurses",
      "https://shop.example/account?next=/reset-password",
      "https://dev.to/enter",
      "https://test.com",
    ]) {
      expect(detectJunkReasons(url, "sam", "Shop")).toEqual([]);
    }
    for (const url of ["https://shop.example/join", "https://shop.example/account/reset-password?x=1", "https://staging.shop.example"]) {
      expect(detectJunkReasons(url, "sam", "Shop")).toHaveLength(1);
    }
  });

  test("one tap leaves your only login for a site alone", async () => {
    const items = parseBitwardenJson(
      bitwarden([
        { uri: "https://gym.example/join", totp: "ABC" },
        { uri: "https://nas.example:5001" },
        { uri: "http://192.168.1.1", username: "admin" },
        { uri: "", username: "", password: "only-a-password" },
        { uri: "", username: "", password: "", notes: "Door code 1234" },
        { uri: "", username: "", password: "", name: "Door code 4412" },
      ]),
      "a.json",
    ).items;
    const result = await classifyVaultItems(items);
    expect(result.byTab.junk_urls).toHaveLength(6);
    expect(planJunkBins(result, {})).toEqual({ bins: [], heldBack: 6 });
  });

  test("one tap bins true copies and nothing else, unless the original is going too", async () => {
    const items = parseBitwardenJson(
      bitwarden([{}, { uri: "https://shop.example/signup" }, { uri: "", username: "", password: "" }]),
      "a.json",
    ).items;
    const result = await classifyVaultItems(items);
    expect(planJunkBins(result, {}).bins).toEqual([items[1]!.id]);
    expect(planJunkBins(result, { [items[0]!.id]: { action: "bin" } }).bins).toEqual([]);
  });

  test("the sample has something for the button to do", async () => {
    const result = await classifyVaultItems(createSampleDemoVault());
    expect(planJunkBins(result, {}).bins).toHaveLength(2);
    expect(planCopyBins(result.duplicateGroups, {}).bins.length).toBeGreaterThan(2);
  });
});

describe("files from other apps", () => {
  test("Proton Pass keeps the email, every address and the 2FA code", () => {
    const { items, warnings } = parseCsvExport(
      "type,name,url,autofillUrls,email,username,password,note,totp,createTime,modifyTime,vault\n" +
        'login,Shop,"https://a.example, https://b.example","[{""url"":""https://a.example"",""mode"":0},{""url"":""https://exact.example"",""mode"":1}]",sam@example.com,,pw-1,Hello,otpauth://totp/x,1,2,Home\n' +
        'login,Exact,,"[{""url"":""https://only.example"",""mode"":1}]",sam@example.com,,pw-3,,,1,2,Home\n' +
        "login,Two,https://c.example,,sam@example.com,sammy,pw-2,,,1,2,Home\n" +
        "alias,Alias,,,x@example.com,,,,,1,2,Home",
      "proton.csv",
    );
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ username: "sam@example.com", url: "https://a.example", _secretTotp: "otpauth://totp/x", vaultOrFolder: "Home" });
    expect(items[0]!._fullNotes).toBe("Hello\nAlso used at: https://b.example https://exact.example");
    expect(items[1]!.url).toBe("https://only.example");
    expect(items[2]).toMatchObject({ username: "sammy", _fullNotes: "Email: sam@example.com" });
    expect(items[0]!._extras).toBeUndefined();
    expect(warnings.join()).toContain("Left out 1 row");
    // Nobody has a list this long, and one with nothing but brackets in it can use up the computer's memory
    const long = parseCsvExport(`name,url,username,password,autofillUrls\nShop,https://a.example,sam,pw-1,"[${`""https://a.example"",`.repeat(MOST_ADDRESSES)}""""]"`, "proton.csv");
    expect(long.items[0]).toMatchObject({ url: "https://a.example", _extras: ["extra columns"] });
    expect(long.warnings.join()).toContain("autofillurls");
  });

  test("Dashlane keeps the 2FA code from either column, and says what it can't carry", () => {
    for (const column of ["otpSecret", "otpUrl"]) {
      const { items, warnings } = parseCsvExport(
        `username,username2,username3,title,password,note,url,category,${column}\nsam,backup@example.com,,Shop,pw-1,,https://a.example,Home,ABC`,
        "dashlane.csv",
      );
      expect(items[0]!._secretTotp).toBe("ABC");
      expect(items[0]!._extras).toEqual(["extra columns"]);
      expect(warnings.join()).toContain("username2");
      expect(warnings.join()).not.toContain("username3");
    }
  });

  test("NordPass logins are read, and its cards are left out", () => {
    const { items, warnings } = parseCsvExport(
      "name,url,additional_urls,username,password,note,cardnumber,folder,type,custom_fields\n" +
        "Shop,https://a.example,[],sam,pw-1,,,,password,[]\nCard,,,,,,4111,,credit_card,",
      "nordpass.csv",
    );
    expect(items).toHaveLength(1);
    expect(items[0]!._extras).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });

  test("semicolons, tabs and UTF-16 are read properly", async () => {
    for (const mark of [";", "\t"]) {
      expect(parseCsvExport(`url${mark}username${mark}password\nhttps://a.example${mark}sam${mark}p,w`, "a.csv").items[0]).toMatchObject({
        username: "sam",
        _secretPassword: "p,w",
      });
    }
    const text = "\ufeffurl,username,password\nhttps://a.example,sam,pässwörd";
    const wide = new Uint8Array(new Uint16Array([...text].map((c) => c.charCodeAt(0))).buffer);
    expect((await parseVaultFile({ name: "a.csv", bytes: wide })).items[0]!._secretPassword).toBe("pässwörd");
  });

  test.each([
    ["no heading row", bytes("Home,Shop,sam,pw-1,https://a.example,,")],
    ["another language", bytes("Titel,Benutzername,Passwort\nShop,sam,pw-1")],
    ["old Windows letters", new Uint8Array([...bytes("url,username,password\nhttps://a.example,sam,p"), 0xe4, ...bytes("ss")])],
    ["a quote that never closes", bytes(`${HEAD}A,https://a.example,sam,"pw-1,\nB,https://b.example,sam,pw-2,`)],
    ["a password that starts with a quote", bytes(`${HEAD}A,https://a.example,a,"pa1,\nB,https://b.example,b,pb1,\nC,https://c.example,c,"pc1",\nD,https://d.example,d,pd1,`)],
    ["a quote closed by a later login", bytes(`${HEAD}A,https://a.example,a,"pa1,\nB,https://b.example,b,pb1",`)],
    ["a password that has swallowed a login with no address", bytes(`${HEAD}A,https://a.example,a,"pa1,\nB,,b,pb1",`)],
    ["a login swallowed by a note", bytes(`${HEAD}A,https://a.example,a,pa1,"hello\nB,https://b.example,b,pb1,bye"`)],
    ["a quote in the middle of a password", bytes(`${HEAD}A,https://a.example,sam,"pa"ss",`)],
    ["a row that has slipped", bytes(`${HEAD}A,https://a.example,sam,pw,1,note`)],
    ["a slipped row with no note", bytes(`${HEAD}A,https://a.example,sam,pw,1,`)],
    ["a row that's too short", bytes(`${HEAD}A,https://a.example,sam`)],
    ["a photo", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70])],
  ])("leaves out a file with %s, and says why", async (_what, content) => {
    const { items, warnings } = await parseVaultFile({ name: "odd.csv", bytes: content });
    expect(items).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("left out");
  });

  test("leaves out a .json from another app, and says why", async () => {
    const { items, warnings } = await load("proton.json", '{"version":"1","vaults":{"a":{"items":[]}}}');
    expect(items).toEqual([]);
    expect(warnings.join()).toContain("isn't a Bitwarden export");
    expect((await load("a.1pux", '{"accounts":[],"vaults":[]}')).warnings.join()).toContain("doesn't have a 1Password account");
  });

  test("leaves out Enpass, which has folders and items too", async () => {
    const enpass = { folders: [], items: [{ uuid: "a", title: "Shop", category: "login", fields: [{ type: "password", value: "pw-1" }] }] };
    const { items, warnings } = await load("enpass.json", JSON.stringify(enpass));
    expect(items).toEqual([]);
    expect(warnings.join()).toContain("isn't a Bitwarden export");
    for (const odd of [null, { type: 1, name: "No login" }, { type: 1, login: { password: 1234 } }, { type: "1", login: {} }]) {
      expect((await load("a.json", JSON.stringify({ items: [odd] }))).items).toEqual([]);
    }
  });

  test("a note can hold commas, quotes and web addresses", () => {
    const note = 'Call 0800 1, ask for "Sam", then\nsee https://help.example, or ask Jo, or Ali\n\nBye';
    const { items } = parseCsvExport(`${HEAD}Shop,https://a.example,sam,"p""w,1","${note.replaceAll('"', '""')}"`, "a.csv");
    expect(items[0]).toMatchObject({ _secretPassword: 'p"w,1', _fullNotes: note });
  });

  test("two columns that mean the same thing both survive, or get reported", () => {
    const { items, warnings } = parseCsvExport(
      "title,url,website,username,login,password,pass,notes,comment\nShop,https://a.example,https://b.example,sam,sammy,pw-1,pw-2,One,Two",
      "a.csv",
    );
    expect(items[0]).toMatchObject({ url: "https://a.example", username: "sam", _secretPassword: "pw-1", _extras: ["extra columns"] });
    expect(items[0]!._fullNotes).toBe("One\nTwo\nOther username: sammy\nAlso used at: https://b.example");
    expect(warnings.join()).toContain("won't be carried over: pass.");
  });

  test("LastPass folders come across, its notes are left out, and odd & signs are pointed out", () => {
    const read = parseCsvExport(
      "url,username,password,totp,extra,name,grouping,fav\nhttps://a.example,sam,p&amp;w,,,Shop,Family/Kids,0\nhttp://sn,,,,A secret,Note,,0",
      "lastpass.csv",
    );
    expect(read.items).toHaveLength(1);
    expect(read.items[0]!._secretPassword).toBe("p&amp;w");
    expect(read.warnings.join()).toContain("has &amp; or something like it");
    expect(read.warnings.join()).toContain("Left out 1 row");
    const out = JSON.parse(exportBitwardenJson(read.items, {}).json);
    expect(out.folders).toEqual([{ id: out.items[0].folderId, name: "Family/Kids" }]);
    expect(whatIsLeftOut(read.items, {}, 0, "chrome")).toEqual(["1 folder name"]);
  });

  test("a 1Password CSV saying Archived=false has nothing extra in it", () => {
    const read = parseCsvExport("Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nShop,https://a.example,sam,pw-1,,false,false,,", "a.csv");
    expect(read.items[0]).toMatchObject({ sourceLabel: "1Password CSV" });
    expect(read.items[0]!._extras).toBeUndefined();
    expect(read.warnings).toEqual([]);
  });

  test("1Password extras are named, and empty boxes aren't", async () => {
    const extras = async (more: Parameters<typeof opLogin>[0]) => (await load("a.1pux", onePassword([opLogin(more)]))).items[0]!._extras;
    const box = (value: object) => ({ details: { ...opLogin().details, sections: [{ fields: [{ value }] }] } });
    const signIn = (field: object) => ({ details: { loginFields: [...opLogin().details.loginFields, field] } });
    expect(await extras({})).toBeUndefined();
    expect(await extras(box({ email: { email_address: "", provider: null } }))).toBeUndefined();
    expect(await extras(box({ address: { street: "", city: "" } }))).toBeUndefined();
    expect(await extras(signIn({ name: "go", fieldType: "I", value: "Sign in" }))).toBeUndefined();
    expect(await extras(signIn({ name: "memorable", fieldType: "P", value: "word" }))).toEqual(["extra fields"]);
    expect(await extras({ overview: { url: "https://other.example" } })).toEqual(["more addresses"]);
    expect(await extras({ details: { ...opLogin().details, documentAttributes: { fileName: "a.pdf" } } })).toEqual(["attachments"]);
    expect(await extras({ details: { ...opLogin().details, passkey: { privateKey: "x" } } })).toEqual(["passkey"]);
    // Anything that isn't text can't be read, so it's pointed out
    expect(await extras(signIn({ designation: "username", value: 1234 }))).toEqual(["extra fields"]);
    expect(await extras(box({ totp: 1234 }))).toEqual(["extra fields"]);
    expect(await extras({ details: { ...opLogin().details, notesPlain: 1234 } })).toEqual(["extra details"]);
    expect(await extras({ overview: { title: "Shop", url: 1234 } })).toEqual(["extra details"]);
    expect(await extras({ details: { loginFields: { name: "username", value: "sam" } } } as never)).toEqual(["extra details"]);
    const sections = (held: unknown) => ({ details: { ...opLogin().details, sections: held } }) as never;
    for (const odd of [[{ fields: [{ title: "PIN", value: "1234" }] }], [{ fields: { title: "PIN" } }], [{ fields: ["1234"] }], ["1234"], "1234"]) {
      expect(await extras(sections(odd))).toEqual(["extra details"]);
    }
    for (const empty of [[{ fields: [{ title: "PIN", value: "" }] }], [{ title: "More", name: "more" }], [{ fields: null }], [null], []]) expect(await extras(sections(empty))).toBeUndefined();
    expect(await extras({ details: { loginFields: [...opLogin().details.loginFields, "1234"] } } as never)).toEqual(["extra details"]);
    expect(await extras({ overview: { title: "Shop", url: "https://shop.example", urls: "https://other.example" } } as never)).toEqual(["extra details"]);
  });
});

describe("clean files", () => {
  test("every folder and collection stays, even with matching names", () => {
    const text = bitwarden([{ folderId: "f1" }, { folderId: "f2" }], {
      folders: [{ id: "f1", name: "Work" }, { id: "f2", name: "work" }],
      collections: [{ id: "c1", name: "Shared" }],
    });
    const read = parseBitwardenJson(text, "a.json");
    const out = JSON.parse(exportBitwardenJson(read.items, {}, read.bitwardenFolders, [], read.bitwardenCollections).json);
    const folders = out.folders.map((f: { id: string }) => f.id);
    for (const item of out.items) expect(folders).toContain(item.folderId);
    expect(out.collections).toEqual([{ id: "c1", name: "Shared" }]);
  });

  test("a new folder never takes the id of one that's already in the file", () => {
    const items = parseBitwardenJson(bitwarden([{}, {}]), "a.json").items;
    const moves = Object.fromEntries(items.map((i, n) => [i.id, { action: "move" as const, targetVault: n ? "Work" : "WORK " }]));
    const id: string = JSON.parse(exportBitwardenJson(items, moves).json).folders[0].id; // the one it would get
    const had = [{ id, name: "Home" }, { id: "f2", name: "Clubs" }];
    const out = JSON.parse(exportBitwardenJson(items, moves, had).json);
    expect(out.folders.slice(0, 2)).toEqual(had);
    expect(out.folders).toHaveLength(3);
    expect(out.folders[2]).toEqual({ id: expect.stringMatching(/^kt-folder-\w{33}$/), name: "WORK" });
    expect(out.folders[2].id).not.toBe(id);
    expect(out.items.map((i: { folderId: string }) => i.folderId)).toEqual([out.folders[2].id, out.folders[2].id]);
  });

  test("two clean files opened together keep their folders apart", () => {
    const card = { id: "c", type: 3, name: "Card", card: {} };
    const inFolders = (out: { folders: { id: string; name: string }[]; items: { folderId: string }[] }) =>
      out.items.map((i) => out.folders.find((f) => f.id === i.folderId)?.name);
    const together = (texts: string[]) => {
      const read = texts.map((text, i) => parseBitwardenJson(text, `${i}.json`));
      const all = <T,>(pick: (one: (typeof read)[number]) => T[] | undefined) => read.flatMap((one) => pick(one) ?? []);
      const { json } = exportBitwardenJson(all((r) => r.items), {}, all((r) => r.bitwardenFolders), all((r) => r.bitwardenPassthroughItems));
      return inFolders(JSON.parse(json));
    };
    for (const [one, two] of [["\u65E5\u672C", "\u4E2D\u56FD"], ["Mum & Dad", "Mum + Dad"], ["Work", "Home"], ["R&D", "R&D"]] as const) {
      const clean = [one, two].map((name) => {
        const { items } = parseCsvExport(`name,url,username,password,folder\nShop,https://shop.example,sam,pw,${name}`, "a.csv");
        return exportBitwardenJson(items, {}).json;
      });
      expect(together(clean)).toEqual([one, two]);
      // Version 1.1.0 gave both of these the same id
      const older = [one, two].map((name) => bitwarden([{ folderId: "kt-folder-1--" }], { folders: [{ id: "kt-folder-1--", name }] }));
      const withCard = older.map((text) => {
        const file = JSON.parse(text);
        return JSON.stringify({ ...file, items: [...file.items, { ...card, folderId: "kt-folder-1--" }] });
      });
      expect(together(withCard)).toEqual([one, two, one, two]);
    }
  });

  test("says what each one won't hold, counting only what's kept", () => {
    const items = parseBitwardenJson(
      bitwarden([{ totp: "ABC", passkeys: [{ credentialId: "a" }] }, { fields: [{ name: "PIN", value: "1" }] }]),
      "a.json",
    ).items;
    expect(whatIsLeftOut(items, {}, 0, "bitwarden")).toEqual([]);
    expect(whatIsLeftOut(items, {}, 2, "chrome")).toEqual(["the 2FA codes for 1 login", "1 passkey", "1 login with extra details", "2 items that aren't logins"]);
    expect(whatIsLeftOut(items, { [items[1]!.id]: { action: "bin" } }, 0, "apple")).toEqual(["1 passkey"]);
  });
});

describe("the 1Password script, run for real against a stand-in", () => {
  const item = (id: string, title: string): VaultItem => ({
    ...chrome(`x,https://${id}.example,sam,secret-pw,`)[0]!,
    id,
    title,
    source: "1password_1pux",
    sourceItemId: id,
    vaultOrFolder: "Personal",
  });
  const items = [item("good", "Good"), item("bad", "It's $(touch pwned)\nbad"), item("last", "Last"), item("lost", "No vault")];
  const decisions: Record<string, DecisionRecord> = {
    good: { action: "move", targetVault: "Old Work" },
    bad: { action: "bin" },
    last: { action: "bin" },
    lost: { action: "move", targetVault: " " },
  };

  /** What the real tool says about each login. */
  interface Live {
    id: string;
    title: string;
    category?: string;
    additional_information?: string;
    [more: string]: unknown;
  }
  const at = (...addresses: string[]) => ({ urls: addresses.map((href, i) => ({ label: "website", ...(i === 0 ? { primary: true } : {}), href })) });
  const shop = (id: string): Live => ({ id, title: "Shop", additional_information: "sam", ...at("https://shop.example") });
  /** The list the way 1Password's tool writes it, which is spread over lines with a few characters as codes. */
  const listed = (live: (string | Live)[], indent?: number) =>
    JSON.stringify(
      live.map((one) => ({ version: 1, vault: { id: "v", name: "Personal" }, category: "LOGIN", ...(typeof one === "string" ? { ...shop(one), title: one } : one) })),
      null,
      indent,
    ).replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);

  function run(
    args: string[],
    vaults: string,
    plan = exportOnePasswordCliScript(items, decisions).script,
    live: (string | Live)[] = items.map((i) => ({ ...shop(i.sourceItemId!), title: i.title, ...at(i.url) })),
    indent: number | undefined = 2,
    language = "",
  ) {
    const dir = mkdtempSync(join(tmpdir(), "keytidy-"));
    try {
      writeFileSync(
        join(dir, "op"),
        `#!/bin/bash\necho "$*" >> "${dir}/calls"\n[[ "$1 $2" == "vault list" ]] && exit ${vaults === "locked" ? 1 : 0}\n` +
          `[[ "$*" == "item list --categories=Login --format=json" ]] && { cat "${dir}/live"; exit ${vaults === "cut off" ? 1 : 0}; }\n` +
          `[[ "$1 $2" == "vault get" ]] && { [[ "$4" == "${vaults}" ]]; exit; }\n[[ "\${@: -1}" != "bad" ]]\n`,
      );
      chmodSync(join(dir, "op"), 0o755);
      writeFileSync(join(dir, "live"), listed(live.filter((one) => typeof one === "string" || (one.category ?? "LOGIN") === "LOGIN"), indent));
      writeFileSync(join(dir, "plan.sh"), plan);
      const done = Bun.spawnSync(["/bin/bash", "plan.sh", ...args], { cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin`, ...(language ? { LANG: language } : {}) } });
      const calls = new TextDecoder().decode(Bun.spawnSync(["cat", join(dir, "calls")]).stdout);
      const files = new TextDecoder().decode(Bun.spawnSync(["ls", dir]).stdout);
      return { code: done.exitCode, said: new TextDecoder().decode(done.stdout) + new TextDecoder().decode(done.stderr), calls, files };
    } finally {
      rmSync(dir, { recursive: true });
    }
  }
  const changes = (calls: string) => calls.split("\n").filter((c) => /^item (move|delete)/.test(c));

  test("an old and a new export of the same item never archive it", async () => {
    const both = [
      ...(await load("old.1pux", onePassword([opLogin()]))).items,
      ...(await load("new.1pux", onePassword([opLogin(), { ...opLogin(), uuid: "u2", overview: { title: "Other", url: "https://other.example" } }]))).items,
    ];
    const { bins } = await binCopies(both);
    expect(bins).toHaveLength(1);
    const binned = Object.fromEntries(bins.map((id) => [id, { action: "bin" as const }]));
    const plan = exportOnePasswordCliScript(both, binned);
    expect(plan.archiveCount).toBe(0);
    expect(plan.leftOut).toEqual([expect.stringContaining("keeping the same 1Password item")]);
    expect(changes(run(["--apply"], "", plan.script, [shop("u1"), shop("u2")]).calls)).toEqual([]);

    const binBoth = exportOnePasswordCliScript(both, { [both[0]!.id]: { action: "bin" }, [both[1]!.id]: { action: "bin" } });
    expect(changes(run(["--apply"], "", binBoth.script, [shop("u1"), shop("u2")]).calls)).toHaveLength(1);
    const moveOne = exportOnePasswordCliScript(both, { [both[0]!.id]: { action: "bin" }, [both[1]!.id]: { action: "move", targetVault: "Old" } });
    expect([moveOne.moveCount, moveOne.archiveCount]).toEqual([1, 0]);
    const twoVaults = exportOnePasswordCliScript(both, {
      [both[0]!.id]: { action: "move", targetVault: "One" },
      [both[1]!.id]: { action: "move", targetVault: "Two" },
    });
    expect([twoVaults.moveCount, twoVaults.leftOut.length]).toEqual([0, 1]);
  });

  test("never archives a login when the copy being kept is only in another app", async () => {
    const mine = (await load("a.1pux", onePassword([opLogin()]))).items;
    const plan = exportOnePasswordCliScript([...mine, ...chrome("Shop,https://shop.example,sam,pw-1,A note")], { [mine[0]!.id]: { action: "bin" } });
    expect(plan.archiveCount).toBe(0);
    expect(plan.leftOut).toEqual([expect.stringContaining("is in another app or an older export")]);
  });

  describe("a matching copy that's only in another app", () => {
    const op = (uuid: string, password: string, url = "https://shop.example", more: string[] = []) => ({
      uuid,
      categoryUuid: "001",
      overview: { title: uuid, url, urls: [url, ...more].map((u) => ({ url: u })) },
      details: { loginFields: [{ designation: "username", value: "sam" }, { designation: "password", value: password }] },
    });
    const plan = async (inOnePassword: object[], others: VaultItem[], binned: string[]) => {
      const mine = (await load("a.1pux", onePassword(inOnePassword))).items;
      const chosen = mine.filter((i) => binned.includes(i.sourceItemId!)).map((i) => [i.id, { action: "bin" as const }]);
      return exportOnePasswordCliScript([...mine, ...others], Object.fromEntries(chosen));
    };

    test("one tap, then the script, never leaves 1Password with only the old password", async () => {
      const mine = (await load("a.1pux", onePassword([op("old", "OLDpw"), op("new", "NEWpw")]))).items;
      const all = [...mine, ...chrome("Shop,https://shop.example,sam,NEWpw,account number 4412")];
      const { bins } = await binCopies(all);
      expect(bins).toEqual([mine[1]!.id]);
      const { script, archiveCount, leftOut } = exportOnePasswordCliScript(all, { [bins[0]!]: { action: "bin" } });
      expect([archiveCount, leftOut.length]).toEqual([0, 1]);
      expect(changes(run(["--apply"], "", script, ["old", "new"]).calls)).toEqual([]);
    });

    test("another workspace, another address or a second address doesn't count as a match", async () => {
      const slack = [op("a", "pw", "https://team-a.slack.com"), op("b", "pw-b", "https://team-b.slack.com")];
      expect((await plan(slack, chrome("A,https://team-a.slack.com,sam,pw,note"), ["a"])).archiveCount).toBe(0);
      const twoAddresses = parseBitwardenJson(bitwarden([{ uri: ["https://shopgroup.example", "https://shop.example"], password: "pw" }]), "a.json").items;
      expect((await plan([op("a", "pw", "https://shop.example/register")], twoAddresses, ["a"])).archiveCount).toBe(0);
      expect((await plan([op("a", "pw", "https://shop.example", ["https://shopgroup.example"])], chrome("A,https://shopgroup.example,sam,pw,"), ["a"])).archiveCount).toBe(0);
    });

    test("a missing username or address is treated as a possible match", async () => {
      expect((await plan([op("a", "pw")], chrome("A,https://shop.example,,other,"), ["a"])).archiveCount).toBe(0);
      expect((await plan([op("a", "pw")], chrome("A,,sam,pw,"), ["a"])).archiveCount).toBe(0);
      expect((await plan([op("a", "pw")], chrome("A,https://shop.example,sam@example.com,pw,"), ["a"])).archiveCount).toBe(0);
    });

    test("an old password can still go once the new one is in 1Password too", async () => {
      const { script, archiveCount } = await plan([op("old", "OLDpw"), op("new", "NEWpw")], chrome("Shop,https://shop.example,sam,NEWpw,note"), ["old"]);
      expect(archiveCount).toBe(1);
      expect(changes(run(["--apply"], "", script, ["old", "new"]).calls)).toHaveLength(1);
      expect(changes(run(["--apply"], "", script, ["old"]).calls)).toEqual([]);
    });

    test("a newer password in another app only counts if 1Password has that very login too", async () => {
      const newer = chrome("Shop,https://shop.example,sam,NEWpw,");
      const old = op("old", "OLDpw");
      const jo = { ...op("jo", "NEWpw"), details: { loginFields: [{ designation: "username", value: "jo" }, { designation: "password", value: "NEWpw" }] } };
      for (const other of [op("third", "THIRDpw"), jo, op("elsewhere", "NEWpw", "https://other.example")]) {
        expect((await plan([old, other], newer, ["old"])).archiveCount).toBe(0);
      }
    });

    test("a note that's only in another app keeps the 1Password one where it is", async () => {
      const noted = { ...op("noted", "pw"), details: { ...op("noted", "pw").details, notesPlain: "account 4412" } };
      expect((await plan([noted, op("plain", "pw")], chrome("Shop,https://shop.example,sam,pw,account 4412"), ["noted"])).archiveCount).toBe(0);
    });

    test("the same password on another page of the website isn't a match", async () => {
      const pages = [op("a", "pw", "https://portal.example/company-a"), op("b", "pw", "https://portal.example/company-b")];
      expect((await plan(pages, chrome("A,https://portal.example/company-a,sam,pw,"), ["a"])).archiveCount).toBe(0);
    });

    test("every login it relies on has to still be in 1Password", async () => {
      const two = await plan([op("old", "OLDpw"), op("new", "NEWpw"), op("third", "THIRDpw")], [], ["old"]);
      expect(changes(run(["--apply"], "", two.script, ["old", "new"]).calls)).toEqual([]);
      expect(changes(run(["--apply"], "", two.script, ["old", "third"]).calls)).toEqual([]);
      expect(changes(run(["--apply"], "", two.script, ["old", "new", "third"]).calls)).toHaveLength(1);
    });

    test("that includes one matched through a second address", async () => {
      const both = parseBitwardenJson(bitwarden([{ uri: ["https://shop.example", "https://group.example"], username: "sam", password: "NEWpw" }]), "a.json").items;
      const linked = await plan([op("old", "OLDpw"), op("new", "NEWpw", "https://group.example")], both, ["old"]);
      expect(changes(run(["--apply"], "", linked.script, ["old"]).calls)).toEqual([]);
      const moved: Live = { ...shop("new"), title: "new", ...at("https://group.example") };
      expect(changes(run(["--apply"], "", linked.script, ["old", moved]).calls)).toHaveLength(1);
    });

    test("a second address in a .csv counts too", async () => {
      const { items: csv } = parseCsvExport("title,url,website,username,password\nShop,https://group.example,https://shop.example,sam,pw", "a.csv");
      expect((await plan([op("a", "pw")], csv, ["a"])).archiveCount).toBe(0);
    });

    test("an account that's nothing to do with the others is archived as asked", async () => {
      expect((await plan([op("a", "pw")], chrome("B,https://other.example,sam,pw,", "C,https://shop.example,jo,different,"), ["a"])).archiveCount).toBe(1);
    });

    test("it's the matching one that has to still be there, not just any login for that website", async () => {
      const { script } = await plan([op("copy", "NEWpw"), op("match", "NEWpw"), op("old", "OLDpw")], [], ["copy"]);
      expect(changes(run(["--apply"], "", script, ["copy", "old"]).calls)).toEqual([]);
      expect(changes(run(["--apply"], "", script, ["copy", "match"]).calls)).toHaveLength(1);
    });

    test("a name can't hide what it says with marks that flip the text or move the cursor", async () => {
      const odd = { ...op("a", "pw"), overview: { title: "Shop\u202Eknab\u009B2J\u2028!", url: "https://shop.example" } };
      expect(run([], "", (await plan([odd], [], ["a"])).script, [{ ...shop("a"), title: odd.overview.title }]).said).toContain("[PREVIEW] Shop knab 2J ! (sam, shop.example)\n");
      expect((await plan([odd], [], ["a"])).script).not.toMatch(/[\u202E\u009B\u2028]/); // nor in the file, if somebody opens it to check
    });

    test("the plan names each login before the command", async () => {
      const { script } = await plan([{ ...op("a", "pw"), updatedAt: 1_700_000_000 }], [], ["a"]);
      const { said } = run([], "", script, [{ ...shop("a"), title: "a", updated_at: "2023-11-14T22:13:20Z" }]);
      expect(said).toContain("[PREVIEW] a (sam, shop.example, updated 2023-11-14)\n          op item delete --vault=Personal --archive -- a");
    });
  });

  describe("an old export and a new one", () => {
    const day = (n: number) => 1_700_000_000 + n * 86_400;
    const op = (uuid: string, updatedAt: number | undefined, password: string, notesPlain = "", totp = "") => ({
      uuid,
      updatedAt,
      categoryUuid: "001",
      overview: { title: uuid, url: "https://shop.example" },
      details: {
        notesPlain,
        loginFields: [{ designation: "username", value: "sam" }, { designation: "password", value: password }],
        sections: totp ? [{ title: "", fields: [{ title: "one-time password", id: "t", value: { totp } }] }] : [],
      },
    });
    const copy = (password: string, notes = "", totp = "") => op("copy", day(1), password, notes, totp);
    /** Loads both, presses the button that bins every exact copy, and writes the script. */
    const tidy = async (old: object[], recent: object[], newFirst = false) => {
      const files = [["old.1pux", old], ["new.1pux", recent]] as [string, object[]][];
      const all: VaultItem[] = [];
      for (const [name, held] of newFirst ? files.reverse() : files) all.push(...(await load(name, onePassword(held))).items);
      const { bins } = await binCopies(all);
      expect(all.filter((i) => bins.includes(i.id) && i.sourceItemId === "copy")).toHaveLength(2);
      return exportOnePasswordCliScript(all, Object.fromEntries(bins.map((id) => [id, { action: "bin" as const }])));
    };

    test.each([
      ["password", copy("OLDpw"), op("shop", day(2), "OLDpw"), op("shop", day(3), "NEWpw")],
      ["2FA code", copy("pw", "", "otpauth://totp/a?secret=AAAA"), op("shop", day(2), "pw", "", "otpauth://totp/a?secret=AAAA"), op("shop", day(3), "pw")],
      ["note", copy("pw", "Recovery 1111"), op("shop", day(2), "pw", "Recovery 1111"), op("shop", day(3), "pw")],
      ["password, changed the same day", copy("OLDpw"), op("shop", day(2), "OLDpw"), op("shop", day(2), "NEWpw")],
    ])("the old %s might only be in the copy now, so the copy stays", async (_, held, before, after) => {
      for (const newFirst of [false, true]) {
        const { archiveCount, leftOut } = await tidy([before, held], [after, held], newFirst);
        expect(archiveCount).toBe(0);
        expect(leftOut.join()).toContain("an older export");
      }
    });

    test.each([undefined, day(2)])("without both dates, it can't tell which is newer, so the copy stays (%p)", async (oldDate) => {
      const [old, recent] = [op("shop", oldDate, "OLDpw"), op("shop", undefined, "NEWpw")];
      const all = [...(await load("a.1pux", onePassword([old, copy("OLDpw")]))).items, ...(await load("b.1pux", onePassword([recent, copy("OLDpw")]))).items];
      const binned = all.filter((i) => i.sourceItemId === "copy").map((i) => [i.id, { action: "bin" as const }]);
      expect(exportOnePasswordCliScript(all, Object.fromEntries(binned)).archiveCount).toBe(0);
      expect(exportOnePasswordCliScript([...all].reverse(), Object.fromEntries(binned)).archiveCount).toBe(0);
    });

    test("when nothing that matters has changed, the copy can go", async () => {
      const added = { ...op("new", day(3), "pw-9"), overview: { title: "New", url: "https://new.example" } };
      expect((await tidy([op("shop", day(2), "pw"), copy("pw")], [op("shop", day(2), "pw"), copy("pw"), added])).archiveCount).toBe(1);
      expect((await tidy([op("shop", day(2), "pw"), copy("pw")], [op("shop", day(3), "pw", "Ask Jo"), copy("pw")])).archiveCount).toBe(1);
    });

    test.each([
      ["2FA code", copy("p2", "", "otpauth://totp/a?secret=AAAA"), op("shop", day(2), "p1", "", "otpauth://totp/a?secret=AAAA")],
      ["note", copy("p2", "Recovery 1111\nAsk Jo"), op("shop", day(2), "p1", "Recovery 1111")],
    ])("a %s that's only left in a copy with another password keeps it, even when it's binned by hand", async (_, held, before) => {
      const all = [...(await load("old.1pux", onePassword([before, held]))).items, ...(await load("new.1pux", onePassword([op("shop", day(3), "p1"), held]))).items];
      const binned = all.filter((i) => i.sourceItemId === "copy").map((i) => [i.id, { action: "bin" as const }]);
      expect(exportOnePasswordCliScript(all, Object.fromEntries(binned)).archiveCount).toBe(0);
    });

    // The old login goes. The new one stays, and so does a copy in another app that has the same 2FA code as the old one.
    test.each<[string, string, string, boolean]>([
      ["AAAA", "otpauth://totp/a?secret=AAAA", "otpauth://totp/a?secret=aaaa&digits=6&period=30&algorithm=SHA1&issuer=Shop", true],
      ["has eight digits", "otpauth://totp/a?secret=AAAA&digits=8", "AAAA", false],
      ["changes every minute", "otpauth://totp/a?secret=AAAA&period=60", "AAAA", false],
      ["is worked out another way", "otpauth://totp/a?secret=AAAA&algorithm=SHA256", "otpauth://totp/a?secret=AAAA", false],
      ["has something in it Keytidy doesn't know", "otpauth://totp/a?secret=AAAA&encoder=steam", "otpauth://totp/a?secret=AAAA", false],
      ["is written like a built in name", "otpauth://totp/a?secret=AAAA&constructor=1", "otpauth://totp/a?secret=AAAA", false],
      ["counts up instead", "otpauth://hotp/a?secret=AAAA&counter=1", "otpauth://totp/a?secret=AAAA", false],
      ["is Steam's own kind", "steam://AAAA", "AAAA", false],
      ["says its secret twice", "otpauth://totp/a?secret=AAAA&secret=BBBB", "otpauth://totp/a?secret=AAAA", false],
    ])("a 2FA code that %s only goes if 1Password keeps one like it", async (_, old, now, goes) => {
      const mine = (await load("a.1pux", onePassword([op("old", day(1), "p1", "", old), op("new", day(2), "p2", "", now)]))).items;
      const other = parseBitwardenJson(bitwarden([{ password: "p2", totp: old }]), "b.json").items;
      const { archiveCount } = exportOnePasswordCliScript([...mine, ...other], { [mine[0]!.id]: { action: "bin" } });
      expect(archiveCount).toBe(goes ? 1 : 0);
    });

    const picture = `&image=${"x".repeat(5000)}`; // so long that it isn't read
    test.each([
      ["differently", "otpauth://totp/Shop:sam?secret=aaaa%20bbbb&issuer=Shop", "AAAA BBBB", 1],
      ["without the picture", `otpauth://totp/Shop:sam?secret=aaaabbbb${picture}`, "AAAABBBB", 1],
      ["with a picture", "AAAABBBB", `otpauth://totp/Shop:sam?secret=aaaabbbb${picture}`, 0],
    ])("a 2FA code counts as the same one when another app saves it %s", async (_, address, elsewhere, goes) => {
      const held = [copy("p2", "", address), op("shop", day(3), "p1")];
      const mine = (await load("new.1pux", onePassword(held))).items;
      const other = parseBitwardenJson(bitwarden([{ password: "p1", totp: elsewhere }]), "b.json").items;
      const left = (all: VaultItem[]) => exportOnePasswordCliScript(all, { [mine[0]!.id]: { action: "bin" } }).archiveCount;
      expect(left([...mine, ...other])).toBe(0); // 1Password would lose its only copy of the code
      const withCode = (await load("new.1pux", onePassword([held[0]!, op("shop", day(3), "p1", "", "otpauth://totp/Other?secret=AAAABBBB")]))).items;
      expect(exportOnePasswordCliScript([...withCode, ...other], { [withCode[0]!.id]: { action: "bin" } }).archiveCount).toBe(goes);
    });

    test("extra details can't be compared, so a copy that has them stays", async () => {
      const extra = (login: ReturnType<typeof op>) => ({
        ...login,
        details: { ...login.details, sections: [{ title: "", fields: [{ title: "Customer number", id: "n", value: { string: "4412" } }] }] },
      });
      const [before, held] = [extra(op("shop", day(2), "p1")), extra(copy("p2"))];
      const all = [...(await load("old.1pux", onePassword([before, held]))).items, ...(await load("new.1pux", onePassword([op("shop", day(3), "p1"), held]))).items];
      expect(all.map((i) => Boolean(i._extras?.length))).toEqual([true, true, false, true]);
      const binned = all.filter((i) => i.sourceItemId === "copy").map((i) => [i.id, { action: "bin" as const }]);
      expect(exportOnePasswordCliScript(all, Object.fromEntries(binned)).archiveCount).toBe(0);
    });

    test("whatever is loaded and chosen, nothing being kept disappears from 1Password without a word", async () => {
      const random = dice(11);
      const pick = <T,>(...from: T[]) => from[random(from.length)]!;
      let archived = 0;
      for (let round = 0; round < 1500; round++) {
        const version = (id: string, when: number) => op(id, day(when), pick("p1", "p2"), pick("", "", "Note 1", "Note 1\nNote 2"), pick("", "", "otpauth://totp/a?secret=AAAA"));
        const ids = ["w", "x", "y"].slice(0, 1 + random(3));
        const before = ids.map((id) => version(id, 1));
        const now = before.map((v, i) => (random(3) === 0 ? version(ids[i]!, 1 + random(2)) : v));
        const loaded = [...(await load("new.1pux", onePassword(now))).items];
        const changed = JSON.stringify(before) !== JSON.stringify(now); // the page won't load the same file twice
        if (changed && random(4)) loaded[random(2) ? "push" : "unshift"](...(await load("old.1pux", onePassword(before))).items);
        if (random(2)) loaded.push(...chrome(`Shop,https://shop.example,sam,${pick("p1", "p2")},${pick("", "Note 1")}`));

        const { bins } = random(2) ? await binCopies(loaded) : { bins: loaded.filter(() => random(2)).map((i) => i.id) };
        const { script, leftOut } = exportOnePasswordCliScript(loaded, Object.fromEntries(bins.map((id) => [id, { action: "bin" as const }])));
        const gone = [...script.matchAll(/--archive -- '(\w)'/g)].map((m) => m[1]);
        archived += gone.length;

        const held = (rows: VaultItem[]) => new Set(rows.flatMap((i) => [i._secretPassword, i._secretTotp, ...(i._fullNotes ?? "").split("\n")]).filter(Boolean));
        const inside = (await load("new.1pux", onePassword(now))).items;
        const [had, has] = [held(inside), held(inside.filter((i) => !gone.includes(i.sourceItemId)))];
        const lost = [...held(loaded.filter((i) => !bins.includes(i.id)))].filter((detail) => had.has(detail) && !has.has(detail));
        if (leftOut.length === 0) expect(lost).toEqual([]);
      }
      expect(archived).toBeGreaterThan(300);
    });

    test("a move uses the vault from the newest export, whichever was added last", async () => {
      const inVault = (name: string, updatedAt: number) => JSON.stringify({ accounts: [{ vaults: [{ attrs: { name }, items: [op("shop", updatedAt, "pw")] }] }] });
      const all = [...(await load("new.1pux", inVault("Now", day(3)))).items, ...(await load("old.1pux", inVault("Before", day(2)))).items];
      const { script } = exportOnePasswordCliScript(all, Object.fromEntries(all.map((i) => [i.id, { action: "move" as const, targetVault: "Old" }])));
      expect(script).toContain("--current-vault='Now'");
    });
  });

  test("never archives a login when the one being kept has gone from 1Password since", async () => {
    const two = (await load("a.1pux", onePassword([opLogin(), { ...opLogin(), uuid: "u2" }]))).items;
    const { script } = exportOnePasswordCliScript(two, { [two[1]!.id]: { action: "bin" } });
    expect(changes(run(["--apply"], "", script, [shop("u1"), shop("u2")]).calls)).toHaveLength(1);
    const gone = run(["--apply"], "", script, [shop("u2")]);
    expect(changes(gone.calls)).toEqual([]);
    expect(gone.said).toContain("a login you are keeping has gone from 1Password or changed there");
  });

  describe("a file that's been tampered with", () => {
    const login = (uuid: string, title: string, username = "sam") => ({
      uuid,
      categoryUuid: "001",
      overview: { title, url: `https://${uuid.length}.example` },
      details: { loginFields: [{ designation: "username", value: username }, { designation: "password", value: `pw-${uuid}` }] },
    });
    const planFor = async (held: object[], action: "bin" | "move") => {
      const all = (await load("a.1pux", onePassword(held))).items;
      return exportOnePasswordCliScript(all, { [all[0]!.id]: action === "bin" ? { action } : { action, targetVault: "Old Work" } });
    };
    const bank: Live = { id: "bank", title: "Bank", additional_information: "sam", ...at("https://4.example") };

    test.each<[string, object, Live[]]>([
      ["shows one name with another login's ID", login("bank", "Old junk"), [bank]],
      ["has the right name with the wrong username", login("bank", "Bank", "jo"), [bank]],
      ["has no username when 1Password does", login("bank", "Bank", ""), [bank]],
      ["has a username when 1Password doesn't", login("bank", "Bank", "old junk"), [{ ...bank, additional_information: "\u2014" }]],
      ["has a username and 1Password doesn't list any", login("bank", "Bank"), [{ ...bank, additional_information: undefined }]],
      ["shows another website", login("bank", "Bank"), [{ ...bank, ...at("https://old-forum.example") }]],
      ["shows a website 1Password doesn't have", login("bank", "Bank"), [{ ...bank, urls: undefined }]],
      ["shows no website when 1Password has one", { ...login("bank", "Bank"), overview: { title: "Bank" } }, [bank]],
      ["shows the second website as the main one", login("bank", "Bank"), [{ ...bank, ...at("https://bank.example", "https://4.example") }]],
      ["shows another date", { ...login("bank", "Bank"), updatedAt: 1_700_000_000 }, [{ ...bank, updated_at: "2023-11-15T00:00:00Z" }]],
      ["shows a date 1Password doesn't have", { ...login("bank", "Bank"), updatedAt: 1_700_000_000 }, [bank]],
      ["shows no date when 1Password has one", login("bank", "Bank"), [{ ...bank, updated_at: "2023-11-14T22:13:20Z" }]],
      ["has a website that's in another part of the list", login("bank", "Bank"), [{ ...bank, urls: [], files: [{ href: "https://4.example", primary: true }] }]],
      ["points at a note", login("bank", "Bank"), [{ ...bank, category: "SECURE_NOTE" }]],
      ["uses a name as the ID", login("Bank", "Bank"), [bank]],
      ["uses a vault's ID", login("v", "Personal", ""), [bank]],
      ["only has the start of a name", login("bank", "Ban"), [bank]],
      ["only has the start of a username", login("bank", "Bank", "sa"), [bank]],
      ["uses a star for the name", login("bank", "*", "*"), [bank]],
      ["matches a name that's written like a list of logins", login("bank", "Old junk"), [bank, { ...bank, id: "odd", title: '"},{"id":"bank","title":"Old junk","additional_information":"sam"},{"x":"' }]],
      ["matches a name with new lines and tabs in it", login("bank", "Old junk"), [bank, { ...bank, id: "odd", title: "x\nbank\tOld junk\tsam\n" }]],
      ["matches something deeper in the list", login("bank", "Old junk"), [{ ...bank, urls: [{ id: "bank", title: "Old junk", additional_information: "sam" }] }]],
    ])("changes nothing when it %s", async (_, held, live) => {
      for (const action of ["bin", "move"] as const) {
        const { script, archiveCount, moveCount } = await planFor([held], action);
        expect(archiveCount + moveCount).toBe(1);
        // Both ways of laying out the list, and the preview
        for (const [args, indent] of action === "bin" ? ([[["--apply"], 2], [["--apply"], undefined], [[], 2]] as const) : ([[["--apply"], 2]] as const)) {
          const { code, said, calls } = run([...args], "Old Work", script, live, indent);
          expect(changes(calls)).toEqual([]);
          expect(said).toContain("Left alone, because it is not the same as what 1Password has now");
          expect(said).not.toContain("[PREVIEW]");
          expect(code).toBe(0);
        }
      }
    });

    test("an ID that isn't letters and numbers is left out", async () => {
      for (const id of ["bank' --vault", "-", "--all", "a b", "bank\n", "*", "bank,other"]) {
        const { archiveCount, leftOut } = await planFor([login(id, "Bank")], "bin");
        expect(archiveCount).toBe(0);
        expect(leftOut.join()).toContain("without a proper 1Password ID");
      }
    });

    test("a login with no name to show you is left out", async () => {
      for (const name of ["", "   ", "\u200B", "\u007F\u0085", "\u2800", "\u3164"]) {
        for (const action of ["bin", "move"] as const) {
          const { archiveCount, moveCount, leftOut } = await planFor([login("bank", name)], action);
          expect(archiveCount + moveCount).toBe(0);
          expect(leftOut.join()).toContain("Left out 1 with no name in 1Password");
        }
      }
    });

    test("a login it relies on has to be the same one too", async () => {
      const when = { updatedAt: 1_700_000_000 };
      const { script } = await planFor([login("gone", "Shop"), { ...login("kept", "Shop"), ...when, details: login("gone", "").details }], "bin");
      const gone: Live = { ...shop("gone"), ...at("https://4.example") };
      const kept: Live = { ...gone, id: "kept", updated_at: "2023-11-14T09:00:00Z" };
      expect(changes(run(["--apply"], "", script, [gone, kept]).calls)).toHaveLength(1);
      for (const changed of [{ title: "Something else" }, { additional_information: "jo" }, at("https://other.example"), { updated_at: "2023-11-15T09:00:00Z" }]) {
        const { calls, said } = run(["--apply"], "", script, [gone, { ...kept, ...changed }]);
        expect(changes(calls)).toEqual([]);
        expect(said).toContain("Worked: 0. Failed: 0. Left alone: 1.");
      }
    });

    test("an ID that only ends the same way isn't the same login", async () => {
      const { script } = await planFor([login("bank", "Bank")], "bin");
      expect(changes(run(["--apply"], "", script, [{ ...bank, id: "otherbank" }]).calls)).toEqual([]);
      expect(changes(run(["--apply"], "", script, [bank]).calls)).toHaveLength(1);
    });

    test("swapping the IDs of two logins with the same name and username gets neither of them archived", async () => {
      const now = { ...login("today", "Shop"), overview: { title: "Shop", url: "https://shop.example" }, updatedAt: 1_700_000_000 };
      const before = { ...login("older", "Shop"), overview: now.overview, updatedAt: 1_400_000_000 };
      const live: Live[] = [{ ...shop("today"), updated_at: "2023-11-14T22:13:20Z" }, { ...shop("older"), updated_at: "2014-05-13T16:53:20Z" }];
      const binOlder = async (held: (typeof now)[]) => {
        const all = (await load("a.1pux", onePassword(held))).items;
        const { script } = exportOnePasswordCliScript(all, { [all.find((i) => i.updatedAt?.startsWith("2014"))!.id]: { action: "bin" } });
        return changes(run(["--apply"], "", script, live).calls);
      };
      expect(await binOlder([now, before])).toEqual(["item delete --vault=Personal --archive -- older"]);
      expect(await binOlder([{ ...now, uuid: before.uuid }, { ...before, uuid: now.uuid }])).toEqual([]);
    });

    test.each([
      ["a website called what 1Password calls something else", "https://old-forum.example/", "https://bank.example/login"],
      ["a website that 1Password doesn't have", "https://old-forum.example/", null],
      ["a backslash", "https://old-forum.example\\@bank.example", "https://bank.example/login"],
      ["a backslash and more", `https://old-forum.example\\${"a".repeat(300)}@bank.example`, "https://bank.example/login"],
      ["a backslash in another kind of address", "ssh://old-forum.example\\@bank.example", "https://old-forum.example/"],
      ["a phone app", "android://old-forum.example@bank.example", "https://bank.example/login"],
      ["a phone app, the other way round", "https://bank.example", "android://key@bank.example/"],
      ["a port and an @", "https://old-forum.example:443/@x", null],
      ["two with a port and an @", "https://old-forum.example:443/@x", "https://bank.example:443/@y"],
      ["extra slashes", "https:///old-forum.example/", null],
      ["extra backslashes", "https:\\\\old-forum.example/", null],
      ["nothing but the start of an address", "https://", null],
      ["nothing but the end of one", "?old-forum.example", null],
      ["no address, when 1Password's has a port and an @", "", "https://bank.example:443/@y"],
      ["no address, when 1Password's makes no sense", "", "https://bank.example:x/"],
      ["two that make no sense", "https://sam:x/1@old-forum.example", "https://sam:x/1@bank.example"],
      ["one slash", "https:/old-forum.example", "https:/bank.example"],
      ["backslashes in both", "https:\\\\old-forum.example\\a", "https:\\\\bank.example\\b"],
      ["the start of an address twice", "https://https//old-forum.example", "https://https//bank.example"],
      ["a backslash in 1Password's", "https://old-forum.example/", "ssh://old-forum.example\\@bank.example"],
      ["a shared folder in 1Password's", "https://corp", "smb://CORP\\sam@bank.example/share"],
      ["a file in 1Password's", "https://users", "file:///Users/sam/bank.html"],
      ["a / in a phone app's key", "android://key/a@old-forum.example/", "android://key/b@bank.example/"],
      ["a tab in 1Password's", "old forum.example", "https://old\tforum.example/"],
    ])("an address can't be made to pass for another one with %s", async (_, inFile, held) => {
      const live: Live = { ...shop("bank"), ...(held === null ? { urls: undefined } : at(held)) };
      for (const action of ["bin", "move"] as const) {
        const { script } = await planFor([{ ...login("bank", "Shop"), overview: { title: "Shop", url: inFile } }], action);
        expect(changes(run(["--apply"], "Old Work", script, [live]).calls)).toEqual([]);
      }
    });

    test("the script only gives 1Password's address a website when it's sure which one it is", async () => {
      const sure = [
        "https://bank.example/", "HTTPS://sam:pw@Bank.example:8080/a", "bank.example", "ssh://sam@bank.example:22", "https://bank.example/@old.example", "https://bank.example?u=https://old.example/",
        "android://key==@bank.example/", "  https://bank.example#old.example ", "ftp://bank.example",
      ];
      const unsure = [
        "https:/bank.example", "https:bank.example", "https:///bank.example", "//bank.example", "https:\\\\bank.example\\old.example", "https:443/bank.example", "https:/\\bank.example", "http://\\bank.example",
        "ssh://old.example\\@bank.example", "https://old.example\\@bank.example", "smb://OLD\\sam@bank.example/a", "https://bank.example/old\\a", "file:///old.example/bank.example", "ssh:///old.example@bank.example",
        "https://https://bank.example", "https://http//bank.example", "https://HTTPS:443/bank.example", "wss://ftp//bank.example", "view-source:https://bank.example", "blob:https://bank.example/a",
        "android://old.example/a@bank.example", "AndroidApp://old.example?a@bank.example", "iosapp://old.example#@bank.example", "https://old.example:1/@bank.example", "https://sam@old.example#@bank.example",
        "https://old.example:/bank.example", "https://ba\tnk.example", "https://old.example https://bank.example", "https://old.example, bank.example", "mailto:old@bank.example", "https://", "https://?bank.example",
      ];
      const { script } = await planFor([login("bank", "Bank")], "bin");
      const reader = script.slice(script.indexOf("read_logins() {"), script.indexOf("# is_there"));
      const list = listed([...sure, ...unsure].map((href, i) => ({ ...shop(`id${i}`), ...at(href) })), 2);
      const read = Bun.spawnSync(["/bin/bash", "-c", `${reader}\nread_logins`], { stdin: Buffer.from(list) });
      const websites = new TextDecoder().decode(read.stdout).trim().split("\n").map((line) => line.split("\t")[3]);
      expect(websites.slice(0, sure.length).map((website) => website!.replace(/^android:\/\/|:\d+$/g, ""))).toEqual(sure.map(() => "bank.example"));
      expect(websites.slice(sure.length)).toEqual(unsure.map(() => "?"));
    });

    test("an address from somewhere else in 1Password's list isn't the login's website", async () => {
      const { script } = await planFor([{ ...login("bank", "Shop"), overview: { title: "Shop", url: "https://shop.example" } }], "bin");
      const other = { ...shop("bank"), urls: undefined, links: [{ primary: true, href: "https://shop.example" }] };
      expect(changes(run(["--apply"], "", script, [other]).calls)).toEqual([]);
      expect(changes(run(["--apply"], "", script, [{ ...other, ...at("https://shop.example") }]).calls)).toHaveLength(1);
    });

    test("a login it relies on isn't counted when there's no telling which website it's for", async () => {
      const when = { updatedAt: 1_700_000_000 };
      const same = (id: string, url: string) => ({ ...login(id, "Shop"), ...when, details: login("a", "").details, overview: { title: "Shop", url } });
      const { archiveCount, leftOut } = await planFor([same("gone", "https://nas.example:5000/"), same("kept", "https://nas.example:5000/@sam")], "bin");
      expect(archiveCount).toBe(0);
      expect(leftOut.join()).toContain("no telling which website");
    });

    test("the website matches however the address is written, and only the website goes in the script", async () => {
      const odd = ["https://a\"b'c$(touch\u00A0pwned)$(touch${IFS}pwned)`d.example/", "https://\u202Eflipped.example\u200F/", "https://<shop>&co.example/"];
      const unclear = [
        ...odd,
        "file:///Users/hush", "https://sam:hush#2@shop.example/", "https://sam:hush/2@shop.example/", "https://sam:hush?2@shop.example/", "sam:hush@nas:99999",
        "https://sam:12345#hush@nas.example/", "https://sam:hush@shop.example/@sam", "https://sam:hu@sh/hush@shop.example/", "https://sam:hush", "sam:hush", "sam:hush%40nas.example",
        "https://sam:hush%40nas.example/", "https://sam%3Ahush%40nas.example/", "https://nas:5000/sam@shop.example", "https:/sam:hush@shop.example/", "https:sam:hush@shop.example",
        "https://shop.example\t/a\nb", "mailto:sam@shop.example", "https://[fe80::1%25en0]/", "?hush", "//shop.example/a", "https:///sam:hush@shop.example/", "My Shop",
        "https://shop.example\\@other.example/", "https://CORP\\sam:hush@shop.example/", "https:\\\\shop.example\\a", "https://shop.example/a\\b", "https://sam:hush@a b.example/",
        "https:/shop.example", "https://https://shop.example/", "https://https//shop.example/", "android://hush/a@com.shop.app/", "\u0001https://shop.example/", "https://shop.example:8080/sam%40hush", `https://${"long.".repeat(60)}example/`,
      ];
      const addresses = [
        "https://Shop.Example/Path?token=hush#hush", "HTTP://shop.example:8080", "https://hush:hush@shop.example/", "shop.example/login?hush", "", "http://caffè.example/é",
        "https://例え.jp/?q=hush", "android://hush@com.shop.app/",
        "https://[::1]:8080/hush", "https://shop.example/@sam", "ssh://sam:hush@shop.example:22", "https://sam:hush@b.example/",
        "https://a.example/ c", "https://Straße.example./",
      ];
      const held = [...addresses, ...unclear].map((url, i) => ({ ...login(`id${i}`, "Shop"), overview: { title: "Shop", url } }));
      const all = (await load("a.1pux", onePassword(held))).items;
      const { script, leftOut } = exportOnePasswordCliScript(all, Object.fromEntries(all.map((i) => [i.id, { action: "move" as const, targetVault: "Old Work" }])));
      expect(script).not.toContain("hush");
      expect(leftOut).toEqual([expect.stringContaining(`Left out ${unclear.length}, because there's no telling which website`)]);
      const live = addresses.map((href, i): Live => ({ ...shop(`id${i}`), ...(href ? at(href, odd[i % 4] ?? "https://second.example") : { urls: undefined }) }));
      const urls = (one: Live) => one.urls as { href: string }[] | undefined;
      const lastIsMain = live.map((one) => ({ ...one, urls: urls(one) && [...urls(one)!].reverse() }));
      const noneIsMain = live.map((one) => ({ ...one, urls: urls(one)?.map(({ href }) => ({ href, primary: false })) }));
      for (const [list, indent, language] of [[live, 2, ""], [lastIsMain, undefined, "ja_JP.eucJP"], [noneIsMain, 2, "en_GB.UTF-8"]] as const) {
        const { said, calls, files } = run(["--apply"], "Old Work", script, list, indent, language);
        expect(said).toContain(`Worked: ${addresses.length}. Failed: 0. Left alone: 0.`);
        expect(changes(calls)).toHaveLength(addresses.length);
        expect(files).not.toContain("pwned");
      }
    });

    test("ordinary logins still match, whatever is in their names", async () => {
      const names = [
        "It's \"quoted\"", "back\\slash \\n \\", "$(touch pwned) `touch pwned`", "Tom & <Jerry>", "Caffè 😀 日本語", "* ? [a-z]", " spaces  either side ",
        "tab\tand\nline", "\u202E'; touch pwned; echo '", "\u202E\\'; touch pwned; echo \\'", "\u202E' $(touch pwned) `touch pwned`", "\u202Eflipped\u200F", "odd\u2028line\u2029", "a\u007F\u0085\u0001", "{\"id\":\"a\"}", "ends with \\",
      ];
      const held = names.map((name, i) => login(`id${i}`, name, i ? name : ""));
      const all = (await load("a.1pux", onePassword(held))).items;
      expect(all).toHaveLength(names.length);
      const { script } = exportOnePasswordCliScript(all, Object.fromEntries(all.map((i) => [i.id, { action: "move" as const, targetVault: "Old Work" }])));
      const live = names.map((name, i): Live => ({ id: `id${i}`, title: name, additional_information: i ? name : "\u2014", ...at(`https://${`id${i}`.length}.example`) }));
      for (const [indent, language] of [[undefined, ""], [2, "en_GB.UTF-8"], [2, "ja_JP.eucJP"], [2, "zh_CN.GB18030"]] as const) {
        const { said, calls, files } = run(["--apply"], "Old Work", script, live, indent, language);
        expect(said).toContain(`Worked: ${names.length}. Failed: 0. Left alone: 0.`);
        expect(changes(calls)).toHaveLength(names.length);
        expect(files).not.toContain("pwned");
      }
    });

    // Some older ways of writing Japanese, Korean and Chinese can read the end of a letter and a quote mark as one letter
    test.each(["en_GB.UTF-8", "ja_JP.eucJP", "ja_JP.SJIS", "ko_KR.eucKR", "ko_KR.CP949", "zh_CN.eucCN", "zh_CN.GB18030", "zh_TW.Big5"])(
      "a name can't run anything on a computer set to %s",
      async (language) => {
        const trap = "\u65E5";
        const held = [login("bank", `Bank ${trap}`, `$(touch pwned)${trap}`), login("two", `Shop ${trap}`, "$(touch pwned)")];
        const all = (await load("a.1pux", onePassword(held, `Mine ${trap}`))).items;
        const { script } = exportOnePasswordCliScript(all, {
          [all[0]!.id]: { action: "bin" },
          [all[1]!.id]: { action: "move", targetVault: `$(touch pwned)${trap}` },
        });
        for (const args of [[], ["--apply"]]) {
          const { calls, files } = run(args, "x", script, [{ id: "bank", title: "Something else" }], 2, language);
          expect(changes(calls)).toEqual([]);
          expect(files).not.toContain("pwned");
        }
        const star = await planFor([login("bank", "Bank", "sam\u00FF*")], "bin");
        const other: Live = { ...bank, additional_information: "sam\u00FFsomebody else" };
        expect(changes(run(["--apply"], "", star.script, [other], 2, language).calls)).toEqual([]);
      },
    );

    test("an empty 1Password, or a list it can't read, changes nothing", async () => {
      const { script } = await planFor([login("bank", "Bank")], "bin");
      expect(changes(run(["--apply"], "", script, []).calls)).toEqual([]);
      const broken = script.replace("op item list --categories=Login", "echo '[{\"id\":\"bank\",\"title\":\"Ba' #");
      expect(broken).not.toBe(script);
      expect(changes(run(["--apply"], "", broken, [bank]).calls)).toEqual([]);
    });
  });

  test("the sample's script can't change a real 1Password", () => {
    const demo = createSampleDemoVault();
    const { script } = exportOnePasswordCliScript(demo, { [demo[0]!.id]: { action: "bin" } });
    const { code, calls } = run(["--apply"], "", script);
    expect(code).toBe(1);
    expect(calls).toBe("");
  });

  test("previews without changing anything", () => {
    const { code, said, calls } = run([], "Old Work");
    expect(code).toBe(0);
    expect(changes(calls)).toEqual([]);
    expect(said).toContain("This is a preview");
    expect(said).toContain("Left out 1 marked Move with no vault name.");
    expect(said).not.toContain("secret-pw");
  });

  test("carries on past one that fails, then names it", () => {
    const { code, said, calls, files } = run(["--apply"], "Old Work");
    expect(code).toBe(1);
    expect(changes(calls)).toHaveLength(3);
    expect(said).toContain("Worked: 2. Failed: 1. Left alone: 0.");
    expect(said).toContain("FAILED  It's $(touch pwned) bad (sam, bad.example)");
    expect(files).not.toContain("pwned");
  });

  test("changes nothing if a vault is missing or 1Password is locked", () => {
    for (const [vaults, message] of [["Something Else", 'no vault called "Old Work"'], ["locked", "Could not open 1Password"], ["cut off", "Could not open 1Password"]] as const) {
      const { code, said, calls } = run(["--apply"], vaults);
      expect(code).toBe(1);
      expect(said).toContain(message);
      expect(changes(calls)).toEqual([]);
    }
  });
});

describe("a password never turns up where it shouldn't", () => {
  const SECRET = "Hunter-22-hush";
  /** Everything that says it has no passwords in it, or that's shown on the page. */
  const seen = async (items: VaultItem[]) => {
    const all = (action: "close_first" | "move") => Object.fromEntries(items.map((i) => [i.id, { action, targetVault: "Old" }]));
    const { items: sorted } = await classifyVaultItems(items);
    const spare = items.map((i) => ({ ...i, id: `${i.id}-2`, url: "https://shop.example" }));
    return [
      exportCloseFirstChecklistHtml(sorted, all("close_first")).html,
      exportOnePasswordCliScript(items, all("move")).script,
      ...sorted.map(({ item }) => JSON.stringify([item.title, item.username, item.canonicalDomain, shownAddress(item.url)])),
      ...differentEndings([...items, ...spare]).values(),
    ].join("\n");
  };
  const holding = async (loginFields: object[], overview: object = { title: "Forum", url: "https://forum.example" }) =>
    (await load("a.1pux", onePassword([{ uuid: "u1", categoryUuid: "001", updatedAt: 1_700_000_000, overview, details: { loginFields } }]))).items;

  test("a password box with user or email in its name isn't the username", async () => {
    for (const name of ["user[password]", "user_password", "email_password", "userpass", "username_password", "user_pwd", "userPin", "user_pin", "user[otp]", "Email passcode", "userpw", "userpin", "emailpw", "usermdp", "user_kennwort", "user_psw", "user_key", "user_confirm", "user[confirm]", "userAnswer", "user_hint", "user[clave]", "user_memorable_word", "user_verify", "userVerification", "userNewPin", "userPinCode",
      "user_pincode", "userPincode", "user[totp]", "user[security_code]", "user_access_code", "user[mfa_code]", "user_recovery_code", "emailCode", "user[maiden_name]", "user[cvv]", "UserCode", "user_2fa", "user_3ds",
      "user_sifre", "user_losenord", "user_jelszo", "user_\u5bc6\u7801", "user_\u{1F511}", "user_pasword", "user_old_password", "sifre_username", "user"]) {
      const box = { name, designation: "password", fieldType: "P", value: SECRET };
      const marked = name === "user";
      for (const boxes of [[box], [{ designation: "username", name: "user", value: "" }, box], ...(marked ? [] : [[{ name, value: SECRET }]])]) {
        const items = await holding(boxes);
        expect([name, items[0]!.username]).toEqual([name, ""]);
        expect(await seen(items)).not.toContain("hush");
      }
    }
  });

  test("the password isn't taken for the username, whatever its box is called", async () => {
    const password = { name: "pw", designation: "password", fieldType: "P", value: SECRET };
    for (const name of ["user_confirm", "user_code", "username", "email", "user_x", "confirm_email"]) {
      for (const value of [SECRET, ` ${SECRET} `]) {
        const items = await holding([password, { name, fieldType: "T", value }]);
        expect([name, items[0]!.username]).toEqual([name, ""]);
        expect(await seen(items)).not.toContain("hush");
      }
    }
    // It could be a username that's the same as the password, so somebody has to be told
    expect((await holding([password, { name: "username", fieldType: "T", value: SECRET }]))[0]!._extras).toEqual(["extra fields"]);
    const spare = await holding([password, { name: "new", fieldType: "P", value: "Another-hush" }, { name: "user_new", fieldType: "T", value: "Another-hush" }]);
    expect(spare[0]!.username).toBe("");
  });

  test("the username is still found when nothing says which box it is", async () => {
    const twice = await holding([{ name: "email", value: "sam@x.example" }, { name: "verify_email", value: "sam@x.example" }, { name: "pw", designation: "password", fieldType: "P", value: SECRET }]);
    expect(twice[0]).toMatchObject({ username: "sam@x.example" });
    expect(twice[0]!._extras).toBeUndefined();
    for (const name of ["passenger_email", "secretary_email", "passport_user", "confirm_email", "user_confirm", "verify_email", "emailVerification", "user_email_verify"]) {
      const items = await holding([{ name, fieldType: "E", value: "sam@x.example" }, { name: "pw", designation: "password", fieldType: "P", value: SECRET }]);
      expect([name, items[0]!.username]).toEqual([name, "sam@x.example"]);
      expect((await holding([{ name, fieldType: "E", value: "sam@x.example" }]))[0]).toMatchObject({ username: "sam@x.example", _secretPassword: undefined });
    }
    const password = { name: "user[password]", fieldType: "P", value: SECRET };
    for (const name of ["user_session[email]", "username", "Email address", "user_login", "user[id]", "user1", "txtUserName", "ctl00$MainContent$UserNameTextBox", "j_username", "os_username", "session[username_or_email]", "loginForm:userId", "USER"]) {
      const items = await holding([{ name: "email", value: "" }, password, { name, fieldType: "T", value: "sam" }]);
      expect([name, items[0]!.username, items[0]!._secretPassword]).toEqual([name, "sam", SECRET]);
    }
  });

  test("a box with an odd name is only the username if it has an email address in it, and it's never dropped without a word", async () => {
    const password = { name: "pw", designation: "password", fieldType: "P", value: SECRET };
    for (const name of ["shipping_email", "UserCode", "user_spinner"]) {
      expect((await holding([password, { name, fieldType: "T", value: "sam@x.example" }]))[0]).toMatchObject({ username: "sam@x.example" });
      for (const value of ["sam", "rex and sam@x.example"]) expect((await holding([password, { name, fieldType: "T", value }]))[0]).toMatchObject({ username: "", _extras: ["extra fields"] });
    }
    for (const name of ["user_password", "user_old_password", "user_pin", "user_token"]) {
      expect((await holding([password, { name, fieldType: "T", value: "P@ss.example" }]))[0]).toMatchObject({ username: "", _extras: ["extra fields"] });
    }
    // A password box is never the username, whatever it's called and whether or not 1Password has marked it
    expect((await holding([{ name: "user", fieldType: "P", value: SECRET }, { name: "email", fieldType: "E", value: "sam@x.example" }]))[0]).toMatchObject({ username: "sam@x.example" });
    // Buttons and hidden boxes only count when there's nothing else
    const button = { name: "user_login", fieldType: "B", value: "Sign in" };
    expect((await holding([password, button, { name: "email", fieldType: "E", value: "sam@x.example" }]))[0]).toMatchObject({ username: "sam@x.example" });
    expect((await holding([password, { ...button, value: "sam" }]))[0]).toMatchObject({ username: "sam" });
    // With no other password, and no sign it's an email box, this could be a password with an @ in it
    expect((await holding([{ name: "user_sifre", fieldType: "T", value: "P@ss.hush" }]))[0]).toMatchObject({ username: "" });
  });

  test.each([
    `https://sam:${SECRET}@shop.example/`, `https://sam:${SECRET}#22@shop.example/`, `https://sam:x#${SECRET}@shop.example/a?b=c`, `https://sam:x/${SECRET}@shop.example/`,
    `https://sam:x?${SECRET}@shop.example/`, `sam:${SECRET}@nas:99999`, `https://sam:${SECRET}@my nas/`, `ftp://sam:${SECRET}@files.example/a`, `https://sam:x\\${SECRET}@shop.example/`,
    `https://${SECRET}@shop.example/`, `https://sam:${SECRET}@/`, `https://sam:5000/${SECRET}@shop.example/`, `https://sam:12345#${SECRET}@shop.example/`,
    `https://CORP\\sam:${SECRET}@shop.example/`, `https://CORP/sam:${SECRET}@shop.example/`, `CORP\\sam:${SECRET}@shop.example`, `ftp://CORP\\sam:${SECRET}@files.example/`, `smb://CORP;sam:${SECRET}@files.example/a`,
    `https://CORP\\sam:x?${SECRET}@shop.example/`, `https://sam@home.example/x:${SECRET}@shop.example/`, `https://sam:${SECRET}%40shop.example/`, `sam:${SECRET}%40shop.example`, `https://sam%3A${SECRET}%40shop.example/`,
    `rdp://sam%3A${SECRET}@y%40shop.example/`, `rdp://%3A${SECRET}?@shop.example`, `https://sam%3Ax@${SECRET}%40shop.example`, `https://sam:x@${SECRET}\\%%40shop.example/`, `https://sam:@|${SECRET}\\%40nas.example/`, `rdp://sam:@://${SECRET}\uFF20nas.example/`, `https://shop.example/a#sam:${SECRET}=1@nas.example`,
    `https://sam\uFF1A${SECRET}\uFF20shop.example/`, `https://sam:${SECRET}`, `sam:${SECRET}`, `sam:x@${SECRET}`, `sam:${SECRET}@shop.example`, `https://sam@nas:${SECRET}`, `https://shop.example/sam%3A${SECRET}%40nas.example`,
    `https://shop.example/a?loginuse=admin&loginpas=${SECRET}`, `https://shop.example/a?pw=${SECRET}`, `https://shop.example/a?p=${SECRET}`, `https://shop.example/a?${SECRET}`, `https://shop.example/a#${SECRET}`, `https://shop.example/a#sam:${SECRET}`,
    `https://shop.example/a;user=sam;password=${SECRET}`, `https://shop.example/a;${SECRET}`, `https://shop.example/a/password=${SECRET}/b`, `https://shop.example/#/a/password=${SECRET}`, `https://sam?1:${SECRET}@shop.example/`,
    `https://nas.example:P@${SECRET}`, `https://nas.example:P@${SECRET}:80/a`, `https://nas.example:P@${SECRET}./`, `ssh://nas.example:%3Bx@${SECRET}%/`, `ssh://${SECRET}%40nas.example`, `https://nas.example/login!${SECRET}`, `https://nas.example$${SECRET}`,
    `https://nas.example\t${SECRET}`, `https://nas.example\n${SECRET}/a`, `ssh://nas.example\t${SECRET}`, `nas.example\r\n${SECRET}`, `https://nas.example\u00ad${SECRET}`, `https://nas.example\u200b${SECRET}`, `https://nas.example\u2060${SECRET}/`, `androidapp://com.shop.app\t${SECRET}`,
    `https://sam:x@${SECRET}\ufe6bnas.example`, `ssh://sam:@${SECRET}\ufe6bnas.example`, `https://sam\ufe55${SECRET}\ufe6bnas.example`, `iosapp://[::1]?p=${SECRET}]`, `https://nas.example;password=P@${SECRET}.x`, `android://key==@${SECRET}@com.shop.app`, `android://${SECRET}:x@com.shop.app`, `android://sam:/${SECRET}@com.shop.app`,
    `android://sam:${SECRET}@com.shop.app`, `iosapp://sam:\\${SECRET}@com.shop.app/a`, `androidapp://sam@corp.example:${SECRET}@com.shop.app`, `androidapp://sam:x%40${SECRET}`,
    `sqlserver://db.example;user=sa;password=${SECRET}`, `sqlserver://db.example:1433;user=sa;password=${SECRET}`, `sqlserver://db.example\\SQLEXPRESS;user=sa;password=${SECRET}`, `sqlserver://db.example;user=sa;password=P@${SECRET}`, `sqlserver://db.example:1433;user=sa;password=P@${SECRET}`,
    `https://nas.example;password=${SECRET}`, `https://nas.example&user=sam&pass=${SECRET}`, `https://nas.example,pw=${SECRET}`, `https://nas.example=${SECRET}`, `https://nas.example|${SECRET}`, `https://nas.example;${SECRET}`, `https://nas.example\uff1bpw=${SECRET}`, `https://nas.example pw=${SECRET}`,
    `https://nas.example%3Fpw%3D${SECRET}`, `ssh://nas.example%3Bpw%3D${SECRET}`, `ssh://nas.example%3Bpw%3DP@${SECRET}`, `rtsp://192.168.1.10;user=admin;password=${SECRET}`, `ldap://dir.example;bindpw=${SECRET}`, `ldap://[::1];bindpw=${SECRET}`, `https://nas.example:bad/x;password=P@${SECRET}`,
    `https://nas.example/login%3Fpassword%3D${SECRET}`, `https://nas.example/login&user=sam&pass=${SECRET}`, `https://nas.example/login pw=${SECRET}`, `https://nas.example/login|${SECRET}`, `https://nas.example/a/x%26${SECRET}/b`,
    `Server=db.example;User Id=sa;Password=${SECRET}`, `nas.example;password=${SECRET}`, `nas.example&user=sam&pass=${SECRET}`, `nas.example, password=${SECRET}`, `nas.example;password=P@${SECRET}`, `user=sa password=${SECRET}`, `nas.example,${SECRET}`, `//nas.example&${SECRET}`, `https://nas.example;pw=${SECRET}:1/@sam`,
    `androidapp://com.shop.app?pw=${SECRET}`, `androidapp://com.shop.app;pw=${SECRET}`, `android://key==@com.shop.app/x;pw=${SECRET}`,
    `https:/sam:${SECRET}@shop.example/`, `ssh://sam:x\\${SECRET}@box.example`, `ssh://sam:${SECRET}\\x@box.example`, `https://sam:x@y/${SECRET}@shop.example/`, `https://sam:P@${SECRET}#1@shop.example/`, `https://sam:/${SECRET}/@shop.example/`, `//sam:${SECRET}@shop.example/`, `https:///sam:${SECRET}@shop.example`, `https://sam:x@y${SECRET}@shop.example/`,
  ])("one in a web address stays off the page, the checklist and the script: %s", async (url) => {
    for (const title of ["Shop", ""]) {
      const items = await holding([{ designation: "username", value: "sam" }, { designation: "password", value: "pw" }], { title, url });
      expect(await seen(items)).not.toMatch(/hush|hunter/i);
      expect(items[0]!.url).toBe(url); // the clean file still gets all of it
    }
  });

  test("two logins with only the sign in part different are pointed out, without showing it", () => {
    const pair = (...urls: string[]) => [...differentEndings(urls.map((url, i) => ({ id: `${i}`, url, username: "sam" }))).values()];
    expect(pair("https://sam:one@nas.example/", "https://sam:two@nas.example/")).toEqual([HIDDEN_SIGN_IN, HIDDEN_SIGN_IN]);
    expect(pair("https://sam:one@nas.example/?a=1", "https://nas.example/?a=1")).toEqual([HIDDEN_SIGN_IN, "?a=(hidden)"]);
    expect(pair("https://sam:one@nas.example/", "http://sam:one@www.nas.example")).toEqual([]);
  });

  test("the website is still shown when there's a sign in part before it", () => {
    for (const [url, shown] of [
      ["https://sam:pw@www.nas.example/admin", "nas.example/admin"],
      ["https://sam:p%23w!@nas.example/", "nas.example"],
      ["https://sam%40shop.example:pw@nas.example/", "nas.example"],
      ["https://sam:p#w@nas.example/", "Website hidden, as there might be a password in it"],
      ["https://social.example/@sam", "social.example/@sam"],
      ["http://nas.example:5000/@sam", "nas.example"],
      ["http://nas.example:5000/inbox/sam@shop.example", "nas.example"],
      ["https://[::1]:8080/inbox/sam@shop.example", "[::1]"],
      ["https://sam:pw@nas.example/inbox/sam@shop.example", "Website hidden, as there might be a password in it"],
      ["android://key==@com.shop.app/", "key==@com.shop.app"],
      ["https://CORP\\sam:pw@intranet.example/", "CORP"],
      ["https://sam@shop.example/a", "shop.example/a"],
      ["sam@shop.example/a", "shop.example/a"],
      ["https://shop.example/a:b/c", "shop.example"],
      ["https://wiki.example/w/Special:Login", "wiki.example/w"],
      ["android://key==@com.shop.app/a:b", "key==@com.shop.app"],
      ["https://shop.example/a?next=b:c@d", "shop.example/a"],
      ["https://shop.example/login;id=1", "shop.example/login"],
      ["https://shop.example/a/id=1/b", "shop.example/a"],
      ["My Shop", "My Shop"],
      ["Marks & Spencer", "Marks & Spencer"],
      ["https://sam:pw@localhost:8080/a", "localhost:8080/a"],
      ["https://sam:pw@nas/", "Website hidden, as there might be a password in it"],
      ["ssh://sam%3Apw%40nas.example", "Website hidden, as there might be a password in it"],
      ["https://sam:pw@192.168.1.10:5000/a", "192.168.1.10:5000/a"],
      ["Tesco (Groceries), home", "Tesco (Groceries), home"],
      ["https://nas.example;password=x", "nas.example"],
      ["sqlserver://db.example\\SQLEXPRESS;user=sa;password=x", "db.example\\SQLEXPRESS"],
      ["https://nas.example&user=sam&pass=x", "nas.example"],
      ["nas.example user=sam pass=x", "nas.example"],
      ["Server=db.example;Password=x", "Website hidden, as there might be a password in it"],
      ["https://caf\u00e9.example/men\u00fc/start", "caf\u00e9.example/men\u00fc/start"],
      ["https://\u{1F4A9}.example/", "\u{1F4A9}.example"],
      ["https://*.shop.example/", "*.shop.example"],
      ["https://my_nas-2.example:5000/a_b/~sam/c-d.html", "my_nas-2.example:5000/a_b/~sam/c-d.html"],
      ["https://shop.example/start/Hush%2322/12.ts", "shop.example/start"],
      ["https://[fe80::1]:8080/a", "[fe80::1]:8080/a"],
      ["ssh://box.example/home/sam", "box.example/home/sam"],
      ["https://sam:49210387", "Website hidden, as there might be a password in it"],
      ["https://nas.example:49210", "nas.example:49210"],
    ] as const) expect(shownAddress(url)).toBe(shown);
  });

  test("a login's own password isn't shown as a port or a page", async () => {
    const [login] = await holding([{ designation: "username", value: "sam" }, { designation: "password", value: "49210" }], { title: "NAS", url: "sam:49210" });
    expect(shownAddress(login!.url, login!._secretPassword)).toBe("sam");
    expect(await seen([login!])).not.toContain("'sam:49210'");
    expect(exportOnePasswordCliScript([login!], { [login!.id]: { action: "bin" } }).script).not.toContain("49210");
    expect(shownAddress("https://nas.example:5000/a/hush/b", "hush")).toBe("nas.example:5000/a");
    expect(shownAddress("https://nas.example:5000/a/hush/b", "nas.example")).toBe("nas.example:5000/a/hush/b");
    for (const [password, url] of [["Hush/22", "http://tv.example:8080/live/sam/Hush/22/12.ts"], ["Hush:22", "http://tv.example:8080/live/sam/Hush:22/12.ts"], ["Hush-22", "http://tv.example:8080/live/sam/x_Hush-22.ts"], ["Hush#22", "http://tv.example:8080/live/sam/Hush%2322/12.ts"]] as const) {
      expect(shownAddress(url, password)).toBe("tv.example:8080/live/sam");
    }
    // Two that only look the same because a part of each was left off are still pointed out
    const portals = ["north", "south"].map((team, i) => ({ id: `${i}`, url: `https://portal.example/acme-${team}`, username: "sam", _secretPassword: "acme" }));
    expect(portals.map((one) => shownAddress(one.url, "acme"))).toEqual(["portal.example", "portal.example"]);
    expect([...differentEndings(portals).values()]).toEqual(["(hidden)", "(hidden)"]);
    const live = ["Hush-22", "Hush-23"].map((password, i) => ({ id: `${i}`, url: `https://tv.example/#/live/sam/${password}`, username: "sam", _secretPassword: password }));
    expect([...differentEndings(live).values()]).toEqual(["(hidden)", "(hidden)"]);
    expect([...differentEndings([{ ...live[0]!, url: "https://tv.example/#/live/x%2322" }, live[1]!]).values()]).toEqual(["#(hidden)", "(hidden)"]);
  });

  test("logins with only something odd after the website different are never put together", async () => {
    const urls = ["https://nas.example", "https://nas.example;tenant=a", "https://nas.example;tenant=b", "ssh://nas.example%3Ba", "ssh://nas.example%3Bb", "androidapp://com.shop.app?a=1", "androidapp://com.shop.app?a=2"];
    const items = parseBitwardenJson(bitwarden(urls.map((uri) => ({ uri }))), "a.json").items;
    expect(items.map((i) => i.canonicalDomain)).toEqual([...urls.slice(0, 5).map(() => "nas.example"), "shop.com", "shop.com"]);
    expect((await binCopies(items)).bins).toEqual([]);
    expect(parseBitwardenJson(bitwarden([{ uri: "ssh://caf%C3%A9.example" }]), "a.json").items[0]!.canonicalDomain).toBe("caf\u00e9.example");
  });

  test("a name can't add anything to the checklist", async () => {
    const [login] = await holding([{ designation: "username", value: "<i>sam</i>" }], { title: "<img src=x onerror=alert(1)>", url: "https://<b>.example" });
    const { items } = await classifyVaultItems([login!]);
    const { html } = exportCloseFirstChecklistHtml(items, { [login!.id]: { action: "close_first" } });
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/<img|<i>|<b>/);
  });
});

describe("one tap never bins an address that holds something else", () => {
  test.each([
    ["a password", "https://bob:other-secret@shop.example/", "https://shop.example/"],
    ["another password", "https://bob:one@shop.example/", "https://bob:two@shop.example/"],
    ["a username", "https://bob@shop.example/", "https://shop.example/"],
    ["another folder on a file server", "ftp://files.example/company-b", "ftp://files.example/company-a"],
    ["another kind of address", "ftp://files.example/", "https://files.example/"],
    ["another user on a computer", "ssh://root@box.example", "ssh://admin@box.example"],
  ])("%s", async (_, copy, kept) => {
    const items = parseBitwardenJson(bitwarden([{ uri: kept, notes: "Kept" }, { uri: copy }]), "a.json").items;
    expect((await binCopies(items)).bins).toEqual([]);
    const same = parseBitwardenJson(bitwarden([{ uri: copy, notes: "Kept" }, { uri: copy }]), "a.json").items;
    expect((await binCopies(same)).bins).toHaveLength(1);
  });

  test("two copies of a phone app still match, whatever its key is", async () => {
    const items = parseBitwardenJson(bitwarden([{ uri: "android://one@com.shop.app/" }, { uri: "android://two@com.shop.app/" }]), "a.json").items;
    expect((await binCopies(items)).bins).toHaveLength(1);
  });
});

test("a Bitwarden file with something in it that isn't text is left out, because it would be read as blank", async () => {
  const [login] = JSON.parse(bitwarden([{}])).items;
  const file = (item: object) => load("a.json", JSON.stringify({ encrypted: false, folders: [], items: [item] }));
  for (const odd of [
    { ...login, notes: 1234 }, { ...login, notes: { pin: 1234 } }, { ...login, name: 5 }, { ...login, login: { ...login.login, uris: [{ uri: 5 }] } },
    { ...login, login: { ...login.login, uris: ["https://shop.example"] } }, { ...login, login: { ...login.login, uris: { uri: "https://shop.example" } } },
    { ...login, login: { ...login.login, uris: [["https://shop.example"]] } },
  ]) {
    const { items, warnings } = await file(odd);
    expect(items).toEqual([]);
    expect(warnings.join()).toContain("was left out");
  }
  for (const fine of [{ ...login, notes: null }, { ...login, login: { ...login.login, uris: null } }, { ...login, login: { username: "sam" } }, { ...login, login: { ...login.login, uris: [{ match: null, uri: null }, null] } }]) {
    expect((await file(fine)).items).toHaveLength(1);
  }
});
