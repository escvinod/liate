/**
 * OpenLiate Rust Core Bridge (`rust-bridge.ts`)
 *
 * Bridges the TypeScript SDK layer (`AUM`, `OM`, `liate`) directly to the
 * compiled Rust Core Engine (`liate-aum` + `liate-om` via `liate.wasm`).
 *
 * Zero top-level `node:*` imports so pure browser/edge targets (Fastly Compute,
 * Cloudflare Workers, Deno Deploy) bundle cleanly without polyfill failures.
 */

type BuiltinFs = {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string) => Uint8Array;
};

type BuiltinPath = {
  dirname: (p: string) => string;
  resolve: (...paths: string[]) => string;
};

type BuiltinUrl = {
  fileURLToPath: (url: string) => string;
};

function getNodeBuiltin<T>(specifier: string): T | null {
  try {
    const proc = (globalThis as any).process;
    if (proc && typeof proc.getBuiltinModule === "function") {
      return (proc.getBuiltinModule(specifier) as T) ?? null;
    }
  } catch {
    // Browser / pure edge isolate without Node built-in modules
  }
  return null;
}

interface LiateWasmExports {
  memory: WebAssembly.Memory;
  alloc: (size: number) => number;
  dealloc: (ptr: number, capacity: number) => void;
  aum_parse: (ptr: number, len: number) => bigint;
  aum_normalize: (ptr: number, len: number) => bigint;
  aum_resolve_env: (ptr: number, len: number) => bigint;
  aum_validate_dag: (ptr: number, len: number) => bigint;
  om_prepare_run: (ptr: number, len: number) => bigint;
  om_redact_secrets: (ptr: number, len: number) => bigint;
  om_extract_json: (ptr: number, len: number) => bigint;
  aum_parse_semver: (ptr: number, len: number) => bigint;
  aum_compare_semver: (ptr: number, len: number) => bigint;
  aum_satisfies_range: (ptr: number, len: number) => bigint;
  aum_assert_min_version: (ptr: number, len: number) => bigint;
}

interface BridgeEnvelope<T = any> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface RustDagTopology {
  order: string[];
  waves: string[][];
  parents: Record<string, string[]>;
  children: Record<string, string[]>;
  terminals: string[];
}

