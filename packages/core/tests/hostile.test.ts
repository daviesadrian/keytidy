import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { constants, crc32, deflateRawSync } from "node:zlib";
import {
  addToOpen,
  classifyVaultItems,
  clip,
  copyAddsNothing,
  describeExtras,
  differentEndings,
  exportBitwardenJson,
  exportCloseFirstChecklistHtml,
  exportOnePasswordCliScript,
  keyOf,
  parseBrowserFiles,
  parseVaultFile,
  planCopyBins,
  planJunkBins,
  readUrl,
  shownAddress,
  splitAddresses,
  whatIsLeftOut,
  withoutRepeats,
  type OpenFiles,
  type VaultItem,
} from "../src/index";

// Each of these used to freeze the page for seconds or minutes. A step is what the page does in one go, and the slowest
// take about a second on a laptop. GitHub's computers are slower, so there's some room in this.
const LIMIT = 5_000;
setDefaultTimeout(120_000);

const MANY = 20_000;
const LONG = 1 << 20;
const WIDE = 2999; // the most rows a .csv can have under its headings when it has 500 columns
const HEAD = "name,url,username,password,note\n";
const load = (name: string, text: string) => parseVaultFile({ name, bytes: new TextEncoder().encode(text) });
const list = <T,>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));

const bitwarden = (count: number, make: (i: number) => { uri?: string; username?: string; password?: string; notes?: string; fields?: unknown }, more: object = {}) =>
  JSON.stringify({
    encrypted: false,
    folders: [],
    items: list(count, (i) => {
      const { uri = "https://shop.example", username = "sam", password = "pw", ...rest } = make(i);
      return { id: `i${i}`, type: 1, name: "Shop", ...rest, login: { uris: [{ uri }], username, password } };
    }),
    ...more,
  });
const onePassword = (count: number, uuid: (i: number) => string) =>
  JSON.stringify({
    accounts: [{
      vaults: [{
        attrs: { name: "Personal" },
        items: list(count, (i) => ({
          uuid: uuid(i),
          categoryUuid: "001",
          overview: { title: `Shop ${i}`, url: "https://shop.example" },
          details: { loginFields: [{ designation: "username", value: "sam" }, { designation: "password", value: `pw${i}` }] },
        })),
      }],
    }],
  });

/** A .1pux with this packed inside it. `size` is how big it says it is once it's unpacked, and `checksum` is what that should add up to. */
function onePux(packed: Buffer, size: number, checksum: number, method = 8): Uint8Array {
  const name = Buffer.from("export.data");
  const [local, entry, end] = [Buffer.alloc(30), Buffer.alloc(46), Buffer.alloc(22)];
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(name.length, 26);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(method, 10);
  entry.writeUInt32LE(checksum, 16);
  entry.writeUInt32LE(packed.length, 20);
  entry.writeUInt32LE(size, 24);
  entry.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  return new Uint8Array(Buffer.concat([local, name, packed, entry, name, end]));
}

test("a .1pux with a letter in it that can't be read is left out, because it could be part of a password", async () => {
  const good = Buffer.from(onePassword(1, () => "u1"));
  const at = good.indexOf("pw0");
  const bad = Buffer.from(good);
  bad[at] = 0xff;
  for (const [inside, logins] of [[good, 1], [bad, 0]] as const) {
    for (const bytes of [new Uint8Array(inside), onePux(inside, inside.length, crc32(inside), 0), onePux(deflateRawSync(inside), inside.length, crc32(inside))]) {
      expect((await parseVaultFile({ name: "a.1pux", bytes })).items).toHaveLength(logins);
    }
  }
});

test("a damaged .1pux is left out, even when it still reads as a list of logins", async () => {
  const good = Buffer.from(onePassword(1, () => "u1"));
  const changed = Buffer.from(good.toString().replace("pw0", "pw1"));
  for (const bytes of [onePux(changed, good.length, crc32(good), 0), onePux(deflateRawSync(changed), good.length, crc32(good))]) {
    const { items, warnings } = await parseVaultFile({ name: "a.1pux", bytes });
    expect(items).toEqual([]);
    expect(warnings.join()).toContain("damaged");
  }
});

/**
 * Runs this somewhere else, and says what it printed and the most memory it used in MB. Linux starts a program's
 * maxRSS at the size of whatever launched it, which is all these tests here, so there it looks up its own.
 */
function inItsOwnProcess(code: string): { said: string; memory: number } {
  const run = Bun.spawnSync(["bun", "-e", `
    const { classifyVaultItems, parseVaultFile, planCopyBins } = await import("${import.meta.dir}/../src/index.ts");
    const load = (name, text) => parseVaultFile({ name, bytes: typeof text === "string" ? new TextEncoder().encode(text) : text });
    ${code}
    if (process.platform === "linux") console.error(require("node:fs").readFileSync("/proc/self/status", "utf8"));
  `]);
  const own = /VmHWM:\s*(\d+) kB/.exec(run.stderr.toString())?.[1];
  return { said: run.stdout.toString().trim(), memory: own ? (Number(own) * 1024) / 1e6 : run.resourceUsage.maxRSS / 1e6 };
}

