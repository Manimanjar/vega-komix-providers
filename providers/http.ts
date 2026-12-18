/**
 * Shared request/parsing helpers for non-MangaDex providers.
 *
 * These keep URL normalization, JSON validation, retries and abort handling
 * consistent so a transient list-page failure does not masquerade as the end
 * of a category/search result list.
 */

export function isAbortError(error: any, signal?: AbortSignal): boolean {
  return Boolean(
    signal?.aborted ||
      error?.code === "ERR_CANCELED" ||
      error?.name === "CanceledError" ||
      error?.name === "AbortError",
  );
}

export function createAbortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve absolute, protocol-relative, root-relative and relative URLs against
 * a provider's origin without producing double slashes or mangling `//cdn...`.
 */
export function resolveUrl(urlOrPath: string, baseUrl: string): string {
  const raw = (urlOrPath || "").trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  if (/^https?:\/\//i.test(raw)) return raw;
  try {
    const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    return new URL(raw, base).toString();
  } catch {
    return `${baseUrl.replace(/\/+$/, "")}/${raw.replace(/^\/+/, "")}`;
  }
}

/**
 * True when a resolved URL only points at a site/CDN root (e.g. "https://host/"
 * or "https://host"), which must never be treated as a gallery image.
 */
export function isWebRootUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.pathname === "/" || parsed.pathname === "") && !parsed.search && !parsed.hash;
  } catch {
    return true;
  }
}

export function parseJsonResponse<T = any>(data: unknown, context: string): T {
  if (typeof data !== "string") {
    if (data == null) throw new Error(`${context}: empty JSON response`);
    return data as T;
  }
  const text = data.trim();
  if (!text) throw new Error(`${context}: empty JSON response`);
  try {
    return JSON.parse(text) as T;
  } catch (error: any) {
    const preview = text.slice(0, 120).replace(/\s+/g, " ");
    throw new Error(
      `${context}: invalid JSON response (${error?.message || "parse error"}) near "${preview}"`,
    );
  }
}

export function isRetryableRequestError(error: any): boolean {
  if (!error) return false;
  const status = error?.response?.status;
  if (typeof status === "number") {
    return status === 408 || status === 425 || status === 429 || status >= 500;
  }
  // No HTTP response means DNS/socket/timeout failure, which is transient.
  return true;
}

export async function retryRequest<T>(
  operation: () => Promise<T>,
  options: {
    retries?: number;
    delayMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const retries = options.retries ?? 1;
  const delayMs = options.delayMs ?? 300;
  let lastError: any;

  for (let attempt = 0; attempt <= retries; attempt++) {
    throwIfAborted(options.signal);
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (
        isAbortError(error, options.signal) ||
        attempt >= retries ||
        !isRetryableRequestError(error)
      ) {
        throw error;
      }
      await sleep(delayMs * (attempt + 1));
    }
  }

  throw lastError;
}

/**
 * Pick the best lazy-loaded image source without preferring a placeholder
 * `src` over the real `data-src` / `data-lazy-src` file.
 */
export function pickImageSource(el: any): string {
  if (!el || typeof el.attr !== "function") return "";
  const singleAttributes = [
    "data-src",
    "data-lazy-src",
    "data-original",
    "data-full-url",
    "src",
  ];
  for (const attr of singleAttributes) {
    const value = (el.attr(attr) || "").trim();
    if (!value || /^data:/i.test(value)) continue;
    return value;
  }
  for (const attr of ["data-srcset", "srcset"]) {
    const srcset = (el.attr(attr) || "").trim();
    if (!srcset) continue;
    let bestUrl = "";
    let bestScore = -1;
    for (const part of srcset.split(",")) {
      const tokens = part.trim().split(/\s+/);
      const url = tokens[0]?.trim() || "";
      if (!url || /^data:/i.test(url)) continue;
      const descriptor = tokens[1] || "";
      const numeric = parseFloat(descriptor);
      const score = Number.isFinite(numeric) ? numeric : 0;
      if (score >= bestScore) {
        bestScore = score;
        bestUrl = url;
      }
    }
    if (bestUrl) return bestUrl;
  }
  return "";
}

export function extractChapterNumber(text: string): number | undefined {
  if (!text) return undefined;
  const chapterMatch = text.match(/(?:chapter|ch\.?|episode|ep\.?)\s*#?\s*([\d.]+)/i);
  if (chapterMatch) {
    const n = parseFloat(chapterMatch[1]);
    if (Number.isFinite(n)) return n;
  }
  const trailing = text.match(/([\d.]+)\s*$/);
  if (trailing) {
    const n = parseFloat(trailing[1]);
    if (Number.isFinite(n)) return n;
  }
  const anyNumber = text.match(/(\d+(?:\.\d+)?)/);
  if (anyNumber) {
    const n = parseFloat(anyNumber[1]);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}
