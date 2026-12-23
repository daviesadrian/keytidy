import { useState } from "react";
import {
  exportBitwardenJson,
  exportCleanCsv,
  exportCloseFirstChecklistHtml,
  exportOnePasswordCliScript,
  whatIsLeftOut,
  type ClassifiedItem,
  type DecisionRecord,
  type TriageCounts,
  type VaultItem,
} from "../../core/src/index";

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

function LeftOut({ things }: { things: string[] }) {
  return things.length > 0 ? <p className="kt-left-out">Leaves out {things.join(", ")}.</p> : null;
}

export interface SaveFilesProps {
  isSample: boolean;
  items: VaultItem[];
  classified: ClassifiedItem[];
  decisions: Record<string, DecisionRecord>;
  counts: TriageCounts;
  folders: { id: string; name: string }[];
  otherItems: Record<string, unknown>[];
  collections: Record<string, unknown>[];
}

export function SaveFiles({ isSample, items, classified, decisions, counts, folders, otherItems, collections }: SaveFilesProps) {
  const [notice, setNotice] = useState("");
  const name = isSample ? "keytidy-example" : "keytidy";
  const kept = counts.total - counts.bin;

  const save = (file: string, mime: string, make: () => { content: string; say?: string }) => {
    try {
      const { content, say = "Saved. Have a look in your Downloads." } = make();
      triggerDownload(`${name}-${file}`, content, `${mime};charset=utf-8`);
      setNotice(say);
    } catch {
      setNotice("That file didn’t save. There could be too much in it for your browser. Nothing you dropped in has changed.");
    }
  };
  const saveCsv = (format: "apple" | "chrome") =>
    save(format === "apple" ? "apple-passwords-clean.csv" : "chrome-clean.csv", "text/csv", () => {
      const out = exportCleanCsv(items, decisions, format);
      return {
        content: out.csv,
        say: out.skippedTotpWarning
          ? "Saved, but Chrome’s file can’t hold 2FA codes, so they’ve been left out. Use the Apple or Bitwarden file if you need them."
          : undefined,
      };
    });

  return (
    <div className="kt-save" id="kt-save">
      <h3>Save your clean file</h3>
      <p>
        {isSample
          ? "These are Sam’s made up logins, so have a go if you want to see what you get."
          : `It’ll have ${kept} login${kept === 1 ? "" : "s"} in it. The files you dropped in haven’t been touched.`}
      </p>
      <p>
        Pick the app you want your passwords in, save the file, then use Import in that app. Importing adds logins and leaves
        the old ones where they are, so{" "}
        <a
          className="kt-link"
          href="https://github.com/daviesadrian/keytidy/blob/main/docs/MOVING-MANAGERS.md"
          target="_blank"
          rel="noopener noreferrer"
        >
          read how to clear those out
        </a>{" "}
        before you start.
      </p>

      <p className="kt-warn">
        {isSample ? "When you do this with your own logins, the file" : "This file"} holds your real passwords, and anybody who opens it can read them. Don’t open it in a spreadsheet, because
        that can change what’s in it. Once it’s imported and you’ve checked it worked, delete it and empty the bin on your computer.
      </p>

      {counts.closePending > 0 && (
        <p className="kt-warn">
          You’ve still got {counts.closePending} account{counts.closePending === 1 ? "" : "s"} to close. Save the checklist, and
          keep {counts.closePending === 1 ? "that login" : "those logins"} until you’ve done it.
        </p>
      )}

      <p className="kt-notice" role="status">
        {notice}
      </p>

      <ul className="kt-save-list">
        {counts.close_first > 0 && (
          <li>
            <div>
              <h4>Checklist of accounts to close</h4>
              <p>
                A page listing {counts.close_first === 1 ? "the account" : `the ${counts.close_first} accounts`} you marked, with links
                and a box to tick. No passwords in it.
              </p>
            </div>
            <button
              type="button"
              className="kt-btn"
              onClick={() =>
                save("accounts-to-close.html", "text/html", () => ({
                  content: exportCloseFirstChecklistHtml(classified, decisions).html,
                }))
              }
            >
              Save the checklist
            </button>
          </li>
        )}
        <li>
          <div>
            <h4>Apple Passwords</h4>
            <p>
              Name, one web address, username, password, notes and 2FA code. Moving to
              1Password? Use this file, and in 1Password choose File, Import and Safari.
            </p>
            <LeftOut things={whatIsLeftOut(items, decisions, otherItems.length, "apple")} />
          </div>
          <button type="button" className="kt-btn" onClick={() => saveCsv("apple")}>
            Save for Apple
          </button>
        </li>
        <li>
          <div>
            <h4>Chrome</h4>
            <p>Name, one web address, username, password and note.</p>
            <LeftOut things={whatIsLeftOut(items, decisions, otherItems.length, "chrome")} />
          </div>
          <button type="button" className="kt-btn" onClick={() => saveCsv("chrome")}>
            Save for Chrome
          </button>
        </li>
        <li>
          <div>
            <h4>Bitwarden</h4>
            <p>
              Logins from a Bitwarden file go back with everything that was in it. Ones from other apps keep one web address, their
              notes, 2FA code and folder.
            </p>
            <LeftOut things={whatIsLeftOut(items, decisions, 0, "bitwarden")} />
          </div>
          <button
            type="button"
            className="kt-btn"
            onClick={() =>
              save("bitwarden-clean.json", "application/json", () => ({
                content: exportBitwardenJson(items, decisions, folders, otherItems, collections).json,
              }))
            }
          >
            Save for Bitwarden
          </button>
        </li>
      </ul>

      <details className="kt-fold">
        <summary>Will my passkeys come with me?</summary>
        <p>
          Passkeys are the sign-ins that use your face or fingerprint. Only Bitwarden’s file can hold them. If you’re changing
          apps, keep the old one until each passkey works in the new one.
        </p>
      </details>
      <details className="kt-fold">
        <summary>Staying with 1Password? (for people who use Terminal)</summary>
        <p>
          This saves a script that makes the changes inside 1Password itself. It shows you the plan and changes nothing until
          you run it again and tell it to go ahead. Anything you binned goes to 1Password’s Archive, where you can get it back.
          There are no passwords in the file. If you’ve marked any to move, make a vault with that name first. It hasn’t been
          tried on a real account yet, so test it with one login.
        </p>
        <button
          type="button"
          className="kt-btn"
          onClick={() =>
            save("1password-cleanup.sh", "text/x-shellscript", () => {
              const out = exportOnePasswordCliScript(items, decisions);
              return { content: out.script, say: out.leftOut.length > 0 ? `Saved. ${out.leftOut.join(" ")}` : undefined };
            })
          }
        >
          Save the 1Password script
        </button>
      </details>

      <p className="kt-quiet">
        Keytidy is free and you use it at your own risk. Keep a backup, and check your clean file works before you delete
        anything.
      </p>
    </div>
  );
}
