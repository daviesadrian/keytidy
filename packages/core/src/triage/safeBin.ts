import type { ClassificationResult, ClassifiedItem, DecisionRecord, DuplicateGroup, VaultItem } from "../types";
import { getCanonicalDomain, normalizeUsername, sameLoginHost, withoutEnding } from "../utils/domain";
import { addTo } from "../utils/limits";

type Decisions = Record<string, DecisionRecord>;

/** The most logins one copy is ever checked against. Past that Keytidy can't be sure, so the copy stays. */
const MOST_COMPARED = 50;
/** Looking for one note inside another gets slow when they're huge, so past this length they have to be the same. */
const LONG_NOTE = 10_000;

/** Works something out once for each login, because it's needed again every time two are compared. */
function once<T>(work: (item: VaultItem) => T): (item: VaultItem) => T {
  const done = new WeakMap<VaultItem, { answer: T }>();
  return (item) => {
    const known = done.get(item) ?? { answer: work(item) };
    done.set(item, known);
    return known.answer;
  };
}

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

function addFacts(into: Set<string>, holder: Record<string, unknown>, skip: Set<string>) {
  for (const [key, value] of Object.entries(holder)) {
    if (skip.has(key) || value === null || value === undefined || value === "") continue;
    if (Array.isArray(value)) for (const one of value) into.add(`${key}:${JSON.stringify(one)}`);
    else into.add(`${key}:${JSON.stringify(value)}`);
  }
}

/** Everything a login holds beyond its name, address, username, password, notes and 2FA code. */
const factsIn = once((item): Set<string> => {
  const facts = new Set<string>();
  const raw = item._rawBitwardenItem;
  if (!raw) return facts;
  const { login, ...rest } = raw;
  addFacts(facts, rest, BOOKKEEPING);
  if (login && typeof login === "object") addFacts(facts, login as Record<string, unknown>, COMPARED);
  return facts;
});

/** Page names that say nothing about whose login it is. Amazon's sign in page is at /ap/signin, for example. */
const PLAIN_PAGE =
  /^(index|default|home|web|app|my|ap|gp|en|gb|uk|en-gb|user|users|account|accounts|auth|identity|session|sessions|(log|sign)-?(in|on|up|out)|register|registration|create-?account|join|(re)?set-?password|password-?reset|forgot(ten)?(-?password)?)(\.(html?|php|aspx?|jsp))?$/i;
/** Parts of an address that only say where to go after signing in. */
const RETURN_KEY = /^(next|continue|return|return_?(to|url)|redirect|redirect_?(to|ur[il])|ref|utm_\w+)$/i;

/**
 * The part of an address after the website, or nothing when it's only a sign in page. On some websites
 * /company-a and /company-b are two different accounts, so that part has to match before a copy can go.
 */
function pageOf(rawUrl: string): string {
  const url = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
  } catch {
    return url;
  }
  if (!/^https?:$/.test(parsed.protocol)) return "";
  const hash = parsed.hash.replace(/^#!?/, "");
  const plain =
    [...parsed.pathname.split("/"), ...hash.split("/")].every((part) => part === "" || PLAIN_PAGE.test(part)) &&
    [...parsed.searchParams.keys()].every((key) => RETURN_KEY.test(key));
  return plain ? "" : `${withoutEnding(parsed.pathname, /\//)}${parsed.search}${parsed.hash}`;
}

/** The addresses a clean file would hold for this login. */
function addressesIn(item: VaultItem): string[] {
  const uris = (item._rawBitwardenItem?.login as { uris?: unknown } | null | undefined)?.uris;
  const all = Array.isArray(uris) ? uris.map((u) => (u as { uri?: unknown } | null)?.uri) : [];
  return [item.url, ...all].filter((u): u is string => typeof u === "string" && u.trim() !== "");
}

/** Everywhere a login is used. */
const placesIn = once((item) => addressesIn(item).map((u) => ({ host: sameLoginHost(u), page: pageOf(u) })));

