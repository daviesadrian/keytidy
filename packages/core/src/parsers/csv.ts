import type { ImportSource, ParseResult, VaultItem } from "../types";
import { clip, extractEmailDomain, getCanonicalDomain } from "../utils/domain";
import { distinct, keyOf, stableItemId } from "../utils/hash";
import { checkCount, MOST_ADDRESSES, MOST_BOXES, MOST_COLUMNS, MOST_LOGINS, once, readJson } from "../utils/limits";

/**
 * Pure RFC-4180 CSV parser handling UTF-8 BOM, CRLF/LF line endings,
 * quoted fields containing commas/newlines, and escaped double quotes ("").
 * Only enters quoted-field mode when `"` opens an empty field so unquoted
 * passwords containing `"` never swallow subsequent rows.
 */
export function parseCsvRows(rawText: string): string[][] {
  return readRows(rawText, ",").rows;
}

/**
 * `brokenQuote` means a quote never ended, or ended halfway through a cell. Either way the cells can't be trusted.
 * Cells are cut straight out of the text, because building them a letter at a time takes a hundred times the memory.
 */
function readRows(rawText: string, separator: string, mostRows = Infinity): { rows: string[][]; brokenQuote: boolean } {
  const text = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let cells = 0;
  let row: string[] = [];
  let field = "";
  let from = 0; // where the part of the cell that isn't in `field` yet starts
  let filled = false;
  let inQuotes = false;
  let doubled = false;
  let brokenQuote = false;

  const read = (end: number) => {
    const part = text.slice(from, end);
    field += doubled ? part.replaceAll('""', '"') : part;
    doubled = false;
  };
  const endCell = (end: number) => {
    read(end);
    filled ||= field.trim() !== "";
    if (row.length <= MOST_COLUMNS) row.push(field); // one too many is enough to tell that the row is too wide
    field = "";
  };
  const endRow = () => {
    if (filled) {
      rows.push(row);
      cells += row.length;
    }
    checkCount(rows.length, MOST_LOGINS + 1);
    checkCount(cells, MOST_BOXES);
    row = [];
    filled = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch !== '"') continue;
      if (text[i + 1] === '"') {
        doubled = true;
        i++;
      } else {
        read(i);
        from = i + 1;
        inQuotes = false;
        const next = text[i + 1];
        if (next !== undefined && next !== separator && next !== "\r" && next !== "\n") brokenQuote = true;
      }
    } else if (ch === '"' && field === "" && from === i) {
      inQuotes = true;
      from = i + 1;
    } else if (ch === separator || ch === "\r" || ch === "\n") {
      endCell(i);
      if (ch === "\r" && text[i + 1] === "\n") i++;
      from = i + 1;
      if (ch === separator) continue;
      endRow();
      if (rows.length >= mostRows) return { rows, brokenQuote };
    }
  }

  endCell(text.length);
  endRow();
  return { rows, brokenQuote: brokenQuote || inQuotes };
}

function detectCsvSource(headers: string[]): { source: ImportSource; label: string } {
  const lower = new Set(headers.map(keyOf));
  if (lower.has("archived") && lower.has("otpauth")) return { source: "generic_csv", label: "1Password CSV" };
  if (lower.has("otpauth") || (lower.has("title") && lower.has("url") && lower.has("username") && lower.has("password"))) {
    return { source: "apple_csv", label: "Apple Passwords" };
  }
  if (lower.has("login_uri") || lower.has("login_username")) {
    return { source: "generic_csv", label: "Bitwarden CSV" };
  }
  if (lower.has("httprealm") || lower.has("formactionorigin")) {
    return { source: "firefox_csv", label: "Firefox" };
  }
  if (lower.has("name") && lower.has("url") && lower.has("username") && lower.has("password")) {
    return { source: "chrome_csv", label: "Chrome / Browser" };
  }
  return { source: "generic_csv", label: "CSV Export" };
}

const URL_COLUMNS = ["url", "login_uri", "website", "uri", "origin", "hostname"];
const USERNAME_COLUMNS = ["username", "login_username", "login", "user"];
const PASSWORD_COLUMNS = ["password", "login_password", "pass"];
const TITLE_COLUMNS = ["title", "name", "service", "site"];
const NOTE_COLUMNS = ["note", "notes", "extra", "comment"];
const FOLDER_COLUMNS = ["folder", "vault", "grouping", "group", "category"];
const TOTP_COLUMNS = ["otpauth", "login_totp", "totp", "otp", "otpsecret", "otpurl", "one-time password"];
const EMAIL_COLUMNS = ["email"];
/** Proton puts every address here, and only the ones with its usual matching in `url`. */
const MORE_URLS_COLUMN = "autofillurls";
/** Dates, favourites and settings the app keeps for itself. Nobody misses these. */
const HOUSEKEEPING_COLUMNS = [
  "type", "fav", "favorite", "reprompt", "httprealm", "formactionorigin", "guid",
  "timecreated", "timelastused", "timepasswordchanged", "createtime", "modifytime",
];
/** What kind of row it is, in LastPass and Bitwarden files. */
const TYPE_COLUMNS = ["type"];
/** Nobody has a new line in one of these. */
const ONE_LINE_COLUMNS = [...PASSWORD_COLUMNS, ...USERNAME_COLUMNS, ...TOTP_COLUMNS, ...EMAIL_COLUMNS];
const KNOWN_COLUMNS = new Set([
  ...URL_COLUMNS, ...USERNAME_COLUMNS, ...PASSWORD_COLUMNS, ...TITLE_COLUMNS, ...NOTE_COLUMNS,
  ...FOLDER_COLUMNS, ...TOTP_COLUMNS, ...EMAIL_COLUMNS, ...HOUSEKEEPING_COLUMNS, MORE_URLS_COLUMN,
]);

