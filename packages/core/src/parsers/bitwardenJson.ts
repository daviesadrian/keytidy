import type { ParseResult, VaultItem } from "../types";
import { extractEmailDomain, getCanonicalDomain } from "../utils/domain";
import { folderIdFor, keyOf, OUR_FOLDER, stableItemId } from "../utils/hash";
import { checkCount, readJson, TooMuchInFile } from "../utils/limits";

interface BitwardenFolder {
  id: string;
  name: string;
}

interface BitwardenItemRaw {
  id?: unknown;
  folderId?: unknown;
  type?: unknown;
  name?: unknown;
  notes?: unknown;
  revisionDate?: unknown;
  login?: {
    uris?: unknown;
    username?: unknown;
    password?: unknown;
    totp?: unknown;
  };
  [key: string]: unknown;
}

const isTextOrNothing = (value: unknown) => value === undefined || value === null || typeof value === "string";
const isAddress = (one: unknown) => one === null || (typeof one === "object" && !Array.isArray(one) && isTextOrNothing((one as { uri?: unknown }).uri));

/** Other apps have a list called items too, so check these really are Bitwarden's before trusting any of them. */
function isBitwardenItem(value: unknown): value is BitwardenItemRaw {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { type, login, name, notes } = value as BitwardenItemRaw;
  if (!Number.isInteger(type)) return false;
  if (type !== 1) return true;
  if (!login || typeof login !== "object" || Array.isArray(login)) return false;
  // Anything here that isn't text would be read as blank, and then it could be lost without a word
  const uris = login.uris ?? [];
  if (!Array.isArray(uris) || !uris.every(isAddress)) return false;
  return [name, notes, login.username, login.password, login.totp].every(isTextOrNothing);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function parseBitwardenJson(rawText: string, fileName: string): ParseResult {
  const warnings: string[] = [];
  let parsedRaw: unknown;
  try {
    parsedRaw = readJson(rawText);
  } catch (problem) {
    if (problem instanceof TooMuchInFile) throw problem;
    return {
      source: "bitwarden_json",
      sourceLabel: "Bitwarden",
      fileName,
      items: [],
      warnings: [`Could not read "${fileName}" as valid JSON.`],
    };
  }

  if (!parsedRaw || typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    return {
      source: "bitwarden_json",
      sourceLabel: "Bitwarden",
      fileName,
      items: [],
      warnings: [`"${fileName}" does not contain a Bitwarden vault object.`],
    };
  }

  const parsed = parsedRaw as Record<string, unknown>;
  if (parsed.encrypted === true) {
    return {
      source: "bitwarden_json",
      sourceLabel: "Bitwarden",
      fileName,
      items: [],
      warnings: [
        `"${fileName}" is an encrypted Bitwarden export. Export an unencrypted .json file locally (with Wi-Fi off) and delete it once tidied.`,
      ],
    };
  }

  for (const list of [parsed.items, parsed.folders, parsed.collections]) if (Array.isArray(list)) checkCount(list.length);
  if (!Array.isArray(parsed.items) || !parsed.items.every(isBitwardenItem)) {
    return {
      source: "bitwarden_json",
      sourceLabel: "File left out",
      fileName,
      items: [],
      warnings: [`"${fileName}" was left out. It isn't a Bitwarden export, and that's the only .json Keytidy can read. Try a CSV instead.`],
    };
  }

  const folderMap = new Map<string, string>();
  const folders: BitwardenFolder[] = [];
  // Older versions of Keytidy gave folders in two different files the same id, so the ones we made get a new one
  const newIds = new Map<string, string>();
  if (Array.isArray(parsed.folders)) {
    for (const f of parsed.folders) {
      if (f && typeof f === "object" && typeof (f as Record<string, unknown>).id === "string" && typeof (f as Record<string, unknown>).name === "string") {
        const folder = { id: (f as Record<string, unknown>).id as string, name: (f as Record<string, unknown>).name as string };
        if (folder.id.startsWith(OUR_FOLDER)) {
          newIds.set(keyOf(folder.id), folderIdFor(folder.name));
          folder.id = folderIdFor(folder.name);
        }
        folders.push(folder);
        folderMap.set(keyOf(folder.id), folder.name);
      }
    }
  }

  const collections = (Array.isArray(parsed.collections) ? parsed.collections : []).filter(
    (c): c is Record<string, unknown> => Boolean(c) && typeof c === "object" && !Array.isArray(c),
  );

  const rawItems = parsed.items;
  const items: VaultItem[] = [];
  const passthroughItems: Record<string, unknown>[] = [];

  for (let i = 0; i < rawItems.length; i++) {
    const newId = newIds.size > 0 ? newIds.get(keyOf(asString(rawItems[i]!.folderId))) : undefined;
    const raw = newId ? { ...rawItems[i]!, folderId: newId } : rawItems[i]!;

    // Type 1 = Login in Bitwarden schema; preserve non-logins verbatim for lossless JSON export
    if (raw.type !== 1) {
      passthroughItems.push(raw as Record<string, unknown>);
      continue;
    }

    const { login } = raw;
    const uris = Array.isArray(login?.uris) ? login.uris : [];
    let firstUri = "";
    for (const u of uris) {
      if (u && typeof u === "object" && typeof (u as Record<string, unknown>).uri === "string") {
        const candidate = ((u as Record<string, unknown>).uri as string).trim();
        if (candidate) {
          firstUri = candidate;
          break;
        }
      }
    }

    const username = asString(login?.username);
    const password = typeof login?.password === "string" && login.password !== "" ? login.password : undefined;
    const totp = asString(login?.totp).trim() || undefined;
    const fullNotes = asString(raw.notes);
    const canonicalDomain = getCanonicalDomain(firstUri);
    const name = asString(raw.name);
    const title = (name.trim() && name) || canonicalDomain || username || `Untitled login #${i + 1}`;
    const folderId = asString(raw.folderId);
    const folderName = folderMap.get(keyOf(folderId));
    const sourceItemId = asString(raw.id) || undefined;
    const updatedAt = asString(raw.revisionDate) || undefined;

    items.push({
      id: stableItemId(["bitwarden_json", fileName, i]),
      sourceItemId,
      source: "bitwarden_json",
      sourceLabel: "Bitwarden",
      sourceFileName: fileName,
      title,
      url: firstUri,
      canonicalDomain,
      username,
      emailDomain: extractEmailDomain(username),
      vaultOrFolder: folderName || "Bitwarden",
      notesPreview: fullNotes.trim().slice(0, 140),
      hasTotp: Boolean(totp),
      updatedAt,
      _fullNotes: fullNotes || undefined,
      _secretPassword: password,
      _secretTotp: totp,
      ...(folderName ? { _folder: folderName } : {}),
      _rawBitwardenItem: raw as Record<string, unknown>,
    });
  }

  if (passthroughItems.length > 0) {
    warnings.push(
      `Preserving ${passthroughItems.length} non-login item${passthroughItems.length === 1 ? "" : "s"} (cards, identities or secure notes) untouched in Bitwarden JSON export.`,
    );
  }

  return {
    source: "bitwarden_json",
    sourceLabel: "Bitwarden",
    fileName,
    items,
    warnings,
    bitwardenFolders: folders,
    bitwardenPassthroughItems: passthroughItems,
    ...(collections.length > 0 ? { bitwardenCollections: collections } : {}),
  };
}
