import type { SandboxConfig } from "@/layers/environment/types";
import { loadEnvFiles, resolveEnvVars, maskSecretValue } from "@/layers/environment/env/loader";
import { assertSandboxNetworkAllowed, assertSandboxPathAllowed, runWithSandboxTimeout } from "@/layers/environment/sandbox/guard";

export * from "@/layers/environment/logs";

/**
 * Layer [E] Environment & Sandbox Resolver
 */
export class EnvironmentResolver {
  public static loadEnv(targetPath?: string): void {
    loadEnvFiles(targetPath);
  }

  public static resolve(
    declaredEnv: Record<string, unknown>,
    systemEnv: Record<string, string | undefined> = process.env
  ): Record<string, string> {
    return resolveEnvVars(declaredEnv, systemEnv);
  }

  public static maskSecret(value: string): string {
    return maskSecretValue(value);
  }

  public static createSandbox(
    env: Record<string, string | undefined>,
    options: Partial<SandboxConfig> = {}
  ): SandboxConfig {
    const resolvedEnv = this.resolve(env);
    const allowWriteEnv = (resolvedEnv.LIATE_FS_ALLOW_WRITE || process.env.LIATE_FS_ALLOW_WRITE || "").toLowerCase() === "true";
    const denyFsEnv = (resolvedEnv.LIATE_FS_DENY || process.env.LIATE_FS_DENY || "").toLowerCase() === "true";
    const rawAllowedPaths = resolvedEnv.LIATE_FS_ALLOWED_PATHS || process.env.LIATE_FS_ALLOWED_PATHS;
    const envAllowedPaths = rawAllowedPaths
      ? rawAllowedPaths.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;

    return {
      allowedDomains: options.allowedDomains || [],
      denyNetwork: options.denyNetwork ?? false,
      allowedPaths: options.allowedPaths ?? envAllowedPaths,
      deniedPaths: options.deniedPaths,
      denyFs: options.denyFs ?? denyFsEnv,
      readOnlyFs: options.readOnlyFs ?? !allowWriteEnv,
      allowSensitiveFiles: options.allowSensitiveFiles ?? false,
      timeoutMs: options.timeoutMs ?? 30000,
      env: resolvedEnv
    };
  }

  public static assertNetworkAllowed(targetUrl: string, sandbox: SandboxConfig): void {
    assertSandboxNetworkAllowed(targetUrl, sandbox);
  }

  public static assertPathAllowed(
    targetPath: string,
    mode: "read" | "write",
    sandbox: SandboxConfig
  ): void {
    assertSandboxPathAllowed(targetPath, mode, sandbox);
  }

  public static async runWithTimeout<T>(
    fn: () => Promise<T>,
    timeoutMs: number = 30000,
    label: string = "Sandbox operation"
  ): Promise<T> {
    return runWithSandboxTimeout(fn, timeoutMs, label);
  }
}
