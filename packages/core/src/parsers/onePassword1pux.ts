import type { ParseResult, VaultItem } from "../types";
import { extractEmailDomain, getCanonicalDomain } from "../utils/domain";
import { distinct, stableItemId } from "../utils/hash";
import { checkCount, MOST_TEXT, MOST_TEXT_MB, readJson, TooMuchInFile } from "../utils/limits";

const TOO_BIG = `The logins inside come to more than ${MOST_TEXT_MB} MB.`;

const DAMAGED = "The file is damaged, so export it from 1Password again.";

/** How much is handed over to be unpacked at once. A browser unpacks all of it before anybody can say stop. */
const ONE_HELPING = 16_384;

async function inflateRawBounded(payload: Uint8Array, maxBytes: number): Promise<Uint8Array | null> {
  let at = 0;
  const source = new ReadableStream<BufferSource>({
    pull(controller) {
      if (at >= payload.byteLength) return controller.close();
      controller.enqueue(payload.slice(at, at + ONE_HELPING));
      at += ONE_HELPING;
    },
  });

  const ds = new DecompressionStream("deflate-raw");
  const reader = (source.pipeThrough(ds) as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Exceeded uncompressed size safety cap");
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const CRC_TABLE = Int32Array.from({ length: 256 }, (_, i) => {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

/** The checksum every zip file keeps for what's inside it, which shows if any of it has been damaged since. */
function crc32(data: Uint8Array): number {
  let crc = -1;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

/**
 * Minimal, zero-dependency, bounds-checked ZIP central-directory reader using
 * native Web `DecompressionStream("deflate-raw")`. Stops unpacking once there's
 * more than MOST_TEXT, so a small file can't turn into a huge one.
 */
async function extractZipEntryText(bytes: Uint8Array, targetFileName: string): Promise<{ text: string | null; size?: number; error?: string }> {
  if (bytes.length < 22) return { text: null, error: "File is too small to be a valid .1pux archive." };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return { text: null, error: "Archive directory header not found." };

  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cursor = view.getUint32(eocdOffset + 16, true);
  if (entryCount === 0xffff || cursor === 0xffffffff) {
    return { text: null, error: "ZIP64 archives larger than 4 GB are not supported." };
  }

  const decoder = new TextDecoder("utf-8");
  // Strict for what's inside, because a character it can't read would change a password without anyone knowing
  const strict = new TextDecoder("utf-8", { fatal: true });

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) break;

    const method = view.getUint16(cursor + 10, true);
    const checksum = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
    if (nextCursor > bytes.length) return { text: null, error: "Corrupted archive directory entry." };

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const entryName = decoder.decode(nameBytes);
    cursor = nextCursor;

    if (entryName !== targetFileName) continue;

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      return { text: null, error: "ZIP64 entries are not supported." };
    }
    if (uncompressedSize > MOST_TEXT) {
      return { text: null, error: TOO_BIG };
    }
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      return { text: null, error: "Corrupted local file header inside .1pux archive." };
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > bytes.length) {
      return { text: null, error: "Truncated payload inside .1pux archive." };
    }

    const payload = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      if (payload.byteLength > MOST_TEXT) {
        return { text: null, error: TOO_BIG };
      }
      return crc32(payload) === checksum ? { text: strict.decode(payload), size: payload.byteLength } : { text: null, error: DAMAGED };
    }
    if (method === 8) {
      const inflated = await inflateRawBounded(payload, MOST_TEXT);
      if (!inflated) {
        return { text: null, error: `The logins inside are damaged, or they come to more than ${MOST_TEXT_MB} MB.` };
      }
      return crc32(inflated) === checksum ? { text: strict.decode(inflated), size: inflated.byteLength } : { text: null, error: DAMAGED };
    }
    return { text: null, error: `Unsupported ZIP compression method (${method}).` };
  }

  return { text: null };
}

