export interface SandboxConfig {
  allowedDomains: string[];
  denyNetwork: boolean;
  allowedPaths?: string[];
  deniedPaths?: string[];
  denyFs?: boolean;
  readOnlyFs?: boolean;
  allowSensitiveFiles?: boolean;
  timeoutMs?: number;
  maxExecutionTimeMs?: number;
  env: Record<string, string>;
}
