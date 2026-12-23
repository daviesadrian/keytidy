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

export function isIpHost(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.startsWith("[") && host.endsWith("]")) return true;
  return false;
}

/** The longest a website's name can be, and each part of it between the dots. */
const LONGEST_HOST = 253;
const LONGEST_PART = 63;

const tooLongFor = (host: string) => host.length > LONGEST_HOST || host.split(".").some((part) => part.length > LONGEST_PART);

/** Whether the website's name is too long to be a real one. A file full of those can keep the browser busy for minutes. */
function isTooLong(url: string): boolean {
  const name = /^[^/\\?#]*/.exec(url.replace(/[\t\n\r]/g, "").replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[/\\]+/, ""))![0];
  const host = name.slice(name.lastIndexOf("@") + 1).replace(/:\d*$/, "");
  return tooLongFor(host) || tooLongFor(host.normalize("NFKC")); // the browser turns some letters into several
}

/** Past this, what's after the website in an address isn't taken apart, because Chrome can take minutes over it. */
export const LONGEST_READ = 5000;

/** The address as a browser reads it, or nothing when it can't be a real one. */
export function readUrl(rawUrl: string): URL | null {
  const url = rawUrl.trim();
  if (isTooLong(url)) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
  } catch {
    return null;
  }
}

export function extractHost(rawUrl: string, parsed = readUrl(rawUrl)): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (APP_ADDRESS.test(trimmed)) {
    // android://key@uk.co.shop.app becomes app.shop.co.uk, so it groups with the shop's website
    const name = trimmed.replace(APP_ADDRESS, "").split("/")[0]!.split("@").pop() ?? "";
    return (name.length > LONGEST_HOST ? name : name.split(".").filter(Boolean).reverse().join(".")).toLowerCase();
  }
  if (parsed) return parsed.hostname.toLowerCase().replace(/\.$/, "");
  return /^[^/]*/.exec(trimmed.replace(/^[a-z]+:\/\//i, ""))![0].replace(/:\d+$/, "").toLowerCase();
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
  const host = extractHost(url, parsed);
  if (!host) return "";
  const app = APP_ADDRESS.exec(url);
  if (app) return `${app[1]!.toLowerCase()}:${host}`;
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

/** An address without the parts nobody reads. Reset links can hold a long code, so everything after ? or # goes. */
export const shortAddress = (url: string): string =>
  url.replace(/^[a-z][a-z0-9+.-]*:\/\/(www\.)?/i, "").replace(/[?#].*$/s, "").replace(/\/$/, "");

/** Keeps something very long from filling the screen. */
export const clip = (text: string, most = 300): string => (text.length > most ? `${text.slice(0, most)}...` : text);

/** The part of an address there's room for on the screen. */
export const shownAddress = (url: string): string => clip(shortAddress(url));

const SECRET_NAME = /token|code|key|secret|reset|otp|pass|pwd|sig|auth|session|sid|ticket|hash|nonce|state|verif|confirm|invite/i;
const looksSecret = (value: string) => value.length > 24 || (value.length >= 12 && /\d/.test(value));

/** What shownAddress leaves off, with anything that could be a reset code swapped for the word hidden. */
export function addressEnding(url: string): string {
  if (shownAddress(url) !== shortAddress(url)) return "(too long to show)";
  const at = url.search(/[?#]/);
  if (at < 0) return "";
  const ending = url.slice(at).replace(/[^?#&]+/g, (part) => {
    const equals = part.indexOf("=");
    const name = part.slice(0, equals + 1);
    const value = part.slice(equals + 1);
    if (SECRET_NAME.test(equals < 0 ? part : name) || value.split("/").some(looksSecret)) return `${name.length > 40 ? "" : name}(hidden)`;
    return part;
  });
  return clip(ending, 80);
}

/**
 * Logins that would look the same on screen but have different addresses, with what's on the end of each one.
 * Without this, /login?tenant=a and /login?tenant=b look like copies, and somebody could bin one they need.
 */
export function differentEndings(items: { id: string; url: string; username: string }[]): Map<string, string> {
  const alike = new Map<string, typeof items>();
  for (const item of items) {
    const key = `${shownAddress(item.url).toLowerCase()} ${normalizeUsername(item.username)}`;
    addTo(alike, keyOf(key), item);
  }
  const endings = new Map<string, string>();
  for (const group of alike.values()) {
    if (group.length < 2) continue;
    const rest = (url: string) => (shownAddress(url) === shortAddress(url) ? "" : shortAddress(url)) + (/[?#].*$/s.exec(url)?.[0] ?? "");
    if (new Set(group.map((item) => keyOf(rest(item.url)))).size < 2) continue;
    for (const item of group) endings.set(item.id, addressEnding(item.url));
  }
  return endings;
}
