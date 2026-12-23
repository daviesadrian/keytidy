import { getDomain } from "tldts";
import { keyOf } from "./hash";
import { addTo } from "./limits";

export const PERSONAL_EMAIL_DOMAINS = new Set([
  "example.com", // reserved for examples, used by the demo
  "gmail.com",
  "googlemail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "outlook.com",
  "outlook.co.uk",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "live.co.uk",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "fastmail.com",
  "fastmail.co.uk",
  "hey.com",
  "btinternet.com",
  "btopenworld.com",
  "sky.com",
  "virginmedia.com",
  "talktalk.net",
  "tiscali.co.uk",
  "ntlworld.com",
  "blueyonder.co.uk",
  "aol.com",
  "aol.co.uk",
  "gmx.com",
  "gmx.co.uk",
  "zoho.com",
  "tuta.io",
  "tutanota.com",
  "duck.com",
]);

// Each one has to be a whole part of the path, so /join is a sign up page and /joinery-courses isn't.
const JUNK_PATH_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /\/(sign-?up|register|registration|create-?account|join|onboard(ing)?)(?=[/.]|$)/i, reason: "Saved on a sign-up page" },
  {
    re: /\/((password-?)?reset(-?password)?|forgot(ten)?(-?password)?|recover(y|-?password)?|(lost|set|new)-?password)(?=[/.]|$)/i,
    reason: "Saved on a password reset page",
  },
  { re: /\/(verify(-?email)?|confirm-?email|activate|magic-?link|callback)(?=[/.]|$)/i, reason: "A link that only works once" },
  { re: /\/(log-?out|sign-?out|logged-?out|session-?expired)(?=[/.]|$)/i, reason: "Saved on a sign out page" },
];

/** How password managers write down a phone app instead of a website. */
const APP_ADDRESS = /^(android|androidapp|iosapp):\/\//i;
/** An app's own key, as in android://key==@com.shop.app. */
const APP_KEY = /^[\w-]{1,200}={0,2}@/;

export function isIpHost(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return /^\[[\da-f:.]*\]$/i.test(host);
}

/** The longest a website's name can be, and each part of it between the dots. */
const LONGEST_HOST = 253;
const LONGEST_PART = 63;

const tooLongFor = (host: string) => host.length > LONGEST_HOST || host.split(".").some((part) => part.length > LONGEST_PART);

/** Past this, what's after the website in an address isn't taken apart, because Chrome can take minutes over it. */
export const LONGEST_READ = 5000;

