/**
 * Pure-TypeScript FIPS 180-4 SHA-256 fallback used automatically when `crypto.subtle`
 * is unavailable (for example, opening `keytidy-offline.html` via `file://` in WebKit/Safari).
 */
const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** Every sum ends in `| 0`, which keeps it a whole number of 32 bits. Browsers are several times slower without it. */
export function sha256FallbackBytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667 | 0;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372 | 0;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f | 0;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab | 0;
  let h7 = 0x5be0cd19 | 0;

  const w = new Int32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + S0 + maj) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  ov.setInt32(0, h0, false);
  ov.setInt32(4, h1, false);
  ov.setInt32(8, h2, false);
  ov.setInt32(12, h3, false);
  ov.setInt32(16, h4, false);
  ov.setInt32(20, h5, false);
  ov.setInt32(24, h6, false);
  ov.setInt32(28, h7, false);
  return out;
}

/** SHA-256 as hex. Some browsers leave out the built-in one on a page opened from a file, so there's a spare. */
export async function fingerprintBytes(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  const print = subtle ? new Uint8Array(await subtle.digest("SHA-256", new Uint8Array(data))) : sha256FallbackBytes(data);
  return Array.from(print, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A fingerprint of some text, for when the answer is needed straight away. */
function printOf(text: string): string {
  const letters = /[\u0100-\uffff]/.test(text) ? new Uint16Array(text.length) : new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) letters[i] = text.charCodeAt(i);
  const print = Array.from(sha256FallbackBytes(new Uint8Array(letters.buffer)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${letters.BYTES_PER_ELEMENT}${print}`;
}

/** How the ids Keytidy makes for folders start. */
export const OUR_FOLDER = "kt-folder-";
/** The id for a new folder, made from its name, so two clean files only share one when the name's the same too. */
export const folderIdFor = (name: string): string => OUR_FOLDER + printOf(name).slice(0, 33);

const LONGEST_KEY = 500;

/**
 * What to file something from an export under, in a Map or a Set. Chrome looks up anything over 16,383 letters by its
 * length alone, so a few thousand of the same length take it minutes. Very long text goes under its fingerprint
 * instead, made longer than any text that's kept as it is, so the two can never be mixed up.
 */
export function keyOf(text: string): string {
  if (text.length <= LONGEST_KEY) return text;
  return printOf(text).padEnd(LONGEST_KEY + 1, "#");
}

/** The same list with any repeats left out. */
export function withoutRepeats<T>(list: T[], written: (one: T) => string): T[] {
  if (list.length < 2) return list;
  return [...new Map(list.map((one) => [keyOf(written(one)), one])).values()];
}
export const distinct = (texts: string[]): string[] => withoutRepeats(texts, (text) => text);

/** A short fingerprint for comparing passwords. It's only ever held in memory. */
export async function fingerprintPassword(password: string | undefined): Promise<string | undefined> {
  if (password === undefined || password === "") return undefined;
  return (await fingerprintBytes(new TextEncoder().encode(password))).slice(0, 16);
}

/**
 * Deterministic non-cryptographic ID for stable item tracking across coffee-break saves.
 * Never includes the raw password.
 */
export function stableItemId(parts: (string | number | undefined)[]): string {
  const input = parts.map((p) => String(p ?? "")).join("\u001f");
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `kt_${combined.toString(36)}`;
}

/** Validates that a URL uses an explicit safe http(s) scheme. */
export function isSafeHttpUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}