function safeIsoDateFromUnix(seconds: unknown): string | undefined {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return undefined;
  const d = new Date(seconds * 1000);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString().slice(0, 10);
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** 1Password writes out empty boxes too, such as an address with no street in it. */
function isBlank(v: unknown): boolean {
  if (v === null || v === undefined || v === "" || v === false || v === 0) return true;
  if (Array.isArray(v)) return v.every(isBlank);
  return typeof v === "object" && Object.values(v).every(isBlank);
}

const PASSWORD_BOX = /pass(?!enger|port)/i;
const SECRET_BOX = /pwd|psw|kennwort|contrase|clave|senha|wachtwoord|parol|haslo|heslo|salasana|memorable|secret(?!ar)|token|(^|[^a-z])(user|e?mail|login)?(pin|pw|mdp|otp|key)([^a-z]|$)/i;
/** Box names are a few words long. Chrome can need gigabytes to go through a huge one, so what's in it counts as a password. */
const LONGEST_BOX_NAME = 1000;
const holdsSecret = (box: Bag) =>
  box.designation === "password" || box.fieldType === "P" || asStr(box.name).length > LONGEST_BOX_NAME || PASSWORD_BOX.test(asStr(box.name)) || SECRET_BOX.test(asStr(box.name));
const asksForUser = (box: Bag) => /user|email/i.test(asStr(box.name)) && !holdsSecret(box);

/** The words in the names websites give a username box, such as user[login], j_username or ctl00$MainContent$txtEmailAddress. */
const USERNAME_WORDS = /username|user|email|mail|login|logon|signin|name|identifier|id|account|address|phone|mobile|number|session|form|field|input|text|txt|box|ctl|maincontent|content|placeholder|body|or|os|j/g;

/**
 * Whether a box 1Password hasn't marked holds the username. Websites give their boxes names like user[password] and
 * user_pincode, and in any language, so only names made of words for a username count. Any other name has to have an
 * email address in it, and something to show that it isn't the password.
 */
function couldBeUsername(box: Bag, password: string | undefined): boolean {
  const value = asStr(box.value).trim();
  if (!value || !asksForUser(box)) return false;
  const name = asStr(box.name).toLowerCase().replace(/[^a-z\u0080-\uffff]/g, ""); // only the letters
  if (name.replace(USERNAME_WORDS, "") === "") return true;
  return extractEmailDomain(value) !== "" && !/\s/.test(value) && (box.fieldType === "E" || password !== undefined);
}

/** Boxes people type in. The rest are buttons and tick boxes saved from the sign in page. */
const TYPED_BOXES = new Set(["T", "E", "U", "N", "P", "A", "TEL"]);
const isTyped = (box: Bag) => box.fieldType === undefined || TYPED_BOXES.has(asStr(box.fieldType));
const CARRIED_OVER = new Set(["loginFields", "notesPlain", "sections", "passwordHistory", "documentAttributes"]);

/** Names what a login holds that the clean files have no place for. Never the details themselves. */
function findExtras(details: Bag | undefined, overview: Bag | undefined, username: string, password: string | undefined): string[] {
  const found = new Set<string>();
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isBag) : []);

  const addresses = [overview?.url, ...list(overview?.urls).map((u) => u.url)].map((u) => asStr(u).trim()).filter(Boolean);
  if (distinct(addresses).length > 1) found.add("more addresses");
  if (!isBlank(overview?.tags)) found.add("tags");
  if (!isBlank(details?.passwordHistory)) found.add("old passwords");
  if (!isBlank(details?.documentAttributes)) found.add("attachments");

  for (const box of list(details?.loginFields)) {
    const value = asStr(box.value);
    if (isTyped(box) && value.trim() && value !== username && (value !== password || asksForUser(box))) found.add("extra fields");
    if (typeof box.value !== "string" && !isBlank(box.value)) found.add("extra fields");
  }
  const sections = list(details?.sections);
  for (const many of [details?.loginFields, overview?.urls, details?.sections, ...sections.map((section) => section.fields)]) {
    const unread = Array.isArray(many) ? many.filter((one) => !isBag(one)) : many;
    if (!isBlank(unread)) found.add("extra details"); // not written the way 1Password does it
  }
  for (const text of [details?.notesPlain, overview?.title, overview?.url]) if (typeof text !== "string" && !isBlank(text)) found.add("extra details");

  let codes = 0;
  for (const section of sections) {
    for (const field of list(section.fields)) {
      if (!isBag(field.value)) {
        if (!isBlank(field.value)) found.add("extra details");
        continue;
      }
      for (const [kind, held] of Object.entries(field.value)) {
        if (isBlank(held)) continue;
        if (kind === "file") found.add("attachments");
        // The first 2FA code is carried over. A second one isn't.
        else if (kind !== "totp" || typeof held !== "string") found.add("extra fields");
        else if (++codes > 1) found.add("another 2FA code");
      }
    }
  }

  for (const [name, held] of Object.entries(details ?? {})) {
    if (CARRIED_OVER.has(name) || isBlank(held)) continue;
    found.add(/passkey/i.test(name) ? "passkey" : "extra details");
  }
  return [...found];
}

