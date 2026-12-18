import { PageImage, ProviderContext, Stream } from "./types";
import {
  isAbortError,
  pickImageSource,
  resolveUrl,
  retryRequest,
  throwIfAborted,
} from "./http";
import { cleanHighResImageUrl } from "./cleanImage";

export const MOBILE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

export const BASE_HEADERS: Record<string, string> = {
  "User-Agent": MOBILE_USER_AGENT,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

export function imageHeaders(referer: string): Record<string, string> {
  return {
    "User-Agent": MOBILE_USER_AGENT,
    Referer: referer,
    Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  };
}

/**
 * Small, dependency-free HTML fetch helper for the comic providers.
 * All requests keep the caller's AbortSignal and a finite timeout so a stalled
 * site cannot leave the reader spinner running forever.
 */
export async function fetchHtml(
  url: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
  options: {
    headers?: Record<string, string>;
    timeout?: number;
    retries?: number;
  } = {},
): Promise<string> {
  throwIfAborted(signal);
  const response = await retryRequest(
    () =>
      providerContext.axios.get(url, {
        headers: {
          ...BASE_HEADERS,
          ...providerContext.commonHeaders,
          ...(options.headers || {}),
        },
        signal,
        timeout: options.timeout ?? 18000,
      }),
    { retries: options.retries ?? 1, delayMs: 300, signal },
  );
  const html =
    typeof response.data === "string"
      ? response.data
      : String(response.data ?? "");
  if (!html.trim()) {
    throw new Error(`Empty response from ${url}`);
  }
  return html;
}

export function cleanComicImage(raw: string, baseUrl: string): string {
  if (!raw || /^data:/i.test(raw.trim())) return "";
  const absolute = resolveUrl(raw, baseUrl);
  if (!absolute || !/^https?:\/\//i.test(absolute)) return "";
  return cleanHighResImageUrl(absolute);
}

export function isJunkImage(url: string): boolean {
  const lower = (url || "").toLowerCase();
  if (!lower) return true;
  return (
    lower.includes("gravatar") ||
    lower.includes("dflazy") ||
    lower.includes("placeholder") ||
    lower.includes("spinner") ||
    lower.includes("site-logo") ||
    lower.includes("logomhc") ||
    lower.includes("kofi") ||
    lower.includes("favicon") ||
    lower.includes("/logo.") ||
    lower.includes("/logo_") ||
    lower.includes("/icons/") ||
    lower.includes("/icon.") ||
    lower.endsWith(".svg") ||
    /(?:^|[-_/])1x1(?:[-_.]|$)/.test(lower)
  );
}

export function cleanPostImage(
  raw: string,
  baseUrl: string,
): string {
  const url = cleanComicImage(raw, baseUrl);
  return url && !isJunkImage(url) ? url : "";
}

export function pickImg(
  el: any,
  cheerio: any,
): string {
  const picked = pickImageSource(el);
  if (picked) return picked;
  const srcset = (el.attr("srcset") || "").trim();
  if (srcset) {
    const first = srcset.split(",")[0]?.trim()?.split(/\s+/)[0];
    if (first) return first;
  }
  return "";
}

export function cleanText(value: string): string {
  return (value || "").replace(/\s+/g, " ").trim();
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function uniqueImages(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function toPageStreams(
  images: string[],
  serverPrefix: string,
  referer: string,
): Stream[] {
  return images.map((imageUrl, index) => ({
    index,
    server: `${serverPrefix} Page ${index + 1}`,
    link: imageUrl,
    imageUrl,
    type: "image",
    headers: imageHeaders(referer),
  }));
}

export function toPageImages(images: string[], referer: string): PageImage[] {
  return images.map((imageUrl, index) => ({
    index,
    imageUrl,
    headers: imageHeaders(referer),
  }));
}

export function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return isAbortError(error, signal);
}
