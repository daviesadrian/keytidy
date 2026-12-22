import { CLOSURE_DIRECTORY } from "../../data/closureDirectory";
import type { ClosureEntry } from "../types";

const BY_DOMAIN = new Map<string, ClosureEntry>();
for (const entry of CLOSURE_DIRECTORY) {
  BY_DOMAIN.set(entry.domain.toLowerCase(), entry);
}

/**
 * Pure offline lookup against the bundled JustDeleteMe + UK official closure directory.
 * Never makes a network request.
 */
export function lookupClosureGuide(canonicalDomain: string): ClosureEntry | undefined {
  const clean = canonicalDomain.trim().toLowerCase();
  if (!clean) return undefined;

  const exact = BY_DOMAIN.get(clean);
  if (exact) return exact;

  // Try matching .co.uk -> .com fallback when brand uses a global account portal
  if (clean.endsWith(".co.uk")) {
    const comFallback = BY_DOMAIN.get(clean.replace(/\.co\.uk$/, ".com"));
    if (comFallback) return comFallback;
  }

  return undefined;
}

export function getClosureDirectoryCount(): number {
  return CLOSURE_DIRECTORY.length;
}
