import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { problemsIn } from "./offline-rules";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = problemsIn(readFileSync(resolve(root, "dist/keytidy-offline.html"), "utf8"));

for (const problem of problems) console.error(`FAIL  ${problem}`);
if (problems.length > 0) process.exit(1);
console.log("PASS  The security policy is exactly as expected, and the code has none of the usual ways to send anything.");
