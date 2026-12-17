// src/core/version.ts
export const VERSION = "0.6.0";
export const PACKAGE_NAME = "@openliate/liate";
export const LIATE_SPEC_VERSION = "1.0";

import {
  rustAumAssertMinVersion,
  rustAumCompareSemver,
  rustAumParseSemver,
  rustAumSatisfiesRange
} from "@/core/rust-bridge";

export const PROTOCOL_VERSIONS = {
  liate: "1.0",
  a2a: "1.0",
  otlp: "1.0",
} as const;

export type LiateRuntimeKind =
  | "bun"
  | "deno"
  | "node"
  | "fastly-compute"
  | "cloudflare-workers"
  | "edge-wasm"
  | "unknown";

export interface SemVerParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build?: string;
  raw: string;
}

export interface LiateRuntimeVersion {
  runtime: LiateRuntimeKind;
  runtimeVersion: string | null;
}

export interface LiateVersionInfo {
  name: string;
  version: string;
  semver: SemVerParts;
  runtime: LiateRuntimeKind;
  runtimeVersion: string | null;
  specVersion: string;
  protocols: typeof PROTOCOL_VERSIONS;
  userAgent: string;
}

function requireRustSemver<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error("[Liate Version Error]: Rust Core engine (liate.wasm) is required. Run 'bun run build:rust'.");
  }
  return value;
}

/**
 * Strictly parses a SemVer 2.0.0 string via Rust `liate-aum`, returning null when malformed.
 */
export function parseSemver(version: string): SemVerParts | null {
  if (typeof version !== "string") return null;
  const rustParsed = rustAumParseSemver(version);
  if (rustParsed === undefined) {
    throw new Error("[Liate Version Error]: Rust Core engine (liate.wasm) is required. Run 'bun run build:rust'.");
  }
  return rustParsed;
}

/**
 * Returns true when the provided string is a valid SemVer 2.0.0 identifier.
 */
export function isValidSemver(version: string): boolean {
  return parseSemver(version) !== null;
}

/**
 * Compares two SemVer 2.0.0 strings according to SemVer precedence rules in Rust `liate-aum`.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  return requireRustSemver(rustAumCompareSemver(a, b));
}

/**
 * Checks whether `current` meets or exceeds the specified `minimum` SemVer.
 */
export function satisfiesMinVersion(minimum: string, current: string = VERSION): boolean {
  return compareSemver(current, minimum) >= 0;
}

/**
 * Evaluates a SemVer range (`>=0.5.0 <1.0.0`, `^0.5.0`, `~0.5.0`, or `0.5.0`) via Rust `liate-aum`.
 */
export function satisfiesVersionRange(current: string, range: string): boolean {
  if (typeof range !== "string" || !range.trim()) {
    throw new Error("[Liate Version Error]: Version range cannot be empty.");
  }
  return requireRustSemver(rustAumSatisfiesRange(current, range));
}

/**
 * Enforces an agent or plugin minimum/range requirement against `current` (defaults to `VERSION`) via Rust `liate-aum`.
 */
export function assertMinVersion(
  requirement: string,
  subject = "agent",
  current: string = VERSION
): void {
  requireRustSemver(rustAumAssertMinVersion(requirement, subject, current));
}

/**
 * Detects the active JavaScript / WebAssembly runtime using pure Web-Standard globals.
 */
export function detectRuntimeEnvironment(): LiateRuntimeVersion {
  const g = globalThis as Record<string, any>;

  if (g.Bun && typeof g.Bun.version === "string") {
    return { runtime: "bun", runtimeVersion: g.Bun.version };
  }
  if (g.Deno && g.Deno.version && typeof g.Deno.version.deno === "string") {
    return { runtime: "deno", runtimeVersion: g.Deno.version.deno };
  }
  if (typeof g.fastly === "object" && g.fastly !== null) {
    return { runtime: "fastly-compute", runtimeVersion: null };
  }
  if (typeof g.navigator?.userAgent === "string" && g.navigator.userAgent === "Cloudflare-Workers") {
    return { runtime: "cloudflare-workers", runtimeVersion: null };
  }
  if (g.process && g.process.versions && typeof g.process.versions.node === "string") {
    return { runtime: "node", runtimeVersion: g.process.versions.node };
  }
  if (typeof fetch === "function" && typeof Response === "function") {
    return { runtime: "edge-wasm", runtimeVersion: null };
  }
  return { runtime: "unknown", runtimeVersion: null };
}

/**
 * Formats an HTTP User-Agent string carrying Liate version and active runtime.
 */
export function getUserAgent(component?: string): string {
  const { runtime, runtimeVersion } = detectRuntimeEnvironment();
  const runtimeTag = runtimeVersion ? `${runtime}/${runtimeVersion}` : runtime;
  const suffix = component ? ` ${component.trim()}` : "";
  return `OpenLiate/${VERSION}${suffix} (${runtimeTag})`;
}

/**
 * Returns full Liate version, parsed SemVer components, active runtime, and protocol versions.
 */
export function getVersionInfo(): LiateVersionInfo {
  const [maj = 0, min = 0, pat = 0] = VERSION.split(".").map((n) => Number(n) || 0);
  const semver = rustAumParseSemver(VERSION) ?? {
    major: maj,
    minor: min,
    patch: pat,
    prerelease: [],
    raw: VERSION
  };
  const { runtime, runtimeVersion } = detectRuntimeEnvironment();
  return {
    name: PACKAGE_NAME,
    version: VERSION,
    semver,
    runtime,
    runtimeVersion,
    specVersion: LIATE_SPEC_VERSION,
    protocols: PROTOCOL_VERSIONS,
    userAgent: getUserAgent(),
  };
}

/**
 * Formats a concise human-readable version line for CLI banners and diagnostics.
 */
export function formatVersionBanner(verbose = false): string {
  const info = getVersionInfo();
  const rt = info.runtimeVersion ? `${info.runtime}/${info.runtimeVersion}` : info.runtime;
  if (!verbose) {
    return `Liate v${info.version} (${rt})`;
  }
  return [
    `Liate v${info.version} (${info.name})`,
    `runtime: ${rt}`,
    `spec: L·I·A·T·E v${info.specVersion} | A2A v${info.protocols.a2a} | OTLP v${info.protocols.otlp}`,
  ].join(" | ");
}
