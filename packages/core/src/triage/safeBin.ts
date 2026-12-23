import type { ClassificationResult, ClassifiedItem, DecisionRecord, DuplicateGroup, VaultItem } from "../types";
import { getCanonicalDomain, isAppAddress, LONGEST_READ, normalizeUsername, readUrl, sameLoginHost, withoutEnding } from "../utils/domain";
import { keyOf } from "../utils/hash";
import { addTo, contains, Effort, once } from "../utils/limits";

type Decisions = Record<string, DecisionRecord>;

/** The most logins one copy is ever checked against. Past that Keytidy can't be sure, so the copy stays. */
const MOST_COMPARED = 50;
/** Looking something up in a list takes about as long as reading this many letters. */
const ONE_LOOK = 20;

/** Parts of a Bitwarden item that describe the record, and would never be missed. */
const BOOKKEEPING = new Set([
  "id",
  "organizationId",
  "folderId",
  "collectionIds",
  "revisionDate",
  "creationDate",
  "deletedDate",
  "archivedDate",
  "name",
  "notes",
  "type",
  "favorite",
  "reprompt",
  "object",
]);
/** Parts of a Bitwarden login that are compared on their own below. */
const COMPARED = new Set(["uris", "username", "password", "totp", "passwordRevisionDate"]);

/** Details filed under their names, so a very long name isn't written out again for everything in a list. */
class Facts {
  size = 0;
  private readonly filed = new Map<string, Set<string>>();

  add(holder: Record<string, unknown>, skip: Set<string>): void {
    for (const [name, value] of Object.entries(holder)) {
      if (skip.has(name) || value === null || value === undefined || value === "") continue;
      if (Array.isArray(value) && value.length === 0) continue;
      const held = this.filed.get(name) ?? new Set();
      this.size -= held.size;
      // The = keeps one thing apart from a list with only that in it
      if (Array.isArray(value)) for (const one of value) held.add(keyOf(JSON.stringify(one)));
      else held.add(`=${keyOf(JSON.stringify(value))}`);
      this.size += held.size;
      this.filed.set(name, held);
    }
  }

  allIn(other: Facts): boolean {
    return [...this.filed].every(([name, held]) => {
      const theirs = other.filed.get(name);
      return theirs !== undefined && [...held].every((one) => theirs.has(one));
    });
  }
}

/** Everything a login holds beyond its name, address, username, password, notes and 2FA code. */
const factsIn = once((item: VaultItem): Facts => {
  const facts = new Facts();
  const raw = item._rawBitwardenItem;
  if (!raw) return facts;
  const { login, ...rest } = raw;
  facts.add(rest, BOOKKEEPING);
  if (login && typeof login === "object") facts.add(login as Record<string, unknown>, COMPARED);
  return facts;
});

/** Page names that say nothing about whose login it is. Amazon's sign in page is at /ap/signin, for example. */
const PLAIN_PAGE =
  /^(index|default|home|web|app|my|ap|gp|en|gb|uk|en-gb|user|users|account|accounts|auth|identity|session|sessions|(log|sign)-?(in|on|up|out)|register|registration|create-?account|join|(re)?set-?password|password-?reset|forgot(ten)?(-?password)?)(\.(html?|php|aspx?|jsp))?$/i;
/** Parts of an address that only say where to go after signing in. */
const RETURN_KEY = /^(next|continue|return|return_?(to|url)|redirect|redirect_?(to|ur[il])|ref|utm_\w+)$/i;

/**
 * What an address holds besides the website, or nothing when it's only a sign in page. On some websites
 * /company-a and /company-b are two different accounts, so that part has to match before a copy can go. So does a
 * username or password in the address.
 */
