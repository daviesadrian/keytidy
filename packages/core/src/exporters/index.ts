import type { ClassifiedItem, ClosureDifficulty, DecisionRecord, VaultItem } from "../types";
import { archiveChecker } from "../triage/safeBin";
import { AT, clip, extractHost, getCanonicalDomain, isAppAddress, shownAddress, withoutEnding } from "../utils/domain";
import { folderIdFor, isSafeHttpUrl, keyOf } from "../utils/hash";
import { addTo, LONGEST_ID, once } from "../utils/limits";

function escapeCsvCell(value: string): string {
  const safe = value ?? "";
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeShellComment(value: string): string {
  // Control characters are the point here: a line break in a title would end the comment. The rest are marks that
  // change which way text runs, which could make a title look like something it isn't.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, " ").trim();
}

/**
 * POSIX single-quote shell escaping (stripping NUL bytes) so untrusted vault titles
 * or IDs can never inject commands into the generated 1Password CLI script.
 */
export function shellQuote(value: string): string {
  const noNull = value.replace(/\0/g, "");
  return `'${noNull.replace(/'/g, "'\\''")}'`;
}

/**
 * Serialise decisions for local browser auto-save.
 * Strictly stores item IDs and triage choices, never raw passwords or TOTP secrets.
 */
export function serializeDecisions(decisions: Record<string, DecisionRecord>): string {
  const clean: Record<string, DecisionRecord> = {};
  for (const [id, rec] of Object.entries(decisions)) {
    if (!rec || rec.action === "keep") continue;
    clean[id] = {
      action: rec.action,
      ...(rec.targetVault !== undefined ? { targetVault: rec.targetVault } : {}),
      ...(rec.closedConfirmed ? { closedConfirmed: true } : {}),
      ...(rec.action === "bin" && rec.withFiles ? { withFiles: rec.withFiles } : {}),
    };
  }
  return JSON.stringify(clean);
}

const VALID_ACTIONS = new Set(["keep", "move", "close_first", "bin"]);

/**
 * Safely hydrates saved decision IDs from localStorage, rejecting invalid shapes
 * and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 */
export function parseStoredDecisions(rawJson: string): Record<string, DecisionRecord> {
  const out: Record<string, DecisionRecord> = {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;

  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    if (typeof rec.action !== "string" || !VALID_ACTIONS.has(rec.action)) continue;
    out[key] = {
      action: rec.action as DecisionRecord["action"],
      ...(typeof rec.targetVault === "string" ? { targetVault: rec.targetVault.slice(0, 120) } : {}),
      ...(typeof rec.closedConfirmed === "boolean" ? { closedConfirmed: rec.closedConfirmed } : {}),
      ...(Array.isArray(rec.withFiles) ? { withFiles: rec.withFiles.map(String) } : {}),
    };
  }
  return out;
}

/**
 * Exports a clean Chrome or Apple Passwords CSV excluding items marked Bin.
 * Every cell goes out exactly as it came in, because these files are for password managers. That includes
 * anything a spreadsheet would run as a formula, which is why people are told not to open them in one.
 */
export function exportCleanCsv(
  items: VaultItem[],
  decisions: Record<string, DecisionRecord>,
  format: "chrome" | "apple",
): { csv: string; keptCount: number; binnedCount: number; skippedTotpWarning: boolean } {
  const kept: VaultItem[] = [];
  let binnedCount = 0;

  for (const item of items) {
    const action = decisions[item.id]?.action ?? "keep";
    if (action === "bin") {
      binnedCount++;
      continue;
    }
    kept.push(item);
  }

  const lines: string[] = [];
  let skippedTotpWarning = false;

  if (format === "apple") {
    lines.push("Title,URL,Username,Password,Notes,OTPAuth");
    for (const item of kept) {
      const targetVault = decisions[item.id]?.targetVault?.trim();
      const baseNotes = item._fullNotes ?? item.notesPreview;
      const noteParts = [targetVault ? `[Move to: ${targetVault}]` : "", baseNotes].filter(Boolean);
      lines.push(
        [
          item.title,
          item.url,
          item.username,
          item._secretPassword ?? "",
          noteParts.join("\n"),
          item._secretTotp ?? "",
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  } else {
    lines.push("name,url,username,password,note");
    for (const item of kept) {
      if (item.hasTotp) skippedTotpWarning = true;
      const targetVault = decisions[item.id]?.targetVault?.trim();
      const baseNotes = item._fullNotes ?? item.notesPreview;
      const noteParts = [targetVault ? `[Move to: ${targetVault}]` : "", baseNotes].filter(Boolean);
      lines.push(
        [
          item.title,
          item.url,
          item.username,
          item._secretPassword ?? "",
          noteParts.join("\n"),
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  }

  return {
    csv: lines.join("\n") + "\n",
    keptCount: kept.length,
    binnedCount,
    skippedTotpWarning,
  };
}

/**
 * Exports an unencrypted Bitwarden JSON file. Items that came from a Bitwarden JSON
 * go back exactly as they were, cards and notes included. Logins from anywhere else
 * carry a name, one web address, username, password, notes, 2FA code and folder.
 */
export function exportBitwardenJson(
  items: VaultItem[],
  decisions: Record<string, DecisionRecord>,
  existingFolders: { id: string; name: string }[] = [],
  passthroughItems: Record<string, unknown>[] = [],
  collections: Record<string, unknown>[] = [],
): { json: string; keptCount: number; binnedCount: number; totpPreservedCount: number; passthroughCount: number } {
  // Every folder stays, even two with the same name, because the logins inside point at its id
  const folders = new Map(existingFolders.map((f) => [keyOf(f.id), { id: f.id, name: f.name }]));

  const folderKey = (name: string) => name.trim().toLowerCase();
  // The first of each name wins. A very long id would be written out again for every login moved there, and real ones have 36 letters
  const idByName = new Map([...folders.values()].reverse().flatMap((f) => (f.id.length <= LONGEST_ID ? [[folderKey(f.name), f.id]] : [])));

  const ensureFolderId = (name: string): string => {
    const key = folderKey(name);
    const known = idByName.get(key);
    if (known !== undefined) return known;
    let id = folderIdFor(name.trim());
    while (folders.has(id)) id = folderIdFor(id); // only if somebody has made a file to clash with it
    folders.set(id, { id, name: name.trim() });
    idByName.set(key, id);
    return id;
  };

  const outItems: Record<string, unknown>[] = [];
  let binnedCount = 0;
  let totpPreservedCount = 0;

  for (const item of items) {
    const dec = decisions[item.id];
    const action = dec?.action ?? "keep";
    if (action === "bin") {
      binnedCount++;
      continue;
    }

    if (item.hasTotp) totpPreservedCount++;

    const targetVault = dec?.targetVault?.trim();
    const movedFolderId = action === "move" && targetVault ? ensureFolderId(targetVault) : undefined;

    if (item._rawBitwardenItem) {
      const cloned: Record<string, unknown> = { ...item._rawBitwardenItem };
      if (movedFolderId) cloned.folderId = movedFolderId;
      outItems.push(cloned);
    } else {
      const fullNotes = item._fullNotes ?? item.notesPreview;
      outItems.push({
        id: item.sourceItemId ?? item.id,
        folderId: movedFolderId ?? (item._folder ? ensureFolderId(item._folder) : null),
        type: 1,
        name: item.title,
        notes: fullNotes || null,
        login: {
          uris: item.url ? [{ match: null, uri: item.url }] : [],
          username: item.username || null,
          password: item._secretPassword ?? null,
          totp: item._secretTotp ?? null,
        },
      });
    }
  }

  // Re-append preserved non-login Bitwarden items (cards, identities, secure notes) unchanged
  for (const passthrough of passthroughItems) {
    outItems.push(passthrough);
  }

  const payload = {
    encrypted: false,
    folders: Array.from(folders.values()),
    ...(collections.length > 0 ? { collections } : {}),
    items: outItems,
  };

  // Laid out so it's easy to read, unless it's so big that the spaces could make it a hundred times bigger
  const json = JSON.stringify(payload);
  return {
    json: (json.length < 1_000_000 ? JSON.stringify(payload, null, 2) : json) + "\n",
    keptCount: outItems.length - passthroughItems.length,
    binnedCount,
    totpPreservedCount,
    passthroughCount: passthroughItems.length,
  };
}

/** A title as plain text on one line, safe to print from the script. */
function shellLabel(item: VaultItem): string {
  const who = [item.username.trim(), websiteIn(item), item.updatedAt && `updated ${item.updatedAt.slice(0, 10)}`].filter(Boolean).join(", ");
  return shellQuote(sanitizeShellComment(who ? `${item.title} (${who})` : item.title));
}

const CODES = new Map<string, string>();
/** A character written out as the codes bash reads. Each one is only worked out once, because a name can hold millions. */
function asCode(ch: string): string {
  const code = CODES.get(ch) ?? Array.from(new TextEncoder().encode(ch), (byte) => `\\${byte.toString(8)}`).join("");
  CODES.set(ch, code);
  return code;
}

/** Text exactly as 1Password holds it, with anything that could hide or reorder it on the screen written out as a code. */
function shellExact(value: string): string {
  const odd = /[\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
  // eslint-disable-next-line no-control-regex
  const oneLine = value.replace(/[\x00-\x1f]/g, " ");
  if (oneLine.search(odd) < 0) return shellQuote(oneLine);
  return `$'${oneLine.replace(/[\\']/g, "\\$&").replace(odd, asCode)}'`;
}

/** Anything that shows up on the screen. A name without any looks empty. */
const SHOWS_UP = /[^\p{C}\p{Z}\u2800\u3164]/u;

/** Longer than any real one, with room for a port. */
const LONGEST_WEBSITE = 300;

// The next two do what the script does to the same text
// eslint-disable-next-line no-control-regex
const tidied = (text: string) => withoutEnding(text.replace(/[\x00-\x1f]/g, " "), / /).replace(/^ +/, "");
/**
 * The website in an address, and nothing else that's in it, because some have a password in them and this goes in the
 * script. It's blank when there's no address. When there's any doubt which website it is, or the page would call it
 * something else, it's null and the login is left out. website() in the script goes by the same rules, because the
 * address 1Password has can be just as odd as the one in the file.
 */
const websiteIn = once((item: VaultItem): string | null => {
  const address = tidied(item.url);
  if (address === "") return "";
  if (address.includes("\\")) return null; // some addresses count it as a / and some don't
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(address)?.[0] ?? "";
  const app = isAppAddress(address) ? scheme : "";
  const rest = address.slice(scheme.length);
  const end = rest.search(/[/?#]/);
  const name = end < 0 ? rest : rest.slice(0, end);
  if (end >= 0 && (app || /[:@]/.test(name)) && AT.test(rest.slice(end))) return null;
  const website = name.slice(name.lastIndexOf("@") + 1);
  if (website.length > LONGEST_WEBSITE) return null;
  if (!/^([\p{L}\p{M}\p{N}\p{So}\u200d._*-]+|\[[\da-f:.]*\])(:\d+)?$/iu.test(website) || /^(https?|ftp|wss?|file)(:\d+)?$/i.test(website)) return null;
  if (getCanonicalDomain(item.url) === "" || extractHost(app + website) !== extractHost(item.url)) return null;
  if (item._secretPassword && website.endsWith(`:${item._secretPassword}`)) return null; // sam:4921 looks like a port
  return (app + website).replace(/[A-Z]/g, (ch) => ch.toLowerCase());
});

/** What has to match before the script touches anything. */
function whoItIs(item: VaultItem): string {
  const seen = [item.sourceItemId!, item.sourceTitle ?? item.title, tidied(item.username), websiteIn(item)!, (item.updatedAt ?? "").slice(0, 10)];
  return seen.map(shellExact).join(" ");
}

/**
 * Turns the list from `op` into one line for each login, as its ID, name, username, main website and the day it last
 * changed, with tabs between. It reads the list a quote mark at a time, so nothing written inside a name can be taken
 * for another login.
 */
const READ_LOGINS = String.raw`read_logins() {
  LC_ALL=C awk '
    function plain(s,    out, at, ch, code) {
      while ((at = index(s, "\\")) > 0) {
        out = out substr(s, 1, at - 1)
        ch = substr(s, at + 1, 1)
        code = tolower(substr(s, at + 2, 4))
        s = substr(s, at + (ch == "u" ? 6 : 2))
        if (ch != "u") out = out (index("bfnrt", ch) ? " " : ch)
        else if (code == "003c") out = out "<"
        else if (code == "003e") out = out ">"
        else if (code == "0026") out = out "&"
        else if (code == "2028") out = out "\342\200\250"
        else if (code == "2029") out = out "\342\200\251"
        else if (code ~ /^00[01]/) out = out " "
        else out = out "\\u" code
      }
      return out s
    }
    function website(s,    app, bare, rest) {
      gsub(/^ +| +$/, "", s)
      if (s == "") return ""
      if (index(s, "\\")) return "?"
      if (match(tolower(s), "^(android|androidapp|iosapp)://")) app = substr(s, 1, RLENGTH)
      bare = !sub("^[A-Za-z][A-Za-z0-9+.-]*://", "", s)
      if (match(s, "[/?#]")) {
        rest = substr(s, RSTART)
        s = substr(s, 1, RSTART - 1)
        if ((app != "" || s ~ "[:@]") && index(rest, "@")) return "?"
      }
      if (bare && s ~ ":.*@") return "?"
      sub("^.*@", "", s)
      if (s !~ "^([^: ]+|[[][0-9A-Fa-f:.]*[]])(:[0-9]+)?$") return "?"
      if (tolower(s) ~ "^(https?|ftp|wss?|file)(:[0-9]+)?$") return "?"
      return tolower(app s)
    }
    BEGIN { RS = "\"" }
    inside {
      text = text $0
      slashes = 0
      while (slashes < length($0) && substr($0, length($0) - slashes, 1) == "\\") slashes++
      if (slashes % 2) { text = text "\""; next }
      inside = 0
      if (!isvalue) key = text
      else if (depth == 2) held[key] = plain(text)
      else if (depth == 4 && list == "urls" && key == "href") href = plain(text)
      next
    }
    {
      isvalue = ($0 ~ /^[ \t\r\n]*:[ \t\r\n]*$/)
      if (key == "primary" && $0 ~ /^[ \t\r\n]*:[ \t\r\n]*true/) main = 1
      for (i = 1; i <= length($0); i++) {
        ch = substr($0, i, 1)
        if (ch == "{" || ch == "[") {
          if (++depth == 3) list = (ch == "[" ? key : "")
          if (depth == 4) { href = ""; main = 0 }
        } else if (ch == "}" || ch == "]") {
          if (depth == 4 && list == "urls") {
            if (main || !sites) site = href
            sites++
          } else if (depth == 2) {
            who = held["additional_information"]
            gsub(/^ +| +$/, "", who)
            if (who == "\342\200\224") who = ""
            print held["id"] "\t" held["title"] "\t" who "\t" website(site) "\t" substr(held["updated_at"], 1, 10)
            held["id"] = held["title"] = held["additional_information"] = held["updated_at"] = site = ""
            sites = 0
          }
          depth--
        }
      }
      inside = 1
      text = ""
    }
  '
}`;

const contentsOf = once((i: VaultItem) =>
  keyOf(
    JSON.stringify([i.url, i._moreUrls, i.username, i._secretPassword, i._secretTotp, i._fullNotes, i._extras], (_, part) =>
      typeof part === "string" ? keyOf(part) : part,
    ),
  ),
);

/** The row that shows what 1Password holds now, when an item is in several exports. Nothing if the dates can't settle it. */
function latestRow(rows: VaultItem[]): VaultItem | undefined {
  const newest = rows.map((r) => r.updatedAt ?? "").sort().at(-1);
  const latest = rows.every((r) => r.updatedAt) ? rows.filter((r) => r.updatedAt === newest) : rows;
  return new Set(latest.map(contentsOf)).size === 1 ? latest.at(-1) : undefined;
}

/**
 * Writes a 1Password command line (`op`) script that previews by default.
 * - Only 1Password `.1pux` logins, so a Chrome or Bitwarden login never touches 1Password.
 * - An item that's in two exports is still one item, so it's left alone if either row is being kept.
 * - When it's in two exports, only the newest counts as what 1Password holds now.
 * - Never archives a login when the only copy being kept is in another app or an older export, or has since gone.
 * - Only touches an item if its ID, name, username, website and the day it last changed all match what 1Password has.
 *   Passwords aren't checked, because the script never reads them.
 * - Checks 1Password is reachable and every vault exists before changing anything.
 * - Carries on past a login that fails, then lists each one that did.
 * - Uses `--flag=value` and `--` so a title can never be read as an option.
 * - Uses `op item delete --archive` (1Password's Archive, restore any time), never a delete.
 * - Holds no passwords or 2FA codes.
 */
export function exportOnePasswordCliScript(
  items: VaultItem[],
  decisions: Record<string, DecisionRecord>,
): { script: string; moveCount: number; archiveCount: number; leftOut: string[] } {
  const isSample = items.some((i) => i.source === "sample");
  const actionFor = (item: VaultItem) => decisions[item.id]?.action ?? "keep";

  const moves: { item: VaultItem; targetVault: string }[] = [];
  /** `needs` is lists of logins. 1Password has to have at least one from each before this can go. */
  const archives: { item: VaultItem; needs: VaultItem[][] }[] = [];
  const left = { otherApp: 0, noId: 0, noName: 0, oddAddress: 0, sameItemKept: 0, keptElsewhere: 0, tooMany: 0, tooBig: 0, noVault: 0, twoVaults: 0 };
  const who = once(whoItIs);
  let room = 4_000_000; // letters, so the script never gets too big to save
  const fits = (logins: VaultItem[]) =>
    (room -= logins.reduce((sum, i) => sum + (i.sourceItemId ?? "").length + (i.sourceTitle ?? i.title).length + i.username.length + (websiteIn(i) ?? "").length + i.vaultOrFolder.length, 0)) >= 0;

  // One entry for each item in 1Password, however many of the exports it's in
  const rowsById = new Map<string, VaultItem[]>();
  const keptIn1Password: VaultItem[] = [];
  const keptElsewhere: VaultItem[] = [];
  for (const item of items) {
    const is1Password = item.source === "1password_1pux" || isSample;
    const changes = ["move", "bin"].includes(actionFor(item));
    const id = isSample ? item.id : /^\w+$/.exec(item.sourceItemId ?? "")?.[0];
    if (!(is1Password && id) && actionFor(item) !== "bin") keptElsewhere.push(item);
    if (!is1Password) left.otherApp += Number(changes);
    else if (!id) left.noId += Number(changes);
    else addTo(rowsById, keyOf(id), item);
  }

  const entries = Array.from(rowsById.values(), (rows) => ({ rows, now: latestRow(rows) }));
  for (const { rows, now } of entries) {
    const kept = rows.filter((row) => actionFor(row) !== "bin");
    if (kept.length === 0) continue;
    if (now) keptIn1Password.push(now);
    const holds = now && contentsOf(now);
    for (const row of kept) if (!now || contentsOf(row) !== holds) keptElsewhere.push(row);
  }

  const canArchive = archiveChecker(keptIn1Password, keptElsewhere);
  for (const { rows, now } of entries) {
    const actions = new Set(rows.map(actionFor));
    if (!actions.has("move") && !actions.has("bin")) continue;
    const item = now ?? rows.at(-1)!;
    if (actions.has("keep") || actions.has("close_first")) left.sameItemKept++;
    else if (!SHOWS_UP.test(item.sourceTitle ?? item.title)) left.noName++;
    else if (websiteIn(item) === null) left.oddAddress++;
    else if (!fits([item])) left.tooBig++;
    else if (actions.has("move")) {
      const marked = rows.filter((r) => actionFor(r) === "move");
      const targets = [...new Set(marked.map((r) => decisions[r.id]?.targetVault?.trim() ?? ""))].filter(Boolean);
      if (targets.length === 1) moves.push({ item, targetVault: targets[0]! });
      else if (targets.length === 0) left.noVault++;
      else left.twoVaults++;
    } else {
      const needs: VaultItem[][] = [];
      let tooMany = false;
      let tooBig = false;
      let elsewhere = false;
      let odd = false;
      for (const row of isSample ? [] : rows) {
        const answer = canArchive(row);
        elsewhere ||= answer === "kept elsewhere";
        tooMany ||= answer === "too many to check";
        if (elsewhere) break;
        for (const any of typeof answer === "string" || tooMany || tooBig ? [] : answer.needs) {
          const sure = any.filter((login) => websiteIn(login) !== null);
          odd ||= sure.length === 0;
          tooBig ||= !fits(sure);
          if (!tooBig) needs.push(sure);
        }
      }
      if (elsewhere) left.keptElsewhere++;
      else if (tooMany) left.tooMany++;
      else if (odd) left.oddAddress++;
      else if (tooBig) left.tooBig++;
      else archives.push({ item, needs });
    }
  }

  const leftOut = [
    left.otherApp > 0 && `Left out ${left.otherApp} that did not come from a 1Password .1pux file. Use a clean file for those.`,
    left.sameItemKept > 0 && `Left ${left.sameItemKept} alone, because you are keeping the same 1Password item from another export.`,
    left.keptElsewhere > 0 &&
      `Left ${left.keptElsewhere} in 1Password, because the copy you are keeping is in another app or an older export, and 1Password has no exact match for it now. Add that one to 1Password first, then archive the old one there.`,
    left.tooMany > 0 &&
      `Left ${left.tooMany} in 1Password, because you are keeping too many logins for the same website to check them all. Archive those yourself.`,
    left.tooBig > 0 && `Left out ${left.tooBig}, because the script would get too big. Do those yourself in 1Password.`,
    left.noVault > 0 && `Left out ${left.noVault} marked Move with no vault name.`,
    left.twoVaults > 0 && `Left out ${left.twoVaults} marked Move to two different vaults.`,
    left.noId > 0 && `Left out ${left.noId} without a proper 1Password ID.`,
    left.oddAddress > 0 &&
      `Left out ${left.oddAddress}, because there's no telling which website the address is for. Do those yourself in 1Password.`,
    left.noName > 0 && `Left out ${left.noName} with no name in 1Password, because there's no way to show you which one it is.`,
  ].filter((line): line is string => Boolean(line));

  const vaults = [...new Set(moves.map((m) => m.targetVault))];
  const lines: string[] = [
    "#!/usr/bin/env bash",
    "# Keytidy by Campfire Labs. 1Password clean up plan",
    "#",
    "#   1. Shows you the list and changes nothing, unless you add --apply.",
    "#   2. Binned logins go to 1Password's Archive, where you can restore them any time.",
    "#   3. If a login fails, it carries on and lists it at the end.",
    "#   4. There are no passwords or 2FA codes in here.",
    "",
    "# Names can be in any language, and this stops any of them being misread as part of the script",
    "LC_ALL=C",
    "set -uo pipefail",
    "",
    "APPLY=0",
    'if [[ "${1:-}" == "--apply" ]]; then',
    ...(isSample ? ['  echo "This plan is for the made up sample, so there is nothing to apply."', "  exit 1"] : ["  APPLY=1"]),
    "fi",
    "WORKED=0",
    "FAILED=0",
    "LEFT=0",
    'FAILED_LIST=""',
    "MISSING=0",
    "",
    "# run_cmd <what it is> <command...>",
    "run_cmd() {",
    '  local label="$1"',
    "  shift",
    '  if [[ "$APPLY" -eq 0 ]]; then',
    "    printf '[PREVIEW] %s\\n         ' \"$label\"",
    "    printf ' %q' \"$@\"",
    "    printf '\\n'",
    '  elif "$@" </dev/null >/dev/null; then',
    "    WORKED=$((WORKED + 1))",
    "    printf 'Done    %s\\n' \"$label\"",
    "  else",
    "    FAILED=$((FAILED + 1))",
    "    FAILED_LIST=\"${FAILED_LIST}  ${label}\"$'\\n'",
    "    printf 'FAILED  %s\\n' \"$label\"",
    "  fi",
    "}",
    "",
    READ_LOGINS,
    "",
    "# is_there <id> <name> <username> <website> <day>...  Whether 1Password still has at least one of these, all five the same.",
    "is_there() {",
    "  local login",
    '  while [[ "$#" -ge 5 ]]; do',
    "    login=$'\\n'\"$1\"$'\\t'\"$2\"$'\\t'\"$3\"$'\\t'\"$4\"$'\\t'\"$5\"$'\\n'",
    "    [[ \"$LIVE_LOGINS\" == *\"$login\"* ]] && return 0",
    "    shift 5",
    "  done",
    "  return 1",
    "}",
    "",
    "# if_same <id> <name> <username> <website> <day> <what it is> <command...>  Only when that ID is still that login",
    "if_same() {",
    '  local id="$1" name="$2" username="$3" website="$4" day="$5"',
    "  shift 5",
    '  if is_there "$id" "$name" "$username" "$website" "$day"; then',
    '    run_cmd "$@"',
    "  else",
    "    LEFT=$((LEFT + 1))",
    "    printf 'Left alone, because it is not the same as what 1Password has now: %s\\n' \"$1\"",
    "  fi",
    "}",
    "",
    "need_vault() {",
    '  if ! op vault get -- "$1" </dev/null >/dev/null 2>&1; then',
    "    printf 'There is no vault called \"%s\" in 1Password. Make it there first, then run this again.\\n' \"$1\"",
    "    MISSING=1",
    "  fi",
    "}",
    "",
    "if ! command -v op >/dev/null 2>&1; then",
    '  echo "1Password\'s command line tool (op) is not installed. See https://developer.1password.com/docs/cli/"',
    "  exit 1",
    "fi",
    'LIVE_LOGINS=""',
    'if ! op vault list </dev/null >/dev/null || ! LIVE_LOGINS="$(op item list --categories=Login --format=json </dev/null | read_logins)"; then',
    '  echo "Could not open 1Password. Sign in to op first, then run this again. Nothing has been changed."',
    "  exit 1",
    "fi",
    "LIVE_LOGINS=$'\\n'\"$LIVE_LOGINS\"$'\\n'",
    ...vaults.map((v) => `need_vault ${shellQuote(v)}`),
    'if [[ "$APPLY" -eq 1 && "$MISSING" -eq 1 ]]; then',
    '  echo "Nothing has been changed."',
    "  exit 1",
    "fi",
    "",
    `echo "Moves: ${moves.length}. To the Archive: ${archives.length}."`,
  ];

  for (const line of leftOut) lines.push(`echo ${shellQuote(line)}`);

  lines.push(
    'if [[ "$APPLY" -eq 0 ]]; then',
    '  echo "This is a preview. Nothing changes until you run it again with --apply."',
    "fi",
    "",
  );

  // The sample was never in 1Password, so there's nothing to check it against, and its script can't be applied
  const ifSame = (item: VaultItem) => (isSample ? "run_cmd" : `if_same ${who(item)}`);

  if (moves.length > 0) {
    lines.push("# Moves to another vault");
    for (const { item, targetVault } of moves) {
      lines.push(
        `${ifSame(item)} ${shellLabel(item)} op item move --current-vault=${shellQuote(item.vaultOrFolder)} --destination-vault=${shellQuote(targetVault)} -- ${shellQuote(item.sourceItemId ?? item.title)}`,
      );
    }
    lines.push("");
  }

  if (archives.length > 0) {
    lines.push("# To 1Password's Archive (restore any time)");
    for (const { item, needs } of archives) {
      const archive = `${ifSame(item)} ${shellLabel(item)} op item delete --vault=${shellQuote(item.vaultOrFolder)} --archive -- ${shellQuote(item.sourceItemId ?? item.title)}`;
      if (needs.length === 0) lines.push(archive);
      else {
        lines.push(
          `if ${needs.map((any) => `is_there ${any.map(who).join(" ")}`).join(" && ")}; then`,
          `  ${archive}`,
          "else",
          "  LEFT=$((LEFT + 1))",
          `  printf 'Left alone, because a login you are keeping has gone from 1Password or changed there: %s\\n' ${shellLabel(item)}`,
          "fi",
        );
      }
    }
    lines.push("");
  }

  lines.push(
    'if [[ "$APPLY" -eq 1 ]]; then',
    '  echo "Worked: $WORKED. Failed: $FAILED. Left alone: $LEFT."',
    '  if [[ "$FAILED" -gt 0 ]]; then',
    '    echo "Check these in 1Password yourself:"',
    "    printf '%s' \"$FAILED_LIST\"",
    '    echo "If you run this again, the ones that worked will show as left alone, because they have already moved."',
    "    exit 1",
    "  fi",
    "fi",
  );

  return {
    script: lines.join("\n") + "\n",
    moveCount: moves.length,
    archiveCount: archives.length,
    leftOut,
  };
}

const EFFORT_WORDS: Record<ClosureDifficulty, string> = {
  easy: "Easy",
  medium: "A few steps",
  hard: "Hard work",
  limited: "Only for some people",
  impossible: "They don't offer it",
};

/**
 * Generates a clean, self-contained printable/offline HTML checklist of every account
 * marked "Close account" with direct deletion links, strict CSP, and checkboxes.
 */
export function exportCloseFirstChecklistHtml(
  classified: ClassifiedItem[],
  decisions: Record<string, DecisionRecord>,
): { html: string; count: number } {
  const closeItems = classified.filter((ci) => decisions[ci.item.id]?.action === "close_first");

  const rows = closeItems
    .map((ci) => {
      const done = Boolean(decisions[ci.item.id]?.closedConfirmed);
      const guide = ci.closure;
      const safeUrl = guide?.url && isSafeHttpUrl(guide.url) ? guide.url : "";
      const difficulty = guide ? EFFORT_WORDS[guide.difficulty] : "Look on their website";
      const note = guide?.notes ?? "Go to their website yourself, sign in, and look under Account or Privacy.";
      return `
      <tr>
        <td><input type="checkbox" ${done ? "checked" : ""} /></td>
        <td><strong>${escapeHtml(clip(ci.item.title))}</strong><br/><span class="muted">${escapeHtml(clip(ci.item.canonicalDomain) || shownAddress(ci.item.url, ci.item._secretPassword))}</span></td>
        <td>${escapeHtml(clip(ci.item.username) || "None")}</td>
        <td><span class="badge badge-${escapeHtml(guide?.difficulty ?? "medium")}">${escapeHtml(difficulty)}</span></td>
        <td>${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Open their page</a>` : "Look in your account settings"}<br/><span class="muted">${escapeHtml(note)}</span></td>
      </tr>`;
    })
    .join("\n");

  const html = `<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';" />
  <title>Accounts to close (Keytidy)</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #FAF9F5; color: #10231A; margin: 0; padding: 32px 20px; line-height: 1.5; }
    .wrap { max-width: 960px; margin: 0 auto; background: #FFFFFF; border: 1px solid rgba(16,35,26,0.12); border-radius: 18px; padding: 28px; }
    h1 { margin: 0 0 8px; font-size: 26px; letter-spacing: -0.02em; }
    p.lead { margin: 0 0 24px; color: #516359; }
    table { width: 100%; border-collapse: collapse; font-size: 15px; }
    th, td { text-align: left; padding: 12px 10px; border-bottom: 1px solid rgba(16,35,26,0.09); vertical-align: top; }
    th { font-size: 14px; color: #516359; }
    a { color: #245C42; font-weight: 600; }
    .muted { color: #516359; font-size: 14px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 13px; font-weight: 600; }
    .badge-easy { background: #E3F5E8; color: #1B6B3A; }
    .badge-medium, .badge-limited { background: #FEF3DC; color: #9A5B00; }
    .badge-hard, .badge-impossible { background: #FDE8EC; color: #A61D3D; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Accounts to close (${closeItems.length})</h1>
    <p class="lead">Close each account on the company's own website, then delete the login from your password app. Made on your computer by Keytidy, and there are no passwords in it.</p>
    <table>
      <thead>
        <tr><th>Done</th><th>Account</th><th>Username</th><th>Effort</th><th>Where to close it</th></tr>
      </thead>
      <tbody>
        ${rows || '<tr><td colspan="5">Nothing marked to close yet.</td></tr>'}
      </tbody>
    </table>
  </div>
</body>
</html>`;

  return { html, count: closeItems.length };
}
