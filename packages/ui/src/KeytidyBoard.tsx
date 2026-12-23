import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  choicesThatStand,
  classifyVaultItems,
  clip,
  computeTriageCounts,
  createSampleDemoVault,
  differentEndings,
  parseBrowserFiles,
  parseStoredDecisions,
  planCopyBins,
  planJunkBins,
  recordChoices,
  serializeDecisions,
  withoutRepeats,
  type ClassificationResult,
  type ClassifiedItem,
  type DecisionRecord,
  type OpenFiles,
  type ParseResult,
  type TriageAction,
  type TriageTab,
  type VaultItem,
} from "../../core/src/index";
import { EXPORT_GUIDES } from "./guides";
import { SearchIcon, UndoIcon } from "./icons";
import { LoginRow } from "./LoginRow";
import { SaveFiles } from "./SaveFiles";

const DECISIONS_STORAGE_ID = "keytidy_decisions_v1";

/** How many logins to show before the Show more button. */
const FIRST_FEW = 5;
const EACH_MORE = 30;
/** Copies are shown together, unless there are more than this of the same login. */
const WHOLE_GROUP = 50;
/** Buttons for old work emails, starting with the ones that have the most logins. */
const MOST_EMPLOYERS = 20;
const FIRST_FOLDER = "Old job";

const TAB_META: { id: TriageTab; label: string; desc: string }[] = [
  { id: "duplicates", label: "Duplicates", desc: "Saved more than once" },
  { id: "old_employer", label: "Old jobs", desc: "Logins with a work email" },
  { id: "junk_urls", label: "Junk", desc: "Sign-up pages, old reset links and test sites" },
  { id: "everyday", label: "Everyday", desc: "Everything else" },
];