/** Does one step, and complains if the page would have been stuck for too long. */
async function step<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const answer = await work();
  expect([name, performance.now() - start < LIMIT]).toEqual([name, true]);
  return answer;
}

/** Everything the page works out once a file is open, and when everything is saved. */
async function useAll(items: VaultItem[]) {
  const sorted = await step("sort", () => classifyVaultItems(items));
  const { bins } = await step("copies", () => planCopyBins(sorted.duplicateGroups, {}));
  await step("copies in every pile on screen", () => sorted.duplicateGroups.slice(0, 30).map((group) => planCopyBins([group], {})));
  await step("junk", () => planJunkBins(sorted, {}));
  await step("endings", () => differentEndings(items));
  const binned = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { action: "bin" as const }]));
  await step("script for the copies", () => exportOnePasswordCliScript(items, binned(bins)));
  const others = items.filter((_, i) => i % 2).map((i) => i.id);
  const { script } = await step("script for half of them", () => exportOnePasswordCliScript(items, binned(others)));
  expect(script.length).toBeLessThan(100_000_000);
  await step("clean file", () =>
    exportBitwardenJson(items, Object.fromEntries(items.map((i) => [i.id, { action: "move" as const, targetVault: "Old" }]))),
  );
  return bins;
}

/** A name in Chinese letters, different for each number. */
const chinese = (length: number, i: number) => list(length, (j) => String.fromCharCode(0x4e00 + ((j * 7 + i) % 20_000))).join("");

