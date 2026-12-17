import type { AgentTool } from "@/layers/agent/types";
import { assertSandboxPathAllowed } from "@/layers/environment/sandbox/guard";
import type { SandboxConfig } from "@/layers/environment/types";

const DEFAULT_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "__pycache__", ".venv"]);

function getBuiltinMod<T = any>(name: string): T | undefined {
  const proc = typeof process !== "undefined" ? (process as any) : undefined;
  if (proc && typeof proc.getBuiltinModule === "function") {
    return proc.getBuiltinModule(name) as T;
  }
  return undefined;
}

function getRuntimeFsModules(): { fs: any; fsp: any; pathMod: any; crypto: any } {
  const fs = getBuiltinMod("node:fs");
  const fsp = getBuiltinMod("node:fs/promises");
  const pathMod = getBuiltinMod("node:path");
  const crypto = getBuiltinMod("node:crypto");
  if (!fs || !fsp || !pathMod) {
    throw new Error("[Liate Sandbox Error]: Builtin 'fs' tool requires a Node/Bun filesystem runtime.");
  }
  return { fs, fsp, pathMod, crypto };
}

function resolveSandboxConfig(context?: any): SandboxConfig {
  const rawCtxSandbox = context?.sandbox;
  const allowWritesEnv = String(process?.env?.LIATE_FS_ALLOW_WRITE || "").toLowerCase() === "true";
  const denyFsEnv = String(process?.env?.LIATE_FS_DENY || "").toLowerCase() === "true";
  const envAllowedPaths = process?.env?.LIATE_FS_ALLOWED_PATHS
    ? process.env.LIATE_FS_ALLOWED_PATHS.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;

  return {
    allowedDomains: [],
    denyNetwork: false,
    allowedPaths: rawCtxSandbox?.allowedPaths ?? envAllowedPaths,
    deniedPaths: rawCtxSandbox?.deniedPaths,
    denyFs: rawCtxSandbox?.denyFs ?? denyFsEnv,
    readOnlyFs: rawCtxSandbox?.readOnlyFs ?? !allowWritesEnv,
    allowSensitiveFiles: rawCtxSandbox?.allowSensitiveFiles ?? false,
    env: {}
  };
}

function resolveCanonical(targetAbs: string, fs: any, pathMod: any): string {
  let curr = targetAbs;
  const tail: string[] = [];
  while (curr && !fs.existsSync(curr)) {
    const parent = pathMod.dirname(curr);
    if (parent === curr) break;
    tail.unshift(pathMod.basename(curr));
    curr = parent;
  }
  const baseReal = fs.existsSync(curr) ? fs.realpathSync(curr) : curr;
  return tail.length > 0 ? pathMod.resolve(baseReal, ...tail) : baseReal;
}

function resolveConfinedPath(rawPath: string, rootDir: string, fs: any, pathMod: any): string {
  const cleaned = String(rawPath || ".").trim() || ".";
  const rootAbs = pathMod.resolve(rootDir);
  const candidateAbs = pathMod.isAbsolute(cleaned) ? pathMod.resolve(cleaned) : pathMod.resolve(rootAbs, cleaned);
  const rel = pathMod.relative(rootAbs, candidateAbs);

  if (rel === ".." || rel.startsWith(`..${pathMod.sep}`) || pathMod.isAbsolute(rel)) {
    throw new Error(`[Liate FS Security]: Access outside workspace '${rootAbs}' denied for '${rawPath}'.`);
  }

  const realRoot = resolveCanonical(rootAbs, fs, pathMod);
  const realCandidate = resolveCanonical(candidateAbs, fs, pathMod);
  const realRel = pathMod.relative(realRoot, realCandidate);
  if (realRel === ".." || realRel.startsWith(`..${pathMod.sep}`) || pathMod.isAbsolute(realRel)) {
    throw new Error(`[Liate FS Security]: Symlink escape blocked for '${rawPath}'.`);
  }

  return candidateAbs;
}

/**
 * Built-in Layer [T] Workspace Filesystem Tool ("fs").
 * Supports list, read, stat, search (and opt-in write/mkdir) confined inside the workspace
 * and protected by Layer [E] SandboxConfig path policies.
 */