/** Everything filled in under these headings, exactly as written and with the main one first. */
function cellsUnder(headers: string[], row: string[], names: string[]): { at: number; value: string }[] {
  return columnsFor(headers)(names).flatMap((at) => ((row[at] ?? "").trim() !== "" ? [{ at, value: row[at]! }] : []));
}

/** Which columns have these headings. Worked out once for each file, because every row needs it. */
const columnsFor = once((headers: string[]) =>
  once((names: string[]) => names.flatMap((name) => headers.flatMap((h, at) => (h === name ? [at] : [])))),
);

/** Splits a cell with several addresses in it. A comma or space only counts when another address starts after it. */
export function splitAddresses(cell: string): string[] {
  const found: string[] = [];
  let from = 0;
  for (let at = cell.indexOf("://"); at !== -1; at = cell.indexOf("://", at + 3)) {
    // Back over the https part, then over the gap before it
    let start = at;
    while (start > from && /[a-z0-9+.-]/i.test(cell[start - 1]!)) start--;
    let gap = start;
    while (gap > from && /[\s,]/.test(cell[gap - 1]!)) gap--;
    if (gap === start || !/[a-z]/i.test(cell[start]!)) continue;
    found.push(cell.slice(from, gap));
    from = start;
  }
  return [...found, cell.slice(from)];
}

/** Reads Proton's list of addresses, or gives up if it isn't one. */
function readUrlList(cell: string): string[] | null {
  try {
    const list = readJson(cell, MOST_ADDRESSES);
    if (!Array.isArray(list)) return null;
    const urls = list.map((one) => (typeof one === "string" ? one : (one as { url?: unknown } | null)?.url));
    return urls.every((u): u is string => typeof u === "string") ? urls : null;
  } catch {
    return null;
  }
}

/**
 * Looks for logins swallowed into another one. If an app writes a quote mark without doubling it, the next quote
 * can close it neatly several rows later, and nothing else about the file looks wrong.
 */
function hasSwallowedRow(headers: string[], row: string[], separator: string): boolean {
  if (cellsUnder(headers, row, ONE_LINE_COLUMNS).some(({ value }) => /[\r\n]/.test(value))) return true;
  const urlAt = headers.findIndex((h) => URL_COLUMNS.includes(h));
  return row.some(
    (cell) =>
      /[\r\n]/.test(cell) &&
      cell
        .split(/[\r\n]+/)
        .slice(1)
        .some((line) => {
          const cells = line.split(separator);
          return cells.length >= headers.length - 1 && /^\s*"?[a-z][a-z0-9+.-]*:\/\//i.test(cells[urlAt] ?? "");
        }),
  );
}