describe("a nasty file can't freeze the page", () => {
  test.each<[string, string, () => string, number]>([
    ["a very long gap in an address", "a.csv", () => `${HEAD}a,x${" ".repeat(LONG)}x,sam,pw,`, 1],
    ["a very long gap in a username", "a.csv", () => `${HEAD}a,shop.example,sam@old${" ".repeat(LONG)}x,pw,`, 1],
    ["thousands of slashes", "a.json", () => bitwarden(2, () => ({ uri: `https://shop.example/${"/".repeat(LONG)}x` })), 2],
    ["thousands of slashes, then a new line", "a.json", () => bitwarden(2, () => ({ uri: `a b${"/".repeat(LONG)}\nx` })), 2],
    ["www over and over", "a.json", () => bitwarden(2, () => ({ uri: `https://${"www.".repeat(LONG / 8)}shop.example` })), 2],
    ["thousands of the same login with different notes", "a.json", () => bitwarden(MANY, (i) => ({ notes: `n${i}` })), MANY],
    ["thousands of passwords for one website", "a.json", () => bitwarden(MANY, (i) => ({ password: `pw${i}` })), MANY],
    ["huge notes beside thousands of short ones", "a.json", () => bitwarden(MANY, (i) => ({ notes: i < 22 ? "z".repeat(LONG) + i : `n${i}` })), MANY],
    ["thousands of 1Password logins for one website", "a.1pux", () => onePassword(MANY, (i) => `u${i}`), MANY],
    ["thousands of 1Password logins with one ID", "a.1pux", () => onePassword(MANY, () => "u"), MANY],
    ["www over and over in an address that doesn't work", "a.csv", () => `${HEAD}a,https://${"www.".repeat(LONG / 4)}@shop.example:99999,sam,pw,`, 1],
    ["notes made to be slow to search", "a.json", () => bitwarden(6800, (i) => ({ notes: i < 50 ? `k${i}\n${"b\n".repeat(4950)}` : `n${i}\nc\n${"b\n".repeat(1100)}` })), 6800],
    ["the same notes, in lots of piles", "a.json", () => bitwarden(2600, (i) => ({ username: `sam${i % 30}`, notes: i < 1300 ? `k${i}\n${"b\n".repeat(4950)}` : `n${i}\nc\n${"b\n".repeat(1100)}` })), 2600],
    ["very long names in Chinese", "a.json", () => bitwarden(2000, (i) => ({ uri: `https://${chinese(800, i)}.example` })), 2000],
    ["very long names in Chinese, after extra slashes", "a.json", () => bitwarden(2000, (i) => ({ uri: `https:///\\\t/x@${chinese(800, i)}.example` })), 2000],
    ["the longest names there can be in Chinese", "a.json", () => bitwarden(MANY, (i) => ({ uri: `https://${list(4, (k) => chinese(62, i + k * 99)).join(".")}` })), MANY],
    ["as many extra details as it takes", "a.json", () => bitwarden(MANY, (i) => ({ fields: [...list(55, (n) => n), `u${i}`] })), MANY],
    ["hundreds of extra details in lots of logins", "a.json", () => bitwarden(4500, (i) => ({ fields: [...list(300, (n) => n), `u${i}`] })), 4500],
    ["as many columns as it takes", "a.csv", () => `password,${list(499, (i) => `x${i}`).join(",")}\n${`pw${",y".repeat(499)}\n`.repeat(WIDE)}`, WIDE],
    ["as many note columns as it takes", "a.csv", () => `password${",note".repeat(499)}\n${`pw${",y".repeat(499)}\n`.repeat(WIDE)}`, WIDE],
    ["millions of gaps in an address", "a.csv", () => `${HEAD}a,${"a ".repeat(12 * LONG)},sam,pw,`, 1],
    ["a very long password on a login with thousands of addresses", "a.json", () => bitwarden(2, () => ({ password: "p".repeat(LONG) })).replaceAll('"uris":[', `"uris":[${list(15_000, (i) => `{"uri":"https://s${i}.example"},`).join("")}`), 2],
  ])("%s", async (_, name, make, count) => {
    const text = make();
    const { items } = await step("open", () => load(name, text));
    expect(items).toHaveLength(count);
    await useAll(items);
  });

  // Some are only slow when 1Password is open beside another app's file
  test.each<[string, (i: number) => object, (i: number) => object]>([
    ["very long passwords", () => ({}), (i) => ({ password: i < 40 ? "q".repeat(LONG / 2) + i : `pw${i}` })],
    ["thousands of short lines in the notes", (i) => ({ notesPlain: list(400, (n) => `${i} ${n}`).join("\n") }), (i) => ({ password: `pw${i}`, notes: "x" })],
  ])("%s, with two files open", async (_, mine, theirs) => {
    const logins = JSON.parse(onePassword(8000, (i) => `u${i}`));
    logins.accounts[0].vaults[0].items.forEach((item: { details: object }, i: number) => Object.assign(item.details, mine(i)));
    const one = await step("open", () => load("a.1pux", JSON.stringify(logins)));
    const two = await step("open", () => load("b.json", bitwarden(45, theirs)));
    await useAll([...one.items, ...two.items]);
  });

  test("a huge note on a 1Password login with thousands of versions", async () => {
    const logins = JSON.parse(onePassword(5000, () => "u"));
    logins.accounts[0].vaults[0].items.forEach((item: object, i: number) => Object.assign(item, { updatedAt: i ? 1_600_000_000 : 1_700_000_000 }));
    logins.accounts[0].vaults[0].items[0].details.notesPlain = "n".repeat(20 * LONG);
    const { items } = await step("open", () => load("a.1pux", JSON.stringify(logins)));
    const { leftOut } = await step("script", () => exportOnePasswordCliScript(items, { [items[5]!.id]: { action: "bin" } }));
    expect(leftOut.join()).toContain("keeping the same 1Password item");
  });

  // Chrome and Safari are slow at different things, and these tests only run in Safari's engine. So this checks that
  // the parts Chrome is slow at are never tried.
  test("the longest addresses and codes are only compared as they're written", async () => {
    const next = "next=/&".repeat(1000);
    const { items } = await load("a.json", bitwarden(3, (i) => ({ uri: `https://shop.example/login?${i < 2 ? next : ""}` })));
    const covers = (copy: number, kept: number) => copyAddsNothing(items[copy]!, items[kept]!);
    expect([covers(0, 1), covers(0, 2)]).toEqual([true, false]);

    const grows = `https://${"\u3316".repeat(60)}.example/`; // each of these letters turns into six
    expect(readUrl(grows)).toBeNull();
    expect(readUrl("https://\u3316.example/")?.hostname).toStartWith("xn--");
  });

  test("very long text is never used to look anything up", async () => {
    // Chrome looks up anything over 16,383 letters by its length alone, so it has to go through everything that's as long
    const long = (what: string, i: number) => `${what}${"\u0001\\".repeat(8200)}${i}`;
    const others = list(3, (i) => ({ id: `c${i}`, type: 3, name: long("card", i) }));
    const files: [string, string][] = [
      ["a.csv", `${["name", "url", "website", "username", "login", "password", "note", "extra", long("x", 1), long("x", 2)].join(",")}\n${list(4, (i) => ["name", "shop.example/", "shop.example/w", "sam", "jo", "pw", "note", "more", "lost", "lost"].map((what) => long(what, i % 3)).join(",")).join("\n")}`],
      ["b.csv", `${HEAD}${list(4, (i) => `a,https://${long("", i % 3)},${long("sam@", i % 3)}.example,pw,`).join("\n")}`],
      ["c.json", bitwarden(4, (i) => ({ uri: `https://shop.example/${long("", i % 3)}`, username: long("sam", i % 3), password: long("pw", i % 3), notes: `${long("a", i % 3)}\n${long("b", i % 3)}`, fields: [Array(8000).fill(1e20), i % 3, long("f", i % 3)], folderId: long("f", i % 3), more: long("m", i % 3) }), { folders: list(3, (i) => ({ id: long("f", i), name: `Folder ${i}` })) }).replace(/\]\}$/, "]}")],
      ["d.1pux", onePassword(4, (i) => `u${"u".repeat(20_000)}${i % 3}`).replaceAll('"url":"https://shop.example"', `"url":"https://shop.example/${"a".repeat(20_000)}","urls":[{"url":"https://shop.example/${"b".repeat(20_000)}"},{"url":"${"c".repeat(20_000)}"}]`)],
    ];
    const [put, include] = [Map.prototype.set, Set.prototype.add];
    let longest = 0;
    const note = (key: unknown) => void (typeof key === "string" && (longest = Math.max(longest, key.length)));
    const items: VaultItem[] = [];
    try {
      Map.prototype.set = function (key, value) { note(key); return put.call(this, key, value); };
      Set.prototype.add = function (value) { note(value); return include.call(this, value); };
      for (const [name, text] of files) items.push(...(await load(name, text)).items);
      await useAll(items);
      items.forEach(describeExtras);
      whatIsLeftOut(items, {}, 0, "chrome");
      exportBitwardenJson(items, {}, list(3, (i) => ({ id: long("f", i), name: `Folder ${i}` })), others);
      expect(withoutRepeats([...others, ...others], (one) => JSON.stringify(one))).toEqual(others);
    } finally {
      Map.prototype.set = put;
      Set.prototype.add = include;
    }
    expect(items).toHaveLength(16);
    expect(longest).toBeGreaterThan(500);
    expect(longest).toBeLessThan(16_383);
  });

  test("very long text is only the same as itself", () => {
    const base = "a".repeat(20_000);
    const texts = ["", "a", "a".repeat(500), "a".repeat(501), base, `${base}b`, `b${base}`, `${base}\u0100`, `${base}\u0000`, `${base}\u0001`, `${base}\uD83D`, `${base}\uDE00`, "\u6161".repeat(10_000)];
    expect(new Set(texts.map(keyOf)).size).toBe(texts.length);
    for (const text of texts) {
      expect(keyOf(`${text} `.slice(0, -1))).toBe(keyOf(text));
      expect(keyOf(keyOf(text)) === keyOf(text)).toBe(text.length <= 500);
    }
  });

  test("a file with a name in it that's too long to be real is turned away", async () => {
    const named = (letters: number) => bitwarden(2, () => ({ ["k".repeat(letters)]: ":" }));
    expect((await load("a.json", named(1000))).items).toHaveLength(2);
    const { items, warnings } = await load("a.json", named(1001));
    expect(items).toEqual([]);
    expect(warnings.join()).toContain("more in it than Keytidy can sort");
    const full = (much: number) => bitwarden(1, () => ({ fields: Array(much).fill(1) }));
    expect((await load("a.json", full(1_499_900))).items).toHaveLength(1);
    const names = Object.fromEntries(list(375_100, (i) => [i.toString(36), 1]));
    for (const text of [full(1_500_000), bitwarden(4, () => names), bitwarden(1, () => ({ fields: Array(750_000).fill([]) })), bitwarden(1, () => ({ fields: Array(750_000).fill({}) }))]) {
      const { items, warnings } = await load("a.json", text);
      expect(items).toEqual([]);
      expect(warnings.join()).toContain("without freezing");
    }
    const other = await load("a.1pux", onePassword(1, () => "u").replace("{", `{"more":[${"1,".repeat(1_500_000)}1],`));
    expect(other.items).toEqual([]);
    expect(other.warnings.join()).toContain("without freezing");
    const nested = await load("a.json", bitwarden(1, () => ({ fields: "deep" })).replace('"deep"', `${"[".repeat(101)}${"]".repeat(101)}`));
    expect(nested.warnings).toEqual(warnings);
  });

  const longName = (letters: number) => "w ".repeat(letters / 2 - 1) + "ww";
  test.each([
    ["folder", "a.json", (letters: number) => bitwarden(MANY, () => ({}), { folders: [{ id: "f", name: longName(letters) }] }).replaceAll('"type":1', '"type":1,"folderId":"f"')],
    ["vault", "a.1pux", (letters: number) => onePassword(MANY, (i) => `u${i}`).replace("Personal", longName(letters))],
  ])("a %s name that's too long to be real is turned away", async (_, name, make) => {
    const long = await step("open", () => load(name, make(LONG)));
    expect(long.items).toEqual([]);
    expect(long.warnings[0]).toContain("over 2,000 letters long");
    const { items } = await step("open", () => load(name, make(2000)));
    expect(items).toHaveLength(MANY);
    await useAll(items);
  });

  test("a very long name on a list isn't written out for everything in it", async () => {
    // It was quick here and only froze Chrome, but it took 290 MB. So this looks at how much memory it needs.
    const { said, memory } = inItsOwnProcess(`
      const more = { ["k".repeat(1000)]: Array.from({ length: 90_000 }, (_, i) => i) };
      const login = { uris: [{ uri: "https://shop.example" }], username: "sam", password: "pw" };
      const items = [more, more].map((m, i) => ({ id: "i" + i, type: 1, name: "Shop", ...m, login }));
      const { duplicateGroups } = await classifyVaultItems((await load("a.json", JSON.stringify({ encrypted: false, folders: [], items }))).items);
      console.log(planCopyBins(duplicateGroups, {}).bins.length);
    `);
    expect(said).toBe("1");
    expect(memory).toBeLessThan(180);
  });

  test("a tiny .1pux that unpacks into something huge is stopped early", async () => {
    // Browsers unpack everything they're handed before anybody can say stop, so this counts what they're handed
    const packedSpaces = deflateRawSync(Buffer.alloc(10_000_000, " "), { finishFlush: constants.Z_SYNC_FLUSH });
    const packed = Buffer.concat([...list(80, () => packedSpaces), Buffer.from([3, 0])]);

    const Unpacker = globalThis.DecompressionStream;
    const handedOver: number[] = [];
    globalThis.DecompressionStream = class {
      constructor(format: CompressionFormat) {
        const count = new TransformStream<BufferSource, BufferSource>({
          transform(chunk, next) {
            handedOver.push(chunk.byteLength);
            next.enqueue(chunk);
          },
        });
        return { writable: count.writable, readable: count.readable.pipeThrough(new Unpacker(format)) };
      }
    } as unknown as typeof DecompressionStream;
    try {
      const bytes = onePux(packed, 1000, 0);
      const { items, warnings } = await step("open", () => parseVaultFile({ name: "a.1pux", bytes }));
      expect(items).toEqual([]);
      expect(warnings.join()).toContain("more than 25 MB");
    } finally {
      globalThis.DecompressionStream = Unpacker;
    }
    expect(Math.max(...handedOver)).toBeLessThan(50_000);
    expect(handedOver.reduce((sum, size) => sum + size, 0)).toBeLessThan(packed.length / 4);
  });

  test.each([
    ["commas", `"password" + ",".repeat(12_000_000)`],
    ["one address full of slashes", `"url,username,password\\nhttps://shop.example" + "/".repeat(12_000_000) + ",sam,pw\\n"`],
    ["an app's name full of dots", `"url,username,password\\nandroid://x@" + "a.".repeat(6_000_000) + ",sam,pw\\n"`],
  ])("a file of %s doesn't need far more memory than its size", (_, text) => {
    const { said, memory } = inItsOwnProcess(`
      const { duplicateGroups } = await classifyVaultItems((await load("a.csv", ${text})).items);
      console.log(planCopyBins(duplicateGroups, {}).bins.length);
    `);
    expect(said).toBe("0");
    expect(memory).toBeLessThan(300);
  });

  test("a very long folder id isn't written into every login that moves there", async () => {
    const folder = { id: "f".repeat(5000), name: "Old job" };
    const { items, bitwardenFolders } = await step("open", () => load("a.json", bitwarden(MANY, () => ({}), { folders: [folder] })));
    const moved = Object.fromEntries(items.map((i) => [i.id, { action: "move" as const, targetVault: "Old job" }]));
    const { json } = await step("clean file", () => exportBitwardenJson(items, moved, bitwardenFolders));
    expect(json.length).toBeLessThan(10_000_000);
    const clean = JSON.parse(json);
    expect(clean.folders).toContainEqual(folder);
    expect(clean.folders.find((f: { id: string }) => f.id === clean.items[0].folderId).name).toBe("Old job");
  });

  test("a very long 2FA code shared by lots of logins", async () => {
    const code = "A".repeat(100_000);
    const vault = JSON.parse(onePassword(1049, (i) => `u${i}`));
    vault.accounts[0].vaults[0].items.forEach((item: { details: Record<string, unknown> }, i: number) => {
      item.details.sections = [{ fields: [{ value: { totp: i < 49 ? code : "BBBB" } }] }];
      if (i < 49) (item.details.loginFields as { value: string }[])[1]!.value = "same";
    });
    const other = JSON.parse(bitwarden(50, (i) => ({ password: i < 49 ? "same" : "only here" })));
    for (const item of other.items) item.login.totp = code;
    const inside = await step("open", () => load("a.1pux", JSON.stringify(vault)));
    const outside = await step("open the other", () => load("b.json", JSON.stringify(other)));
    expect([inside.items[0]!.hasTotp, inside.items[49]!.hasTotp]).toEqual([true, true]);
    const binned = Object.fromEntries(inside.items.slice(49).map((i) => [i.id, { action: "bin" as const }]));
    const { archiveCount } = await step("script", () => exportOnePasswordCliScript([...inside.items, ...outside.items], binned));
    expect(archiveCount).toBe(0);
  });

  test("boxes inside boxes don't make the clean file huge", async () => {
    const deep = `${"[".repeat(95)}${"1,".repeat(LONG)}1${"]".repeat(95)}`;
    const text = bitwarden(1, () => ({ fields: "deep" })).replace('"deep"', deep);
    const { items } = await step("open", () => load("a.json", text));
    const { json } = await step("clean file", () => exportBitwardenJson(items, {}));
    expect(json.length).toBeLessThan(2 * text.length);
    expect(JSON.parse(json).items[0].fields).toEqual(JSON.parse(deep));
  });

  test("far more text than an export should have is turned away", async () => {
    const big = "x".repeat(25 * LONG);
    for (const [name, text] of [["a.csv", `${HEAD}a,a.example,sam,pw,${big}`], ["a.1pux", onePassword(1, () => big)]] as const) {
      const { items, warnings } = await step("open", () => load(name, text));
      expect([items, warnings[0]]).toEqual([[], expect.stringContaining("The most Keytidy takes is 25 MB")]);
    }
  });

  test("usernames that are slow to put in order", async () => {
    const accents = "\u0315\u0300\u05ae".repeat(LONG / 4);
    const { items } = await step("open", () => load("a.csv", `${HEAD}a,https://shop.example,a${accents},pw,\nb,https://shop.example,A${accents},pw,`));
    expect((await step("sort", () => classifyVaultItems(items))).duplicateGroups).toHaveLength(1);
    await useAll(items);
  });

  test("millions of hidden characters in a name", async () => {
    const hidden = "\u202e".repeat(7 * LONG);
    for (const longOne of [0, 1]) {
      const { items } = await step("open", () => load("a.json", bitwarden(2, () => ({}))));
      const logins = items.map((item, i) => ({ ...item, source: "1password_1pux" as const, title: i === longOne ? `Shop${hidden}` : "Shop" }));
      const { script, leftOut } = await step("script", () => exportOnePasswordCliScript(logins, { [logins[0]!.id]: { action: "bin" } }));
      expect(leftOut).toHaveLength(1);
      expect(script.length).toBeLessThan(20_000);
    }
  });

  test("a name too long for a script is left out of it", async () => {
    const logins = JSON.parse(onePassword(3, (i) => `u${i}`));
    logins.accounts[0].vaults[0].items[1].overview.title = "'".repeat(24 * LONG);
    const { items } = await step("open", () => load("a.1pux", JSON.stringify(logins)));
    const { script, archiveCount, leftOut } = await step("script", () =>
      exportOnePasswordCliScript(items, Object.fromEntries(items.map((i) => [i.id, { action: "bin" }]))),
    );
    expect(archiveCount).toBe(1);
    expect(leftOut).toEqual(["Left out 2, because the script would get too big. Do those yourself in 1Password."]);
    expect(script.length).toBeLessThan(20_000);
  });

  test("a vault name that's as long as it can be, on thousands of logins", async () => {
    const text = onePassword(5000, (i) => `u${i}`).replace("Personal", "v".repeat(2000));
    const { items } = await step("open", () => load("a.1pux", text));
    const { script } = await step("script", () => exportOnePasswordCliScript(items, Object.fromEntries(items.map((i) => [i.id, { action: "bin" }]))));
    expect(script.length).toBeLessThan(5_000_000);
  });

  test("very long names on the logins that a lot of others rely on", async () => {
    const logins = JSON.parse(onePassword(4000, (i) => `u${i}`));
    logins.accounts[0].vaults[0].items.forEach((item: { overview: { title: string } }, i: number) => {
      if (i < 40) item.overview.title = "n".repeat(LONG / 2) + i;
    });
    const { items } = await step("open", () => load("a.1pux", JSON.stringify(logins)));
    const { script, leftOut } = await step("script", () =>
      exportOnePasswordCliScript(items, Object.fromEntries(items.slice(40).map((i) => [i.id, { action: "bin" }]))),
    );
    expect(script.length).toBeLessThan(20_000_000);
    expect(leftOut.join()).toContain("the script would get too big");
    expect(leftOut.join()).not.toContain("too many logins");
  });

  test.each<[string, string, () => string]>([
    ["too many rows", "a.csv", () => HEAD + "a,https://shop.example,sam,pw,\n".repeat(MANY + 1)],
    ["too many columns", "a.csv", () => `password${",x".repeat(LONG)}\npw${",".repeat(LONG)}`],
    ["too many boxes altogether", "a.csv", () => `password${",username".repeat(499)}\n${list(WIDE + 1, (i) => `pw,${list(499, (n) => (i * 499 + n).toString(36)).join(",")}\n`).join("")}`],
    ["too many logins", "a.json", () => bitwarden(MANY + 1, () => ({}))],
    ["too many folders", "a.json", () => bitwarden(1, () => ({}), { folders: list(MANY + 1, (i) => ({ id: `f${i}`, name: `F${i}` })) })],
    ["too many 1Password logins", "a.1pux", () => onePassword(MANY + 1, (i) => `u${i}`)],
    ["too many addresses", "a.json", () => bitwarden(1, () => ({})).replace('"uris":[', `"uris":[${'{"uri":"https://shop.example"},'.repeat(40_000)}`)],
    ["boxes inside boxes", "a.json", () => bitwarden(2, () => ({ fields: "HERE" })).replace('"HERE"', "[".repeat(50_000) + "]".repeat(50_000))],
  ])("%s, so the file is left out with a reason", async (_, name, make) => {
    const text = make();
    const { items, warnings } = await step("open", () => load(name, text));
    expect(items).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.length).toBeLessThan(300);
  });

  test("files that are fine on their own are left out once there's too much open", async () => {
    const file = (name: string, text: string) => new File([text], name);
    const csv = (rows: number, letters = 2, from = 0) => `${HEAD}${list(rows, (i) => `a,x,s${from + i},${"p".repeat(letters)},\n`).join("")}`;
    const open: OpenFiles = new Map();
    const twice: OpenFiles = new Map();
    const add = async (...files: File[]) => (await parseBrowserFiles(files, open)).map((r) => [r.items.length, r.warnings.join().includes("the other files you have open")]);
    expect(await add(file("a.csv", csv(12_000)), file("b.csv", csv(12_000, 3)), file("c.csv", csv(8000, 4)))).toEqual([[12_000, false], [0, true], [8000, false]]);
    const [again, more] = await parseBrowserFiles([file("again.csv", csv(12_000)), file("d.csv", csv(1))], open);
    expect(again).toMatchObject({ alreadyOpen: true, items: [], warnings: [] }); // so twenty of the same one don't fill up the memory
    expect(more!.warnings.join()).toContain("the other files you have open");
    // Two drops at once can both get as far as reading the same file
    const single = await parseVaultFile({ name: "a.csv", bytes: new TextEncoder().encode("url,username,password\na,b,c") });
    expect([addToOpen(twice, single), addToOpen(twice, single)].map((r) => [r.items.length, r.alreadyOpen])).toEqual([[1, undefined], [0, true]]);

    open.clear();
    expect(await add(file("a.csv", csv(1, 15 * LONG)), file("b.csv", csv(1, 12 * LONG)), file("c.csv", csv(1, 8 * LONG)))).toEqual([[1, false], [0, true], [1, false]]);
    open.clear();
    const cards = (n: number, name: string) => file(name, JSON.stringify({ encrypted: false, folders: [], items: list(n, (i) => ({ id: `${name}${i}`, type: 3, name: "Card" })) }));
    expect(await add(cards(15_000, "a.json"), cards(15_000, "b.json"), cards(5000, "c.json"))).toEqual([[0, false], [0, true], [0, false]]);
    open.clear();
    // One that was turned away doesn't take up any room, and says why
    const [tooBig, wrong] = await parseBrowserFiles([file("big.csv", csv(1, 30 * LONG)), file("wrong.csv", `a,b\n${"x".repeat(20 * LONG)},y\n`)], open);
    expect([tooBig!.warnings.join(), wrong!.warnings.join()]).toEqual([expect.stringContaining("too big to open"), expect.stringContaining("column headed password")]);
    expect(await add(file("mine.csv", csv(3, 5 * LONG)))).toEqual([[3, false]]);
    open.clear();
    const addresses = (name: string) => file(name, JSON.stringify({ encrypted: false, folders: [], items: [{ id: name, type: 1, name, login: { uris: list(25_000, (i) => ({ uri: `https://s${i}.example` })), username: "sam", password: name } }] }));
    expect(await add(addresses("a.json"), addresses("b.json"))).toEqual([[1, false], [0, true]]);
    open.clear();
    const zipped = JSON.parse(onePassword(1, () => "u"));
    zipped.accounts[0].vaults[0].items[0].details.notesPlain = "n".repeat(20 * LONG);
    const inside = new TextEncoder().encode(JSON.stringify(zipped));
    const small = new File([new Uint8Array(onePux(deflateRawSync(inside), inside.length, crc32(inside)))], "a.1pux");
    expect(small.size).toBeLessThan(LONG);
    expect(await add(small, file("b.csv", csv(1, 6 * LONG)))).toEqual([[1, false], [0, true]]); // it's what's inside that counts
  });

  test("showing a web address only looks at as much of it as there's room for", async () => {
    const url = `https://shop.example/${"\\".repeat(20_000_000)}`; // split all the way along, this took Chrome past 2 GB
    await step("show it twenty times", () => list(20, () => shownAddress(url, "pw")));
    for (const gaps of [0, 150, 298, 299, 1000]) expect(shownAddress(`a${"/".repeat(gaps)}/hush/b`, "hush")).not.toContain("h");
  });

  test("a web address that goes on and on before it says which website it is gets no further", async () => {
    const url = `https://sam:${"a\t".repeat(10_000_000)}@shop.example/`;
    await step("read it a hundred times", () => list(100, () => readUrl(url)));
    expect(readUrl(url)).toBeNull();
    expect(readUrl(`https://shop.example/${"a\t".repeat(10_000)}`)?.hostname).toBe("shop.example");
    for (const gap of ["\t", "/", "\\"]) expect(readUrl(`https://${gap.repeat(10_000)}shop.example/`)).toBeNull();
  });

  test("the checklist cuts long names short, the way the page does", async () => {
    const long = { name: "n".repeat(LONG), username: "u".repeat(LONG), uri: `https://${"w".repeat(LONG)}/` };
    const { items } = await classifyVaultItems((await load("a.json", bitwarden(1, () => long))).items);
    expect(exportCloseFirstChecklistHtml(items, { [items[0]!.item.id]: { action: "close_first" } }).html.length).toBeLessThan(10_000);
  });

  test("a box in 1Password with a huge name is never taken for the username", async () => {
    // Chrome used up to 3 GB going through one of these. These tests only run in Safari's engine, so this checks it never tries.
    const file = JSON.parse(onePassword(1, () => "u"));
    const username = async (name: string) => {
      file.accounts[0].vaults[0].items[0].details = { loginFields: [{ name, fieldType: "T", value: "sam" }] };
      return (await load("a.1pux", JSON.stringify(file))).items[0]!;
    };
    expect(await username("user".repeat(250))).toMatchObject({ username: "sam" });
    const { username: none, _extras } = await username("user".repeat(251));
    expect([none, _extras]).toEqual(["", ["extra fields"]]);
  });

  test("quote marks and brackets in a note aren't counted as boxes", async () => {
    const notes = `"${"[".repeat(500)}\\"${"{".repeat(500)}\\`;
    expect((await load("a.json", bitwarden(1, () => ({ notes })))).items[0]!._fullNotes).toBe(notes);
  });

  test("the most it takes still opens", async () => {
    expect((await load("a.csv", HEAD + "a,https://shop.example,sam,pw,\n".repeat(MANY))).items).toHaveLength(MANY);
  });

  test("a huge list of column names doesn't fill the screen, and an ordinary one is all there", async () => {
    const { items, warnings } = await load("a.csv", `password,${list(400, (i) => `${"x".repeat(5000)}${i}`).join(",")}\npw${",y".repeat(400)}`);
    expect(items).toHaveLength(1);
    expect(Math.max(...warnings.map((w) => w.length))).toBeLessThan(3000);
    expect(warnings.join()).toContain(", and 360 more.");

    const names = list(18, (i) => `an ordinary column name ${i}`);
    const ordinary = await load("a.csv", `password,${names.join(",")}\npw${",y".repeat(18)}`);
    expect(ordinary.warnings.join()).toContain(`won't be carried over: ${names.join(", ")}.`);
  });

  test("two very long addresses that only differ past what's shown are pointed out", async () => {
    const page = "a".repeat(400);
    const { items } = await load("a.csv", `${HEAD}a,https://shop.example/${page}1,sam,pw,\na,https://shop.example/${page}2,sam,pw,\n`);
    expect([...differentEndings(items).values()]).toEqual(["(too long to show)", "(too long to show)"]);
    expect(planCopyBins((await classifyVaultItems(items)).duplicateGroups, {}).bins).toEqual([]);
  });
});