export const builtinFsTool: AgentTool = {
  name: "fs",
  description:
    "Inspect, read, search, or write workspace files safely under Layer [E] sandbox guards. Actions: list, read, stat, search, write, mkdir.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "read", "stat", "search", "write", "mkdir"],
        description: "Filesystem action to perform."
      },
      path: {
        type: "string",
        description: "Workspace-relative path (default: '.')."
      },
      content: {
        type: "string",
        description: "UTF-8 file contents for 'write'."
      },
      query: {
        type: "string",
        description: "Substring or case-insensitive query for 'search'."
      },
      recursive: {
        type: "boolean",
        description: "Whether 'list' recurses into subdirectories."
      },
      startLine: {
        type: "number",
        description: "1-based start line for 'read'."
      },
      endLine: {
        type: "number",
        description: "1-based inclusive end line for 'read'."
      },
      maxEntries: {
        type: "number",
        description: "Maximum entries/matches returned (default: 80, max: 250)."
      },
      maxChars: {
        type: "number",
        description: "Maximum character output for 'read' (default: 32768)."
      }
    },
    required: ["action"]
  },
  execute: async (args, context) => {
    const { fs, fsp, pathMod, crypto } = getRuntimeFsModules();
    const action = String(args.action || "").trim().toLowerCase();
    const rootDir = process.cwd();
    const targetInput = String(args.path ?? ".").trim() || ".";
    const mode: "read" | "write" = action === "write" || action === "mkdir" ? "write" : "read";
    const sandbox = resolveSandboxConfig(context);

    const targetAbs = resolveConfinedPath(targetInput, rootDir, fs, pathMod);
    assertSandboxPathAllowed(targetAbs, mode, sandbox);

    if (action === "stat") {
      if (!fs.existsSync(targetAbs)) {
        return JSON.stringify({ exists: false, path: targetInput });
      }
      const st = await fsp.stat(targetAbs);
      return JSON.stringify({
        exists: true,
        path: pathMod.relative(rootDir, targetAbs).replace(/\\/g, "/") || ".",
        kind: st.isDirectory() ? "dir" : "file",
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString()
      });
    }

    if (action === "list") {
      if (!fs.existsSync(targetAbs)) {
        return JSON.stringify({ exists: false, path: targetInput, entries: [] });
      }
      const limit = Math.min(Math.max(Number(args.maxEntries ?? 80), 1), 250);
      const recursive = Boolean(args.recursive);
      const entries: Array<{ path: string; kind: "file" | "dir"; sizeBytes?: number }> = [];

      const walk = async (dirAbs: string) => {
        if (entries.length >= limit) return;
        const dirents = await fsp.readdir(dirAbs, { withFileTypes: true });
        for (const d of dirents) {
          if (entries.length >= limit) break;
          if (DEFAULT_SKIP_DIRS.has(d.name)) continue;
          const childAbs = pathMod.join(dirAbs, d.name);
          const relPath = pathMod.relative(rootDir, childAbs).replace(/\\/g, "/");
          if (d.isDirectory()) {
            entries.push({ path: relPath, kind: "dir" });
            if (recursive) await walk(childAbs);
          } else {
            entries.push({ path: relPath, kind: "file" });
          }
        }
      };

      await walk(targetAbs);
      return JSON.stringify({
        path: pathMod.relative(rootDir, targetAbs).replace(/\\/g, "/") || ".",
        count: entries.length,
        entries
      });
    }

    if (action === "read") {
      if (!fs.existsSync(targetAbs)) {
        throw new Error(`File not found: '${targetInput}'`);
      }
      const st = await fsp.stat(targetAbs);
      if (st.isDirectory()) {
        throw new Error(`Path '${targetInput}' is a directory; use action 'list'.`);
      }
      const maxChars = Math.min(Math.max(Number(args.maxChars ?? 32768), 128), 262144);
      const rawText = await fsp.readFile(targetAbs, "utf-8");
      const lines = rawText.split(/\r?\n/);
      const start = args.startLine ? Math.max(1, Number(args.startLine)) : 1;
      const end = args.endLine ? Math.min(lines.length, Number(args.endLine)) : lines.length;
      let sliced = lines.slice(start - 1, end).join("\n");
      let truncated = false;
      if (sliced.length > maxChars) {
        sliced = sliced.slice(0, maxChars);
        truncated = true;
      }
      return JSON.stringify({
        path: pathMod.relative(rootDir, targetAbs).replace(/\\/g, "/"),
        totalLines: lines.length,
        startLine: start,
        endLine: Math.min(end, lines.length),
        truncated,
        content: sliced
      });
    }

    if (action === "search") {
      const query = String(args.query || "").trim();
      if (!query) {
        throw new Error("Search requires non-empty 'query' parameter.");
      }
      const queryLower = query.toLowerCase();
      const maxMatches = Math.min(Math.max(Number(args.maxEntries ?? 40), 1), 200);
      const matches: Array<{ path: string; line: number; snippet: string }> = [];

      const searchDir = async (dirAbs: string) => {
        if (matches.length >= maxMatches) return;
        const dirents = await fsp.readdir(dirAbs, { withFileTypes: true });
        for (const d of dirents) {
          if (matches.length >= maxMatches) break;
          if (DEFAULT_SKIP_DIRS.has(d.name)) continue;
          const childAbs = pathMod.join(dirAbs, d.name);
          if (d.isDirectory()) {
            await searchDir(childAbs);
            continue;
          }
          try {
            assertSandboxPathAllowed(childAbs, "read", sandbox);
          } catch {
            continue;
          }
          const st = await fsp.stat(childAbs);
          if (st.size > 512 * 1024) continue;
          const text = await fsp.readFile(childAbs, "utf-8");
          if (text.includes("\u0000")) continue;
          const lines = text.split(/\r?\n/);
          for (let idx = 0; idx < lines.length; idx++) {
            if (lines[idx].toLowerCase().includes(queryLower)) {
              matches.push({
                path: pathMod.relative(rootDir, childAbs).replace(/\\/g, "/"),
                line: idx + 1,
                snippet: lines[idx].trim().slice(0, 200)
              });
              if (matches.length >= maxMatches) break;
            }
          }
        }
      };

      const st = fs.existsSync(targetAbs) ? await fsp.stat(targetAbs) : null;
      if (!st) {
        return JSON.stringify({ query, count: 0, matches: [] });
      }
      if (st.isDirectory()) {
        await searchDir(targetAbs);
      } else {
        const text = await fsp.readFile(targetAbs, "utf-8");
        const lines = text.split(/\r?\n/);
        for (let idx = 0; idx < lines.length && matches.length < maxMatches; idx++) {
          if (lines[idx].toLowerCase().includes(queryLower)) {
            matches.push({
              path: pathMod.relative(rootDir, targetAbs).replace(/\\/g, "/"),
              line: idx + 1,
              snippet: lines[idx].trim().slice(0, 200)
            });
          }
        }
      }
      return JSON.stringify({ query, count: matches.length, matches });
    }

    if (action === "mkdir") {
      await fsp.mkdir(targetAbs, { recursive: true });
      return JSON.stringify({
        ok: true,
        action: "mkdir",
        path: pathMod.relative(rootDir, targetAbs).replace(/\\/g, "/")
      });
    }

    if (action === "write") {
      if (typeof args.content !== "string") {
        throw new Error("Action 'write' requires string 'content'.");
      }
      await fsp.mkdir(pathMod.dirname(targetAbs), { recursive: true });
      const suffix = crypto ? crypto.randomBytes(6).toString("hex") : String(Date.now());
      const tmpPath = `${targetAbs}.tmp.${process.pid}.${suffix}`;
      try {
        await fsp.writeFile(tmpPath, args.content, "utf-8");
        await fsp.rename(tmpPath, targetAbs);
      } catch (err) {
        try {
          await fsp.unlink(tmpPath);
        } catch {}
        throw err;
      }
      return JSON.stringify({
        ok: true,
        action: "write",
        path: pathMod.relative(rootDir, targetAbs).replace(/\\/g, "/"),
        bytesWritten: Buffer.byteLength(args.content, "utf-8")
      });
    }

    throw new Error(`Unsupported fs action '${args.action}'. Use: list, read, stat, search, write, mkdir.`);
  }
};
