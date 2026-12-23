export type ImportSource =
  | "1password_1pux"
  | "bitwarden_json"
  | "apple_csv"
  | "chrome_csv"
  | "firefox_csv"
  | "generic_csv"
  | "sample";

export type TriageAction = "keep" | "move" | "close_first" | "bin";

export type TriageTab = "duplicates" | "old_employer" | "junk_urls" | "everyday";

export type ClosureDifficulty = "easy" | "medium" | "hard" | "limited" | "impossible";

export interface ClosureEntry {
  domain: string;
  name: string;
  difficulty: ClosureDifficulty;
  url: string;
  notes?: string;
  ukOfficial?: boolean;
}

export interface VaultItem {
  /** Stable deterministic client-side ID for decision tracking (never contains raw password). */
  id: string;
  /** Original vault/item UUID where available (e.g. 1Password item UUID, Bitwarden item ID). */
  sourceItemId?: string;
  source: ImportSource;
  sourceLabel: string;
  sourceFileName: string;
  title: string;
  /** The name exactly as 1Password has it, when that isn't what's shown as the title. */
  sourceTitle?: string;
  url: string;
  canonicalDomain: string;
  username: string;
  emailDomain: string;
  vaultOrFolder: string;
  /** Truncated preview strictly for UI rendering. */
  notesPreview: string;
  hasTotp: boolean;
  updatedAt?: string;
  /**
   * Full untrimmed notes held strictly in memory for lossless export (e.g. 2FA backup codes).
   * NEVER written to localStorage or CLI scripts.
   */
  readonly _fullNotes?: string;
  /**
   * Raw password held strictly in memory for export round-trips and SHA-256 comparison.
   * NEVER written to localStorage, logs, or serialised decision state.
   */
  readonly _secretPassword?: string;
  /** Optional raw TOTP URI/secret held strictly in memory for lossless Bitwarden/Apple export. */
  readonly _secretTotp?: string;
  /** The folder or vault it was in, when the file named one. */
  readonly _folder?: string;
  /** Web addresses the original holds that a clean file has no place for. Only used to spot related logins. */
  readonly _moreUrls?: string[];
  /** Kinds of detail the original holds that a clean file has no place for, such as attachments. Names only. */
  readonly _extras?: string[];
  /** Optional original Bitwarden raw item object held strictly in memory for lossless JSON export. */
  readonly _rawBitwardenItem?: Record<string, unknown>;
}

export interface DecisionRecord {
  action: TriageAction;
  targetVault?: string;
  closedConfirmed?: boolean;
  /** For a bin, the files that were open when it was made. See choicesThatStand. */
  withFiles?: string[];
}

export interface ClassifiedItem {
  item: VaultItem;
  primaryTab: TriageTab;
  tabs: TriageTab[];
  duplicateGroupId?: string;
  duplicateCount: number;
  duplicatePasswordMatch?: "same_password" | "different_password" | "unknown";
  employerDomain?: string;
  junkReasons: string[];
  /** Number of OTHER distinct websites sharing this exact same password (cross-site reuse). */
  reusedAcrossSitesCount: number;
  /** Short offline weak-password reason when password is trivially crackable (e.g. under 10 chars or common). */
  weakPasswordReason?: string;
  closure?: ClosureEntry;
  /** Optional password fingerprint (first 16 hex chars of SHA-256, computed in memory only). */
  passwordFingerprint?: string;
}

export interface DuplicateGroup {
  groupId: string;
  canonicalDomain: string;
  username: string;
  items: ClassifiedItem[];
  allPasswordsIdentical: boolean;
}

export interface ClassificationResult {
  items: ClassifiedItem[];
  byTab: Record<TriageTab, ClassifiedItem[]>;
  duplicateGroups: DuplicateGroup[];
  detectedEmployerDomains: { domain: string; count: number }[];
  totalItems: number;
  totpCount: number;
  reusedAcrossSitesTotal: number;
  weakPasswordTotal: number;
}

export interface ParseResult {
  source: ImportSource;
  sourceLabel: string;
  fileName: string;
  items: VaultItem[];
  warnings: string[];
  /** Tells one file from another, so a newer export is never mixed up with an old one. Made from its name and everything in it. */
  fileKey?: string;
  /** The very same file is open already, so none of it is in here. */
  alreadyOpen?: boolean;
  /** How much text was in it, once it was unpacked. */
  textSize?: number;
  /** Shared collections from an organisation's Bitwarden export, kept as they are. */
  bitwardenCollections?: Record<string, unknown>[];
  bitwardenFolders?: { id: string; name: string }[];
  /** Non-login Bitwarden items (cards, identities, secure notes) preserved verbatim for lossless JSON export. */
  bitwardenPassthroughItems?: Record<string, unknown>[];
}

export interface TriageCounts {
  total: number;
  keep: number;
  move: number;
  close_first: number;
  bin: number;
  closeConfirmed: number;
  closePending: number;
}