export interface RustRunPlan {
  module: Record<string, any>;
  agentName: string;
  agentVersion: string;
  model: string | null;
  maxSteps: number;
  resolvedEnv: Record<string, string>;
  secretValues: string[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let cachedExports: LiateWasmExports | null | undefined;
let registeredWasmModule: WebAssembly.Module | null = null;

/**
 * Registers a pre-compiled `WebAssembly.Module` (e.g., Cloudflare Workers `CompiledWasm` import).
 */
export function registerLiateWasmModule(mod: WebAssembly.Module): void {
  registeredWasmModule = mod;
  cachedExports = undefined;
}

function resolveCandidateWasmPaths(pathMod: BuiltinPath, urlMod: BuiltinUrl | null): string[] {
  const candidates: string[] = [];
  const envPath = typeof process !== "undefined" ? process.env?.LIATE_WASM_PATH?.trim() : undefined;
  if (envPath) candidates.push(envPath);

  if (urlMod) {
    try {
      const here = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
      candidates.push(pathMod.resolve(here, "liate.wasm"));
      candidates.push(pathMod.resolve(here, "runtime/liate.wasm"));
      candidates.push(pathMod.resolve(here, "../src/core/liate.wasm"));
      candidates.push(pathMod.resolve(here, "../../dist/runtime/liate.wasm"));
      candidates.push(pathMod.resolve(here, "../../../../dist/runtime/liate.wasm"));
      candidates.push(pathMod.resolve(here, "../../../../target/wasm32-unknown-unknown/release/liate_wasm.wasm"));
    } catch {
      // Non-file URL environment (e.g., single-bundle worker with replaced import.meta.url)
    }
  }

  if (typeof process !== "undefined" && typeof process.cwd === "function") {
    const cwd = process.cwd();
    candidates.push(pathMod.resolve(cwd, "sdk/liate-ts/src/core/liate.wasm"));
    candidates.push(pathMod.resolve(cwd, "dist/runtime/liate.wasm"));
    candidates.push(pathMod.resolve(cwd, "target/wasm32-unknown-unknown/release/liate_wasm.wasm"));
    candidates.push(pathMod.resolve(cwd, "Liate/dist/runtime/liate.wasm"));
    candidates.push(pathMod.resolve(cwd, "Liate/sdk/liate-ts/src/core/liate.wasm"));
  }

  return candidates;
}

function loadWasmExports(): LiateWasmExports | null {
  if (cachedExports !== undefined) {
    return cachedExports;
  }

  if (typeof WebAssembly !== "object") {
    cachedExports = null;
    return null;
  }

  try {
    let mod = registeredWasmModule;
    if (!mod) {
      const fsMod = getNodeBuiltin<BuiltinFs>("node:fs");
      const pathMod = getNodeBuiltin<BuiltinPath>("node:path");
      const urlMod = getNodeBuiltin<BuiltinUrl>("node:url");
      if (!fsMod || !pathMod) {
        cachedExports = null;
        return null;
      }

      const wasmPath = resolveCandidateWasmPaths(pathMod, urlMod).find((p) => {
        try {
          return fsMod.existsSync(p);
        } catch {
          return false;
        }
      });
      if (!wasmPath) {
        cachedExports = null;
        return null;
      }
      const bytes = fsMod.readFileSync(wasmPath);
      mod = new WebAssembly.Module(bytes as BufferSource);
    }

    const instance = new WebAssembly.Instance(mod, {});
    cachedExports = instance.exports as unknown as LiateWasmExports;
    return cachedExports;
  } catch {
    cachedExports = null;
    return null;
  }
}

/**
 * Returns `true` when the Rust Core WASM engine (`liate.wasm`) is loaded and active.
 */
export function isRustEngineLoaded(): boolean {
  return loadWasmExports() !== null;
}

function callRustExport<T = any>(
  fnName: keyof Omit<LiateWasmExports, "memory" | "alloc" | "dealloc">,
  payload: string
): BridgeEnvelope<T> | null {
  const exports = loadWasmExports();
  if (!exports) return null;

  const fn = exports[fnName];
  if (typeof fn !== "function") {
    throw new Error(`[Liate Rust Core Error]: Missing WASM export '${String(fnName)}'. Run 'bun run build:rust'.`);
  }

  const bytes = textEncoder.encode(payload);
  const inLen = bytes.length;
  const inCap = Math.max(1, inLen);
  const inPtr = exports.alloc(inCap);

  let outPtr = 0;
  let outLen = 0;

  try {
    if (inLen > 0) {
      new Uint8Array(exports.memory.buffer, inPtr, inLen).set(bytes);
    }
    const packed = BigInt(fn(inPtr, inLen));
    outPtr = Number((packed >> 32n) & 0xffffffffn);
    outLen = Number(packed & 0xffffffffn);

    const outSlice = new Uint8Array(exports.memory.buffer, outPtr, outLen);
    const jsonText = textDecoder.decode(outSlice);
    return JSON.parse(jsonText) as BridgeEnvelope<T>;
  } finally {
    exports.dealloc(inPtr, inCap);
    if (outPtr !== 0) {
      exports.dealloc(outPtr, Math.max(1, outLen));
    }
  }
}

/**
 * Returns `true` when an object tree carries live V8 JavaScript runtime values
 * (closures, `Step`/`DAG`/`Graph`/`Workflow`/`Plan` instances, SDK framework objects, or `Error`s)
 * that cannot be lossless-serialized to plain JSON.
 */
export function containsLiveJsRuntimeValues(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || value === undefined) return false;
  const t = typeof value;
  if (t === "function") return true;
  if (t !== "object") return false;

  const obj = value as object;
  if (seen.has(obj)) return true;
  seen.add(obj);

  if (obj instanceof Error || obj instanceof RegExp || obj instanceof Date) {
    return true;
  }

  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (containsLiveJsRuntimeValues(item, seen)) return true;
    }
    return false;
  }

  const proto = Object.getPrototypeOf(obj);
  if (proto !== null && proto !== Object.prototype) {
    return true;
  }

  for (const val of Object.values(obj as Record<string, unknown>)) {
    if (containsLiveJsRuntimeValues(val, seen)) return true;
  }
  return false;
}

/**
 * Parses and validates an AUM JSON or declarative TypeScript class string in Rust (`oxc_parser`).
 * Returns `{ parsed }` on success, or `{ dynamicRequired: true, reason }` if the TS source contains
 * live JS expressions requiring V8 evaluation, or `null` if WASM is not mounted in the current isolate.
 */
export function rustAumParse(
  sourceOrJson: string
): { ok: true; data: any } | { ok: false; dynamicRequired: boolean; error: string } | null {
  const res = callRustExport<any>("aum_parse", sourceOrJson);
  if (!res) return null;
  if (res.ok) {
    return { ok: true, data: res.data };
  }
  const msg = res.error || "Unknown Rust AUM parse error";
  return {
    ok: false,
    dynamicRequired: msg.startsWith("DYNAMIC_FALLBACK_REQUIRED:"),
    error: msg
  };
}

