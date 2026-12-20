// すべての .js / .mjs の構文を node --check で確かめる（CI の最初の段階。依存パッケージは不要）
//   node scripts/check-syntax.mjs
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "review", "readme", "notes"]);

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(join(dir, entry.name));
    } else if (/\.(?:m?js)$/.test(entry.name)) {
      yield join(dir, entry.name);
    }
  }
}

let failed = 0;
let count = 0;
for (const file of walk(ROOT)) {
  count++;
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  } catch (err) {
    failed++;
    console.error(`✗ ${relative(ROOT, file)}\n${String(err.stderr || err.message).trim()}\n`);
  }
}
console.log(failed ? `${failed} / ${count} file(s) have syntax errors` : `syntax ok (${count} files)`);
process.exit(failed ? 1 : 0);
