import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "apps/offline-html/src/main.tsx");
const cssPath = resolve(root, "packages/ui/src/keytidy.css");
const distDir = resolve(root, "dist");
const outHtml = resolve(distDir, "keytidy-offline.html");
const outSha = resolve(distDir, "keytidy-offline.sha256");

mkdirSync(distDir, { recursive: true });

const buildResult = await Bun.build({
  entrypoints: [entry],
  target: "browser",
  minify: true,
  define: {
    "process.env.NODE_ENV": '"production"',
  },
});

if (!buildResult.success) {
  console.error("Offline HTML build failed:");
  for (const log of buildResult.logs) console.error(log);
  process.exit(1);
}

const jsBundle = await buildResult.outputs[0]!.text();
// Escape HTML script terminators and comment openers inside inline module JS
const safeJs = jsBundle.replaceAll(/<\/(script)/gi, "<\\/$1").replaceAll("<!" + "--", "<\\!--");
const boardCss = readFileSync(cssPath, "utf8").replaceAll(/<\/(style)/gi, "<\\/$1");

const shellCss = `
html, body {
  margin: 0;
  padding: 0;
  background: #FAF9F5;
  color: #10231A;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.kt-offline-page {
  max-width: 1100px;
  margin: 0 auto;
  padding: 28px 24px 64px;
}
.kt-offline-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 22px;
  border-bottom: 1px solid rgba(16, 35, 26, 0.1);
}
.kt-offline-brand {
  display: inline-flex;
  align-items: center;
  gap: 11px;
}
.kt-offline-title {
  font-size: 19px;
  font-weight: 800;
  letter-spacing: -0.025em;
  line-height: 1.1;
}
.kt-offline-sub {
  font-size: 12.5px;
  color: #516359;
  margin-top: 2px;
}
.kt-offline-badge {
  font-size: 12.5px;
  font-weight: 700;
  padding: 7px 14px;
  border-radius: 999px;
  background: #E8F4ED;
  color: #245C42;
  border: 1px solid rgba(36, 92, 66, 0.22);
}
.kt-offline-intro {
  padding: 36px 0 28px;
  max-width: 68ch;
}
.kt-offline-intro h1 {
  margin: 0 0 12px;
  font-size: clamp(28px, 4.2vw, 44px);
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.08;
}
.kt-offline-intro p {
  margin: 0;
  font-size: 16.5px;
  line-height: 1.6;
  color: #516359;
}
.kt-offline-footer {
  margin-top: 36px;
  padding-top: 18px;
  border-top: 1px solid rgba(16, 35, 26, 0.1);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
  color: #516359;
}
`;

// Pin exact script integrity hash in CSP instead of script-src 'unsafe-inline'
const scriptHashB64 = createHash("sha256").update(safeJs, "utf8").digest("base64");

// The licences ask for their notices to travel with every copy, and this file is the copy people get.
const notices = ["LICENSE", "THIRD-PARTY-NOTICES.md"].map((f) => readFileSync(resolve(root, f), "utf8")).join("\n");
if (notices.includes("--")) throw new Error("The notices can't contain two dashes in a row, because that would end the comment.");

const html = `<!doctype html>
<!--
${notices}
-->
<html lang="en-GB">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${scriptHashB64}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';" />
  <title>Keytidy by Campfire Labs</title>
  <style>${shellCss}\n${boardCss}</style>
</head>
<body>
  <div id="root"></div>
  <script type="module">${safeJs}</script>
</body>
</html>
`;

writeFileSync(outHtml, html, "utf8");
const sha256 = createHash("sha256").update(html, "utf8").digest("hex");
writeFileSync(outSha, `${sha256}  keytidy-offline.html\n`, "utf8");

const kb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
console.log(`Built dist/keytidy-offline.html (${kb} KB)`);
console.log(`SHA-256: ${sha256}`);
