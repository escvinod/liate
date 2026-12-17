/**
 * HTTP fetch transport for Liate Layer [L] (pure Web-Standard: Bun, Node, Deno, Fastly Compute WASM).
 * Retries transient 429 / 502 / 503 / 504 responses and transient network failures with bounded backoff.
 * Never mutates global DNS or bypasses TLS certificate verification.
 */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

export interface ResilientFetchOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

function resolveDelayMs(res: Response | undefined, attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const retryAfter = res?.headers?.get?.("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, maxDelayMs);
    }
  }
  return Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
}

export async function resilientFetch(
  urlStr: string,
  options: RequestInit = {},
  retryConfig: ResilientFetchOptions = {}
): Promise<Response> {
  const maxRetries = Math.max(0, retryConfig.retries ?? 2);
  const baseDelayMs = retryConfig.baseDelayMs ?? 250;
  const maxDelayMs = retryConfig.maxDelayMs ?? 3000;

  let lastResponse: Response | undefined;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) {
      return fetch(urlStr, options);
    }
    try {
      const response = await fetch(urlStr, options);
      if (!RETRYABLE_STATUSES.has(response.status) || attempt === maxRetries) {
        return response;
      }
      lastResponse = response;
      const delayMs = resolveDelayMs(response, attempt, baseDelayMs, maxDelayMs);
      await response.body?.cancel?.().catch(() => {});
      await new Promise((r) => setTimeout(r, delayMs));
    } catch (err: any) {
      lastError = err;
      if (options.signal?.aborted || err?.name === "AbortError" || attempt === maxRetries) {
        throw err;
      }
      const delayMs = resolveDelayMs(undefined, attempt, baseDelayMs, maxDelayMs);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  if (lastResponse) return lastResponse;
  throw lastError;
}