describe("nothing is cut short in a clean file", () => {
  test("long names, usernames, addresses and notes are all there", async () => {
    const long = { uri: `https://shop.example/${"a".repeat(50_000)}`, username: "u".repeat(50_000), password: "p".repeat(50_000), notes: "n".repeat(50_000) };
    const { items } = await load("a.json", bitwarden(1, () => long));
    const saved = JSON.parse(exportBitwardenJson(items, {}).json).items[0];
    expect([saved.login.uris[0].uri, saved.login.username, saved.login.password, saved.notes]).toEqual([long.uri, long.username, long.password, long.notes]);
    expect(clip(items[0]!.username)).toHaveLength(303);
  });
});

describe("several addresses in one box", () => {
  test.each([
    ["https://a.example https://b.example", ["https://a.example", "https://b.example"]],
    ["https://a.example, https://b.example,http://c.example", ["https://a.example", "https://b.example", "http://c.example"]],
    ["https://a.example/x, y", ["https://a.example/x, y"]],
    ["a.example b.example", ["a.example b.example"]],
    ["https://a.example?next=https://b.example", ["https://a.example?next=https://b.example"]],
    [" https://a.example", ["", "https://a.example"]],
    ["", [""]],
  ])("%p", (cell, expected) => {
    expect(splitAddresses(cell)).toEqual(expected);
    expect(cell.split(/[\s,]+(?=[a-z][a-z0-9+.-]*:\/\/)/i)).toEqual(expected);
  });
});
