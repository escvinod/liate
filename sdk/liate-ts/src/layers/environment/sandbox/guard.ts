import type { SandboxConfig } from "@/layers/environment/types";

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

function normalizeSlashes(p: string): string {
  return String(p || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function isSensitiveNormalizedPath(normLower: string): boolean {
  const base = normLower.split("/").pop() || "";
  if (SENSITIVE_BASENAMES.has(base) || base.startsWith(".env.")) {
    return true;
  }
  if (/\.(pem|key|p12|pfx)$/.test(base)) {
    return true;
  }
  if (normLower.includes("/.ssh/") || normLower.endsWith("/.git/config")) {
    return true;
  }
  if (
    normLower.includes("/.liate/.env") ||
    normLower.includes("/.liate/config.json") ||
    normLower.includes("/.liate/config.env") ||
    normLower.includes("/.liate/mcp.json")
  ) {
    return true;
  }
  return false;
}

function matchesPrefixRule(normLower: string, rawRule: string): boolean {
  const rule = normalizeSlashes(rawRule).toLowerCase();
  if (!rule) return false;
  return normLower === rule || normLower.startsWith(`${rule}/`) || normLower.endsWith(`/${rule}`) || normLower.includes(`/${rule}/`);
}

/**
 * Enforces network & domain allowlist boundaries defined in SandboxConfig.
 */
export function assertSandboxNetworkAllowed(targetUrl: string, sandbox: SandboxConfig): void {
  if (sandbox.denyNetwork) {
    throw new Error(`Layer [E] Sandbox Violation: Network access is disabled (blocked ${targetUrl}).`);
  }
  if (sandbox.allowedDomains && sandbox.allowedDomains.length > 0) {
    let hostname: string;
    try {
      hostname = new URL(targetUrl).hostname.toLowerCase();
    } catch {
      throw new Error(`Layer [E] Sandbox Violation: Invalid URL '${targetUrl}'.`);
    }
    const allowed = sandbox.allowedDomains.some((d) => {
      const clean = d.toLowerCase().trim();
      return hostname === clean || hostname.endsWith(`.${clean}`);
    });
    if (!allowed) {
      throw new Error(
        `Layer [E] Sandbox Violation: Domain '${hostname}' is not in allowedDomains [${sandbox.allowedDomains.join(", ")}].`
      );
    }
  }
}

/**
 * Enforces filesystem access boundaries (pure Web-Standard string rules; zero Node imports for WASM safety).
 */
export function assertSandboxPathAllowed(
  targetPath: string,
  mode: "read" | "write",
  sandbox: SandboxConfig
): void {
  if (sandbox.denyFs) {
    throw new Error(`Layer [E] Sandbox Violation: Filesystem access is disabled (blocked '${targetPath}').`);
  }
  if (mode === "write" && sandbox.readOnlyFs) {
    throw new Error(`Layer [E] Sandbox Violation: Filesystem writes are disabled in read-only mode (blocked '${targetPath}').`);
  }

  const norm = normalizeSlashes(targetPath);
  const normLower = norm.toLowerCase();
  if (!norm) {
    throw new Error("Layer [E] Sandbox Violation: Target path cannot be empty.");
  }

  if (!sandbox.allowSensitiveFiles && isSensitiveNormalizedPath(normLower)) {
    throw new Error(`Layer [E] Sandbox Violation: Sensitive file access denied ('${targetPath}').`);
  }

  if (sandbox.deniedPaths && sandbox.deniedPaths.length > 0) {
    for (const denied of sandbox.deniedPaths) {
      if (matchesPrefixRule(normLower, denied)) {
        throw new Error(`Layer [E] Sandbox Violation: Path '${targetPath}' matches deniedPaths rule '${denied}'.`);
      }
    }
  }

  if (sandbox.allowedPaths && sandbox.allowedPaths.length > 0) {
    const ok = sandbox.allowedPaths.some((allowed) => matchesPrefixRule(normLower, allowed));
    if (!ok) {
      throw new Error(
        `Layer [E] Sandbox Violation: Path '${targetPath}' is outside allowedPaths [${sandbox.allowedPaths.join(", ")}].`
      );
    }
  }
}

/**
 * Executes an async operation with an active timeout guardrail.
 */
export async function runWithSandboxTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs: number = 30000,
  label: string = "Sandbox operation"
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) {
    return fn();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Layer [E] Sandbox Timeout: ${label} exceeded ${timeoutMs}ms.`));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
