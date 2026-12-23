import { clip, describeExtras, HIDDEN_SIGN_IN, isSafeHttpUrl, shownAddress, type ClassifiedItem, type DecisionRecord, type TriageAction } from "../../core/src/index";
import { ExternalIcon } from "./icons";

const CHOICES: { action: TriageAction; label: string }[] = [
  { action: "keep", label: "Keep" },
  { action: "move", label: "Move" },
  { action: "close_first", label: "Close account" },
  { action: "bin", label: "Bin" },
];

const EFFORT: Record<string, string> = {
  easy: "This one’s easy to close.",
  medium: "This one takes a few steps.",
  hard: "This one’s hard work to close.",
  limited: "They only close accounts for some people.",
  impossible: "They don’t offer a way to close it.",
};

/** 2026-10-12 becomes 12 October 2026. Anything that isn't a date is shown as it came. */
function plainDate(date: string): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(date)?.[0];
  const parsed = day ? new Date(`${day}T12:00:00`) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return clip(date, 40);
  return parsed.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

const cameFrom = (label: string) => (label === "Chrome / Browser" ? "your browser" : label);

/** What's worth knowing about a login. Worries are the ones somebody might want to act on. */
function factsAbout(ci: ClassifiedItem, inGroup: boolean): { facts: string[]; worries: string[] } {
  const { item } = ci;
  const extras = describeExtras(item);
  if (item._fullNotes?.trim()) extras.unshift("notes");
  const facts = [
    ...(item.hasTotp ? ["Holds its six digit sign-in code (2FA)."] : []),
    ...(extras.length > 0 ? [`Also holds ${extras.join(", ")}.`] : []),
    ...(!inGroup && ci.duplicateCount > 1 && ci.duplicatePasswordMatch === "same_password"
      ? [`Saved ${ci.duplicateCount} times with the same password.`]
      : []),
    ...(!inGroup && ci.duplicateCount > 1 && ci.duplicatePasswordMatch === "different_password"
      ? [`Saved ${ci.duplicateCount} times with different passwords.`]
      : []),
  ];
  const others = ci.reusedAcrossSitesCount;
  const worries = [
    ...ci.junkReasons.map((reason) => `${reason}.`),
    ...(others > 0 ? [`Same password as ${others} other website${others === 1 ? "" : "s"}.`] : []),
    ...(ci.weakPasswordReason ? [`${ci.weakPasswordReason}.`] : []),
  ];
  return { facts, worries };
}

export interface LoginRowProps {
  ci: ClassifiedItem;
  choice: DecisionRecord | undefined;
  /** In a pile of copies, the website and username are already in the heading. */
  inGroup: boolean;
  /** Set when another login looks the same but its address ends differently. Empty when this one has nothing on the end. */
  ending: string | undefined;
  marked: boolean;
  folder: string;
  onMark: () => void;
  onChoose: (choice: DecisionRecord) => void;
  onFolder: (name: string) => void;
}

export function LoginRow({ ci, choice, inGroup, ending, marked, folder, onMark, onChoose, onFolder }: LoginRowProps) {
  const { item, closure } = ci;
  const action = choice?.action ?? "keep";
  const { facts, worries } = factsAbout(ci, inGroup);
  const closeUrl = closure && isSafeHttpUrl(closure.url) ? closure.url : undefined;
  const site = clip(item.canonicalDomain) || "the company’s website";

  const choose = (next: TriageAction) => {
    if (next === "move") onChoose({ action: next, targetVault: choice?.targetVault || folder });
    else if (next === "close_first") onChoose({ action: next, closedConfirmed: choice?.closedConfirmed ?? false });
    else onChoose({ action: next });
  };

  return (
    <div className="kt-row" data-focused={marked} data-action={action} onClick={onMark} onFocus={onMark}>
      <div className="kt-row-main">
        <div className="kt-row-left">
          <p className="kt-item-title">{clip(item.title)}</p>
          {!inGroup && <p className="kt-item-meta">{clip(item.username) || "No username saved"}</p>}
          <p className="kt-item-meta">{shownAddress(item.url, item._secretPassword) || clip(item.canonicalDomain) || "No website saved"}</p>
          <p className="kt-item-meta">
            From {cameFrom(item.sourceLabel)}
            {item.updatedAt ? `, last changed ${plainDate(item.updatedAt)}` : ""}
          </p>
          {ending !== undefined && (
            <p className="kt-item-worry">
              {ending === HIDDEN_SIGN_IN
                ? "This address might have a password in it, so part of it is hidden, and"
                : ending
                  ? `This address ends in ${ending}, and`
                  : "This address has nothing extra on the end, but"}{" "}
              another one like it is different. They could be two separate accounts.
            </p>
          )}
          {facts.length > 0 && <p className="kt-item-fact">{facts.join(" ")}</p>}
          {worries.length > 0 && <p className="kt-item-worry">{worries.join(" ")}</p>}
        </div>

        <div className="kt-choices" role="group" aria-label={`What to do with ${clip(item.title)}`}>
          {CHOICES.map((c) => (
            <button
              key={c.action}
              type="button"
              className="kt-choice"
              data-kind={c.action}
              aria-pressed={action === c.action}
              onClick={() => choose(c.action)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {action === "move" && (
        <div className="kt-more">
          <label className="kt-field">
            <span>Which folder should it go in?</span>
            <input
              type="text"
              className="kt-input"
              value={choice?.targetVault ?? folder}
              onChange={(e) => onFolder(e.target.value)}
            />
          </label>
        </div>
      )}

      {action === "close_first" && (
        <div className="kt-more">
          <p>
            Keytidy can’t close it for you.{" "}
            {closure && closeUrl ? (
              <>
                {EFFORT[closure.difficulty]}{" "}
                <a href={closeUrl} target="_blank" rel="noopener noreferrer" className="kt-link">
                  Open {closure.name}'s page <ExternalIcon size={14} />
                </a>
              </>
            ) : (
              <>
                Go to {site} yourself, sign in, and look under Account or Privacy. Type the address in, because adverts in
                search results can be fakes.
              </>
            )}
          </p>
          {closure?.notes && <p className="kt-quiet">{closure.notes}</p>}
          <label className="kt-tick">
            <input
              type="checkbox"
              checked={Boolean(choice?.closedConfirmed)}
              onChange={(e) => onChoose({ action: "close_first", closedConfirmed: e.target.checked })}
            />
            I’ve closed this account
          </label>
        </div>
      )}
    </div>
  );
}
