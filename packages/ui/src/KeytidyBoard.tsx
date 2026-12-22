import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  choicesThatStand,
  classifyVaultItems,
  computeTriageCounts,
  createSampleDemoVault,
  describeExtras,
  exportBitwardenJson,
  exportCleanCsv,
  exportCloseFirstChecklistHtml,
  exportOnePasswordCliScript,
  isSafeHttpUrl,
  parseBrowserFiles,
  parseStoredDecisions,
  planCopyBins,
  planJunkBins,
  recordChoices,
  serializeDecisions,
  whatIsLeftOut,
  type ClassificationResult,
  type ClassifiedItem,
  type DecisionRecord,
  type ParseResult,
  type TriageAction,
  type TriageTab,
  type VaultItem,
} from "../../core/src/index";
import {
  BriefcaseIcon,
  CheckIcon,
  CloseXIcon,
  DoorOutIcon,
  DownloadIcon,
  ExternalIcon,
  FolderMoveIcon,
  GitHubIcon,
  HelpCircleIcon,
  KeyIcon,
  LayersIcon,
  SearchIcon,
  ShieldLockIcon,
  SparkleBroomIcon,
  UndoIcon,
  UploadIcon,
  WifiOffIcon,
} from "./icons";

const DECISIONS_STORAGE_ID = "keytidy_decisions_v1";

const EXPORT_GUIDES = [
  {
    id: "chrome",
    label: "Google / Chrome",
    steps: [
      "Go to passwords.google.com and choose Settings.",
      "Beside Export passwords, choose Download file.",
      "Drop the .csv file above.",
    ],
    tip: "Brave is much the same. In Edge, open the menu, choose Passwords, then the three dots and Export passwords.",
  },
  {
    id: "apple",
    label: "Apple Passwords",
    steps: [
      "Open the Passwords app on your Mac.",
      "In the menu bar, choose File, then Export All Passwords to File.",
      "Drop the .csv file above. Your 2FA codes come with it.",
    ],
    tip: "Save the file somewhere that doesn't copy itself to iCloud. To put your clean file back, choose File, then Import Passwords from File.",
  },
  {
    id: "bitwarden",
    label: "Bitwarden",
    steps: [
      "In the web vault, choose Settings, then Export. In the desktop app, choose Export in the menu bar.",
      "Pick .json, not the encrypted one, so your 2FA codes, cards, notes and passkeys come with it.",
      "Drop the .json file above.",
    ],
    tip: "Importing adds to your vault and doesn't replace it. If you only binned a few, delete those in Bitwarden by hand. To start clean, save a backup and a .zip with attachments, empty your vault, import your clean file, then check it.",
  },
  {
    id: "1password",
    label: "1Password",
    steps: [
      "In the 1Password desktop app, choose File, then Export, and pick your account.",
      "Choose 1PUX, which holds more than the CSV.",
      "Drop the .1pux file above. To tidy up inside 1Password, save the 1Password script at the end. It only shows you the plan until you tell it to go ahead.",
    ],
    tip: "Moving other logins into 1Password? Save the Apple CSV, then in 1Password choose File, Import and Safari. It can't open a plain Bitwarden .json. Check your 2FA codes came across before you delete anything.",
  },
  {
    id: "other",
    label: "LastPass / Proton / Other",
    steps: [
      "Look for Export in the settings and choose CSV. Keytidy reads the CSV from LastPass, Dashlane, Firefox, NordPass and Proton Pass.",
      "Drop the .csv file above. Add your Chrome or Apple export too, and Keytidy will find copies across them.",
      "Go through the piles, then save the clean file that suits your new password manager.",
    ],
    tip: "Keytidy leaves out any file it can't read safely, and tells you why. Check your logins work in the new app before you delete the old one.",
  },
] as const;

const TAB_META: { id: TriageTab; label: string; desc: string }[] = [
  { id: "duplicates", label: "Duplicates", desc: "Same site & username across imports" },
  { id: "old_employer", label: "Old Employer", desc: "Past work email & company vaults" },
  { id: "junk_urls", label: "Junk URLs", desc: "Sign up, reset & test addresses" },
  { id: "everyday", label: "Everyday", desc: "Active logins & forgotten trials" },
];

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** An old and a new export often hold the same cards and notes. Only exact repeats are dropped. */
function withoutRepeats(list: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...new Map(list.map((one) => [JSON.stringify(one), one])).values()];
}

/** Says what else is in a login, so nobody bins a passkey without knowing. */
function AlsoHolds({ item }: { item: VaultItem }) {
  const extras = describeExtras(item);
  if (item._fullNotes?.trim()) extras.unshift("notes");
  return extras.length > 0 ? <span className="kt-tag">Also holds {extras.join(", ")}</span> : null;
}

function LeftOut({ things }: { things: string[] }) {
  return things.length > 0 ? <p className="kt-left-out">Won't hold {things.join(", ")}.</p> : null;
}

const markedRow = (list: HTMLElement | null) => list?.querySelector<HTMLElement>('.kt-row[data-focused="true"]');

/** True when the top of a row, where its name is, can really be seen and nothing is covering it. */
function isOnScreen(row: HTMLElement): boolean {
  const { left, top, height } = row.getBoundingClientRect();
  return [8, Math.min(height - 8, 44)].every((down) => {
    const there = document.elementFromPoint(left + 24, top + down);
    return there !== null && row.contains(there);
  });
}

function monogramFor(title: string, domain: string): string {
  const source = (domain || title || "?").replace(/^www\./, "").trim();
  return source.slice(0, 2).toUpperCase();
}

function isSafeDownloadHref(href: string | undefined): boolean {
  if (!href) return false;
  return /^(\/|https?:\/\/)/i.test(href.trim());
}

export interface KeytidyBoardProps {
  /** Initial mode: "sample" on the public marketing page, "local" inside keytidy-offline.html. */
  initialMode?: "sample" | "local";
  /** True when compiled inside standalone keytidy-offline.html with CSP connect-src 'none'. */
  standaloneOffline?: boolean;
  /** Optional href to download keytidy-offline.html when embedded on the website. */
  offlineDownloadHref?: string;
  /** Optional public GitHub repository URL for the top-bar GitHub icon link. */
  githubRepoUrl?: string;
  /** Optional in-page anchor (e.g. "#journeys") for the "How to use" quick button. */
  helpHref?: string;
}