function pageOf(rawUrl: string, parsed: URL): string {
  if (parsed.pathname.length + parsed.search.length + parsed.hash.length > LONGEST_READ) return rawUrl.trim();
  if (isAppAddress(rawUrl)) return "";
  const signIn = parsed.username || parsed.password ? `${parsed.username}:${parsed.password}@` : "";
  const page = `${withoutEnding(parsed.pathname, /\//)}${parsed.search}${parsed.hash}`;
  if (!/^https?:$/.test(parsed.protocol)) return `${parsed.protocol}${signIn}${page}`;
  const hash = parsed.hash.replace(/^#!?/, "");
  const plain =
    [...parsed.pathname.split("/"), ...hash.split("/")].every((part) => part === "" || PLAIN_PAGE.test(part)) &&
    parsed.search.slice(1).split("&").every((part) => part === "" || RETURN_KEY.test(part.split("=", 1)[0]!));
  return signIn + (plain ? "" : page);
}

/** The addresses a clean file would hold for this login. */
function addressesIn(item: VaultItem): string[] {
  const uris = (item._rawBitwardenItem?.login as { uris?: unknown } | null | undefined)?.uris;
  const all = Array.isArray(uris) ? uris.map((u) => (u as { uri?: unknown } | null)?.uri) : [];
  return [item.url, ...all].filter((u): u is string => typeof u === "string" && u.trim() !== "");
}

/** Everywhere a login is used. An address that can't be read only counts as the same place when it's written the same. */
const placesIn = once((item: VaultItem) =>
  addressesIn(item).map((url) => {
    const parsed = readUrl(url);
    if (parsed) return { host: keyOf(sameLoginHost(url, parsed)), page: keyOf(pageOf(url, parsed)) };
    const asWritten = keyOf(url.trim());
    return { host: asWritten, page: asWritten };
  }),
);

const hostsIn = once((item: VaultItem) => new Set(placesIn(item).map((p) => p.host)));

/** The same places as labels, with one for the whole website as well as one for the page. */
const placeLabel = (host: string, page: string) => JSON.stringify([host, page]);
const placeLabels = once((item: VaultItem) => new Set(placesIn(item).flatMap((p) => [placeLabel(p.host, ""), placeLabel(p.host, p.page)])));
const pageLabels = once((item: VaultItem) => [...new Set(placesIn(item).map((p) => placeLabel(p.host, p.page)))]);

const userOf = once((item: VaultItem) => normalizeUsername(item.username));
const userKey = once((item: VaultItem) => keyOf(userOf(item)));
const passwordKey = once((item: VaultItem) => keyOf(item._secretPassword ?? ""));
const notesIn = once((item: VaultItem) => (item._fullNotes ?? item.notesPreview).trim());

/** Whole lines only, because "PIN 1234" isn't in a note that says "PIN 123456". */
const wholeLines = once((item: VaultItem) => `\n${notesIn(item).split("\n").map((line) => line.trim()).join("\n")}\n`);
function noteHolds(kept: VaultItem, copy: VaultItem, effort: Effort): boolean {
  if (notesIn(copy) === "") return true;
  const [whole, part] = [wholeLines(kept), wholeLines(copy)];
  if (part.length >= whole.length) return part === whole;
  return effort.spend(whole.length + part.length) && contains(whole, part);
}

/**
 * True only when binning `copy` loses nothing, because `kept` has the same address, username, password,
 * 2FA code and notes, and anything else that's in it. If it can't be sure, it says no.
 */
export function copyAddsNothing(copy: VaultItem, kept: VaultItem, effort = new Effort()): boolean {
  if (!userOf(copy) || userOf(copy) !== userOf(kept)) return false;
  if (!copy._secretPassword || copy._secretPassword !== kept._secretPassword) return false;
  if (copy.hasTotp && (!kept.hasTotp || copy._secretTotp !== kept._secretTotp)) return false;
  if (copy._extras?.length) return false;
  if (!noteHolds(kept, copy, effort)) return false;

  const [pages, facts] = [pageLabels(copy), factsIn(copy)];
  if (pages.length === 0 || !effort.spend((pages.length + facts.size) * ONE_LOOK)) return false;
  return pages.every((page) => placeLabels(kept).has(page)) && facts.allIn(factsIn(kept));
}

/** Logins being kept, filed by username, password and place, so a copy is only compared with ones that could match it. */
class Keepers {
  private readonly filed = new Map<string, VaultItem[]>();

  constructor(
    private readonly effort: Effort,
    items: VaultItem[] = [],
  ) {
    items.forEach((item) => this.add(item));
  }

  /** Where logins like this one are filed, for each of these places. */
  private at(item: VaultItem, hosts: Iterable<string>): string[] {
    const who = JSON.stringify([userKey(item), passwordKey(item)]);
    return Array.from(hosts, (host) => `${who} ${host}`);
  }

  add(item: VaultItem): void {
    for (const label of this.at(item, hostsIn(item))) addTo(this.filed, label, item);
  }

  /** The ones that have everything this copy has. */
  covering(copy: VaultItem): VaultItem[] {
    const [label = ""] = this.at(copy, [...hostsIn(copy)].slice(0, 1));
    return (this.filed.get(label) ?? []).slice(0, MOST_COMPARED).filter((kept) => copyAddsNothing(copy, kept, this.effort));
  }

  /** The ones with the same username and password, in at least one of the same places. */
  signingInAs(item: VaultItem): VaultItem[] {
    if (!item._secretPassword) return [];
    const labels = this.at(item, [...hostsIn(item)].slice(0, MOST_COMPARED));
    const found = labels.flatMap((label) => (this.filed.get(label) ?? []).slice(0, MOST_COMPARED));
    return [...new Set(found)].slice(0, MOST_COMPARED);
  }
}

const noteLines = once((item: VaultItem) => new Set(notesIn(item).split("\n").map((line) => keyOf(line.trim())).filter(Boolean)));

/** Parts of a 2FA address that are only for show, and what the other parts are when it doesn't say. */
const FOR_SHOW = new Set(["issuer", "image", "icon", "color"]);
const IN_CODE = new Set(["secret", "digits", "period", "algorithm"]);
const USUAL_CODE = { digits: "6", period: "30", algorithm: "SHA1" };

/**
 * The parts of a 2FA code that change the numbers it makes. Some apps save the secret on its own, and others put it in
 * a longer address. If there's anything in it Keytidy doesn't know, it only matches when it's written the same way.
 */
const codeIn = once((item: VaultItem) => {
  const saved = (item._secretTotp ?? "").trim();
  if (saved.length > LONGEST_READ) return saved;
  const parts = /^otpauth:\/\/totp\/[^?#]*\?([^#]*)$/i.exec(saved);
  if (!parts && saved.includes(":")) return saved;
  const told = [...new URLSearchParams(parts ? parts[1] : { secret: saved })].map(([name, value]) => [name.toLowerCase(), value] as const);
  const code: Record<string, string> = { ...USUAL_CODE, ...Object.fromEntries(told) };
  const names = told.map(([name]) => name).filter((name) => !FOR_SHOW.has(name));
  if (!code.secret || new Set(names).size < names.length || names.some((name) => !IN_CODE.has(name))) return saved;
  return JSON.stringify([code.secret, code.digits, code.period, code.algorithm].map((part) => part!.replace(/[\s=-]/g, "").toUpperCase()));
});

/** Whether `other` also has the 2FA code and notes that `binned` and `kept` share, so archiving `binned` loses neither. */
function holdsWhatTheyShare(other: VaultItem, binned: VaultItem, kept: VaultItem, effort: Effort): boolean {
  if (!effort.spend(noteLines(binned).size * ONE_LOOK)) return false;
  // Very long codes aren't read, so they could be the same one written two ways
  const tooLong = [binned, kept].some((item) => (item._secretTotp ?? "").length > LONGEST_READ);
  const sharesCode = binned.hasTotp && kept.hasTotp && (tooLong || codeIn(binned) === codeIn(kept));
  if (sharesCode && (!effort.spend(codeIn(kept).length) || codeIn(other) !== codeIn(kept))) return false;
  if ([...noteLines(binned)].some((line) => noteLines(kept).has(line) && !noteLines(other).has(line))) return false;
  return !(binned._extras?.length && kept._extras?.length); // what's in these isn't read, so there's no telling
}

const sitesIn = once((item: VaultItem) => new Set([...addressesIn(item), ...(item._moreUrls ?? [])].map((url) => keyOf(getCanonicalDomain(url))).filter(Boolean)));

/**
 * Finds logins that could be for the same account. That's the same website, with the same username or password or no
 * username at all. If either has no website, it takes the same username and password.
 */
class Accounts {
  private readonly filed = new Map<string, VaultItem[]>();

  constructor(items: VaultItem[]) {
    for (const item of items) {
      const [user, password] = this.whose(item);
      for (const site of sitesIn(item)) {
        this.file(item, "website", site);
        this.file(item, "username", site, user);
        this.file(item, "password", site, password);
      }
      this.file(item, "any website", user, password);
      if (sitesIn(item).size === 0) this.file(item, "no website", user, password);
    }
  }

  private whose(item: VaultItem): [user: string, password: string] {
    return [userKey(item), passwordKey(item)];
  }

  private file(item: VaultItem, ...label: string[]): void {
    addTo(this.filed, JSON.stringify(label), item);
  }

  /** Gives up when there are too many to check. */
  like(item: VaultItem): VaultItem[] | null {
    const [user, password] = this.whose(item);
    const labels: string[][] = [...sitesIn(item)].flatMap((site) =>
      userOf(item) === ""
        ? [["website", site]]
        : [["username", site, user], ["username", site, ""], ...(item._secretPassword ? [["password", site, password]] : [])],
    );
    if (item._secretPassword) labels.push([labels.length === 0 ? "any website" : "no website", user, password]);
    const found = new Set<VaultItem>();
    for (const label of labels) {
      for (const match of this.filed.get(JSON.stringify(label)) ?? []) if (found.add(match).size > MOST_COMPARED) return null;
    }
    return [...found];
  }
}

/** `needs` is lists of logins, and 1Password has to have at least one from each. The other two are why it can't go. */
export type ArchiveAnswer = { needs: VaultItem[][] } | "kept elsewhere" | "too many to check";

/**
 * Decides whether a binned login can be archived inside 1Password, where the clean files don't reach. It says no when
 * that would leave the person's only good copy somewhere else, which means another app or an older export.
 */
export function archiveChecker(keptIn1Password: VaultItem[], keptElsewhere: VaultItem[]): (binned: VaultItem) => ArchiveAnswer {
  const effort = new Effort();
  const inside = new Keepers(effort, keptIn1Password);
  const alsoInside = once((kept: VaultItem) => inside.signingInAs(kept));
  const [accountsInside, accountsElsewhere] = [new Accounts(keptIn1Password), new Accounts(keptElsewhere)];

  return (binned) => {
    const covering = inside.covering(binned);
    if (covering.length > 0) return { needs: [covering] };

    const [here, elsewhere] = [accountsInside.like(binned), accountsElsewhere.like(binned)];
    if (!here || !elsewhere) return "too many to check";
    if (elsewhere.some((kept) => kept._secretPassword === binned._secretPassword)) return "kept elsewhere";
    const needs = here.map((kept) => [kept]);
    for (const kept of elsewhere) {
      // Fine if this one has a newer password, say, and 1Password has that too
      const alsoIn1Password = alsoInside(kept).filter((other) => holdsWhatTheyShare(other, binned, kept, effort));
      if (alsoIn1Password.length === 0) return "kept elsewhere";
      needs.push(alsoIn1Password);
    }
    return { needs };
  };
}

/** What a login holds that people would want to know about before binning it. */
export const describeExtras = once((item: VaultItem): string[] => {
  const found = new Set<string>(item._extras ?? []);
  const login = item._rawBitwardenItem?.login as Record<string, unknown> | null | undefined;
  const has = (v: unknown) => Array.isArray(v) && v.length > 0;
  if (has(login?.fido2Credentials)) found.add("passkey");
  if (has(item._rawBitwardenItem?.fields)) found.add("extra fields");
  if (has(item._rawBitwardenItem?.passwordHistory)) found.add("old passwords");
  if (new Set(placesIn(item).map((p) => `${p.host} ${p.page}`)).size > 1) found.add("more addresses");
  return [...found];
});

export interface BinPlan {
  /** Ids that can go without losing anything. */
  bins: string[];
  /** Entries that stay, because they hold something the others don't. */
  heldBack: number;
}

/**
 * People often bin a login because there's a copy in another file. So a saved bin only counts while every file that was
 * open when it was made is open again. Until then the login is on Keep. Nothing is forgotten, so opening the other files
 * brings the choice back.
 */
export function choicesThatStand(decisions: Decisions, openFiles: ReadonlySet<string>): { standing: Decisions; onHold: Set<string> } {
  const standing: Decisions = {};
  const onHold = new Set<string>();
  for (const [id, choice] of Object.entries(decisions)) {
    if (choice.action !== "bin" || choice.withFiles?.every((file) => openFiles.has(file))) standing[id] = choice;
    else onHold.add(id);
  }
  return { standing, onHold };
}

/** Every login's id starts with the key of the file it came from. */
const fileOf = (id: string) => id.slice(0, id.lastIndexOf("_"));

/**
 * Adds new choices to the saved ones. A login whose bin is on hold shows as Keep, so a new bin may be relying on it. If
 * its own bin came back later, both copies would go. So making a bin forgets the ones on hold in the open files.
 */
export function recordChoices(saved: Decisions, choices: Decisions, openFiles: ReadonlySet<string>): Decisions {
  const next = { ...saved };
  if (Object.values(choices).some((choice) => choice.action === "bin")) {
    for (const id of choicesThatStand(saved, openFiles).onHold) if (openFiles.has(fileOf(id))) delete next[id];
  }
  for (const [id, choice] of Object.entries(choices)) {
    if (choice.action === "keep") delete next[id];
    else next[id] = choice.action === "bin" ? { ...choice, withFiles: [...openFiles] } : choice;
  }
  return next;
}

const actionOf = (ci: ClassifiedItem, decisions: Decisions) => decisions[ci.item.id]?.action ?? "keep";

/** Works out which copies are safe to bin. Never touches a login that already has a choice. */
export function planCopyBins(groups: DuplicateGroup[], decisions: Decisions): BinPlan {
  const plan: BinPlan = { bins: [], heldBack: 0 };
  const effort = new Effort();
  for (const group of groups) {
    const staying = new Keepers(effort);
    const passwords = new Set<string>();
    const stays = (item: VaultItem) => {
      staying.add(item);
      passwords.add(passwordKey(item));
    };
    for (const ci of group.items) if (actionOf(ci, decisions) === "move") stays(ci.item);
    const undecided = group.items
      .filter((ci) => actionOf(ci, decisions) === "keep")
      .map((ci) => ci.item)
      .sort(
        (a, b) =>
          Number(b.hasTotp) - Number(a.hasTotp) ||
          factsIn(b).size + (b._extras?.length ?? 0) - factsIn(a).size - (a._extras?.length ?? 0) ||
          hostsIn(b).size - hostsIn(a).size ||
          notesIn(b).length - notesIn(a).length ||
          Number((b.updatedAt ?? "") > (a.updatedAt ?? "")) - Number((b.updatedAt ?? "") < (a.updatedAt ?? "")),
      );
    for (const item of undecided) {
      if (staying.covering(item).length > 0) {
        plan.bins.push(item.id);
        continue;
      }
      if (item._secretPassword && passwords.has(passwordKey(item))) plan.heldBack++;
      stays(item);
    }
  }
  return plan;
}

/** In the junk pile, only true copies of a login kept elsewhere can go in one tap. */
export function planJunkBins(result: ClassificationResult, decisions: Decisions): BinPlan {
  const plan: BinPlan = { bins: [], heldBack: 0 };
  const keepers = new Keepers(new Effort());
  for (const ci of result.items) {
    if (ci.junkReasons.length > 0 || !["keep", "move"].includes(actionOf(ci, decisions))) continue;
    keepers.add(ci.item);
  }
  for (const ci of result.byTab.junk_urls) {
    if (actionOf(ci, decisions) !== "keep") continue;
    const { item } = ci;
    if (keepers.covering(item).length > 0) plan.bins.push(item.id);
    else plan.heldBack++;
  }
  return plan;
}

const count = (n: number, one: string, many = `${one}s`) => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]);

/** What a clean file has no place for, in words, so people know before they save it. */
export function whatIsLeftOut(
  items: VaultItem[],
  decisions: Decisions,
  otherItems: number,
  format: "apple" | "chrome" | "bitwarden",
): string[] {
  const kept = items.filter((i) => decisions[i.id]?.action !== "bin");
  const detail = (n: number) => count(n, "login with extra details", "logins with extra details");
  if (format === "bitwarden") return detail(kept.filter((i) => i._extras?.length).length);
  const extras = kept.map(describeExtras);
  return [
    ...(format === "chrome" ? count(kept.filter((i) => i.hasTotp).length, "login").map((n) => `the 2FA codes for ${n}`) : []),
    ...count(extras.filter((e) => e.includes("passkey")).length, "passkey"),
    ...detail(extras.filter((e) => e.some((x) => x !== "passkey")).length),
    ...count(kept.filter((i) => i._folder).length, "folder name"),
    ...count(otherItems, "item that isn't a login", "items that aren't logins"),
  ];
}
