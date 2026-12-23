import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import KeytidyBoard from "../../../packages/ui/src/KeytidyBoard";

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
          <div className="kt-offline-title">Keytidy</div>
        </div>
      </header>

      <main>
        <section className="kt-offline-intro">
          <h1>Tidy up your saved passwords</h1>
          <p>
            Keytidy finds the copies and the junk, you choose what stays, and you get a clean file to put back. It works on this
            computer with the Wi-Fi off, and nothing is sent anywhere.
          </p>
          <p>If you’d like a practice go, press Made up example.</p>
        </section>

        <KeytidyBoard initialMode="local" standaloneOffline={true} />
      </main>

      <footer className="kt-offline-footer">
        <span>
          Made by{" "}
          <a href="https://campfirelabs.co.uk/" target="_blank" rel="noopener noreferrer">
            Campfire Labs
          </a>
          , who build apps and websites. Free under the MIT licence, and you use it at your own risk.
        </span>
        <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
          Guides and code on GitHub
        </a>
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
