import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export const LIATE_DIR_NAME = ".liate";

export type LiateSubdir = "logs" | "checkpoints" | "sessions" | "versions" | "skills";

const SENSITIVE_BASENAMES = new Set([
  ".env",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  "id_rsa",
  "id_ed25519",
  "id_dsa",
  "id_ecdsa"
]);

/**
 * Resolves the active `.liate` workspace root directory.
 * Respects `LIATE_HOME` override when configured; defaults to `<cwd>/.liate`.
 */
export function resolveLiateRoot(cwd: string = process.cwd()): string {
  const customHome = process.env.LIATE_HOME?.trim();
  if (customHome) {
    return isAbsolute(customHome) ? resolve(customHome) : resolve(cwd, customHome);
  }
  return resolve(cwd, LIATE_DIR_NAME);
}

/**
 * Resolves the user-level `~/.liate` directory.
 */
export function resolveUserLiateRoot(): string {
  return resolve(os.homedir(), LIATE_DIR_NAME);
}

/**
 * Resolves a standard `.liate` storage subdirectory (logs, checkpoints, sessions, versions, skills).
 */
export function resolveLiateSubdir(subdir: LiateSubdir, cwd: string = process.cwd()): string {
  return resolve(resolveLiateRoot(cwd), subdir);
}

/**
 * Resolves a file path safely confined within `.liate/`.
 */
export function resolveLiateFile(relativePath: string, cwd: string = process.cwd()): string {
  return resolveSafePath(relativePath, resolveLiateRoot(cwd));
}

/**
 * Sanitizes an identifier into a filesystem-safe slug.
 */
export function sanitizeFileSlug(name: string, fallback = "item"): string {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

function isEscapingRelative(rel: string): boolean {
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function resolveCanonicalWithTail(targetAbs: string): string {
  let curr = targetAbs;
  const tail: string[] = [];
  while (curr && !existsSync(curr)) {
    const parent = dirname(curr);
    if (parent === curr) break;
    tail.unshift(curr.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    curr = parent;
  }
  const baseReal = existsSync(curr) ? realpathSync(curr) : curr;
  return tail.length > 0 ? resolve(baseReal, ...tail) : baseReal;
}

/**
 * Resolves `targetPath` strictly inside `rootDir` (defaulting to `process.cwd()`).
 * Blocks `..` traversal, Windows cross-drive paths, and symlink escapes.
 */
export function resolveSafePath(
  targetPath: string,
  rootDir: string = process.cwd(),
  options: { checkSymlinks?: boolean } = {}
): string {
  const raw = String(targetPath || "").trim();
  if (!raw) {
    throw new Error("[Liate FS Error]: Path cannot be empty.");
  }

  const rootAbs = resolve(rootDir);
  const candidateAbs = isAbsolute(raw) ? resolve(raw) : resolve(rootAbs, raw);
  const rel = relative(rootAbs, candidateAbs);
  if (isEscapingRelative(rel)) {
    throw new Error(`[Liate FS Security]: Access outside root directory '${rootAbs}' denied for '${targetPath}'.`);
  }

  if (options.checkSymlinks !== false) {
    const realRoot = resolveCanonicalWithTail(rootAbs);
    const realCandidate = resolveCanonicalWithTail(candidateAbs);
    const realRel = relative(realRoot, realCandidate);
    if (isEscapingRelative(realRel)) {
      throw new Error(`[Liate FS Security]: Symlink escape blocked for '${targetPath}'.`);
    }
  }

  return candidateAbs;
}

/**
 * Detects sensitive credential/config file paths that should be blocked from agent tools by default.
 */
export function isSensitiveFilePath(targetPath: string, allowSensitive = false): boolean {
  if (allowSensitive) return false;
  const normalized = String(targetPath || "").replace(/\\/g, "/").toLowerCase();
  const base = normalized.split("/").pop() || "";

  if (SENSITIVE_BASENAMES.has(base) || base.startsWith(".env.")) {
    return true;
  }
  if (/\.(pem|key|p12|pfx)$/.test(base)) {
    return true;
  }
  if (normalized.includes("/.ssh/") || normalized.endsWith("/.git/config")) {
    return true;
  }
  if (
    normalized.includes("/.liate/.env") ||
    normalized.includes("/.liate/config.json") ||
    normalized.includes("/.liate/config.env") ||
    normalized.includes("/.liate/mcp.json")
  ) {
    return true;
  }
  return false;
}

export function ensureDirSync(dirPath: string): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

export async function ensureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
}

function makeTempPath(filePath: string): string {
  const token = randomBytes(6).toString("hex");
  return `${filePath}.tmp.${process.pid}.${token}`;
}

/**
 * Atomically writes UTF-8 content by staging into a sibling temp file and renaming.
 */
export function writeFileAtomicSync(filePath: string, content: string): void {
  ensureDirSync(dirname(filePath));
  const tmpPath = makeTempPath(filePath);
  try {
    writeFileSync(tmpPath, content, "utf-8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

/**
 * Async atomic UTF-8 file write using sibling temp file + rename.
 */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  await ensureDir(dirname(filePath));
  const tmpPath = makeTempPath(filePath);
  try {
    await writeFile(tmpPath, content, "utf-8");
    await rename(tmpPath, filePath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {}
    throw err;
  }
}

export function readJsonSafeSync<T = any>(filePath: string, fallback?: T): T | undefined {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomicSync(filePath: string, data: unknown, pretty = true): void {
  const payload = pretty ? JSON.stringify(data, null, 2) + "\n" : JSON.stringify(data);
  writeFileAtomicSync(filePath, payload);
}

export async function writeJsonAtomic(filePath: string, data: unknown, pretty = true): Promise<void> {
  const payload = pretty ? JSON.stringify(data, null, 2) + "\n" : JSON.stringify(data);
  await writeFileAtomic(filePath, payload);
}

export function appendJsonlLineSync(filePath: string, record: unknown): void {
  ensureDirSync(dirname(filePath));
  appendFileSync(filePath, JSON.stringify(record) + "\n", "utf-8");
}