export async function parseOnePassword1pux(bytes: Uint8Array, fileName: string): Promise<ParseResult> {
  const warnings: string[] = [];
  let jsonText: string | null = null;
  let textSize: number | undefined;

  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const extracted = await extractZipEntryText(bytes, "export.data");
    if (extracted.error) {
      return {
        source: "1password_1pux",
        sourceLabel: "1Password",
        fileName,
        items: [],
        warnings: [`Could not read "${fileName}": ${extracted.error}`],
      };
    }
    jsonText = extracted.text;
    textSize = extracted.size;
  } else {
    jsonText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

  if (!jsonText) {
    return {
      source: "1password_1pux",
      sourceLabel: "1Password",
      fileName,
      items: [],
      warnings: [`Could not find export.data inside "${fileName}". Make sure it is an unencrypted 1Password .1pux export.`],
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = readJson(jsonText);
  } catch (problem) {
    if (problem instanceof TooMuchInFile) throw problem;
    return {
      source: "1password_1pux",
      sourceLabel: "1Password",
      fileName,
      items: [],
      warnings: [`Could not parse 1Password export data inside "${fileName}".`],
    };
  }

  if (!parsedRaw || typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    return {
      source: "1password_1pux",
      sourceLabel: "1Password",
      fileName,
      items: [],
      warnings: [`"${fileName}" does not contain a valid 1Password export object.`],
    };
  }

  const parsed = parsedRaw as Record<string, unknown>;
  const accounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
  if (accounts.length === 0) warnings.push(`"${fileName}" doesn't have a 1Password account in it.`);
  const items: VaultItem[] = [];
  let seen = 0;
  let skippedNonLogins = 0;
  let skippedArchived = 0;
  let loginsWithExtras = 0;

  for (const accRaw of accounts) {
    if (!accRaw || typeof accRaw !== "object") continue;
    const vaults = Array.isArray((accRaw as Record<string, unknown>).vaults)
      ? ((accRaw as Record<string, unknown>).vaults as unknown[])
      : [];
    for (const vaultRaw of vaults) {
      if (!vaultRaw || typeof vaultRaw !== "object") continue;
      const vObj = vaultRaw as Record<string, unknown>;
      const attrs = vObj.attrs && typeof vObj.attrs === "object" ? (vObj.attrs as Record<string, unknown>) : undefined;
      const vaultName = asStr(attrs?.name).trim() || "1Password";
      const rawItems = Array.isArray(vObj.items) ? vObj.items : [];

      seen += rawItems.length;
      checkCount(seen);
      for (const itemRaw of rawItems) {
        if (!itemRaw || typeof itemRaw !== "object") continue;
        const raw = itemRaw as Record<string, unknown>;
        if (raw.state === "archived") {
          skippedArchived++;
          continue;
        }
        if (typeof raw.categoryUuid === "string" && raw.categoryUuid !== "001") {
          skippedNonLogins++;
          continue;
        }

        const details = raw.details && typeof raw.details === "object" ? (raw.details as Record<string, unknown>) : undefined;
        const overview = raw.overview && typeof raw.overview === "object" ? (raw.overview as Record<string, unknown>) : undefined;
        const loginFields = Array.isArray(details?.loginFields)
          ? (details.loginFields as Record<string, unknown>[]).filter((f) => f && typeof f === "object")
          : [];

        const rawPw =
          loginFields.find((f) => f.designation === "password")?.value ??
          loginFields.find((f) => PASSWORD_BOX.test(asStr(f.name)))?.value;
        const password = typeof rawPw === "string" && rawPw !== "" ? rawPw : undefined;
        const secrets = new Set([password ?? "", ...loginFields.filter(holdsSecret).map((f) => asStr(f.value))].map((text) => text.trim()));
        const guesses = loginFields.filter((f) => couldBeUsername(f, password) && !secrets.has(asStr(f.value).trim()));
        const username =
          asStr(loginFields.find((f) => f.designation === "username")?.value) ||
          asStr((guesses.find(isTyped) ?? guesses[0])?.value);

        let totp: string | undefined;
        const sections = Array.isArray(details?.sections) ? (details.sections as unknown[]) : [];
        for (const secRaw of sections) {
          if (!secRaw || typeof secRaw !== "object") continue;
          const fields = Array.isArray((secRaw as Record<string, unknown>).fields)
            ? ((secRaw as Record<string, unknown>).fields as unknown[])
            : [];
          for (const fieldRaw of fields) {
            if (!fieldRaw || typeof fieldRaw !== "object") continue;
            const val = (fieldRaw as Record<string, unknown>).value;
            if (val && typeof val === "object" && typeof (val as Record<string, unknown>).totp === "string") {
              totp = (val as Record<string, unknown>).totp as string;
              break;
            }
          }
          if (totp) break;
        }

        const urlsArr = Array.isArray(overview?.urls) ? (overview.urls as unknown[]) : [];
        const fallbackUrlObj = urlsArr.find((u) => u && typeof u === "object" && typeof (u as Record<string, unknown>).url === "string") as
          | Record<string, unknown>
          | undefined;
        const primaryUrl = (asStr(overview?.url) || asStr(fallbackUrlObj?.url)).trim();
        const moreUrls = [overview?.url, ...urlsArr.map((u) => (u as { url?: unknown } | null)?.url)]
          .map((u) => asStr(u).trim())
          .filter((u) => u && u !== primaryUrl);
        const canonicalDomain = getCanonicalDomain(primaryUrl);
        const name = asStr(overview?.title);
        const title = (name.trim() && name) || canonicalDomain || username || "Untitled 1Password login";
        const fullNotes = asStr(details?.notesPlain);
        const sourceItemId = asStr(raw.uuid) || undefined;
        const extras = findExtras(details, overview, username, password);
        if (extras.length > 0) loginsWithExtras++;

        items.push({
          id: stableItemId(["1password_1pux", fileName, items.length]),
          sourceItemId,
          source: "1password_1pux",
          sourceLabel: "1Password",
          sourceFileName: fileName,
          title,
          ...(name !== title ? { sourceTitle: name } : {}),
          url: primaryUrl,
          canonicalDomain,
          username,
          emailDomain: extractEmailDomain(username),
          vaultOrFolder: vaultName,
          notesPreview: fullNotes.trim().slice(0, 140),
          hasTotp: Boolean(totp),
          updatedAt: safeIsoDateFromUnix(raw.updatedAt),
          ...(moreUrls.length > 0 ? { _moreUrls: moreUrls } : {}),
          _folder: vaultName,
          _fullNotes: fullNotes || undefined,
          _secretPassword: password,
          _secretTotp: totp,
          ...(extras.length > 0 ? { _extras: extras } : {}),
        });
      }
    }
  }

  if (skippedNonLogins > 0) {
    warnings.push(
      `Left out ${skippedNonLogins} other 1Password item${skippedNonLogins === 1 ? "" : "s"}, such as notes, cards and passwords with no login.`,
    );
  }

  if (skippedArchived > 0) {
    warnings.push(`Left out ${skippedArchived} archived 1Password item${skippedArchived === 1 ? "" : "s"}.`);
  }
  if (loginsWithExtras > 0) {
    warnings.push(
      `${loginsWithExtras} 1Password login${loginsWithExtras === 1 ? " has" : "s have"} extras a clean file can't hold, such as more web addresses, extra fields, old passwords, tags or attachments. Staying with 1Password? Use the script, which works on your items where they are.`,
    );
  }

  return {
    source: "1password_1pux",
    sourceLabel: "1Password",
    fileName,
    items,
    warnings,
    textSize,
  };
}
