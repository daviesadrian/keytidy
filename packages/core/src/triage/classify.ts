import { lookupClosureGuide } from "../closure/lookup";
import type {
  ClassificationResult,
  ClassifiedItem,
  DecisionRecord,
  DuplicateGroup,
  TriageCounts,
  TriageTab,
  VaultItem,
} from "../types";
import { detectJunkReasons, normalizeUsername, PERSONAL_EMAIL_DOMAINS } from "../utils/domain";
import { fingerprintPassword, keyOf } from "../utils/hash";
import { once } from "../utils/limits";

const WORK_VAULT_HINT = /\b(work|employer|company|corp|office|client|business|old job|former)\b/i;

const COMMON_WEAK_PASSWORDS = new Set([
  "password",
  "password1",
  "password123",
  "123456",
  "12345678",
  "123456789",
  "qwerty",
  "qwerty123",
  "letmein",
  "welcome",
  "admin",
  "admin123",
  "iloveyou",
  "abc123",
  "dev",
  "test",
  "changeme",
]);

function detectWeakPasswordReason(password: string | undefined): string | undefined {
  if (!password) return undefined;
  const lower = password.trim().toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) return "One of the most common passwords";
  if (password.length < 8) return "Short password, under 8 characters";
  if (password.length < 12 && /^\d+$/.test(password)) return "Password is only numbers";
  if (password.slice(1) === password.slice(0, -1)) return "Password is one character repeated";
  return undefined;
}

export interface ClassifyOptions {
  /** Extra employer email domains explicitly marked by the user as old work domains. */
  extraEmployerDomains?: string[];
  /** Email domains the user explicitly marked as personal (e.g. own freelance domain). */
  personalOverrideDomains?: string[];
}

