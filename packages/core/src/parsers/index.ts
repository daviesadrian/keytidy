import type { ParseResult, VaultItem } from "../types";
import { fingerprintBytes, stableItemId } from "../utils/hash";
import { LONGEST_FOLDER, MOST_ADDRESSES, MOST_LOGINS, MOST_TEXT, MOST_TEXT_MB, TooMuchInFile } from "../utils/limits";
import { parseBitwardenJson } from "./bitwardenJson";
import { parseCsvExport } from "./csv";
import { parseOnePassword1pux } from "./onePassword1pux";

const MAX_INPUT_FILE_BYTES = 50 * 1024 * 1024; // 50 MB for a .1pux, because it can hold attachments too

export interface NamedFileInput {
  name: string;
  bytes: Uint8Array;
}

/** Reads text strictly. A character it can't read would otherwise change a password without anyone knowing. */
function decodeText(bytes: Uint8Array): string | null {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  try {
    return new TextDecoder(utf16 ?? "utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const leftOut = (fileName: string, why: string): ParseResult => ({
  source: "generic_csv",
  sourceLabel: "File left out",
  fileName,
  items: [],
  warnings: [`"${fileName}" was left out. ${why}`],
});

const TOO_MUCH = `It has more in it than Keytidy can sort without freezing. The most it takes is ${MOST_LOGINS.toLocaleString("en-GB")} logins in one file.`;

const TOO_BIG = `It's too big to open. The most Keytidy takes is ${MOST_TEXT_MB} MB, or 50 MB for a .1pux with attachments.`;

const TOO_MUCH_TOGETHER = `With the other files you have open, it's more than Keytidy can sort without freezing. The most it takes is ${MOST_LOGINS.toLocaleString("en-GB")} logins or ${MOST_TEXT_MB} MB altogether.`;

/** Every web address in there, because one login can hold thousands of them. */
const countAddresses = (items: VaultItem[]) =>
  items.reduce((sum, item) => {
    const uris = (item._rawBitwardenItem?.login as { uris?: unknown } | undefined)?.uris;
    return sum + (item._moreUrls?.length ?? 0) + (Array.isArray(uris) ? uris.length : 0);
  }, 0);

type Size = { logins: number; text: number; addresses: number };
const sizeOf = (result: ParseResult): Size => ({
  logins: result.items.length + (result.bitwardenPassthroughItems?.length ?? 0),
  text: result.textSize ?? 0,
  addresses: countAddresses(result.items),
});

/** What's open on the page, by each file's key. Every file on its own can be fine, and ten of them still too much. */
export type OpenFiles = Map<string, Size>;

const repeatOf = (fileName: string, fileKey: string): ParseResult => ({ ...leftOut(fileName, ""), warnings: [], fileKey, alreadyOpen: true });

/** Adds a file to what's open, unless that would be too much. One with nothing in it to keep doesn't take up any room. */
export function addToOpen(open: OpenFiles, result: ParseResult): ParseResult {
  const kept = [result.items, result.bitwardenPassthroughItems, result.bitwardenFolders, result.bitwardenCollections].some((list) => list?.length);
  if (!kept || !result.fileKey) return result;
  if (open.has(result.fileKey)) return repeatOf(result.fileName, result.fileKey);
  const sizes = [...open.values(), sizeOf(result)];
  const total = (part: keyof Size) => sizes.reduce((sum, size) => sum + size[part], 0);
  if (total("logins") > MOST_LOGINS || total("text") > MOST_TEXT || total("addresses") > MOST_ADDRESSES) return leftOut(result.fileName, TOO_MUCH_TOGETHER);
  open.set(result.fileKey, sizeOf(result));
  return result;
}

const keyFor = async (bytes: Uint8Array): Promise<string> => stableItemId([await fingerprintBytes(bytes)]);

/**
 * Reads one export. Every login gets an id of its own, made from everything in the file and the login's place in it.
 * So the same login in two exports is always two rows, and binning one can never bin the other. The file's name isn't
 * part of it, so saved choices still come back if the file has been renamed.
 */
export async function parseVaultFile(input: NamedFileInput, key?: string): Promise<ParseResult> {
  const result = await readVaultFile(input);
  if (sizeOf(result).addresses > MOST_ADDRESSES) return leftOut(input.name, TOO_MUCH);
  if (result.items.some((item) => item.vaultOrFolder.length > LONGEST_FOLDER)) {
    return leftOut(input.name, `It has a folder or vault with a name over ${LONGEST_FOLDER.toLocaleString("en-GB")} letters long, so it doesn't look like a real export.`);
  }
  const fileKey = key ?? (await keyFor(input.bytes));
  return { ...result, fileKey, textSize: result.textSize ?? input.bytes.byteLength, items: result.items.map((item, i) => ({ ...item, id: `${fileKey}_${i}` })) };
}

async function readVaultFile(input: NamedFileInput): Promise<ParseResult> {
  const isZip = [0x50, 0x4b, 0x03, 0x04].every((byte, i) => input.bytes[i] === byte);
  if (input.bytes.byteLength > (isZip ? MAX_INPUT_FILE_BYTES : MOST_TEXT)) return leftOut(input.name, TOO_BIG);

  try {
    const lower = input.name.toLowerCase();

    if (lower.endsWith(".1pux") || isZip) {
      return await parseOnePassword1pux(input.bytes, input.name);
    }

    const text = decodeText(input.bytes);
    if (text === null) {
      return leftOut(
        input.name,
        "Some of its characters can't be read, so a password could have been changed without you knowing. Export it again, and don't open it in a spreadsheet.",
      );
    }
    const trimmed = text.trimStart();

    if (lower.endsWith(".json") || trimmed.startsWith("{")) {
      if (trimmed.includes('"accounts"') && trimmed.includes('"vaults"')) {
        return await parseOnePassword1pux(input.bytes, input.name);
      }
      return parseBitwardenJson(text, input.name);
    }

    return parseCsvExport(text, input.name);
  } catch (problem) {
    if (problem instanceof TooMuchInFile) return leftOut(input.name, TOO_MUCH);
    return {
      source: "generic_csv",
      sourceLabel: "Unreadable file",
      fileName: input.name,
      items: [],
      warnings: [`Could not read "${input.name}". Check that it is an unencrypted .csv, .json or .1pux export.`],
    };
  }
}

export async function parseBrowserFiles(fileList: FileList | File[], open: OpenFiles): Promise<ParseResult[]> {
  const files = Array.from(fileList);
  const results: ParseResult[] = [];
  for (const file of files) {
    if (file.size > MAX_INPUT_FILE_BYTES) {
      results.push(leftOut(file.name, TOO_BIG));
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const key = await keyFor(bytes);
      results.push(open.has(key) ? repeatOf(file.name, key) : addToOpen(open, await parseVaultFile({ name: file.name, bytes }, key)));
    } catch {
      results.push({
        source: "generic_csv",
        sourceLabel: "Unreadable file",
        fileName: file.name,
        items: [],
        warnings: [`Could not read "${file.name}" from disk.`],
      });
    }
  }
  return results;
}
