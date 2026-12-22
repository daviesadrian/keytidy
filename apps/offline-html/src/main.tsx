import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import KeytidyBoard from "../../../packages/ui/src/KeytidyBoard";
import { GitHubIcon } from "../../../packages/ui/src/icons";

const GITHUB_REPO_URL = "https://github.com/daviesadrian/keytidy";

function CampfireFlameMark() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M17.4 3.2c.6 4.7-2.6 7.5-4.8 10.6-2.1 2.9-2.8 6.4-.8 9.8 1.5 2.5 4.2 4.2 7.3 4.2 5.1 0 8.9-4.1 8.9-9.5 0-5.8-4.5-10.7-10.6-15.1Z"
        fill="#245C42"
      />
      <path
        d="M11.6 11.4c-3.7 2.8-6.4 6.5-6.4 10.7 0 3.7 2.4 6.7 6 7.5-2.1-2.5-2.3-6.1-.4-9.1 1.1-1.8 2.4-3.3 3.4-5.1-.8-1.5-1.6-2.8-2.6-4Z"
        fill="#B8F066"
      />
    </svg>
  );
}

function OfflineShell() {
  return (
    <div className="kt-offline-page">
      <header className="kt-offline-header">
        <div className="kt-offline-brand">
          <CampfireFlameMark />
          <div>
            <div className="kt-offline-title">Keytidy</div>
            <div className="kt-offline-sub">by Campfire Labs · Free &amp; Open Source (MIT)</div>
          </div>
        </div>
        <div className="kt-offline-badge">Works offline. Nothing is sent.</div>
      </header>

      <main className="kt-offline-main">
        <section className="kt-offline-intro">
          <h1>Tidy scattered passwords without sending a byte.</h1>
          <p>
            Drop exports from Chrome, Apple Passwords, Bitwarden or 1Password below, or explore the 48-account UK sample
            first. Everything runs inside this one file, on your own device, even with the Wi-Fi off.
          </p>
        </section>

        <KeytidyBoard initialMode="local" standaloneOffline={true} />
      </main>

      <footer className="kt-offline-footer">
        <span>Keytidy by Campfire Labs Ltd · MIT Licence · Use at your own risk</span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <span>No servers · No cookies · No tracking</span>
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              color: "#10231A",
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            <GitHubIcon size={15} />
            GitHub &amp; Guides
          </a>
        </span>
      </footer>
    </div>
  );
}

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <StrictMode>
      <OfflineShell />
    </StrictMode>,
  );
}