export async function classifyVaultItems(
  rawItems: VaultItem[],
  options: ClassifyOptions = {},
): Promise<ClassificationResult> {
  const extraEmployer = new Set((options.extraEmployerDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean));
  const personalOverride = new Set(
    (options.personalOverrideDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean),
  );

  // Choices are stored by id, so two logins sharing one would be binned together. Stop instead of guessing.
  if (new Set(rawItems.map((i) => i.id)).size !== rawItems.length) throw new Error("Two logins have the same id");

  // 1. Compute in-memory SHA-256 fingerprints so raw passwords never leak into UI/state
  // All at once, because Safari takes seconds to do thousands one after another
  const inOrder = await Promise.all(rawItems.map((item) => fingerprintPassword(item._secretPassword)));
  const fingerprints = new Map(rawItems.map((item, i) => [item.id, inOrder[i]]));
  const fpToDomains = new Map<string, Set<string>>();
  for (const item of rawItems) {
    const fp = fingerprints.get(item.id);
    if (fp && item.canonicalDomain) {
      const domains = fpToDomains.get(fp) ?? new Set<string>();
      domains.add(keyOf(item.canonicalDomain));
      fpToDomains.set(fp, domains);
    }
  }

  // 2. Count non-personal email domains to auto-detect old employers / work accounts
  const domainCounts = new Map<string, number>();
  for (const item of rawItems) {
    const d = item.emailDomain.toLowerCase();
    if (!d || PERSONAL_EMAIL_DOMAINS.has(d) || personalOverride.has(d)) continue;
    domainCounts.set(d, (domainCounts.get(d) ?? 0) + 1);
  }

  const autoEmployerDomains = new Set<string>(extraEmployer);
  for (const [domain, count] of domainCounts.entries()) {
    if (count >= 2) autoEmployerDomains.add(domain);
  }

  // 3. Build duplicate buckets by canonicalDomain + normalizedUsername
  const dupBuckets = new Map<string, VaultItem[]>();
  for (const item of rawItems) {
    if (!item.canonicalDomain) continue;
    const key = `${keyOf(item.canonicalDomain)}\u001f${keyOf(normalizeUsername(item.username))}`;
    const bucket = dupBuckets.get(key) ?? [];
    bucket.push(item);
    dupBuckets.set(key, bucket);
  }

  const itemToDupGroup = new Map<
    string,
    { groupId: string; count: number; match: "same_password" | "different_password" | "unknown" }
  >();

  for (const [key, bucket] of dupBuckets.entries()) {
    if (bucket.length < 2) continue;
    const groupId = `dup_${key}`;
    const fps = bucket.map((i) => fingerprints.get(i.id)).filter((fp): fp is string => Boolean(fp));
    let match: "same_password" | "different_password" | "unknown" = "unknown";
    // Require EVERY entry in the duplicate group to have a non-empty identical password before calling it same_password
    if (fps.length === bucket.length) {
      match = new Set(fps).size === 1 ? "same_password" : "different_password";
    } else if (fps.length > 0) {
      // Some copies have a password and at least one is blank -> never treat as identical
      match = "different_password";
    }
    for (const item of bucket) {
      itemToDupGroup.set(item.id, { groupId, count: bucket.length, match });
    }
  }

  // 4. Classify every item into tabs
  const byTab: Record<TriageTab, ClassifiedItem[]> = {
    duplicates: [],
    old_employer: [],
    junk_urls: [],
    everyday: [],
  };

  const classified: ClassifiedItem[] = rawItems.map((item) => {
    const dupInfo = itemToDupGroup.get(item.id);
    const junkReasons = detectJunkReasons(item.url, item.username, item.title);

    const isEmployerEmail = Boolean(item.emailDomain && autoEmployerDomains.has(item.emailDomain.toLowerCase()));
    const isEmployerVault =
      WORK_VAULT_HINT.test(item.vaultOrFolder) &&
      (!item.emailDomain || !personalOverride.has(item.emailDomain.toLowerCase()));
    const employerDomain = isEmployerEmail
      ? item.emailDomain.toLowerCase()
      : isEmployerVault
        ? item.vaultOrFolder
        : undefined;

    const tabs: TriageTab[] = [];
    if (dupInfo) tabs.push("duplicates");
    if (employerDomain) tabs.push("old_employer");
    if (junkReasons.length > 0) tabs.push("junk_urls");
    if (tabs.length === 0) tabs.push("everyday");

    // Primary tab order matches natural cleanup flow
    const primaryTab: TriageTab = tabs[0]!;
    const closure = lookupClosureGuide(item.canonicalDomain);

    const fp = fingerprints.get(item.id);
    const sharedDomains = fp ? fpToDomains.get(fp) : undefined;
    const reusedAcrossSitesCount =
      sharedDomains && sharedDomains.size > 1 ? sharedDomains.size - 1 : 0;
    const weakPasswordReason = detectWeakPasswordReason(item._secretPassword);

    const entry: ClassifiedItem = {
      item,
      primaryTab,
      tabs,
      duplicateGroupId: dupInfo?.groupId,
      duplicateCount: dupInfo?.count ?? 1,
      duplicatePasswordMatch: dupInfo?.match,
      employerDomain,
      junkReasons,
      reusedAcrossSitesCount,
      weakPasswordReason,
      closure,
      passwordFingerprint: fp,
    };

    for (const t of tabs) {
      byTab[t].push(entry);
    }

    return entry;
  });

  // Sort duplicates so matching groups stay together nicely. localeCompare can take minutes over two odd names.
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const usernameOf = once((ci: ClassifiedItem) => normalizeUsername(ci.item.username));
  byTab.duplicates.sort(
    (a, b) =>
      compare(a.item.canonicalDomain, b.item.canonicalDomain) ||
      compare(usernameOf(a), usernameOf(b)) ||
      a.item.username.length - b.item.username.length || // so "sam" is kept over "Sam " when nothing else is different
      compare(b.item.username, a.item.username),
  );

  const duplicateGroupMap = new Map<string, DuplicateGroup>();
  for (const ci of byTab.duplicates) {
    if (!ci.duplicateGroupId) continue;
    const existing = duplicateGroupMap.get(ci.duplicateGroupId);
    if (existing) {
      existing.items.push(ci);
    } else {
      duplicateGroupMap.set(ci.duplicateGroupId, {
        groupId: ci.duplicateGroupId,
        canonicalDomain: ci.item.canonicalDomain,
        username: ci.item.username,
        items: [ci],
        allPasswordsIdentical: ci.duplicatePasswordMatch === "same_password",
      });
    }
  }

  const detectedEmployerDomains = Array.from(domainCounts.entries())
    .filter(([domain]) => autoEmployerDomains.has(domain))
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count);

  return {
    items: classified,
    byTab,
    duplicateGroups: Array.from(duplicateGroupMap.values()),
    detectedEmployerDomains,
    totalItems: rawItems.length,
    totpCount: rawItems.filter((i) => i.hasTotp).length,
    reusedAcrossSitesTotal: classified.filter((c) => c.reusedAcrossSitesCount > 0).length,
    weakPasswordTotal: classified.filter((c) => Boolean(c.weakPasswordReason)).length,
  };
}

export function computeTriageCounts(
  items: ClassifiedItem[],
  decisions: Record<string, DecisionRecord>,
): TriageCounts {
  let keep = 0;
  let move = 0;
  let close_first = 0;
  let bin = 0;
  let closeConfirmed = 0;

  for (const ci of items) {
    const d = decisions[ci.item.id];
    const action = d?.action ?? "keep";
    if (action === "keep") keep++;
    else if (action === "move") move++;
    else if (action === "close_first") {
      close_first++;
      if (d?.closedConfirmed) closeConfirmed++;
    } else if (action === "bin") bin++;
  }

  return {
    total: items.length,
    keep,
    move,
    close_first,
    bin,
    closeConfirmed,
    closePending: close_first - closeConfirmed,
  };
}
