/** These go for one file, and for all the ones that are open together. */

/** More than anybody has, but few enough that the page can sort them without freezing. */
export const MOST_LOGINS = 20_000;
export const MOST_ADDRESSES = 40_000;
export const MOST_COLUMNS = 500;
/** How many boxes a file can have, filled in or not. Safari can need 500 bytes for each one, and 20,000 real logins have under 1.4 million. */
export const MOST_BOXES = 1_500_000;
/** How much text there can be. That's about 20,000 ordinary logins. */
export const MOST_TEXT_MB = 25;
export const MOST_TEXT = MOST_TEXT_MB * 1024 * 1024;
/** One folder can hold every login, so a very long name would be read thousands of times over. */
export const LONGEST_FOLDER = 2000;
export const LONGEST_ID = 200;
/** The things in a file have short names, such as "username". Chrome is very slow with thousands of long ones. */
const LONGEST_NAME = 1000;
/** How many boxes inside boxes a file can have. Real exports have fewer than ten. */
const DEEPEST = 100;

/** Thrown when a file holds far more than a password file should. */
export class TooMuchInFile extends Error {}

export function checkCount(count: number, most = MOST_LOGINS): void {
  if (count > most) throw new TooMuchInFile();
}

/** JSON.parse, but a file that would freeze or crash the page is turned away. */
export function readJson(text: string, most = MOST_BOXES): unknown {
  let depth = 0;
  let boxes = 0;
  let inText = false;
  let from = 0;
  let last = 0; // how long the last piece of text was
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inText) {
      if (ch === "\\") i++;
      else if (ch === '"') {
        inText = false;
        last = i - from;
      }
    } else if (ch === '"') {
      inText = true;
      from = i + 1;
    } else if (ch === ":") checkCount(last, LONGEST_NAME);
    else if (ch === ",") checkCount(++boxes, most);
    else if (ch === "{" || ch === "[") {
      checkCount(++boxes, most);
      checkCount(++depth, DEEPEST);
    } else if (ch === "}" || ch === "]") depth--;
  }
  return JSON.parse(text);
}

/**
 * How much comparing one job can do. A real vault needs a tiny part of it. When it runs out Keytidy can't be sure about
 * the logins that are left, so they stay where they are.
 */
export class Effort {
  private left = 10_000_000;

  spend(amount: number): boolean {
    if (amount > this.left) return false;
    this.left -= amount;
    return true;
  }
}

/** Works something out once for each login, because it's needed again every time two are compared. */
export function once<K extends object, T>(work: (item: K) => T): (item: K) => T {
  const done = new WeakMap<K, { answer: T }>();
  return (item) => {
    const known = done.get(item) ?? { answer: work(item) };
    done.set(item, known);
    return known.answer;
  };
}

/** The same answer as whole.includes(part), which crawls on text made to trip it up. This reads each of them once. */
export function contains(whole: string, part: string): boolean {
  const back = new Int32Array(part.length); // how much of `part` still matches after a letter that doesn't
  for (let i = 1, same = 0; i < part.length; i++) {
    while (same > 0 && part.charCodeAt(i) !== part.charCodeAt(same)) same = back[same - 1]!;
    if (part.charCodeAt(i) === part.charCodeAt(same)) same++;
    back[i] = same;
  }
  for (let i = 0, same = 0; i < whole.length && same < part.length; i++) {
    while (same > 0 && whole.charCodeAt(i) !== part.charCodeAt(same)) same = back[same - 1]!;
    if (whole.charCodeAt(i) === part.charCodeAt(same)) same++;
    if (same === part.length) return true;
  }
  return part === "";
}

/** Adds to the list kept under this name, or starts one. */
export function addTo<T>(lists: Map<string, T[]>, name: string, value: T): void {
  const list = lists.get(name);
  if (list) list.push(value);
  else lists.set(name, [value]);
}
