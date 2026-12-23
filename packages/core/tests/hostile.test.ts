import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  classifyVaultItems,
  clip,
  differentEndings,
  exportBitwardenJson,
  exportOnePasswordCliScript,
  parseVaultFile,
  planCopyBins,
  planJunkBins,
  splitAddresses,
  type VaultItem,
} from "../src/index";

// Each of these used to freeze the page for minutes. They take a second or so now, so the limit has plenty of room in it.
const LIMIT = 20_000;
setDefaultTimeout(120_000);

const MANY = 20_000;
const LONG = 1 << 20;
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

/** Everything the page works out once a file is open, and when everything is saved. */
async function useAll(items: VaultItem[]) {
  const sorted = await classifyVaultItems(items);
  const { bins } = planCopyBins(sorted.duplicateGroups, {});
  planJunkBins(sorted, {});
  differentEndings(items);
  const binned = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { action: "bin" as const }]));
  exportOnePasswordCliScript(items, binned(bins));
  exportOnePasswordCliScript(items, binned(items.filter((_, i) => i % 2).map((i) => i.id)));
  exportBitwardenJson(items, Object.fromEntries(items.map((i) => [i.id, { action: "move" as const, targetVault: "Old" }])));
  return bins;
}

describe("a nasty file can't freeze the page", () => {
  test.each<[string, string, () => string, number]>([
    ["a very long gap in an address", "a.csv", () => `${HEAD}a,x${" ".repeat(LONG)}x,sam,pw,`, 1],
    ["a very long gap in a username", "a.csv", () => `${HEAD}a,shop.example,sam@old${" ".repeat(LONG)}x,pw,`, 1],
    ["thousands of slashes", "a.json", () => bitwarden(2, () => ({ uri: `https://shop.example/${"/".repeat(LONG)}x` })), 2],
    ["thousands of slashes, then a new line", "a.json", () => bitwarden(2, () => ({ uri: `a b${"/".repeat(LONG)}\nx` })), 2],
    ["www over and over", "a.json", () => bitwarden(2, () => ({ uri: `https://${"www.".repeat(LONG / 8)}shop.example` })), 2],
    ["thousands of the same login with different notes", "a.json", () => bitwarden(MANY, (i) => ({ notes: `n${i}` })), MANY],
    ["thousands of passwords for one website", "a.json", () => bitwarden(MANY, (i) => ({ password: `pw${i}` })), MANY],
    ["huge notes beside thousands of short ones", "a.json", () => bitwarden(MANY, (i) => ({ notes: i < 45 ? "z".repeat(LONG) + i : `n${i}` })), MANY],
    ["thousands of 1Password logins for one website", "a.1pux", () => onePassword(MANY, (i) => `u${i}`), MANY],
    ["thousands of 1Password logins with one ID", "a.1pux", () => onePassword(MANY, () => "u"), MANY],
  ])("%s", async (_, name, make, count) => {
    const text = make();
    const start = performance.now();
    const { items } = await load(name, text);
    expect(items).toHaveLength(count);
    await useAll(items);
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  test.each<[string, string, () => string]>([
    ["too many rows", "a.csv", () => HEAD + "a,https://shop.example,sam,pw,\n".repeat(MANY + 1)],
    ["too many columns", "a.csv", () => `password${",x".repeat(LONG)}\npw${",".repeat(LONG)}`],
    ["too many logins", "a.json", () => bitwarden(MANY + 1, () => ({}))],
    ["too many folders", "a.json", () => bitwarden(1, () => ({}), { folders: list(MANY + 1, (i) => ({ id: `f${i}`, name: `F${i}` })) })],
    ["too many 1Password logins", "a.1pux", () => onePassword(MANY + 1, (i) => `u${i}`)],
    ["too many addresses", "a.json", () => bitwarden(1, () => ({})).replace('"uris":[', `"uris":[${'{"uri":"https://shop.example"},'.repeat(100_000)}`)],
    ["boxes inside boxes", "a.json", () => bitwarden(2, () => ({ fields: "HERE" })).replace('"HERE"', "[".repeat(50_000) + "]".repeat(50_000))],
  ])("%s, so the file is left out with a reason", async (_, name, make) => {
    const text = make();
    const start = performance.now();
    const { items, warnings } = await load(name, text);
    expect(items).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.length).toBeLessThan(300);
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  test("the most it takes still opens", async () => {
    expect((await load("a.csv", HEAD + "a,https://shop.example,sam,pw,\n".repeat(MANY))).items).toHaveLength(MANY);
  });

  test("a huge list of column names doesn't fill the screen", async () => {
    const { items, warnings } = await load("a.csv", `password,${list(400, (i) => `${"x".repeat(5000)}${i}`).join(",")}\npw${",y".repeat(400)}`);
    expect(items).toHaveLength(1);
    expect(Math.max(...warnings.map((w) => w.length))).toBeLessThan(600);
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
