// Dependency-free tests. Run with:  node tests/run.mjs
// (Node 18+; writes a sample export to tests/output/ for manual inspection.)
// No Node? Open tests/browser.html through any local web server instead.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runTests } from "./cases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { passed, failed, log, outputs } = runTests();
for (const line of log) console.log(line);

const outDir = join(here, "output");
mkdirSync(outDir, { recursive: true });
for (const [ext, content] of Object.entries(outputs)) writeFileSync(join(outDir, `sample.${ext}`), content);

console.log(`\n${passed} passed, ${failed} failed. Sample exports written to tests/output/`);
process.exit(failed ? 1 : 0);