export default function KeytidyBoard({
  initialMode = "sample",
  standaloneOffline = false,
  offlineDownloadHref,
  githubRepoUrl = "https://github.com/daviesadrian/keytidy",
  helpHref,
}: KeytidyBoardProps) {
  const [mode, setMode] = useState<"sample" | "local">(initialMode);
  const [sampleItems] = useState<VaultItem[]>(() => createSampleDemoVault());
  const [localItems, setLocalItems] = useState<VaultItem[]>([]);
  const [bitwardenFolders, setBitwardenFolders] = useState<{ id: string; name: string }[]>([]);
  const [bitwardenPassthrough, setBitwardenPassthrough] = useState<Record<string, unknown>[]>([]);
  const [bitwardenCollections, setBitwardenCollections] = useState<Record<string, unknown>[]>([]);
  const [loadedFiles, setLoadedFiles] = useState<{ key?: string; name: string; count: number; label: string }[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [exportNotice, setExportNotice] = useState<string>("");

  const [classification, setClassification] = useState<ClassificationResult | null>(null);
  const [classifyError, setClassifyError] = useState<string>("");
  const [activeTab, setActiveTab] = useState<TriageTab>("duplicates");
  const [search, setSearch] = useState("");

  // Separate decision state so sample clicks never leak into saved local decisions
  const [sampleDecisions, setSampleDecisions] = useState<Record<string, DecisionRecord>>({});
  const [localDecisions, setLocalDecisions] = useState<Record<string, DecisionRecord>>({});
  const [undoStack, setUndoStack] = useState<Record<string, DecisionRecord>[]>([]);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const [showTrustInfo, setShowTrustInfo] = useState(false);
  const [showGuide, setShowGuide] = useState(standaloneOffline);
  const [guideTab, setGuideTab] = useState<(typeof EXPORT_GUIDES)[number]["id"]>("chrome");
  const [dragging, setDragging] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [extraEmployerInput, setExtraEmployerInput] = useState("");
  const [extraEmployers, setExtraEmployers] = useState<string[]>([]);
  const [defaultMoveVault, setDefaultMoveVault] = useState("Old Employer Archive");
  const [risksOnly, setRisksOnly] = useState(false);
  const [isOfflineNow, setIsOfflineNow] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const movedByKey = useRef(false);
  const fileKeys = useRef(new Set<string>()); // kept outside of state, so two drops at once can't add the same file twice

  // Live air-gap detector (inspired by CyberChef & local-first web utilities)
  useEffect(() => {
    const syncOnline = () => {
      if (typeof navigator !== "undefined") setIsOfflineNow(navigator.onLine === false);
    };
    syncOnline();
    window.addEventListener("offline", syncOnline);
    window.addEventListener("online", syncOnline);
    return () => {
      window.removeEventListener("offline", syncOnline);
      window.removeEventListener("online", syncOnline);
    };
  }, []);

  const activeItems = mode === "sample" ? sampleItems : localItems;
  const openFiles = useMemo(() => new Set(loadedFiles.flatMap((f) => f.key ?? [])), [loadedFiles]);
  const { standing, onHold } = useMemo(() => choicesThatStand(localDecisions, openFiles), [localDecisions, openFiles]);
  const onHoldCount = localItems.filter((item) => onHold.has(item.id)).length;
  const decisions = mode === "sample" ? sampleDecisions : standing;
  const otherItems = mode === "local" ? bitwardenPassthrough : [];
  const setActiveDecisions = mode === "sample" ? setSampleDecisions : setLocalDecisions;

  // Load saved decision IDs (never passwords) strictly into local mode
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(DECISIONS_STORAGE_ID);
      if (raw) setLocalDecisions(parseStoredDecisions(raw));
    } catch {
      /* storage unavailable */
    }
  }, []);

  // Auto-save decision IDs only in local mode
  useEffect(() => {
    if (mode !== "local" || localItems.length === 0) return;
    try {
      window.localStorage.setItem(DECISIONS_STORAGE_ID, serializeDecisions(localDecisions));
    } catch {
      /* quota or private mode */
    }
  }, [localDecisions, mode, localItems.length]);

  // Classify items asynchronously (computes in-memory SHA-256 hashes with pure-TS fallback)
  useEffect(() => {
    let cancelled = false;
    setClassifyError("");
    classifyVaultItems(activeItems, { extraEmployerDomains: extraEmployers })
      .then((res) => {
        if (!cancelled) setClassification(res);
      })
      .catch(() => {
        if (!cancelled) setClassifyError("Could not classify these items in this browser. Try reloading the page.");
      });
    return () => {
      cancelled = true;
    };
  }, [activeItems, extraEmployers]);

  const counts = useMemo(
    () => computeTriageCounts(classification?.items ?? [], decisions),
    [classification, decisions],
  );

  const visibleItems: ClassifiedItem[] = useMemo(() => {
    if (!classification) return [];
    const base = risksOnly
      ? classification.items.filter((ci) => ci.reusedAcrossSitesCount > 0 || Boolean(ci.weakPasswordReason))
      : activeTab === "duplicates"
        ? classification.duplicateGroups.flatMap((g) => g.items) // the order they're drawn in, so the arrow keys follow it
        : classification.byTab[activeTab];
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (ci) =>
        ci.item.title.toLowerCase().includes(q) ||
        ci.item.canonicalDomain.toLowerCase().includes(q) ||
        ci.item.username.toLowerCase().includes(q) ||
        ci.item.vaultOrFolder.toLowerCase().includes(q) ||
        ci.item.sourceLabel.toLowerCase().includes(q),
    );
  }, [classification, activeTab, search, risksOnly]);

  const visibleIndex = useMemo(() => new Map(visibleItems.map((ci, i) => [ci.item.id, i])), [visibleItems]);

  const totalRiskCount = useMemo(() => {
    if (!classification) return 0;
    return classification.items.filter((ci) => ci.reusedAcrossSitesCount > 0 || Boolean(ci.weakPasswordReason)).length;
  }, [classification]);

  useEffect(() => {
    setFocusedIndex(0);
  }, [activeTab, search, mode, risksOnly, classification]);

  // Clear undo stack when switching between sample and local modes
  useEffect(() => {
    setUndoStack([]);
    setExportNotice("");
  }, [mode]);

  const applyBatchDecisions = useCallback(
    (choices: Record<string, DecisionRecord>, recordUndo = true) => {
      setActiveDecisions((prev) => {
        if (recordUndo) setUndoStack((stack) => [...stack.slice(-19), prev]);
        return recordChoices(prev, choices, mode === "local" ? openFiles : new Set());
      });
    },
    [setActiveDecisions, mode, openFiles],
  );

  const applyDecision = useCallback(
    (id: string, choice: DecisionRecord, recordUndo = true) => applyBatchDecisions({ [id]: choice }, recordUndo),
    [applyBatchDecisions],
  );

  const undoLast = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const previous = stack[stack.length - 1]!;
      setActiveDecisions(previous);
      return stack.slice(0, -1);
    });
  }, [setActiveDecisions]);

  // When a key moves the marked row, bring it into view, so nobody makes a choice about a login they can't see
  useEffect(() => {
    if (!movedByKey.current) return;
    movedByKey.current = false;
    markedRow(listRef.current)?.scrollIntoView({ block: "nearest" });
  }, [focusedIndex]);

  // Keyboard shortcuts for fast calm triage
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      const tab = TAB_META[Number(key) - 1];
      if (/^[1-4]$/.test(key) && tab) {
        setRisksOnly(false);
        setActiveTab(tab.id);
        return;
      }
      if (key === "z") {
        e.preventDefault();
        undoLast();
        return;
      }

      if (visibleItems.length === 0) return;

      if (e.key === "ArrowDown" || key === "j") {
        e.preventDefault();
        movedByKey.current = true;
        setFocusedIndex((i) => Math.min(i + 1, visibleItems.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        movedByKey.current = true;
        setFocusedIndex((i) => Math.max(i - 1, 0));
      } else if (["k", "m", "c", "b"].includes(key)) {
        const current = visibleItems[focusedIndex];
        const row = markedRow(listRef.current);
        if (!current || !row) return;
        e.preventDefault();
        if (e.repeat) return; // holding a key down is never a choice
        if (!isOnScreen(row)) {
          row.scrollIntoView({ block: "center" });
          return;
        }
        const actionMap: Record<string, TriageAction> = {
          k: "keep",
          m: "move",
          c: "close_first",
          b: "bin",
        };
        const action = actionMap[key]!;
        applyDecision(current.item.id, {
          action,
          ...(action === "move" ? { targetVault: defaultMoveVault } : {}),
        });
        movedByKey.current = true;
        setFocusedIndex((i) => Math.min(i + 1, visibleItems.length - 1));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleItems, focusedIndex, applyDecision, undoLast, defaultMoveVault]);

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    try {
      const results = await parseBrowserFiles(files);
      const fresh: ParseResult[] = [];
      const addedWarnings: string[] = [];
      const seen = fileKeys.current;
      for (const r of results) {
        // The same file twice would only double every login
        if (r.items.length > 0 && r.fileKey && seen.has(r.fileKey)) {
          addedWarnings.push(`"${r.fileName}" has the same logins as a file that's already loaded, so it wasn't added again.`);
          continue;
        }
        if (r.items.length > 0 && r.fileKey) seen.add(r.fileKey);
        fresh.push(r);
        addedWarnings.push(...r.warnings);
      }
      const now = choicesThatStand(localDecisions, new Set(seen)).standing;
      const restored = [...localItems.filter((item) => !standing[item.id]), ...fresh.flatMap((r) => r.items)].filter((item) => now[item.id]).length;
      if (restored > 0) {
        addedWarnings.push(
          `You've sorted ${restored === 1 ? "one" : "some"} of these before, so ${restored} of your choices ${restored === 1 ? "is" : "are"} back. Check them before you save.`,
        );
      }

      setLocalItems((prev) => [...prev, ...fresh.flatMap((r) => r.items)]);
      setLoadedFiles((prev) => [
        ...prev,
        ...fresh.filter((r) => r.items.length > 0).map((r) => ({ key: r.fileKey, name: r.fileName, count: r.items.length, label: r.sourceLabel })),
      ]);
      setWarnings((prev) => [...prev, ...addedWarnings]);
      setBitwardenFolders((prev) => [...prev, ...fresh.flatMap((r) => r.bitwardenFolders ?? [])]);
      setBitwardenPassthrough((prev) => withoutRepeats([...prev, ...fresh.flatMap((r) => r.bitwardenPassthroughItems ?? [])]));
      setBitwardenCollections((prev) => withoutRepeats([...prev, ...fresh.flatMap((r) => r.bitwardenCollections ?? [])]));
      setMode("local");
      setShowGuide(false);
    } catch {
      setWarnings((prev) => [...prev, "Could not read one of the selected files. Try exporting unencrypted .csv, .json or .1pux."]);
    }
  };

  // A file dropped beside the box would otherwise open in the browser and close Keytidy
  useEffect(() => {
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented) return; // the box has already taken it
      e.preventDefault();
      if (e.dataTransfer?.files.length) void handleFiles(e.dataTransfer.files);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  });

  const wipeSession = () => {
    fileKeys.current.clear();
    setLocalItems([]);
    setLoadedFiles([]);
    setWarnings([]);
    setBitwardenFolders([]);
    setBitwardenPassthrough([]);
    setBitwardenCollections([]);
    setLocalDecisions({});
    setUndoStack([]);
    setShowReview(false);
    setExportNotice("");
    try {
      window.localStorage.removeItem(DECISIONS_STORAGE_ID);
    } catch {
      /* ignore */
    }
  };

  // One tap only ever bins a login when another one being kept holds everything it does
  const copyPlan = useMemo(() => planCopyBins(classification?.duplicateGroups ?? [], decisions), [classification, decisions]);
  const junkPlan = useMemo(
    () => (classification ? planJunkBins(classification, decisions) : { bins: [], heldBack: 0 }),
    [classification, decisions],
  );
  const binThese = (ids: string[]) => {
    if (ids.length > 0) applyBatchDecisions(Object.fromEntries(ids.map((id) => [id, { action: "bin" as const }])));
  };

  // Only the ones without a choice yet, so it never undoes a Bin or a Close first
  const undecidedAt = (domain: string) =>
    (classification?.byTab.old_employer ?? []).filter((ci) => ci.employerDomain === domain && !decisions[ci.item.id]);
  const moveEmployerDomain = (domain: string) => {
    const move = { action: "move" as const, targetVault: defaultMoveVault };
    applyBatchDecisions(Object.fromEntries(undecidedAt(domain).map((ci) => [ci.item.id, move])));
  };

  const addCustomEmployer = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = extraEmployerInput.trim().toLowerCase().replace(/^@/, "");
    if (!cleaned || !cleaned.includes(".")) return;
    if (!extraEmployers.includes(cleaned)) {
      setExtraEmployers((prev) => [...prev, cleaned]);
    }
    setExtraEmployerInput("");
  };

  const activeGuide = EXPORT_GUIDES.find((g) => g.id === guideTab) ?? EXPORT_GUIDES[0];
  const safeOfflineHref = isSafeDownloadHref(offlineDownloadHref) ? offlineDownloadHref : undefined;

  // Live DaisyDisk-inspired cleanliness meter (tracks resolved clutter across duplicates, old employer & junk)
  const vaultHealth = useMemo(() => {
    if (!classification || classification.totalItems === 0) {
      return { tidyPct: 100, keepPct: 100, movePct: 0, closePct: 0, binPct: 0, resolvedClutter: 0, totalClutter: 0 };
    }
    const clutterIds = new Set<string>();
    for (const g of classification.duplicateGroups) {
      for (let i = 1; i < g.items.length; i++) clutterIds.add(g.items[i]!.item.id);
    }
    for (const ci of classification.byTab.old_employer) clutterIds.add(ci.item.id);
    for (const ci of classification.byTab.junk_urls) clutterIds.add(ci.item.id);

    let resolved = 0;
    for (const id of clutterIds) {
      if (decisions[id] && decisions[id]!.action !== "keep") resolved++;
    }
    const total = classification.totalItems;
    const baseClean = Math.max(0, total - clutterIds.size);
    const tidyPct = Math.round(((baseClean + resolved) / total) * 100);
    return {
      tidyPct,
      keepPct: Math.round((counts.keep / total) * 100),
      movePct: Math.round((counts.move / total) * 100),
      closePct: Math.round((counts.close_first / total) * 100),
      binPct: Math.round((counts.bin / total) * 100),
      resolvedClutter: resolved,
      totalClutter: clutterIds.size,
    };
  }, [classification, decisions, counts]);

  // Grouped duplicate stacks for the Duplicates tab
  const visibleDuplicateGroups = useMemo(() => {
    if (!classification || activeTab !== "duplicates") return [];
    const visibleIdSet = new Set(visibleItems.map((ci) => ci.item.id));
    return classification.duplicateGroups
      .map((g) => ({ ...g, items: g.items.filter((ci) => visibleIdSet.has(ci.item.id)) }))
      .filter((g) => g.items.length > 0);
  }, [classification, activeTab, visibleItems]);

  const tabIcon = (tab: TriageTab) => {
    if (tab === "duplicates") return <LayersIcon size={15} />;
    if (tab === "old_employer") return <BriefcaseIcon size={15} />;
    if (tab === "junk_urls") return <SparkleBroomIcon size={15} />;
    return <KeyIcon size={15} />;
  };

  return (
    <div className="kt-root" role="region" aria-label="Keytidy password and account triage board">
      {/* Top mode switcher + live zero-network trust badge */}
      <div className="kt-topbar">
        <div className="kt-mode-group" role="tablist" aria-label="Board data source">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "sample"}
            data-active={mode === "sample"}
            className="kt-mode-btn"
            onClick={() => setMode("sample")}
          >
            Sample mess (48 accounts)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "local"}
            data-active={mode === "local"}
            className="kt-mode-btn"
            onClick={() => setMode("local")}
          >
            <UploadIcon size={14} />
            My files{localItems.length > 0 ? ` (${localItems.length})` : " (100% local)"}
          </button>
        </div>

        <div className="kt-topbar-right">
          <button
            type="button"
            className="kt-trust-pill"
            data-airgapped={isOfflineNow}
            aria-expanded={showTrustInfo}
            onClick={() => setShowTrustInfo((v) => !v)}
          >
            {isOfflineNow || standaloneOffline ? <WifiOffIcon size={14} /> : <ShieldLockIcon size={14} />}
            {isOfflineNow
              ? "Your Wi-Fi is off"
              : standaloneOffline
                ? "Works offline · Nothing sent"
                : "Nothing recorded · Stays on your device"}
          </button>

          {helpHref && /^#[a-z0-9_-]+$/i.test(helpHref) ? (
            <a href={helpHref} className="kt-help-pill">
              <HelpCircleIcon size={14} />
              How to use
            </a>
          ) : (
            <button
              type="button"
              className="kt-help-pill"
              onClick={() => {
                setMode("local");
                setShowGuide((v) => !v);
              }}
            >
              <HelpCircleIcon size={14} />
              How to use
            </button>
          )}

          {isSafeHttpUrl(githubRepoUrl) && (
            <a
              href={githubRepoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="kt-github-btn"
              title="Open Keytidy source code & guides on GitHub"
              aria-label="Open Keytidy on GitHub"
            >
              <GitHubIcon size={17} />
            </a>
          )}
        </div>
      </div>

      {/* Friendly directional nudge in Sample Mode pointing straight to My Files */}
      {mode === "sample" && (
        <div className="kt-start-nudge">
          <div className="kt-start-nudge-left">
            <span className="kt-arrow-badge" aria-hidden="true">↑</span>
            <span>
              <strong>Ready to tidy your own passwords?</strong> Tap <strong>My files (100% local)</strong> above to drop exports from Google, Apple, Bitwarden, 1Password or others. We'll show you how, and nothing leaves your device.
            </span>
          </div>
          <button
            type="button"
            className="kt-btn-lime"
            style={{ minHeight: 38, padding: "6px 14px", fontSize: 13 }}
            onClick={() => {
              setMode("local");
              setShowGuide(true);
            }}
          >
            Open my files →
          </button>
        </div>
      )}

      {showTrustInfo && (
        <div className="kt-trust-banner">
          <div>
            <strong>We do not record anything:</strong> Your files, passwords, emails and choices stay strictly on your own device and never touch a Campfire Labs server. Duplicate checks compare one-way fingerprints in memory only. Your browser remembers your choices as scrambled codes, never passwords, until you choose Wipe session. You can verify 0 bytes are sent in browser DevTools
            {safeOfflineHref ? (
              <>
                , or{" "}
                <a href={safeOfflineHref} download="keytidy-offline.html" className="kt-closure-link">
                  download keytidy-offline.html
                </a>{" "}
                and switch Wi-Fi off.
              </>
            ) : (
              "."
            )}
          </div>
          <button type="button" className="kt-btn-ghost" onClick={() => setShowTrustInfo(false)}>
            Got it
          </button>
        </div>
      )}

      {classifyError && (
        <div className="kt-drop-wrap">
          <div className="kt-warn-box">{classifyError}</div>
        </div>
      )}

      {/* Local file drop zone & 3-click visual export guide */}
      {mode === "local" && (
        <div className="kt-drop-wrap">
          <div
            className="kt-dropzone"
            data-dragging={dragging}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files?.length) handleFiles(e.dataTransfer.files);
            }}
          >
            <UploadIcon size={24} />
            <p className="kt-drop-title">
              {localItems.length > 0
                ? `${localItems.length} login${localItems.length === 1 ? "" : "s"} loaded locally from ${loadedFiles.length} file${loadedFiles.length === 1 ? "" : "s"}`
                : "Drop exports from Chrome, Apple Passwords, Bitwarden or 1Password"}
            </p>
            <p className="kt-drop-sub">
              Drop one file or several together (<code>.csv</code>, <code>.json</code>, <code>.1pux</code>). Everything stays on your device. We never see it.
            </p>
            <div className="kt-drop-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,.1pux,text/csv,application/json"
                multiple
                style={{ display: "none" }}
                onChange={(e) => {
                  if (e.target.files?.length) handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="kt-btn-primary"
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon size={15} />
                {localItems.length > 0 ? "Add another export" : "Choose export files"}
              </button>
              <button
                type="button"
                className="kt-btn-ghost"
                onClick={() => setShowGuide((v) => !v)}
              >
                {showGuide ? "Hide export guide" : "How to export"}
              </button>
              {(localItems.length > 0 || Object.keys(localDecisions).length > 0) && (
                <button type="button" className="kt-btn-ghost" onClick={wipeSession}>
                  Wipe session
                </button>
              )}
            </div>

            {loadedFiles.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center", marginTop: 6 }}>
                {loadedFiles.map((f, idx) => (
                  <span key={`${f.name}-${idx}`} className="kt-tag kt-tag-2fa kt-nums">
                    {f.label}: {f.name} ({f.count})
                  </span>
                ))}
              </div>
            )}
          </div>

          {onHoldCount > 0 && (
            <div className="kt-warn-box">
              {onHoldCount} login{onHoldCount === 1 ? "" : "s"} you binned before {onHoldCount === 1 ? "is" : "are"} back on Keep,
              because you had other files open at the time. Add all of those before you bin anything else, and your choices come
              back. Or carry on and choose again.
            </div>
          )}

          {warnings.length > 0 && (
            <div className="kt-warn-box">
              {warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          {showGuide && (
            <div className="kt-guide">
              <div className="kt-guide-tabs">
                {EXPORT_GUIDES.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className="kt-guide-tab"
                    data-active={guideTab === g.id}
                    onClick={() => setGuideTab(g.id)}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
              <ol className="kt-guide-steps">
                {activeGuide.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <p className="kt-guide-tip">{activeGuide.tip}</p>
              <div className="kt-passkey-box">
                <strong>Heads up on Passkeys:</strong> Passkeys (the Face ID or fingerprint sign-ins) are not in the files Chrome, Apple Passwords or the 1Password desktop app export. Bitwarden's .json does hold them, and they stay in a clean Bitwarden .json. If you move to a different app, keep the old one until your passkeys work in the new one.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Smart Triage Tabs */}
      {activeItems.length > 0 && classification && (
        <>
          {/* Live Visual Vault Cleanliness Bar */}
          <div className="kt-meter-strip" aria-label="Vault cleanliness progress">
            <div className="kt-meter-head">
              <span className="kt-meter-score kt-nums">
                Vault tidiness
                <span className="kt-meter-badge">{vaultHealth.tidyPct}% tidy</span>
              </span>
              <span className="kt-nums" style={{ color: "var(--kt-mute)" }}>
                {vaultHealth.resolvedClutter} of {vaultHealth.totalClutter} clutter items triaged · {counts.total} total logins
              </span>
            </div>
            <div className="kt-meter-track" role="img" aria-label={`${counts.keep} keep, ${counts.move} move, ${counts.close_first} close first, ${counts.bin} bin`}>
              {vaultHealth.keepPct > 0 && <div className="kt-meter-seg" style={{ width: `${vaultHealth.keepPct}%`, background: "var(--kt-forest)" }} />}
              {vaultHealth.movePct > 0 && <div className="kt-meter-seg" style={{ width: `${vaultHealth.movePct}%`, background: "var(--kt-sky)" }} />}
              {vaultHealth.closePct > 0 && <div className="kt-meter-seg" style={{ width: `${vaultHealth.closePct}%`, background: "var(--kt-ochre)" }} />}
              {vaultHealth.binPct > 0 && <div className="kt-meter-seg" style={{ width: `${vaultHealth.binPct}%`, background: "var(--kt-rose)" }} />}
            </div>
          </div>

          <div className="kt-tabs-bar" role="tablist" aria-label="Smart triage tabs">
            {TAB_META.map((tab, idx) => {
              const tabCount = classification.byTab[tab.id].length;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  data-active={activeTab === tab.id}
                  className="kt-tab"
                  onClick={() => {
                    setRisksOnly(false);
                    setActiveTab(tab.id);
                  }}
                >
                  <div className="kt-tab-top">
                    <span className="kt-tab-label">
                      {tabIcon(tab.id)}
                      {tab.label}
                    </span>
                    <span className="kt-tab-count kt-nums">{tabCount}</span>
                  </div>
                  <span className="kt-tab-desc">
                    {tab.desc} ({idx + 1})
                  </span>
                </button>
              );
            })}
          </div>

          {/* Search & contextual batch actions */}
          <div className="kt-controls">
            <div className="kt-search-wrap">
              <SearchIcon size={15} className="kt-search-icon" />
              <input
                ref={searchInputRef}
                type="search"
                className="kt-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by site, email or vault (press /)"
                aria-label="Filter logins"
              />
            </div>

            <div className="kt-batch-strip">
              {totalRiskCount > 0 && (
                <button
                  type="button"
                  className="kt-chip-btn kt-nums"
                  style={
                    risksOnly
                      ? { background: "var(--kt-rose-soft)", borderColor: "var(--kt-rose)", color: "var(--kt-rose)" }
                      : undefined
                  }
                  onClick={() => setRisksOnly((v) => !v)}
                >
                  {risksOnly ? `Showing ${totalRiskCount} reused/weak risks ×` : `Reused & weak risks (${totalRiskCount})`}
                </button>
              )}

              {!risksOnly && activeTab === "duplicates" && copyPlan.bins.length > 0 && (
                <button type="button" className="kt-chip-btn kt-nums" onClick={() => binThese(copyPlan.bins)}>
                  Bin {copyPlan.bins.length} exact {copyPlan.bins.length === 1 ? "copy" : "copies"}
                </button>
              )}

              {!risksOnly && activeTab === "old_employer" && (
                <>
                  {classification.detectedEmployerDomains.filter((emp) => undecidedAt(emp.domain).length > 0).map((emp) => (
                    <button
                      key={emp.domain}
                      type="button"
                      className="kt-chip-btn kt-nums"
                      onClick={() => moveEmployerDomain(emp.domain)}
                    >
                      Move @{emp.domain} ({undecidedAt(emp.domain).length})
                    </button>
                  ))}
                  <form onSubmit={addCustomEmployer} style={{ display: "inline-flex", gap: 6 }}>
                    <input
                      type="text"
                      value={extraEmployerInput}
                      onChange={(e) => setExtraEmployerInput(e.target.value)}
                      placeholder="Add old work domain"
                      aria-label="Add old employer domain"
                      className="kt-vault-input"
                      style={{ width: 165 }}
                    />
                    <button type="submit" className="kt-chip-btn">
                      Add
                    </button>
                  </form>
                </>
              )}

              {!risksOnly && activeTab === "junk_urls" && junkPlan.bins.length > 0 && (
                <button type="button" className="kt-chip-btn kt-nums" onClick={() => binThese(junkPlan.bins)}>
                  Bin {junkPlan.bins.length} you have elsewhere
                </button>
              )}

              {undoStack.length > 0 && (
                <button type="button" className="kt-btn-ghost" onClick={undoLast}>
                  <UndoIcon size={14} /> Undo
                </button>
              )}
            </div>
          </div>

          {!risksOnly && activeTab === "duplicates" && copyPlan.heldBack > 0 && (
            <p className="kt-hint kt-nums">
              {copyPlan.heldBack} {copyPlan.heldBack === 1 ? "copy has" : "copies have"} the same password but{" "}
              {copyPlan.heldBack === 1 ? "holds" : "hold"} something the others don't, such as a note, a passkey or a
              different address. Check {copyPlan.heldBack === 1 ? "it" : "those"} yourself.
            </p>
          )}
          {!risksOnly && activeTab === "junk_urls" && junkPlan.heldBack > 0 && (
            <p className="kt-hint kt-nums">
              {junkPlan.heldBack} of these could be your only login for that site, so have a look before you bin{" "}
              {junkPlan.heldBack === 1 ? "it" : "them"}.
            </p>
          )}

          {/* Account rows (concentric grouped stack cards on Duplicates tab, clean rows elsewhere) */}
          <div className="kt-list" ref={listRef}>
            {visibleItems.length === 0 ? (
              <div className="kt-empty">
                {search.trim()
                  ? `No accounts matched "${search.trim()}" in this tab.`
                  : "Nothing needs attention in this tab."}
              </div>
            ) : !risksOnly && activeTab === "duplicates" && visibleDuplicateGroups.length > 0 ? (
              visibleDuplicateGroups.map((group) => (
                <div key={group.groupId} className="kt-dup-group">
                  <div className="kt-dup-group-head">
                    <div className="kt-dup-group-title">
                      <span>{group.canonicalDomain}</span>
                      <span className="kt-tag kt-nums">{group.items.length} logins</span>
                      {group.allPasswordsIdentical ? (
                        <span className="kt-tag kt-tag-same">Identical password</span>
                      ) : (
                        <span className="kt-tag kt-tag-diff">Passwords differ. Check before binning</span>
                      )}
                      <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--kt-mute)" }}>
                        {group.username || "No username"}
                      </span>
                    </div>
                    {planCopyBins([group], decisions).bins.length > 0 && (
                      <button
                        type="button"
                        className="kt-chip-btn"
                        onClick={() => binThese(planCopyBins([group], decisions).bins)}
                      >
                        Keep best, bin exact copies
                      </button>
                    )}
                  </div>
                  {group.items.map((ci) => {
                    const idx = visibleIndex.get(ci.item.id) ?? 0;
                    const dec = decisions[ci.item.id];
                    const action: TriageAction = dec?.action ?? "keep";
                    const isFocused = idx === focusedIndex;
                    const safeClosureUrl = ci.closure && isSafeHttpUrl(ci.closure.url) ? ci.closure.url : undefined;

                    return (
                      <div
                        key={`dup-${ci.item.id}`}
                        className="kt-row"
                        data-focused={isFocused}
                        data-action={action}
                        onClick={() => setFocusedIndex(idx)}
                      >
                        <div className="kt-row-main">
                          <div className="kt-row-left">
                            <div className="kt-monogram" aria-hidden="true">
                              {monogramFor(ci.item.title, ci.item.canonicalDomain)}
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div className="kt-item-title-line">
                                <span className="kt-item-title">{ci.item.title}</span>
                                <span className="kt-tag">{ci.item.sourceLabel}</span>
                                {ci.item.hasTotp && <span className="kt-tag kt-tag-2fa">Has 2FA</span>}
                            <AlsoHolds item={ci.item} />
                              </div>
                              <div className="kt-item-meta">
                                <span>{ci.item.url || ci.item.canonicalDomain}</span>
                                {ci.item.updatedAt && (
                                  <>
                                    <span>·</span>
                                    <span className="kt-nums">Updated {ci.item.updatedAt}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="kt-pills" role="group" aria-label={`Action for ${ci.item.title}`}>
                            <button type="button" className="kt-pill" data-kind="keep" data-selected={action === "keep"} onClick={() => applyDecision(ci.item.id, { action: "keep" })}>
                              <CheckIcon size={13} /> Keep
                            </button>
                            <button type="button" className="kt-pill" data-kind="move" data-selected={action === "move"} onClick={() => applyDecision(ci.item.id, { action: "move", targetVault: dec?.targetVault || defaultMoveVault })}>
                              <FolderMoveIcon size={13} /> Move
                            </button>
                            <button type="button" className="kt-pill" data-kind="close_first" data-selected={action === "close_first"} onClick={() => applyDecision(ci.item.id, { action: "close_first", closedConfirmed: dec?.closedConfirmed ?? false })}>
                              <DoorOutIcon size={13} /> Close first
                            </button>
                            <button type="button" className="kt-pill" data-kind="bin" data-selected={action === "bin"} onClick={() => applyDecision(ci.item.id, { action: "bin" })}>
                              <SparkleBroomIcon size={13} /> Bin
                            </button>
                          </div>
                        </div>

                        {action === "move" && (
                          <div className="kt-inline-panel">
                            <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                              <span>Move to vault or folder:</span>
                              <input
                                type="text"
                                className="kt-vault-input"
                                placeholder="Type a name"
                                value={dec?.targetVault ?? defaultMoveVault}
                                onChange={(e) => {
                                  setDefaultMoveVault(e.target.value);
                                  applyDecision(ci.item.id, { action: "move", targetVault: e.target.value }, false);
                                }}
                              />
                            </label>
                          </div>
                        )}

                        {action === "close_first" && (
                          <div className="kt-inline-panel">
                            <div style={{ flex: "1 1 280px" }}>
                              {ci.closure && safeClosureUrl ? (
                                <>
                                  <strong>{ci.closure.name}</strong> ({ci.closure.difficulty} to close):{" "}
                                  <a href={safeClosureUrl} target="_blank" rel="noopener noreferrer" className="kt-closure-link">
                                    Open official closure page <ExternalIcon size={13} />
                                  </a>
                                  {ci.closure.notes && <div style={{ color: "var(--kt-mute)", marginTop: 3 }}>{ci.closure.notes}</div>}
                                </>
                              ) : (
                                <span>
                                  Not in the bundled directory yet. Sign in directly on <strong>{ci.item.canonicalDomain || "the company's website"}</strong> and check Account or Privacy settings.
                                </span>
                              )}
                            </div>
                            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, cursor: "pointer" }}>
                              <input
                                type="checkbox"
                                checked={Boolean(dec?.closedConfirmed)}
                                onChange={(e) => applyDecision(ci.item.id, { action: "close_first", closedConfirmed: e.target.checked })}
                              />
                              Account closed on their site
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))
            ) : (
              visibleItems.map((ci, idx) => {
                const dec = decisions[ci.item.id];
                const action: TriageAction = dec?.action ?? "keep";
                const isFocused = idx === focusedIndex;
                const safeClosureUrl = ci.closure && isSafeHttpUrl(ci.closure.url) ? ci.closure.url : undefined;

                return (
                  <div
                    key={`${activeTab}-${ci.item.id}`}
                    className="kt-row"
                    data-focused={isFocused}
                    data-action={action}
                    onClick={() => setFocusedIndex(idx)}
                  >
                    <div className="kt-row-main">
                      <div className="kt-row-left">
                        <div className="kt-monogram" aria-hidden="true">
                          {monogramFor(ci.item.title, ci.item.canonicalDomain)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="kt-item-title-line">
                            <span className="kt-item-title">{ci.item.title}</span>
                            <span className="kt-tag">{ci.item.sourceLabel}</span>
                            {ci.item.hasTotp && <span className="kt-tag kt-tag-2fa">Has 2FA</span>}
                            <AlsoHolds item={ci.item} />
                            {ci.duplicateCount > 1 && ci.duplicatePasswordMatch === "same_password" && (
                              <span className="kt-tag kt-tag-same kt-nums">
                                {ci.duplicateCount} copies · same password
                              </span>
                            )}
                            {ci.duplicateCount > 1 && ci.duplicatePasswordMatch === "different_password" && (
                              <span className="kt-tag kt-tag-diff kt-nums">
                                {ci.duplicateCount} copies · different passwords
                              </span>
                            )}
                            {ci.junkReasons.map((reason) => (
                              <span key={reason} className="kt-tag kt-tag-junk">
                                {reason}
                              </span>
                            ))}
                            {ci.reusedAcrossSitesCount > 0 && (
                              <span className="kt-tag kt-tag-junk kt-nums">
                                Reused on +{ci.reusedAcrossSitesCount} other site{ci.reusedAcrossSitesCount === 1 ? "" : "s"}
                              </span>
                            )}
                            {ci.weakPasswordReason && (
                              <span className="kt-tag kt-tag-same">{ci.weakPasswordReason}</span>
                            )}
                            {ci.closure?.difficulty === "easy" && (
                              <span className="kt-tag kt-tag-2fa">Easy to close</span>
                            )}
                          </div>
                          <div className="kt-item-meta">
                            <span>{ci.item.username || "No username"}</span>
                            <span>·</span>
                            <span>{ci.item.canonicalDomain || ci.item.url || "No URL"}</span>
                            {ci.item.updatedAt && (
                              <>
                                <span>·</span>
                                <span className="kt-nums">Updated {ci.item.updatedAt}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="kt-pills" role="group" aria-label={`Action for ${ci.item.title}`}>
                        <button
                          type="button"
                          className="kt-pill"
                          data-kind="keep"
                          data-selected={action === "keep"}
                          onClick={() => applyDecision(ci.item.id, { action: "keep" })}
                        >
                          <CheckIcon size={13} /> Keep
                        </button>
                        <button
                          type="button"
                          className="kt-pill"
                          data-kind="move"
                          data-selected={action === "move"}
                          onClick={() =>
                            applyDecision(ci.item.id, {
                              action: "move",
                              targetVault: dec?.targetVault || defaultMoveVault,
                            })
                          }
                        >
                          <FolderMoveIcon size={13} /> Move
                        </button>
                        <button
                          type="button"
                          className="kt-pill"
                          data-kind="close_first"
                          data-selected={action === "close_first"}
                          onClick={() =>
                            applyDecision(ci.item.id, {
                              action: "close_first",
                              closedConfirmed: dec?.closedConfirmed ?? false,
                            })
                          }
                        >
                          <DoorOutIcon size={13} /> Close first
                        </button>
                        <button
                          type="button"
                          className="kt-pill"
                          data-kind="bin"
                          data-selected={action === "bin"}
                          onClick={() => applyDecision(ci.item.id, { action: "bin" })}
                        >
                          <SparkleBroomIcon size={13} /> Bin
                        </button>
                      </div>
                    </div>

                    {/* Move target inline bar */}
                    {action === "move" && (
                      <div className="kt-inline-panel">
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          <span>Move to vault or folder:</span>
                          <input
                            type="text"
                            className="kt-vault-input"
                            placeholder="Type a name"
                            value={dec?.targetVault ?? defaultMoveVault}
                            onChange={(e) => {
                              setDefaultMoveVault(e.target.value);
                              applyDecision(
                                ci.item.id,
                                {
                                  action: "move",
                                  targetVault: e.target.value,
                                },
                                false,
                              );
                            }}
                          />
                        </label>
                      </div>
                    )}

                    {/* Close Account First offline JustDeleteMe panel */}
                    {action === "close_first" && (
                      <div className="kt-inline-panel">
                        <div style={{ flex: "1 1 280px" }}>
                          {ci.closure && safeClosureUrl ? (
                            <>
                              <strong>{ci.closure.name}</strong> ({ci.closure.difficulty} to close):{" "}
                              <a
                                href={safeClosureUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="kt-closure-link"
                              >
                                Open official closure page <ExternalIcon size={13} />
                              </a>
                              {ci.closure.notes && (
                                <div style={{ color: "var(--kt-mute)", marginTop: 3 }}>{ci.closure.notes}</div>
                              )}
                            </>
                          ) : (
                            <span>
                              Not in the bundled directory yet. Sign in directly on{" "}
                              <strong>{ci.item.canonicalDomain || "the company's website"}</strong> and look under Account
                              or Privacy settings (avoid sponsored search ads).
                            </span>
                          )}
                        </div>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={Boolean(dec?.closedConfirmed)}
                            onChange={(e) =>
                              applyDecision(ci.item.id, {
                                action: "close_first",
                                closedConfirmed: e.target.checked,
                              })
                            }
                          />
                          Account closed on their site
                        </label>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Sticky Review Collector Footer */}
          <div className="kt-footer-bar">
            <div className="kt-counts kt-nums">
              <span className="kt-count-dot">
                <span className="kt-dot" style={{ background: "var(--kt-forest)" }} />
                Keep {counts.keep}
              </span>
              <span className="kt-count-dot">
                <span className="kt-dot" style={{ background: "var(--kt-sky)" }} />
                Move {counts.move}
              </span>
              <span className="kt-count-dot">
                <span className="kt-dot" style={{ background: "var(--kt-ochre)" }} />
                Close first {counts.close_first}
              </span>
              <span className="kt-count-dot">
                <span className="kt-dot" style={{ background: "var(--kt-rose)" }} />
                Bin {counts.bin}
              </span>
            </div>

            <button
              type="button"
              className="kt-btn-lime"
              onClick={() => setShowReview((v) => !v)}
            >
              {showReview ? (
                <>
                  <CloseXIcon size={15} /> Hide review tray
                </>
              ) : (
                <>
                  <DownloadIcon size={15} /> Review &amp; export plan
                </>
              )}
            </button>
          </div>

          <div className="kt-kbd-hint">
            <span>
              Shortcuts: <span className="kt-kbd">↑</span> <span className="kt-kbd">↓</span> move ·{" "}
              <span className="kt-kbd">K</span> Keep · <span className="kt-kbd">M</span> Move ·{" "}
              <span className="kt-kbd">C</span> Close first · <span className="kt-kbd">B</span> Bin ·{" "}
              <span className="kt-kbd">Z</span> Undo
            </span>
            <span className="kt-nums">
              {classification.totpCount} logins have 2FA codes protected
            </span>
          </div>

          {/* Review & Export Collector Tray */}
          {showReview && (
            <div className="kt-drawer">
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                    Review your tidy plan ({mode === "sample" ? "Sample mess" : "Your local vault"})
                  </h3>
                  <p style={{ margin: "4px 0 0", fontSize: 13.5, color: "var(--kt-mute)" }}>
                    Nothing is altered inside your source files. Pick the clean format that matches your password manager.
                  </p>
                </div>
              </div>

              {counts.closePending > 0 && (
                <div className="kt-warn-box">
                  Heads up: {counts.closePending} account{counts.closePending === 1 ? "" : "s"} marked Close first{" "}
                  {counts.closePending === 1 ? "is" : "are"} not ticked off yet. Download your Close-First Checklist
                  first so you do not lose the login before closing the account on the company&apos;s servers.
                </div>
              )}

              {exportNotice && <div className="kt-warn-box">{exportNotice}</div>}

              <div className="kt-passkey-box">
                <strong>Passkeys reminder before moving managers:</strong> Only a Bitwarden .json carries passkeys, and only back into an app that can import them. If you are switching apps, check each passkey works in the new one before you delete anything from the old one.
              </div>

              <div className="kt-warn-box">
                The Bitwarden, Apple and Chrome files hold your real passwords, and anyone who opens them can read them. Don't
                open them in a spreadsheet. Once you've imported one, delete it and empty your Bin.
              </div>

              <p style={{ margin: "12px 0", fontSize: 13.5, color: "var(--kt-mute)" }}>
                Keytidy is free and you use it at your own risk. Keep a backup, and check your clean file works before you
                delete anything. The full terms are in the licence on GitHub.
              </p>

              <div className="kt-drawer-grid">
                <div className="kt-export-card">
                  <div>
                    <h4>Close-First Checklist (.html)</h4>
                    <p>
                      Offline page with direct official closure links and checkboxes for your {counts.close_first} marked{" "}
                      account{counts.close_first === 1 ? "" : "s"}.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="kt-btn-primary"
                    onClick={() => {
                      setExportNotice("");
                      const out = exportCloseFirstChecklistHtml(classification.items, decisions);
                      triggerDownload("keytidy-close-first-checklist.html", out.html, "text/html;charset=utf-8");
                    }}
                  >
                    <DownloadIcon size={14} /> Download checklist
                  </button>
                </div>

                <div className="kt-export-card">
                  <div>
                    <h4>1Password script (.sh)</h4>
                    <p>
                      Shows the plan first and changes nothing until you say so. Binned items go to 1Password's Archive. No
                      passwords in the file. If you've marked any to Move, make a vault with that name in 1Password first. If
                      the copy you're keeping is only in another app, the 1Password one stays where it is.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="kt-btn-primary"
                    onClick={() => {
                      const out = exportOnePasswordCliScript(activeItems, decisions);
                      setExportNotice(out.leftOut.length > 0 ? `About the script. ${out.leftOut.join(" ")}` : "");
                      triggerDownload("keytidy-1password-cleanup.sh", out.script, "text/x-shellscript;charset=utf-8");
                    }}
                  >
                    <DownloadIcon size={14} /> Download .sh script
                  </button>
                </div>

                <div className="kt-export-card">
                  <div>
                    <h4>Bitwarden (.json)</h4>
                    <p>
                      {counts.total - counts.bin} logins with their 2FA codes and notes. Items from a Bitwarden .json keep
                      everything. Logins from other apps keep one web address and their folder, but no extra fields.
                    </p>
                    <LeftOut things={whatIsLeftOut(activeItems, decisions, 0, "bitwarden")} />
                  </div>
                  <button
                    type="button"
                    className="kt-btn-primary"
                    onClick={() => {
                      setExportNotice("");
                      const out = exportBitwardenJson(
                        activeItems,
                        decisions,
                        mode === "local" ? bitwardenFolders : [],
                        otherItems,
                        mode === "local" ? bitwardenCollections : [],
                      );
                      triggerDownload("keytidy-bitwarden-clean.json", out.json, "application/json;charset=utf-8");
                    }}
                  >
                    <DownloadIcon size={14} /> Download .json
                  </button>
                </div>

                <div className="kt-export-card">
                  <div>
                    <h4>Apple Passwords / Chrome (.csv)</h4>
                    <p>
                      Leaves out {counts.bin} binned. Holds one web address, username, password and notes for each login, and
                      no folders, cards, extra fields or passkeys. Only the Apple file keeps 2FA codes.
                    </p>
                    <LeftOut things={whatIsLeftOut(activeItems, decisions, otherItems.length, "chrome")} />
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button
                      type="button"
                      className="kt-btn-ghost"
                      onClick={() => {
                        setExportNotice("");
                        const out = exportCleanCsv(activeItems, decisions, "apple");
                        triggerDownload("keytidy-apple-passwords-clean.csv", out.csv, "text/csv;charset=utf-8");
                      }}
                    >
                      Apple CSV
                    </button>
                    <button
                      type="button"
                      className="kt-btn-ghost"
                      onClick={() => {
                        const out = exportCleanCsv(activeItems, decisions, "chrome");
                        if (out.skippedTotpWarning) {
                          setExportNotice(
                            "Heads up: Chrome CSV format cannot store 2FA/TOTP codes. Your downloaded Chrome CSV left them out. Use the Apple CSV or Bitwarden JSON to keep them.",
                          );
                        } else {
                          setExportNotice("");
                        }
                        triggerDownload("keytidy-chrome-clean.csv", out.csv, "text/csv;charset=utf-8");
                      }}
                    >
                      Chrome CSV
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
