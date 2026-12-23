import type { ClassificationResult, ClassifiedItem, DecisionRecord, DuplicateGroup, VaultItem } from "../types";
import { getCanonicalDomain, normalizeUsername, sameLoginHost } from "../utils/domain";

type Decisions = Record<string, DecisionRecord>;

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
function factsIn(item: VaultItem): Set<string> {
  const facts = new Set<string>();
  const raw = item._rawBitwardenItem;
  if (!raw) return facts;
  const { login, ...rest } = raw;
  addFacts(facts, rest, BOOKKEEPING);
  if (login && typeof login === "object") addFacts(facts, login as Record<string, unknown>, COMPARED);
  return facts;
}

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
  return plain ? "" : `${parsed.pathname.replace(/\/+$/, "")}${parsed.search}${parsed.hash}`;
}

/** The addresses a clean file would hold for this login. */
function addressesIn(item: VaultItem): string[] {
  const uris = (item._rawBitwardenItem?.login as { uris?: unknown } | null | undefined)?.uris;
  const all = Array.isArray(uris) ? uris.map((u) => (u as { uri?: unknown } | null)?.uri) : [];
  return [item.url, ...all].filter((u): u is string => typeof u === "string" && u.trim() !== "");
}

/** Everywhere a login is used. */
const placesIn = (item: VaultItem) => addressesIn(item).map((u) => ({ host: sameLoginHost(u), page: pageOf(u) }));

const hostsIn = (item: VaultItem) => new Set(placesIn(item).map((p) => p.host));

const notesIn = (item: VaultItem) => (item._fullNotes ?? item.notesPreview).trim();

/** Whole lines only, because "PIN 1234" isn't in a note that says "PIN 123456". */
function noteHolds(kept: string, copy: string): boolean {
  const lines = (note: string) => `\n${note.split("\n").map((line) => line.trim()).join("\n")}\n`;
  return copy === "" || lines(kept).includes(lines(copy));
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
  if (!noteHolds(notesIn(kept), notesIn(copy))) return false;

  const keptPlaces = placesIn(kept);
  const copyPlaces = placesIn(copy);
  const covered = (p: { host: string; page: string }) =>
    keptPlaces.some((k) => k.host === p.host && (p.page === "" || k.page === p.page));
  if (copyPlaces.length === 0 || !copyPlaces.every(covered)) return false;

  const keptFacts = factsIn(kept);
  return [...factsIn(copy)].every((f) => keptFacts.has(f));
}

const noteLines = (item: VaultItem) => notesIn(item).split("\n").map((line) => line.trim()).filter(Boolean);

/** Whether `other` also has the 2FA code and notes that `binned` and `kept` share, so archiving `binned` loses neither. */
function holdsWhatTheyShare(other: VaultItem, binned: VaultItem, kept: VaultItem): boolean {
  if (binned.hasTotp && binned._secretTotp === kept._secretTotp && other._secretTotp !== kept._secretTotp) return false;
  const [keptLines, otherLines] = [new Set(noteLines(kept)), new Set(noteLines(other))];
  if (noteLines(binned).some((line) => keptLines.has(line) && !otherLines.has(line))) return false;
  return !(binned._extras?.length && kept._extras?.length); // what's in these isn't read, so there's no telling
}

/** Same username and password, in at least one of the same places. */
function sameSignIn(a: VaultItem, b: VaultItem): boolean {
  if (!a._secretPassword || a._secretPassword !== b._secretPassword) return false;
  if (normalizeUsername(a.username) !== normalizeUsername(b.username)) return false;
  const hosts = hostsIn(b);
  return [...hostsIn(a)].some((h) => hosts.has(h));
}

/** Whether two logins could be for the same account. When there isn't enough to go on, it says yes. */
function couldBeSameAccount(a: VaultItem, b: VaultItem): boolean {
  const samePassword = Boolean(a._secretPassword) && a._secretPassword === b._secretPassword;
  const [userA, userB] = [normalizeUsername(a.username), normalizeUsername(b.username)];
  const sitesOf = (item: VaultItem) => new Set([...addressesIn(item), ...(item._moreUrls ?? [])].map(getCanonicalDomain).filter(Boolean));
  const [sitesA, sitesB] = [sitesOf(a), sitesOf(b)];
  if (sitesA.size === 0 || sitesB.size === 0) return samePassword && userA === userB;
  return [...sitesA].some((s) => sitesB.has(s)) && (samePassword || userA === userB || !userA || !userB);
}

/**
 * Decides whether a binned login can be archived inside 1Password, where the clean files don't reach. Each list it gives
 * back is logins that 1Password still needs at least one of when the script runs. It gives back null when archiving
 * would leave the person's only good copy somewhere else, which means another app or an older export.
 */
export function neededToArchive(binned: VaultItem, keptIn1Password: VaultItem[], keptElsewhere: VaultItem[]): VaultItem[][] | null {
  const covering = keptIn1Password.filter((kept) => copyAddsNothing(binned, kept));
  if (covering.length > 0) return [covering];

  const needed = keptIn1Password.filter((kept) => couldBeSameAccount(binned, kept)).map((kept) => [kept]);
  for (const kept of keptElsewhere) {
    if (!couldBeSameAccount(binned, kept)) continue;
    // Fine if this one has a newer password, say, and 1Password has that too
    const alsoIn1Password = keptIn1Password.filter((other) => sameSignIn(other, kept) && holdsWhatTheyShare(other, binned, kept));
    if (binned._secretPassword === kept._secretPassword || alsoIn1Password.length === 0) return null;
    needed.push(alsoIn1Password);
  }
  return needed;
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
    const staying = group.items.filter((ci) => actionOf(ci, decisions) === "move").map((ci) => ci.item);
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
      if (staying.some((kept) => copyAddsNothing(item, kept))) {
        plan.bins.push(item.id);
        continue;
      }
      if (item._secretPassword && staying.some((kept) => kept._secretPassword === item._secretPassword)) plan.heldBack++;
      staying.push(item);
    }
  }
  return plan;
}

/** In the junk pile, only true copies of a login kept elsewhere can go in one tap. */
export function planJunkBins(result: ClassificationResult, decisions: Decisions): BinPlan {
  const plan: BinPlan = { bins: [], heldBack: 0 };
  const signIn = (item: VaultItem) => `${normalizeUsername(item.username)}\u001f${item._secretPassword ?? ""}`;
  const keepers = new Map<string, VaultItem[]>();
  for (const ci of result.items) {
    if (ci.junkReasons.length > 0 || !["keep", "move"].includes(actionOf(ci, decisions))) continue;
    keepers.set(signIn(ci.item), [...(keepers.get(signIn(ci.item)) ?? []), ci.item]);
  }
  for (const ci of result.byTab.junk_urls) {
    if (actionOf(ci, decisions) !== "keep") continue;
    const { item } = ci;
    if (keepers.get(signIn(item))?.some((kept) => copyAddsNothing(item, kept))) plan.bins.push(item.id);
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