export function parseCsvExport(rawText: string, fileName: string): ParseResult {
  const refuse = (why: string): ParseResult => ({
    source: "generic_csv",
    sourceLabel: "File left out",
    fileName,
    items: [],
    warnings: [`"${fileName}" was left out. ${why}`],
  });

  const separator = [",", ";", "\t"].find((mark) =>
    readRows(rawText, mark, 1).rows[0]?.some((h) => PASSWORD_COLUMNS.includes(h.trim().toLowerCase())),
  );
  if (!separator) {
    return refuse(
      "Keytidy couldn't find a column headed password in it. If your password app is in another language, switch it to English and export again.",
    );
  }
  const { rows, brokenQuote } = readRows(rawText, separator);
  checkCount(rows[0]!.length, MOST_COLUMNS);
  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  if (brokenQuote || rows.slice(1).some((row) => hasSwallowedRow(headers, row, separator))) {
    return refuse("A quote mark in it is in the wrong place, so some logins could have been lost or changed. Export it again, and don't open it in a spreadsheet.");
  }
  const uneven = rows.findIndex((row) => row.length !== headers.length);
  if (uneven !== -1) {
    return refuse(
      `Row ${uneven + 1} has ${rows[uneven]!.length > headers.length ? "more" : "fewer"} columns than the heading, so its details could end up in the wrong place. Export it again, and don't open it in a spreadsheet.`,
    );
  }
  if (rows.length < 2) {
    return { ...refuse(""), warnings: [`"${fileName}" had no login rows after the header.`] };
  }

  const { source, label } = detectCsvSource(headers);
  const warnings: string[] = [];
  const items: VaultItem[] = [];
  const unread = new Set<number>(); // which columns
  const unknown = headers.flatMap((h, at) => (KNOWN_COLUMNS.has(h) ? [] : [at]));
  const passwordsAt = headers.flatMap((h, at) => (PASSWORD_COLUMNS.includes(h) ? [at] : []));
  let skippedNonLogins = 0;
  let noPassword = 0;
  let coded = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]!;
    const first = (names: string[]) => cellsUnder(headers, row, names)[0]?.value ?? "";
    const typeCol = first(TYPE_COLUMNS).trim().toLowerCase();
    const urls = cellsUnder(headers, row, URL_COLUMNS).map((c) => c.value.trim());
    // Spaces can be a real password, so this one is never tidied or skipped
    const passwords = passwordsAt.flatMap((at) => (row[at] ? [{ at, value: row[at] }] : []));
    const password = passwords[0]?.value;
    const isLastPassNote = urls[0] === "http://sn" && !password;
    if ((typeCol && typeCol !== "login" && typeCol !== "password") || isLastPassNote) {
      skippedNonLogins++;
      continue;
    }

    const lost = new Set(unknown.filter((at) => !/^(\s*|\[\s*\]|false)$/i.test(row[at]!)));
    // Two columns can mean the same thing. A spare web address, username or note goes in the notes, and the rest is reported.
    const [title = "", folder = "", totp = ""] = [TITLE_COLUMNS, FOLDER_COLUMNS, TOTP_COLUMNS].map((names) => {
      const [main, ...spare] = cellsUnder(headers, row, names);
      for (const cell of spare) if (cell.value !== main!.value) lost.add(cell.at);
      return main?.value;
    });
    for (const cell of passwords) if (cell.value !== password) lost.add(cell.at);

    const listAt = headers.indexOf(MORE_URLS_COLUMN);
    const listed = listAt !== -1 && row[listAt]!.trim() ? readUrlList(row[listAt]!) : [];
    if (listed === null) lost.add(listAt);
    // Some apps put every address in one cell. The first is the main one.
    const [url = "", ...moreUrls] = distinct([...urls.flatMap(splitAddresses), ...(listed ?? [])]);

    const email = first(EMAIL_COLUMNS);
    const usernames = cellsUnder(headers, row, USERNAME_COLUMNS).map((c) => c.value);
    const username = usernames[0] ?? email;
    if (!password) noPassword++;
    const fullNotes = [
      ...distinct(cellsUnder(headers, row, NOTE_COLUMNS).map((c) => c.value)),
      ...distinct(usernames).filter((u) => u !== username).map((u) => `Other username: ${u}`),
      email && email !== username ? `Email: ${email}` : "",
      moreUrls.length > 0 ? `Also used at: ${moreUrls.join(" ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    for (const at of lost) unread.add(at);
    if (/&(amp|lt|gt|quot|#0?39);/i.test(`${username} ${password ?? ""}`)) coded++;

    const canonicalDomain = getCanonicalDomain(url);

    items.push({
      id: stableItemId([source, fileName, i]),
      source,
      sourceLabel: label,
      sourceFileName: fileName,
      title: title || canonicalDomain || username || `Untitled login #${i}`,
      url,
      canonicalDomain,
      username,
      emailDomain: extractEmailDomain(username),
      vaultOrFolder: folder.trim() || label,
      notesPreview: fullNotes.trim().slice(0, 140),
      hasTotp: Boolean(totp.trim()),
      _fullNotes: fullNotes || undefined,
      _secretPassword: password,
      _secretTotp: totp.trim() || undefined,
      ...(moreUrls.length > 0 ? { _moreUrls: moreUrls } : {}),
      ...(folder.trim() ? { _folder: folder.trim() } : {}),
      ...(lost.size > 0 ? { _extras: ["extra columns"] } : {}),
    });
  }

  if (skippedNonLogins > 0) {
    warnings.push(
      `Left out ${skippedNonLogins} row${skippedNonLogins === 1 ? "" : "s"} in "${fileName}" that ${skippedNonLogins === 1 ? "isn't a login" : "aren't logins"} (notes, cards or identities).`,
    );
  }
  if (noPassword > 0) {
    warnings.push(`${noPassword} login${noPassword === 1 ? "" : "s"} in "${fileName}" ${noPassword === 1 ? "has" : "have"} no password.`);
  }
  if (coded > 0) {
    warnings.push(
      `${coded} login${coded === 1 ? "" : "s"} in "${fileName}" ${coded === 1 ? "has" : "have"} &amp; or something like it in the username or password. Some apps, LastPass included, write & that way when they export. If it won't sign in, change it back to &.`,
    );
  }
  if (unread.size > 0) {
    const names = distinct([...unread].map((at) => headers[at] || "a column with no heading"));
    const named = names.slice(0, 40).map((name) => clip(name, 60));
    const more = names.length - named.length;
    warnings.push(`"${fileName}" has columns that won't be carried over: ${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`);
  }
  if (headers.includes("login_uri")) {
    warnings.push("Tip: Bitwarden's .json export carries over more than its CSV, such as cards, passkeys and extra fields.");
  }

  return {
    source,
    sourceLabel: label,
    fileName,
    items,
    warnings,
  };
}