/** Whether the website's name is too long to be a real one. A file full of those can keep the browser busy for minutes. */
function isTooLong(url: string): boolean {
  const start = url.slice(0, LONGEST_READ).replace(/[\t\n\r]/g, "").replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[/\\]+/, "");
  const name = /^[^/\\?#]*/.exec(start)![0];
  if (name === start && url.length > LONGEST_READ) return true; // the website hasn't ended yet
  const host = name.slice(name.lastIndexOf("@") + 1).replace(/:\d*$/, "");
  return tooLongFor(host) || tooLongFor(host.normalize("NFKC")); // the browser turns some letters into several
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** The address as a browser reads it, or nothing when it can't be a real one. */
export function readUrl(rawUrl: string): URL | null {
  const url = rawUrl.trim();
  if (isTooLong(url)) return null;
  try {
    return new URL(SCHEME.test(url) ? url : `https://${url}`);
  } catch {
    return null;
  }
}

/** Whether it's a phone app. What's in front of the @ in one of those is the app's own key, and never a password. */
export const isAppAddress = (url: string): boolean => APP_ADDRESS.test(url.trim());

// Browsers count \ as / in the addresses they know about, and only in those
const USES_BACKSLASH = /^((https?|ftp|wss?|file):|$)/i;

// A : and an @, however they're written. Browsers read %3A and the wide and small ones as the same thing
const COLON = /:|%3a|[\uff1a\ufe55\ufe13]/i;
export const AT = /@|%40|[\uff20\ufe6b]/i;
const ANOTHER_WAY = /%3a|%40|[\uff1a\ufe55\ufe13\uff20\ufe6b]/i;
/** A website, with a port or without. */
const PLAIN_WEBSITE = /^([^:]*|\[[\da-f:.%]*\])(:\d*)?$/i;
/** What has to come after an @. Without a dot in it, it could be the rest of a password, as in https://nas.example:P@ssword. */
const AFTER_SIGN_IN = /^(\[|localhost(?![^:/\\?#])|[^/\\?#]*[^./\\?#]\.[^./\\?#])/i;
/** The letters a website's name is made of. The first one that isn't is where the name ends, as in nas.example;password=x. */
const NAME_ENDS = /[^\p{L}\p{M}\p{N}\p{So}\u200d._*-]/u;
/** The same for something typed in without https://, which could be the name of a shop. */
const WORDS_END = /[^\p{L}\p{M}\p{N}\p{So}\u200d._*'()!+&, -]/u;
/** And for the page, as in /login/start. */
const PAGE_ENDS = /[^\p{L}\p{M}\p{N}._~@/\\-]/u;
/** What a username and a password in front of an @ can have in them, once a browser has written the rest as codes. */
const NOT_IN_USER = /[^\p{L}\p{M}\p{N}._%-]|%(?!40)/iu;
const NOT_IN_PASSWORD = /[^\p{L}\p{M}\p{N}._~+%!*'()$-]|%3[ad]/iu;
/** nas.example;password=P@ss has an @ in it too, but what's after that one is more of the password. */
function isSignIn(text: string): boolean {
  const [user, password] = cutAt(text.slice(0, -1), text.indexOf(":"));
  return !NOT_IN_USER.test(user) && !NOT_IN_PASSWORD.test(password.slice(1));
}
const cutAt = (text: string, at: number): [string, string] => (at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at)]);

/**
 * An address in the parts the page needs. Some have a username and password in front of the website, as in
 * https://sam:password@nas.example. That's the sign in part, and it's never shown or put in a file that says it has
 * no passwords in it. When there's no telling where it stops, `short` only has what comes before it.
 */
function takeApart(rawUrl: string): { signIn: string; short: string; ending: string } {
  const url = rawUrl.trim();
  const scheme = SCHEME.exec(url)?.[0] ?? "";
  const text = url.slice(scheme.length);
  const tidy = (front: string) => (scheme ? front.replace(/^www\./i, "") : front).replace(/\/$/, "");
  let start = 0;
  const name = (USES_BACKSLASH.test(scheme) ? /^[/\\]*[^/\\?#]*/ : /^\/*[^/?#]*/).exec(text)![0];
  const hidden = { signIn: text, short: "", ending: "" };
  if (isAppAddress(url)) {
    const app = name.replace(APP_KEY, "");
    if (AT.test(app) || COLON.test(app)) return hidden; // an app's name has neither
  } else {
    start = name.lastIndexOf("@") + 1;
    const colon = text.search(COLON);
    const page = text.search(/[?#]/);
    if (ANOTHER_WAY.test(name.slice(start))) return hidden;
    if ((COLON.test(name) || AT.test(name)) && !readUrl(url)) {
      // A password with a / or # in it stops this being a proper address, and runs on past where the website should end
      start = text.lastIndexOf("@") + 1;
      const after = text.slice(start);
      if (!scheme || start === 0 || AT.test(after) || !PLAIN_WEBSITE.test(/^[^/\\?#]*/.exec(after)![0])) return hidden;
    } else if (!scheme && colon >= 0 && colon < start) {
      return hidden; // sam:P@ssword could be a password with no website at all
    } else if (colon >= 0 && (page < 0 || colon < page) && AT.test(text.slice(Math.max(colon, name.length)))) {
      // Some still read as one, so https://sam:P@ss#1@nas.example looks like a website called ss
      return { signIn: text, short: start > 0 ? "" : tidy(name.slice(0, plainPart(name, scheme, false)).replace(/:\d*$/, "")), ending: "" };
    }
    if (start > 0 && !(isSignIn(text.slice(0, start)) && AFTER_SIGN_IN.test(text.slice(start)))) return hidden;
  }
  const rest = text.slice(start);
  const at = plainPart(rest, scheme, isAppAddress(url));
  const short = tidy(rest.slice(0, at)).trim();
  // With nothing in it that looks like a website, there's no telling what it is
  if (rest && !short) return hidden;
  return { signIn: text.slice(0, start), short, ending: rest.slice(at) };
}

const upTo = (text: string, from: number, end: RegExp): number => {
  const more = text.slice(from).search(end);
  return more < 0 ? text.length : from + more;
};

/**
 * How much of an address is only a website and a page. The rest is details, as in /login?user=sam, /login;user=sam or
 * /login/user=sam, and there could be a password in those. So this goes by what a website and a page look like, and
 * anything else is where they stop.
 */
function plainPart(text: string, scheme: string, app: boolean): number {
  const words = !scheme && !/^([/\\]|[^\s.]{1,253}\.[^\s.])/.test(text); // nas.example is a website, and Marks & Spencer isn't
  let at = /^[/\\]*/.exec(text)![0].length;
  if (app) at += APP_KEY.exec(text.slice(at))?.[0].length ?? 0;
  const start = at;
  at += /^\[[\da-f:.%]*\]/i.exec(text.slice(at))?.[0].length ?? 0;
  if (at === start) at = upTo(text, at, words ? WORDS_END : NAME_ENDS);
  if (!scheme && text[at] === "=") at = Math.max(start, ...[" ", "&", ","].map((gap) => text.lastIndexOf(gap, at))); // Server=nas.example
  at += /^:\d*/.exec(text.slice(at, at + LONGEST_HOST))?.[0].length ?? 0;
  if (at === text.length || !/[/\\]/.test(text[at]!)) return at;
  const end = upTo(text, at, PAGE_ENDS);
  if (end === text.length || /[?#;]/.test(text[end]!)) return end;
  return Math.max(at, text.lastIndexOf("/", end), text.lastIndexOf("\\", end)); // /start/user=sam stops at /start
}

/** The website in an address, with anything that's been put on the end of its name. */
function wholeHost(rawUrl: string, parsed: URL | null): string {
  const url = rawUrl.trim();
  if (isAppAddress(url)) return takeApart(url).short && url.replace(APP_ADDRESS, "").replace(APP_KEY, "").split("/")[0]!;
  if (parsed) return parsed.hostname.toLowerCase().replace(/\.$/, "");
  return /^[^/\\]*/.exec(takeApart(url).short)![0].replace(/:\d+$/, "").toLowerCase();
}

/** Browsers drop tabs, new lines and letters that can't be seen, so what comes after one would be read as part of the name. */
const UNSEEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/u;

/** The website in an address, such as shop.example, and nothing else that's in there. */
export function extractHost(rawUrl: string, parsed = readUrl(rawUrl)): string {
  const url = rawUrl.trim();
  const unseen = url.slice(0, LONGEST_READ).search(UNSEEN);
  if (unseen >= 0) return extractHost(url.slice(0, unseen));
  let host = wholeHost(url, parsed);
  if (isIpHost(host)) return host;
  if (isAppAddress(url)) {
    host = host.slice(0, upTo(host, 0, NAME_ENDS));
    // android://key@uk.co.shop.app becomes app.shop.co.uk, so it groups with the shop's website
    return (host.length > LONGEST_HOST ? host : host.split(".").filter(Boolean).reverse().join(".")).toLowerCase();
  }
  if (!parsed) return host;
  try {
    host = decodeURIComponent(host); // on ssh:// and the like, some of it can be written in codes such as %3B
  } catch {
    // then it stops at the first %
  }
  return host.slice(0, upTo(host, 0, NAME_ENDS));
}

// A Map, because a plain object also answers to names it was never given, such as "constructor"
const DOMAIN_ALIASES = new Map([
  ["chatgpt.com", "openai.com"],
  ["twitter.com", "x.com"],
  ["googlemail.com", "gmail.com"],
]);

function siteOf(host: string): string {
  if (host === "localhost" || host.length > LONGEST_HOST || isIpHost(host)) return host;
  const plain = host.replace(/^www\./, "");
  return getDomain(plain, { allowPrivateDomains: true }) ?? plain;
}

/**
 * The website a login belongs to, such as amazon.co.uk. It uses the Public Suffix List that browsers use, so
 * two companies on .com.hk, or two shops on the same shop builder, are never taken for one.
 */
export function getCanonicalDomain(rawUrl: string): string {
  const { signIn, short } = takeApart(rawUrl);
  if (signIn && !short) return ""; // what looks like the website could be part of a password
  const host = extractHost(rawUrl);
  if (!host) return "";
  const site = siteOf(host);
  return DOMAIN_ALIASES.get(site) ?? site;
}

/** Names companies put in front of their own address for signing in. */
const SIGN_IN_PREFIXES = new Set(["www", "m", "mobile", "login", "signin", "sign-in", "auth", "accounts", "account", "secure"]);

/**
 * The exact place a login is used, which is stricter than the website. team-a.slack.com and team-b.slack.com are
 * the same website but two different logins, and so are two apps on localhost.
 */
export function sameLoginHost(rawUrl: string, parsed = readUrl(rawUrl)): string {
  const url = rawUrl.trim();
  const host = wholeHost(url, parsed); // all of it, because two that only start the same could be different logins
  if (!host) return "";
  const app = APP_ADDRESS.exec(url);
  if (app) return `${app[1]!.toLowerCase()}:${host.toLowerCase()}`;
  const site = siteOf(host);
  let name = host;
  while (name.length > site.length && SIGN_IN_PREFIXES.has(name.slice(0, name.indexOf(".")))) name = name.slice(name.indexOf(".") + 1);
  return parsed?.port ? `${name}:${parsed.port}` : name;
}

/** Takes these characters off the end. A pattern like /x+$/ crawls when there's a very long run of them in the middle. */
export function withoutEnding(text: string, ending: RegExp): string {
  let end = text.length;
  while (end > 0 && ending.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

export function extractEmailDomain(username: string): string {
  const cleaned = username.trim().toLowerCase();
  const at = cleaned.lastIndexOf("@");
  if (at <= 0 || at === cleaned.length - 1) return "";
  const domain = withoutEnding(cleaned.slice(at + 1), /[>\s]/);
  if (!domain.includes(".") || domain.length > LONGEST_HOST) return "";
  return domain;
}

export function detectJunkReasons(url: string, username: string, title: string): string[] {
  const reasons: string[] = [];
  const trimmedUrl = url.trim();
  const parsed = readUrl(trimmedUrl);
  const host = extractHost(trimmedUrl, parsed);

  if (!trimmedUrl && !username.trim()) {
    reasons.push("No website or username");
    return reasons;
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".test") ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    /^192\.168\./.test(host) ||
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    reasons.push("On your own computer or home network");
  } else if (/(^|\.)(staging|dev|test|qa|sandbox|preview|ngrok|trycloudflare)\./i.test(host) && !/^(staging|dev|test|qa|sandbox|preview)\./.test(siteOf(host))) {
    // dev.to and test.com are real websites, so only the part in front of the website counts
    reasons.push("Test website");
  }

  if (parsed) {
    const page = JUNK_PATH_PATTERNS.find((pattern) => pattern.re.test(parsed.pathname));
    if (page) reasons.push(page.reason);
    if (parsed.port && !["80", "443"].includes(parsed.port)) reasons.push("Unusual web address");
  } else if (trimmedUrl && !host) reasons.push("The web address doesn't work");

  if (!username.trim() && /^(untitled|login|password|saved password)$/i.test(title.trim())) {
    reasons.push("Saved with no details");
  }

  return reasons;
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

const MOST_SHOWN = 300;
/** Keeps something very long from filling the screen. */
export const clip = (text: string, most = MOST_SHOWN): string => (text.length > most ? `${text.slice(0, most)}...` : text);

/** The part of an address there's room for on the screen. If this login's own password is a part of it, the rest is left off. */
export function shownAddress(url: string, password?: string): string {
  const { signIn, short } = takeApart(url);
  if (signIn && !short) return "Website hidden, as there might be a password in it";
  const website = /^(\[[^\]]*\]|[^/\\:]*)/.exec(short)![0].length;
  let at = placeOf(password, short, website);
  if (at < 0) return clip(short);
  while (at > website && !/[/\\:]/.test(short[at]!)) at--;
  return clip(short.slice(0, at));
}

/** Where a login's own password is in the text, or -1. It only looks as far as there's room to show. */
function placeOf(password: string | undefined, text: string, from = 0): number {
  return password ? text.slice(0, 2 * MOST_SHOWN).indexOf(password.slice(0, MOST_SHOWN), from) : -1;
}

const SECRET_NAME = /token|code|key|secret|reset|otp|pass|pwd|sig|auth|session|sid|ticket|hash|nonce|state|verif|confirm|invite/i;
const looksSecret = (value: string) => value.length > 24 || (value.length >= 12 && /\d/.test(value));

/** The only details there's any need to show, as they say which account it is. */
const SAYS_WHICH = /^(tenant|realm|team|org|organi[sz]ation|company|site|shop|store|branch|region|country|lang|locale)$/i;

/** Names for the details in an address. Any other name could be a code, as in /invite?c2VjcmV0MTIzNA== */
const ORDINARY_NAME = /^([a-z]{1,2}|(user|client|session|jsession|app|account|order|page|post|item|product|customer)[_-]?id|user|username|usr|email|login|loginuse|loginpas|pin|pw|pwd|pass|passwd|password|key|api_?key|code|token|access_token|id_token|state|session|auth|sig|signature|hash|nonce|otp|reset|invite|ticket|confirm|verify|expires|ref|source|page|next|return|return_?(url|to)|redirect(_ur[il])?|continue|scope|response_type|action|mode|step|type|view|tab|sort|query|search|category|date|name|v|version)$/i;

/** What addressEnding says when the difference is in front of the website. */
export const HIDDEN_SIGN_IN = "(a username or password, hidden)";

/** What shownAddress leaves off, with everything swapped for the word hidden unless it's sure to be fine to show. */
export function addressEnding(url: string, password?: string): string {
  const { signIn, short, ending: all } = takeApart(url);
  if (signIn) return HIDDEN_SIGN_IN;
  if (clip(short) !== short) return "(too long to show)";
  if (shownAddress(url, password) !== short || (COLON.test(all) && AT.test(all)) || placeOf(password, all) >= 0) return "(hidden)";
  const ending = all.replace(/[^?#&;]+/g, (part) => {
    const slash = part.startsWith("/") ? "/" : "";
    const equals = part.indexOf("=");
    const name = part.slice(slash.length, Math.max(equals, 0));
    const value = part.slice(equals + 1);
    const safe = !value.split("/").some(looksSecret) && !COLON.test(value) && !PAGE_ENDS.test(value) && !AT.test(value);
    if (safe && (equals < 0 ? slash && !SECRET_NAME.test(part) : SAYS_WHICH.test(name))) return part;
    return `${slash && equals >= 0 ? slash : ""}${value && (SAYS_WHICH.test(name) || ORDINARY_NAME.test(name)) ? `${name}=` : ""}(hidden)`;
  });
  return clip(ending, 80);
}

/**
 * Logins that would look the same on screen but have different addresses, with what's on the end of each one.
 * Without this, /login?tenant=a and /login?tenant=b look like copies, and somebody could bin one they need.
 */
export function differentEndings(items: { id: string; url: string; username: string; _secretPassword?: string }[]): Map<string, string> {
  const alike = new Map<string, { item: (typeof items)[number]; rest: string }[]>();
  for (const item of items) {
    const { signIn, short, ending } = takeApart(item.url);
    const shown = short && shownAddress(item.url, item._secretPassword);
    addTo(alike, keyOf(`${shown.toLowerCase()} ${normalizeUsername(item.username)}`), {
      item,
      rest: keyOf(JSON.stringify([signIn, shown === short ? "" : short, ending])),
    });
  }
  const endings = new Map<string, string>();
  for (const group of alike.values()) {
    if (group.length < 2) continue;
    if (new Set(group.map(({ rest }) => rest)).size < 2) continue;
    for (const { item } of group) endings.set(item.id, addressEnding(item.url, item._secretPassword));
  }
  return endings;
}
