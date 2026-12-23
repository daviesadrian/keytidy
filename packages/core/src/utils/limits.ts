/** More than anybody has, but few enough that the page can sort them without freezing. */
export const MOST_LOGINS = 20_000;
export const MOST_ADDRESSES = 100_000;
export const MOST_COLUMNS = 500;
/** How many boxes inside boxes a file can have. Real exports have fewer than ten. */
const DEEPEST = 100;

/** Thrown when a file holds far more than a password file should. */
export class TooMuchInFile extends Error {}

export function checkCount(count: number, most = MOST_LOGINS): void {
  if (count > most) throw new TooMuchInFile();
}

/** JSON.parse, but a file with thousands of boxes inside boxes is turned away, because it would crash the page later on. */
export function readJson(text: string): unknown {
  let depth = 0;
  let inText = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inText) {
      if (ch === "\\") i++;
      else if (ch === '"') inText = false;
    } else if (ch === '"') inText = true;
    else if (ch === "{" || ch === "[") checkCount(++depth, DEEPEST);
    else if (ch === "}" || ch === "]") depth--;
  }
  return JSON.parse(text);
}

/** Adds to the list kept under this name, or starts one. */
export function addTo<T>(lists: Map<string, T[]>, name: string, value: T): void {
  const list = lists.get(name);
  if (list) list.push(value);
  else lists.set(name, [value]);
}