const hostsIn = once((item) => new Set(placesIn(item).map((p) => p.host)));

/** The same places as labels, with one for the whole website as well as one for the page. */
const placeLabel = (host: string, page: string) => JSON.stringify([host, page]);
const placeLabels = once((item) => new Set(placesIn(item).flatMap((p) => [placeLabel(p.host, ""), placeLabel(p.host, p.page)])));

const notesIn = (item: VaultItem) => (item._fullNotes ?? item.notesPreview).trim();

/** Whole lines only, because "PIN 1234" isn't in a note that says "PIN 123456". */
const wholeLines = once((item) => `\n${notesIn(item).split("\n").map((line) => line.trim()).join("\n")}\n`);
function noteHolds(kept: VaultItem, copy: VaultItem): boolean {
  if (notesIn(copy) === "" || wholeLines(copy) === wholeLines(kept)) return true;
  return wholeLines(kept).length <= LONG_NOTE && wholeLines(kept).includes(wholeLines(copy));
}

/**
 * True only when binning `copy` loses nothing, because `kept` has the same address, username, password,
 * 2FA code and notes, and anything else that's in it. If it can't be sure, it says no.
 */
export function copyAddsNothing(copy: VaultItem, kept: VaultItem): boolean {
  const user = normalizeUsername(copy.username);
  if (!user || user !== normalizeUsername(kept.username)) return false;
  if (!copy._secretPassword || copy._secretPassword !== kept._secretPassword) return false;
  if (copy.hasTotp && (!kept.hasTotp || copy._secretTotp !== kept._secretTotp)) return false;
  if (copy._extras?.length) return false;
  if (!noteHolds(kept, copy)) return false;

  const keptPlaces = placeLabels(kept);
  const copyPlaces = placesIn(copy);
  if (copyPlaces.length === 0 || !copyPlaces.every((p) => keptPlaces.has(placeLabel(p.host, p.page)))) return false;

  const keptFacts = factsIn(kept);
  return [...factsIn(copy)].every((f) => keptFacts.has(f));
}

/** Logins being kept, filed by username, password and place, so a copy is only compared with ones that could match it. */
class Keepers {
  private readonly filed = new Map<string, VaultItem[]>();

  constructor(items: VaultItem[] = []) {
    items.forEach((item) => this.add(item));
  }

  private at(item: VaultItem, host: string): string {
    return JSON.stringify([normalizeUsername(item.username), item._secretPassword ?? "", host]);
  }

  add(item: VaultItem): void {
    for (const host of hostsIn(item)) addTo(this.filed, this.at(item, host), item);
  }

  /** The ones that have everything this copy has. */
  covering(copy: VaultItem): VaultItem[] {
    const [first] = placesIn(copy);
    const alike = first ? (this.filed.get(this.at(copy, first.host)) ?? []) : [];
    return alike.slice(0, MOST_COMPARED).filter((kept) => copyAddsNothing(copy, kept));
  }

  /** The ones with the same username and password, in at least one of the same places. */
  signingInAs(item: VaultItem): VaultItem[] {
    if (!item._secretPassword) return [];
    const hosts = [...hostsIn(item)].slice(0, MOST_COMPARED);
    const found = hosts.flatMap((host) => (this.filed.get(this.at(item, host)) ?? []).slice(0, MOST_COMPARED));
    return [...new Set(found)].slice(0, MOST_COMPARED);
  }
}

const noteLines = once((item) => new Set(notesIn(item).split("\n").map((line) => line.trim()).filter(Boolean)));

