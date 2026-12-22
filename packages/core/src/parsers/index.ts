import type { ParseResult } from "../types";
import { fingerprintBytes, stableItemId } from "../utils/hash";
import { parseBitwardenJson } from "./bitwardenJson";
import { parseCsvExport } from "./csv";
import { parseOnePassword1pux } from "./onePassword1pux";

const MAX_INPUT_FILE_BYTES = 50 * 1024 * 1024; // 50 MB safety cap per dropped file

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

/**
 * Reads one export. Every login gets an id of its own, made from everything in the file and the login's place in it.
 * So the same login in two exports is always two rows, and binning one can never bin the other. The file's name isn't
 * part of it, so saved choices still come back if the file has been renamed.
 */
export async function parseVaultFile(input: NamedFileInput): Promise<ParseResult> {
  const result = await readVaultFile(input);
  const fileKey = stableItemId([await fingerprintBytes(input.bytes)]);
  return { ...result, fileKey, items: result.items.map((item, i) => ({ ...item, id: `${fileKey}_${i}` })) };
}

async function readVaultFile(input: NamedFileInput): Promise<ParseResult> {
  if (input.bytes.byteLength > MAX_INPUT_FILE_BYTES) {
    return {
      source: "generic_csv",
      sourceLabel: "File skipped",
      fileName: input.name,
      items: [],
      warnings: [`"${input.name}" exceeds the 50 MB per-file safety limit.`],
    };
  }

  try {
    const lower = input.name.toLowerCase();

    if (lower.endsWith(".1pux") || (input.bytes.length >= 2 && input.bytes[0] === 0x50 && input.bytes[1] === 0x4b)) {
      return await parseOnePassword1pux(input.bytes, input.name);
    }

    const text = decodeText(input.bytes);
    if (text === null) {
      return {
        source: "generic_csv",
        sourceLabel: "File left out",
        fileName: input.name,
        items: [],
        warnings: [
          `"${input.name}" was left out. Some of its characters can't be read, so a password could have been changed without you knowing. Export it again, and don't open it in a spreadsheet.`,
        ],
      };
    }
    const trimmed = text.trimStart();

    if (lower.endsWith(".json") || trimmed.startsWith("{")) {
      if (trimmed.includes('"accounts"') && trimmed.includes('"vaults"')) {
        return await parseOnePassword1pux(input.bytes, input.name);
      }
      return parseBitwardenJson(text, input.name);
    }

    return parseCsvExport(text, input.name);
  } catch {
    return {
      source: "generic_csv",
      sourceLabel: "Unreadable file",
      fileName: input.name,
      items: [],
      warnings: [`Could not read "${input.name}". Check that it is an unencrypted .csv, .json or .1pux export.`],
    };
  }
}

export async function parseBrowserFiles(fileList: FileList | File[]): Promise<ParseResult[]> {
  const files = Array.from(fileList);
  const results: ParseResult[] = [];
  for (const file of files) {
    if (file.size > MAX_INPUT_FILE_BYTES) {
      results.push({
        source: "generic_csv",
        sourceLabel: "File skipped",
        fileName: file.name,
        items: [],
        warnings: [`"${file.name}" exceeds the 50 MB per-file safety limit.`],
      });
      continue;
    }
    try {
      const buffer = await file.arrayBuffer();
      results.push(await parseVaultFile({ name: file.name, bytes: new Uint8Array(buffer) }));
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
