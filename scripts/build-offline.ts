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
  max-width: 1080px;
  margin: 0 auto;
  padding: 20px 16px 56px;
}
.kt-offline-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.kt-offline-title {
  font-size: 19px;
  font-weight: 700;
}
.kt-offline-intro {
  padding: 32px 0 28px;
  max-width: 66ch;
}
.kt-offline-intro h1 {
  margin: 0 0 12px;
  font-size: clamp(30px, 4.4vw, 46px);
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.08;
}
.kt-offline-intro p {
  margin: 0 0 10px;
  font-size: 17px;
  line-height: 1.55;
}
.kt-offline-footer {
  margin-top: 28px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px 24px;
  font-size: 15px;
  color: #516359;
}
.kt-offline-footer a {
  color: #245C42;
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