/** The part of a 2FA code that matters. Some apps save it on its own, and others put it in a longer address. */
const codeIn = once((item) => {
  const saved = item._secretTotp ?? "";
  const secret = /[?&]secret=([^&#]*)/i.exec(saved)?.[1] ?? saved;
  return secret.replace(/%3d|%20|[\s=-]/gi, "").toUpperCase();
});

/** Whether `other` also has the 2FA code and notes that `binned` and `kept` share, so archiving `binned` loses neither. */
function holdsWhatTheyShare(other: VaultItem, binned: VaultItem, kept: VaultItem): boolean {
  if (binned.hasTotp && codeIn(binned) === codeIn(kept) && codeIn(other) !== codeIn(kept)) return false;
  if ([...noteLines(binned)].some((line) => noteLines(kept).has(line) && !noteLines(other).has(line))) return false;
  return !(binned._extras?.length && kept._extras?.length); // what's in these isn't read, so there's no telling
}

const sitesIn = once((item) => new Set([...addressesIn(item), ...(item._moreUrls ?? [])].map(getCanonicalDomain).filter(Boolean)));

/**
 * Finds logins that could be for the same account. That's the same website, with the same username or password or no
 * username at all. If either has no website, it takes the same username and password.
 */
class Accounts {
  private readonly filed = new Map<string, VaultItem[]>();

  constructor(items: VaultItem[]) {
    for (const item of items) {
      const [user, password] = [normalizeUsername(item.username), item._secretPassword ?? ""];
      for (const site of sitesIn(item)) {
        this.file(item, "website", site);
        this.file(item, "username", site, user);
        this.file(item, "password", site, password);
      }
      this.file(item, "any website", user, password);
      if (sitesIn(item).size === 0) this.file(item, "no website", user, password);
    }
  }

  private file(item: VaultItem, ...label: string[]): void {
    addTo(this.filed, JSON.stringify(label), item);
  }

  /** Gives up when there are too many to check. */
  like(item: VaultItem): VaultItem[] | null {
    const [user, password] = [normalizeUsername(item.username), item._secretPassword ?? ""];
    const labels = [...sitesIn(item)].flatMap((site) =>
      user === "" ? [["website", site]] : [["username", site, user], ["username", site, ""], ...(password ? [["password", site, password]] : [])],
    );
    if (password) labels.push([labels.length === 0 ? "any website" : "no website", user, password]);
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
  const inside = new Keepers(keptIn1Password);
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
      const alsoIn1Password = inside.signingInAs(kept).filter((other) => holdsWhatTheyShare(other, binned, kept));
      if (alsoIn1Password.length === 0) return "kept elsewhere";
      needs.push(alsoIn1Password);
    }
    return { needs };
  };
}

/** What a login holds that people would want to know about before binning it. */
export function describeExtras(item: VaultItem): string[] {
  const found = new Set<string>(item._extras ?? []);
  const login = item._rawBitwardenItem?.login as Record<string, unknown> | null | undefined;
  const has = (v: unknown) => Array.isArray(v) && v.length > 0;
  if (has(login?.fido2Credentials)) found.add("passkey");
  if (has(item._rawBitwardenItem?.fields)) found.add("extra fields");
  if (has(item._rawBitwardenItem?.passwordHistory)) found.add("old passwords");
  if (new Set(placesIn(item).map((p) => `${p.host} ${p.page}`)).size > 1) found.add("more addresses");
  return [...found];
}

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
  for (const group of groups) {
    const staying = new Keepers();
    const passwords = new Set<string | undefined>();
    const stays = (item: VaultItem) => {
      staying.add(item);
      passwords.add(item._secretPassword);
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
          (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      );
    for (const item of undecided) {
      if (staying.covering(item).length > 0) {
        plan.bins.push(item.id);
        continue;
      }
      if (item._secretPassword && passwords.has(item._secretPassword)) plan.heldBack++;
      stays(item);
    }
  }
  return plan;
}

/** In the junk pile, only true copies of a login kept elsewhere can go in one tap. */
export function planJunkBins(result: ClassificationResult, decisions: Decisions): BinPlan {
  const plan: BinPlan = { bins: [], heldBack: 0 };
  const keepers = new Keepers();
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