/**
 * Normalizes a plain JSON-serializable AUM object in Rust (`L/LLM/llm`, `I/Integration`, `A/Agent`, `T/Tools`, `E/Environment`).
 */
export function rustAumNormalize(rawObj: Record<string, any>): Record<string, any> | null {
  const res = callRustExport<Record<string, any>>("aum_normalize", JSON.stringify(rawObj));
  if (!res) return null;
  if (!res.ok) {
    throw new Error(res.error || "Rust AUM normalize failed");
  }
  return res.data ?? rawObj;
}

/**
 * Resolves `$VAR` environment mappings in Rust (`liate-aum::resolve_environment`).
 */
export function rustAumResolveEnvironment(
  moduleObj: Record<string, any>,
  customEnv: Record<string, string | undefined>
): Record<string, any> | null {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(customEnv || {})) {
    if (typeof v === "string") cleanEnv[k] = v;
  }
  const res = callRustExport<Record<string, any>>(
    "aum_resolve_env",
    JSON.stringify({ module: moduleObj, env: cleanEnv })
  );
  if (!res) return null;
  if (!res.ok) {
    throw new Error(res.error || "Rust AUM resolve_environment failed");
  }
  return res.data ?? moduleObj;
}

/**
 * Validates DAG acyclicity and computes parallel topological execution waves in Rust.
 */
export function rustAumValidateDag(dagSpec: Record<string, any>): RustDagTopology | null {
  const res = callRustExport<RustDagTopology>("aum_validate_dag", JSON.stringify(dagSpec));
  if (!res) return null;
  if (!res.ok || !res.data) {
    throw new Error(res.error || "[Liate DAG Error]: Rust DAG validation failed");
  }
  return res.data;
}

/**
 * Validates and prepares an OM execution plan (normalized module, resolved env, model tag, clamped steps, secrets).
 */
export function rustOmPrepareRun(
  spec: Record<string, any>,
  env: Record<string, string | undefined>,
  modelTag?: string
): RustRunPlan | null {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v === "string") cleanEnv[k] = v;
  }
  const res = callRustExport<RustRunPlan>(
    "om_prepare_run",
    JSON.stringify({ spec, env: cleanEnv, modelTag: modelTag ?? null })
  );
  if (!res) return null;
  if (!res.ok || !res.data) {
    throw new Error(res.error || "Rust OM prepare_run failed");
  }
  return res.data;
}

/**
 * Recursively redacts secrets, bearer tokens, and key prefixes (`sk_`, `sk-`, `pk_`, `am_`, `nt_live_`, `vck_`) in Rust.
 */
export function rustOmRedactValue<T = any>(value: T, secrets: string[]): T | null {
  const res = callRustExport<T>("om_redact_secrets", JSON.stringify({ value, secrets }));
  if (!res) return null;
  if (!res.ok) return null;
  return (res.data ?? value) as T;
}

/**
 * Extracts and parses a JSON payload from markdown-fenced or mixed LLM output in Rust.
 */
export function rustOmExtractJson<T = any>(rawText: string): { ok: true; data: T } | { ok: false; error: string } | null {
  const res = callRustExport<T>("om_extract_json", rawText);
  if (!res) return null;
  if (!res.ok) {
    return { ok: false, error: res.error || "Invalid JSON" };
  }
  return { ok: true, data: res.data as T };
}

export interface RustSemVerParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build?: string;
  raw: string;
}

export function rustAumParseSemver(version: string): RustSemVerParts | null | undefined {
  const res = callRustExport<RustSemVerParts>("aum_parse_semver", version);
  if (!res) return undefined;
  return res.data ?? null;
}

export function rustAumCompareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const res = callRustExport<number>("aum_compare_semver", JSON.stringify({ a, b }));
  if (!res) return null;
  if (!res.ok) {
    throw new Error(res.error || "[Liate Version Error]: SemVer comparison failed");
  }
  return (res.data ?? 0) as -1 | 0 | 1;
}

export function rustAumSatisfiesRange(current: string, range: string): boolean | null {
  const res = callRustExport<boolean>("aum_satisfies_range", JSON.stringify({ current, range }));
  if (!res) return null;
  if (!res.ok) {
    throw new Error(res.error || "[Liate Version Error]: SemVer range check failed");
  }
  return Boolean(res.data);
}

export function rustAumAssertMinVersion(
  requirement: string,
  subject: string,
  current?: string
): boolean | null {
  const res = callRustExport<boolean>(
    "aum_assert_min_version",
    JSON.stringify({ requirement, subject, ...(current ? { current } : {}) })
  );
  if (!res) return null;
  if (!res.ok) {
    throw new Error(res.error || "[Liate Version Error]: Minimum version requirement failed");
  }
  return true;
}
