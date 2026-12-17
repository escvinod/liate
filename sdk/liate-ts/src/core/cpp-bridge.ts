/**
 * OpenLiate Native C++23 Engine Bridge (`cpp-bridge.ts`)
 *
 * Bridges TypeScript OOP classes (`liate`, CLI, native runtime) directly into the
 * compiled C++23 + Rust shared library (`liate.dll` / `libliate.so` / `libliate.dylib`)
 * when running under Bun/native hosts (`bun:ffi`), while keeping pure Web/Edge
 * isolates cleanly unaffected (zero static `bun:ffi` import).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

let cachedCppLib: any = null;

function resolveCppLibPath(): string | null {
  const filename =
    process.platform === "win32"
      ? "liate.dll"
      : process.platform === "darwin"
        ? "libliate.dylib"
        : "libliate.so";

  const envPath = process.env.LIATE_CPP_LIB?.trim();
  const candidates = [
    envPath,
    resolve(process.cwd(), "build", filename),
    resolve(process.cwd(), "build/cpp", filename),
    resolve(process.cwd(), "dist/cpp", filename),
    resolve(import.meta.dirname ?? process.cwd(), "../../../../build", filename),
    resolve(import.meta.dirname ?? process.cwd(), "../../../../build/cpp", filename),
    resolve(import.meta.dirname ?? process.cwd(), "../../../../dist/cpp", filename)
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function getNativeCppBridge(): any | null {
  if (cachedCppLib) return cachedCppLib;
  if (typeof (globalThis as any).Bun === "undefined") return null;

  const libPath = resolveCppLibPath();
  if (!libPath) return null;

  try {
    // Dynamic import specifier avoids breaking Cloudflare Workers / esbuild Web bundles
    const modName = "bun:ffi";
    const bunFfi = require(modName);
    const { dlopen, FFIType, CString, ptr } = bunFfi;

    const lib = dlopen(libPath, {
      liate_cpp_version: { args: [], returns: FFIType.cstring },
      liate_cpp_free_str: { args: [FFIType.ptr], returns: FFIType.void },
      liate_cpp_aum_parse: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_aum_normalize: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_aum_resolve_env: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_aum_validate_dag: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_aum_compare_semver: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_om_redact_secrets: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_om_extract_json: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_agent_from_file: { args: [FFIType.ptr], returns: FFIType.ptr },
      liate_agent_free: { args: [FFIType.ptr], returns: FFIType.void },
      liate_agent_run_json: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_run_spec: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_run_dag_json: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_eval_sandbox_url: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      liate_cpp_build_a2a_card: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr }
    });

    const enc = new TextEncoder();
    const toCStr = (s: string) => ptr(enc.encode(s + "\0"));
    const readAndFree = (p: any): string => {
      if (!p) throw new Error("[Liate C++ Bridge]: Native call returned null pointer.");
      try {
        return new CString(p).toString();
      } finally {
        lib.symbols.liate_cpp_free_str(p);
      }
    };

    cachedCppLib = {
      version: () => String(lib.symbols.liate_cpp_version()),
      aumParse: (src: string) => JSON.parse(readAndFree(lib.symbols.liate_cpp_aum_parse(toCStr(src)))),
      aumNormalize: (spec: Record<string, any>) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_aum_normalize(toCStr(JSON.stringify(spec))))),
      aumResolveEnv: (module: Record<string, any>, env: Record<string, string>) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_aum_resolve_env(toCStr(JSON.stringify({ module, env }))))),
      aumValidateDag: (dag: Record<string, any>) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_aum_validate_dag(toCStr(JSON.stringify(dag))))),
      aumCompareSemver: (a: string, b: string) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_aum_compare_semver(toCStr(a), toCStr(b)))),
      omRedactSecrets: (value: any, secrets: string[]) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_om_redact_secrets(toCStr(JSON.stringify({ value, secrets }))))),
      omExtractJson: (raw: string) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_om_extract_json(toCStr(raw)))),
      evalSandboxUrl: (url: string, sandbox: Record<string, any> = {}) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_eval_sandbox_url(toCStr(url), toCStr(JSON.stringify(sandbox))))),
      buildA2ACard: (spec: Record<string, any>, baseUrl = "http://localhost:7071") =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_build_a2a_card(toCStr(JSON.stringify(spec)), toCStr(baseUrl)))),
      runSpec: (spec: Record<string, any>, prompt: string, modelTag = "") =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_run_spec(toCStr(JSON.stringify(spec)), toCStr(prompt), toCStr(modelTag)))),
      runDag: (dag: Record<string, any>, input = "", vars: Record<string, any> = {}) =>
        JSON.parse(readAndFree(lib.symbols.liate_cpp_run_dag_json(toCStr(JSON.stringify(dag)), toCStr(input), toCStr(JSON.stringify(vars))))),
      runAgentFile: (filePath: string, prompt: string, modelTag = "") => {
        const handle = lib.symbols.liate_agent_from_file(toCStr(filePath));
        if (!handle) {
          throw new Error(`[Liate C++ Bridge]: Failed to load agent '${filePath}'.`);
        }
        try {
          const out = readAndFree(
            lib.symbols.liate_agent_run_json(handle, toCStr(prompt), toCStr(modelTag))
          );
          return JSON.parse(out);
        } finally {
          lib.symbols.liate_agent_free(handle);
        }
      }
    };
    return cachedCppLib;
  } catch {
    return null;
  }
}
