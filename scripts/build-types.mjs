#!/usr/bin/env node
/**
 * Emits TypeScript declaration files into `dist/types` and rewrites `@/` path aliases
 * to standard relative `.d.ts` import paths for consumers.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const tsRoot = path.join(root, "sdk", "liate-ts");
const outDir = path.join(tsRoot, "dist", "types");
const tscBin = path.join(tsRoot, "node_modules", "typescript", "bin", "tsc");

if (fs.existsSync(outDir)) {
  fs.rmSync(outDir, { recursive: true, force: true });
}

execFileSync(
  process.execPath,
  [
    tscBin,
    "--project",
    path.join(tsRoot, "tsconfig.json"),
    "--declaration",
    "--emitDeclarationOnly",
    "--outDir",
    outDir,
    "--rootDir",
    path.join(tsRoot, "src")
  ],
  { cwd: tsRoot, stdio: "inherit" }
);

function rewriteAliasPaths(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteAliasPaths(fullPath);
    } else if (entry.name.endsWith(".d.ts")) {
      const content = fs.readFileSync(fullPath, "utf8");
      const rewritten = content.replace(/(["'])@\/([^"']+)\1/g, (_m, quote, targetSubpath) => {
        const absTarget = path.join(outDir, targetSubpath);
        let rel = path.relative(path.dirname(fullPath), absTarget).replace(/\\/g, "/");
        if (!rel.startsWith(".")) {
          rel = `./${rel}`;
        }
        return `${quote}${rel}${quote}`;
      });
      if (rewritten !== content) {
        fs.writeFileSync(fullPath, rewritten, "utf8");
      }
    }
  }
}

if (fs.existsSync(outDir)) {
  rewriteAliasPaths(outDir);
}
console.log("[build:types] Emitted and normalized declarations in dist/types");