function isSafeDownloadHref(href: string | undefined): boolean {
  return Boolean(href && /^(\/|https?:\/\/)/i.test(href.trim()));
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

export interface KeytidyBoardProps {
  /** Which half to open first. The website opens the example, the download opens your own passwords. */
  initialMode?: "sample" | "local";
  /** True in keytidy-offline.html, where the board is the whole page. */
  standaloneOffline?: boolean;
  /** Where to download Keytidy, when the board is on a website. */
  offlineDownloadHref?: string;
}

export default function KeytidyBoard({ initialMode = "sample", standaloneOffline = false, offlineDownloadHref }: KeytidyBoardProps) {
  const [mode, setMode] = useState<"sample" | "local">(initialMode);
  const [sampleItems] = useState<VaultItem[]>(() => createSampleDemoVault());
  const [localItems, setLocalItems] = useState<VaultItem[]>([]);
  const [bitwardenFolders, setBitwardenFolders] = useState<{ id: string; name: string }[]>([]);
  const [bitwardenPassthrough, setBitwardenPassthrough] = useState<Record<string, unknown>[]>([]);
  const [bitwardenCollections, setBitwardenCollections] = useState<Record<string, unknown>[]>([]);
  const [loadedFiles, setLoadedFiles] = useState<{ key?: string; name: string; count: number; label: string }[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);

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
  const [showGuide, setShowGuide] = useState(true);
  const [guideTab, setGuideTab] = useState("chrome");
  const [dragging, setDragging] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [extraEmployerInput, setExtraEmployerInput] = useState("");
  const [extraEmployers, setExtraEmployers] = useState<string[]>([]);
  const [defaultMoveVault, setDefaultMoveVault] = useState(FIRST_FOLDER);
  const [risksOnly, setRisksOnly] = useState(false);
  const [limit, setLimit] = useState(FIRST_FEW);
  const [sureToClear, setSureToClear] = useState(false);
  const [usingKeys, setUsingKeys] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inUse = useRef(standaloneOffline); // on a website, the shortcuts wait until somebody has touched the board
  const movedByKey = useRef(false);
  const fileKeys = useRef(new Set<string>()); // kept outside of state, so two drops at once can't add the same file twice
  const sizes = useRef<OpenFiles>(new Map()); // how big each one is, because there's a limit for all of them together

  useEffect(() => {
    if (standaloneOffline) return;
    const onPointerDown = (e: PointerEvent) => {
      inUse.current = Boolean(rootRef.current?.contains(e.target as Node));
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [standaloneOffline]);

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
        if (!cancelled) setClassifyError("Something went wrong sorting these. Try reloading the page.");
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
    setLimit(FIRST_FEW);
  }, [activeTab, search, mode, risksOnly, classification]);

  // Clear undo stack when switching between sample and local modes
  useEffect(() => {
    setUndoStack([]);
    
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

  // The save panel opens underneath the button, so bring it into view
  useEffect(() => {
    if (showReview) rootRef.current?.querySelector(".kt-save")?.scrollIntoView({ block: "start" });
  }, [showReview]);

  // Keyboard shortcuts, for people with a lot to get through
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
      if (target && target !== document.body && !rootRef.current?.contains(target)) return;
      if (!inUse.current && !rootRef.current?.contains(target)) return;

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
      const isChoice = ["k", "m", "c", "b"].includes(key);
      if (!usingKeys && (isChoice || key === "j" || e.key === "ArrowDown" || e.key === "ArrowUp")) {
        // The first press only shows which login is marked, so nobody makes a choice about one they haven't noticed
        e.preventDefault();
        setUsingKeys(true);
        markedRow(listRef.current)?.scrollIntoView({ block: "nearest" });
        return;
      }
      const goDown = () => {
        movedByKey.current = true;
        const next = Math.min(focusedIndex + 1, visibleItems.length - 1);
        setFocusedIndex(next);
        setLimit((l) => Math.max(l, next + 1));
      };

      if (e.key === "ArrowDown" || key === "j") {
        e.preventDefault();
        goDown();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        movedByKey.current = true;
        setFocusedIndex((i) => Math.max(i - 1, 0));
      } else if (isChoice) {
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
        goDown();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleItems, focusedIndex, applyDecision, undoLast, defaultMoveVault, usingKeys]);

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    try {
      const results = await parseBrowserFiles(files, sizes.current);
      const fresh: ParseResult[] = [];
      const addedWarnings: string[] = [];
      const seen = fileKeys.current;
      for (const r of results) {
        // The same file twice would only double every login. The second check is for one that was still being read when everything was cleared
        if (r.alreadyOpen || (r.items.length > 0 && r.fileKey && seen.has(r.fileKey))) {
          addedWarnings.push(`"${r.fileName}" is the same as a file you already have open, so it wasn’t added again.`);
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
          `You’ve sorted ${restored === 1 ? "one" : "some"} of these before, so ${restored} of your choices ${restored === 1 ? "is" : "are"} back. Check them before you save.`,
        );
      }

      setLocalItems((prev) => [...prev, ...fresh.flatMap((r) => r.items)]);
      setLoadedFiles((prev) => [
        ...prev,
        ...fresh.filter((r) => r.items.length > 0).map((r) => ({ key: r.fileKey, name: r.fileName, count: r.items.length, label: r.sourceLabel })),
      ]);
      setWarnings((prev) => [...prev, ...addedWarnings]);
      setBitwardenFolders((prev) => [...prev, ...fresh.flatMap((r) => r.bitwardenFolders ?? [])]);
      // An old and a new export often hold the same cards and notes. Only exact repeats are dropped.
      const asText = (one: Record<string, unknown>) => JSON.stringify(one);
      setBitwardenPassthrough((prev) => withoutRepeats([...prev, ...fresh.flatMap((r) => r.bitwardenPassthroughItems ?? [])], asText));
      setBitwardenCollections((prev) => withoutRepeats([...prev, ...fresh.flatMap((r) => r.bitwardenCollections ?? [])], asText));
      setMode("local");
      if (fresh.some((r) => r.items.length > 0)) setShowGuide(false); // still needed if nothing could be read
    } catch {
      setWarnings((prev) => [...prev, "Keytidy couldn’t read one of those files. It needs a .csv, .json or .1pux that isn’t encrypted."]);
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

  const clearEverything = () => {
    setSureToClear(false);
    setShowGuide(true);
    fileKeys.current.clear();
    sizes.current.clear();
    setLocalItems([]);
    setLoadedFiles([]);
    setWarnings([]);
    setBitwardenFolders([]);
    setBitwardenPassthrough([]);
    setBitwardenCollections([]);
    setLocalDecisions({});
    setUndoStack([]);
    setShowReview(false);
    setDefaultMoveVault(FIRST_FOLDER);
    setExtraEmployers([]);
    setExtraEmployerInput("");
    setSearch("");
    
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
  // When a button has done its job and gone, put the keyboard somewhere useful instead of back at the top of the page
  const thenFocus = (find: () => HTMLElement | null | undefined) =>
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) find()?.focus({ preventScroll: true });
    });
  const inBoard = (selector: string) => () => rootRef.current?.querySelector<HTMLElement>(selector);
  const binThese = (ids: string[]) => {
    if (ids.length > 0) applyBatchDecisions(Object.fromEntries(ids.map((id) => [id, { action: "bin" as const }])));
  };

  const employers = (classification?.detectedEmployerDomains ?? []).slice(0, MOST_EMPLOYERS);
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

  const activeGuide = EXPORT_GUIDES.find((g) => g.id === guideTab) ?? EXPORT_GUIDES[0]!;
  const safeOfflineHref = isSafeDownloadHref(offlineDownloadHref) ? offlineDownloadHref : undefined;

  // Everything that's in a pile other than Everyday
  const worthLooking = (classification?.items.length ?? 0) - (classification?.byTab.everyday.length ?? 0);
  const inTwoPiles =
    TAB_META.reduce((sum, tab) => sum + (classification?.byTab[tab.id].length ?? 0), 0) > (classification?.items.length ?? 0);
  const endings = useMemo(() => differentEndings(activeItems), [activeItems]);

  // The copies, kept together
  const visibleDuplicateGroups = useMemo(() => {
    if (!classification || activeTab !== "duplicates") return [];
    const visibleIdSet = new Set(visibleItems.map((ci) => ci.item.id));
    return classification.duplicateGroups
      .map((g) => ({ ...g, items: g.items.filter((ci) => visibleIdSet.has(ci.item.id)) }))
      .filter((g) => g.items.length > 0);
  }, [classification, activeTab, visibleItems]);
  const showGroups = !risksOnly && activeTab === "duplicates";
  const groupsShown = visibleDuplicateGroups.flatMap((group) => {
    const start = visibleIndex.get(group.items[0]!.item.id) ?? 0;
    return start < limit ? [{ group, rows: group.items.slice(0, Math.max(WHOLE_GROUP, limit - start)) }] : [];
  });
  const shown = showGroups ? groupsShown.reduce((sum, g) => sum + g.rows.length, 0) : Math.min(limit, visibleItems.length);
  const notShown = visibleItems.length - shown;
  const exactCopies = copyPlan.bins.length;
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  const hasSomethingToClear = localItems.length > 0 || Object.keys(localDecisions).length > 0;

  const row = (ci: ClassifiedItem, inGroup: boolean) => {
    const idx = visibleIndex.get(ci.item.id) ?? 0;
    return (
      <LoginRow
        key={ci.item.id}
        ci={ci}
        choice={decisions[ci.item.id]}
        inGroup={inGroup}
        ending={endings.get(ci.item.id)}
        marked={usingKeys && idx === focusedIndex}
        folder={defaultMoveVault}
        onMark={() => setFocusedIndex(idx)}
        onChoose={(choice) => applyDecision(ci.item.id, choice)}
        onFolder={(name) => {
          setDefaultMoveVault(name);
          applyDecision(ci.item.id, { action: "move", targetVault: name }, false);
        }}
      />
    );
  };

  return (
    <div className="kt-root" role="region" aria-label="Keytidy" ref={rootRef}>
      <div className="kt-topbar">
        <div className="kt-switch" role="group" aria-label="Whose logins to show">
          <button type="button" aria-pressed={mode === "sample"} onClick={() => setMode("sample")}>
            Made up example
          </button>
          <button type="button" aria-pressed={mode === "local"} onClick={() => setMode("local")}>
            My passwords
          </button>
        </div>
        <button type="button" className="kt-text-btn" aria-expanded={showTrustInfo} onClick={() => setShowTrustInfo((v) => !v)}>
          Is this private?
        </button>
      </div>

      {showTrustInfo && (
        <div className="kt-band">
          <p>
            Yes. Your logins stay on this page, on your own computer, and nothing is sent to anybody. Close the page
            and they’re gone.
          </p>
          <p>
            So you can take a break, your browser remembers the choices you’ve made. It keeps them as scrambled codes with no
            passwords, usernames or websites, along with any folder name you’ve typed. Clear everything gets rid of them.
          </p>
          {safeOfflineHref && (
            <p>
              You can also{" "}
              <a href={safeOfflineHref} className="kt-link">
                download Keytidy
              </a>{" "}
              and use it with your Wi-Fi switched off.
            </p>
          )}
        </div>
      )}

      {mode === "sample" && (
        <div className="kt-band">
          <p>
            These are Sam’s {sampleItems.length} logins, all made up and in a right old mess. Press anything you like, you can’t break
            it.
          </p>
        </div>
      )}

      {classifyError && <p className="kt-warn kt-pad">{classifyError}</p>}

      {mode === "local" && (
        <div className="kt-mine">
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
            <p className="kt-drop-title">
              {localItems.length > 0
                ? `${localItems.length} login${localItems.length === 1 ? "" : "s"} from ${loadedFiles.length} file${loadedFiles.length === 1 ? "" : "s"}`
                : "Drop your password file here"}
            </p>
            {loadedFiles.length > 0 ? (
              <ul className="kt-files">
                {loadedFiles.map((f, idx) => (
                  <li key={`${f.name}-${idx}`}>
                    {f.name}, {f.count} from {f.label === "Chrome / Browser" ? "your browser" : f.label}
                  </li>
                ))}
              </ul>
            ) : (
              <p>You can add several from different apps, which is the best way to find copies.</p>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.json,.1pux,text/csv,application/json"
              multiple
              hidden
              aria-label="Password files"
              onChange={(e) => {
                if (e.target.files?.length) handleFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <div className="kt-drop-actions">
              <button type="button" className="kt-btn kt-btn-dark" onClick={() => fileInputRef.current?.click()}>
                {localItems.length > 0 ? "Add another file" : "Choose a file"}
              </button>
              {localItems.length > 0 && (
                <button type="button" className="kt-btn" aria-expanded={showGuide} onClick={() => setShowGuide((v) => !v)}>
                  {showGuide ? "Hide the instructions" : "How do I get the file?"}
                </button>
              )}
              {hasSomethingToClear &&
                (sureToClear ? (
                  <>
                    <button type="button" className="kt-btn kt-btn-warn" onClick={() => { clearEverything(); thenFocus(inBoard(".kt-drop-actions .kt-btn-dark")); }}>
                      Yes, clear it all
                    </button>
                    <button type="button" className="kt-btn" data-dont-clear onClick={() => { setSureToClear(false); thenFocus(inBoard("[data-clear]")); }}>
                      No, leave it
                    </button>
                  </>
                ) : (
                  <button type="button" className="kt-btn" data-clear onClick={() => { setSureToClear(true); thenFocus(inBoard("[data-dont-clear]")); }}>
                    Clear everything
                  </button>
                ))}
            </div>
            <p className="kt-quiet">
              Keytidy is free and new, and you use it at your own risk. Make a backup first, and don’t delete anything until
              you’ve checked your clean file works.
            </p>
          </div>

          {onHoldCount > 0 && (
            <p className="kt-warn">
              {onHoldCount} login{onHoldCount === 1 ? "" : "s"} you binned before {onHoldCount === 1 ? "is" : "are"} back on Keep,
              because you had other files open at the time. Add all of those before you bin anything else, and your choices come
              back. Or carry on and choose again.
            </p>
          )}

          {warnings.length > 0 && (
            <div className="kt-warn">
              {warnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
            </div>
          )}

          {showGuide && (
            <div className="kt-guide">
              <h3>How to get the file</h3>
              <p>
                Your browser or password app can save all your passwords into one file. They call it an export. Where are yours
                now?
              </p>
              <div className="kt-guide-tabs" role="group" aria-label="Where your passwords are now">
                {EXPORT_GUIDES.map((g) => (
                  <button key={g.id} type="button" aria-pressed={guideTab === g.id} onClick={() => setGuideTab(g.id)}>
                    {g.label}
                  </button>
                ))}
              </div>
              <ol>
                {activeGuide.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <p>{activeGuide.tip}</p>
              <p className="kt-warn">
                Look after that file. It has every password in it, and anybody who opens it can read them. Leave it in
                Downloads, because Desktop and Documents often copy themselves to iCloud or OneDrive, and delete it when you’ve
                finished.
              </p>
            </div>
          )}
        </div>
      )}

      {activeItems.length > 0 && classification && (
        <>
          <div className="kt-piles" role="group" aria-label="Piles">
            {TAB_META.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={!risksOnly && activeTab === tab.id}
                onClick={() => {
                  setRisksOnly(false);
                  setActiveTab(tab.id);
                }}
              >
                <span className="kt-pile-name">
                  {tab.label} <span className="kt-pile-count">{classification.byTab[tab.id].length}</span>
                </span>
                <span className="kt-pile-desc">{tab.desc}</span>
              </button>
            ))}
          </div>

          <div className="kt-controls">
            <p className="kt-progress">
              {classification.totalItems !== activeItems.length
                ? "Sorting your logins."
                : worthLooking === 0
                  ? "Nothing here looks out of place."
                  : `${worthLooking} of the ${activeItems.length} logins ${plural(worthLooking, "is", "are")} worth a look.`}
            </p>
            <p className="kt-quiet">
              Everything starts on Keep. Move jots down which folder you want it in. Close account shows you how to close it
              yourself, and keeps the login for now. Bin leaves it out of your clean file.
              {inTwoPiles && " Some logins are in more than one pile."}
            </p>

            <div className="kt-tools">
              {showGroups && exactCopies > 0 && (
                <button type="button" className="kt-btn" onClick={() => { binThese(copyPlan.bins); thenFocus(inBoard("[data-undo]")); }}>
                  Bin the {exactCopies === 1 ? "exact copy" : `${exactCopies} exact copies`}
                </button>
              )}
              {!risksOnly &&
                activeTab === "old_employer" &&
                employers
                  .filter((emp) => undecidedAt(emp.domain).length > 0)
                  .map((emp) => (
                    <button key={emp.domain} type="button" className="kt-btn" onClick={() => { moveEmployerDomain(emp.domain); thenFocus(inBoard("[data-undo]")); }}>
                      Move {undecidedAt(emp.domain).length} from {clip(emp.domain, 60)}
                    </button>
                  ))}
              {!risksOnly && activeTab === "junk_urls" && junkPlan.bins.length > 0 && (
                <button type="button" className="kt-btn" onClick={() => { binThese(junkPlan.bins); thenFocus(inBoard("[data-undo]")); }}>
                  Bin the {junkPlan.bins.length} you’ve got elsewhere
                </button>
              )}
              {totalRiskCount > 0 && (
                <button type="button" className="kt-btn" aria-pressed={risksOnly} onClick={() => setRisksOnly((v) => !v)}>
                  {risksOnly ? "Back to the piles" : `See ${totalRiskCount} weak or reused passwords`}
                </button>
              )}
              {undoStack.length > 0 && (
                <button type="button" className="kt-btn" data-undo onClick={() => { undoLast(); thenFocus(inBoard(".kt-tools .kt-btn")); }}>
                  <UndoIcon size={15} /> Undo
                </button>
              )}
              <label className="kt-search">
                <SearchIcon size={16} />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Find a login"
                  aria-label="Find a login"
                />
              </label>
            </div>

            {showGroups && copyPlan.heldBack > 0 && (
              <p className="kt-quiet">
                {copyPlan.heldBack} {plural(copyPlan.heldBack, "copy has", "copies have")} the same password but{" "}
                {plural(copyPlan.heldBack, "holds", "hold")} something the others don’t, such as a note, a passkey or a different
                address. Check {plural(copyPlan.heldBack, "it", "those")} yourself.
              </p>
            )}
            {!risksOnly && activeTab === "junk_urls" && junkPlan.heldBack > 0 && (
              <p className="kt-quiet">
                {junkPlan.heldBack} of these could be your only login for that website, so have a look before you bin{" "}
                {plural(junkPlan.heldBack, "it", "them")}.
              </p>
            )}
            {!risksOnly && activeTab === "old_employer" && (
              <form onSubmit={addCustomEmployer} className="kt-field">
                <label htmlFor="kt-employer">Missing one? Type the end of your old work email</label>
                <input
                  id="kt-employer"
                  type="text"
                  value={extraEmployerInput}
                  onChange={(e) => setExtraEmployerInput(e.target.value)}
                  placeholder="oldjob.co.uk"
                  className="kt-input"
                />
                <button type="submit" className="kt-btn">
                  Add
                </button>
              </form>
            )}
          </div>

          {/* One box for both, so the bar only floats while the logins are on the screen */}
          <div>
            <div className="kt-list" ref={listRef}>
              {visibleItems.length === 0 ? (
                <p className="kt-empty">
                  {search.trim() ? `Nothing in this pile matches "${search.trim()}".` : "Nothing in this pile."}
                </p>
              ) : showGroups ? (
                groupsShown.map(({ group, rows }) => {
                  const bins = planCopyBins([group], decisions).bins;
                  return (
                    <section key={group.groupId} className="kt-group">
                      <div className="kt-group-head">
                        <div>
                          <h3 tabIndex={-1}>{clip(group.canonicalDomain)}</h3>
                          <p>
                            {group.items.length} logins for {clip(group.username) || "no username"}.{" "}
                            {group.allPasswordsIdentical
                              ? "The passwords all match."
                              : "The passwords don’t all match, so check which one works before you bin any."}
                          </p>
                        </div>
                        {bins.length > 0 && (
                          <button type="button" className="kt-btn" onClick={(e) => { const heading = e.currentTarget.closest(".kt-group")?.querySelector("h3"); binThese(bins); thenFocus(() => heading); }}>
                            Bin {bins.length === 1 ? "the exact copy" : `the ${bins.length} exact copies`}
                          </button>
                        )}
                      </div>
                      {rows.map((ci) => row(ci, true))}
                    </section>
                  );
                })
              ) : (
                visibleItems.slice(0, limit).map((ci) => row(ci, false))
              )}
              {notShown > 0 && (
                <button type="button" className="kt-btn kt-show-more" onClick={() => setLimit(Math.max(limit, shown) + EACH_MORE)}>
                  Show {Math.min(notShown, EACH_MORE)} more
                </button>
              )}
            </div>

            <div className="kt-footer-bar">
              <p aria-live="polite">
                {[
                  `Keeping ${counts.keep}`,
                  counts.move > 0 && `moving ${counts.move}`,
                  counts.close_first > 0 && `closing ${counts.close_first}`,
                  counts.bin > 0 && `binning ${counts.bin}`,
                ]
                  .filter(Boolean)
                  .join(", ")}
              </p>
              <button type="button" className="kt-btn kt-btn-dark" aria-expanded={showReview} onClick={() => setShowReview((v) => !v)}>
                {showReview ? "Back to sorting" : "Save my clean file"}
              </button>
            </div>
          </div>

          {showReview && (
            <SaveFiles
              key={mode}
              isSample={mode === "sample"}
              items={activeItems}
              classified={classification.items}
              decisions={decisions}
              counts={counts}
              folders={mode === "local" ? bitwardenFolders : []}
              otherItems={otherItems}
              collections={mode === "local" ? bitwardenCollections : []}
            />
          )}

          <details className="kt-fold kt-shortcuts">
            <summary>Keyboard shortcuts</summary>
            <p>
              Up and down arrows move between logins. K keeps, M moves, C is for accounts to close and B bins. Z undoes the last
              one, 1 to 4 switch pile and / jumps to the search box.
            </p>
          </details>
        </>
      )}
    </div>
  );
}
