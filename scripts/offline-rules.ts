import { createHash } from "node:crypto";

/**
 * The page's whole security policy, written out again here on purpose. If someone loosens the one in
 * build-offline.ts, the two stop matching and the check fails.
 */
const policyFor = (scriptHash: string) =>
  `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; ` +
  `connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';`;

/** The only mentions of "location" allowed. Both are inside React, and neither sends the page anywhere. */
const REACT_LOCATIONS = [/typeof \w+\.contentWindow\.location\.href==="string"/, /\blocation:0,ctrlKey:0/];

/** The places React writes to innerHTML or sets a picture's address. Keytidy's own code never does either. */
const REACT_HTML = [
  /\w+\.innerHTML="<script><\\\/script>"/,
  /"innerHTML"in \w+\)\w+\.innerHTML=\w+;/,
  /\w+\.innerHTML="<svg>"\+\w+\.valueOf\(\)\.toString\(\)\+"<\/svg>"/,
  /\b(\w+)\.src&&\(\w+\.src=\1\.src\)/,
];

/** Ways a page could send something out, or go somewhere else. */
const BANNED: [RegExp, string][] = [
  [/fetch/i, "fetch"],
  [/XMLHttpRequest/, "XMLHttpRequest"],
  [/WebSocket|WebTransport|EventSource|RTCPeerConnection|sendBeacon/, "a live connection"],
  [/importScripts|serviceWorker|\bWorker\b|\bimport\s*\(/, "loading more code"],
  [/\blocation\b|\bnavigation\b/, "changing the page's address"],
  [/\.innerHTML\b|outerHTML|insertAdjacentHTML|HTMLUnsafe|createContextualFragment|DOMParser|dangerouslySetInnerHTML\s*:/, "turning text into part of the page"],
  [/\.src\s*=(?!=)|\[\s*["'`](href|src|action|innerHTML)["'`]\s*\]\s*=(?!=)|\.setAttribute(NS)?\(\s*["'`](?!value["'`]|oninput["'`])/, "setting an address by hand"],
  [/\bopen\s*[(:]|[.?]\s*open\b/, "opening a window"],
  [/\bImage\b/, "loading a picture"],
  [/\beval\s*\(|\bnew\s+Function\b|document\.write|srcdoc/, "running text as code"],
  [/\b(window|globalThis|self|top|parent|document)\s*(\?\.)?\s*\[/, "a hidden name on the window"],
  [/\.submit\b|requestSubmit|formAction\s*=/, "sending a form"],
  [/createElement\(\s*["'`](script|img|image|link|iframe|object|embed|video|audio|source|base|meta|form)["'`]/i, "adding something that loads"],
  [/\(\s*["'`](script|img|link|iframe|object|embed|video|audio|source|base|meta)["'`]\s*,\s*\{/, "drawing something that loads"],
];

// Put together from pieces, because the code scanner takes the whole thing for the start of a comment
const HTML_COMMENT = new RegExp("<!" + "--[^]*?--" + ">", "g");

/**
 * Lists everything wrong with a built page, or nothing if it passes. The security policy is what the browser enforces.
 * The word list is there because a policy can't stop a page going to another address. It catches the usual ways of doing
 * that by mistake, and it can't prove that code is safe. That still needs someone to read it.
 */
export function problemsIn(html: string): string[] {
  const problems: string[] = [];
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  if (scripts.length !== 1) return [`There should be one script, and there are ${scripts.length}.`];
  const [whole, attributes, code] = scripts[0]! as unknown as [string, string, string];
  if (attributes !== ' type="module"') problems.push("The script tag has changed.");

  const shell = html
    .replace(whole, () => "")
    .replace(HTML_COMMENT, "")
    .replace(/<style>[\s\S]*?<\/style>/g, "");
  const policies = [...shell.matchAll(/<meta\b[^>]*http-equiv[^>]*>/gi)].map((m) => m[0]);
  const hash = createHash("sha256").update(code, "utf8").digest("base64");
  if (policies.length !== 1 || policies[0] !== `<meta http-equiv="Content-Security-Policy" content="${policyFor(hash)}" />`) {
    problems.push("The security policy isn't exactly the one expected.");
  }
  if (/<(link|base|img|iframe|object|embed|form|video|audio|a)\b/i.test(shell)) {
    problems.push("Something in the page itself could load or link to another address.");
  }
  if (/@import|url\(\s*["']?(?!data:|#)/i.test(html.replace(whole, () => ""))) {
    problems.push("The styles load something from another address.");
  }

  const own = [...REACT_LOCATIONS, ...REACT_HTML].reduce((text, known) => text.replace(known, ""), code);
  for (const [pattern, what] of BANNED) if (pattern.test(own)) problems.push(`The code mentions ${what}.`);
  const links = own.match(/\.href\s*=(?!=)/g)?.length ?? 0;
  if (links > 1) problems.push("The code sets an address in more places than the download button.");
  return problems;
}
