import { ProviderContext } from "../types";
import { API_V2, BASE_URL } from "./posts";
import { isWebRootUrl, parseJsonResponse, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

const COMMON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "application/json, text/html, */*",
  Referer: "https://nhentai.net/",
};

export const PAGE_HOST = "https://i3.nhentai.net";

export async function getStream({
  link,
  signal,
  providerContext,
}: {
  link: string;
  type?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<any[]> {
  try {
    const fullUrl = link.startsWith("http") ? link : `${BASE_URL}${link.startsWith("/") ? "" : "/"}${link}`;
    const idMatch = fullUrl.match(/\/g\/(\d+)/);
    if (!idMatch) throw new Error(`Invalid nHentai gallery link: ${link}`);
    const id = idMatch[1];

    const res = await retryRequest(
      () =>
        providerContext.axios.get(`${API_V2}/galleries/${id}`, {
          headers: { ...providerContext.commonHeaders, ...COMMON_HEADERS },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );
    const data = parseJsonResponse(res.data, `nHentai gallery ${id}`);
    if (data?.error) throw new Error(`nhentai v2: ${data.error}`);

    const rawPages = Array.isArray(data?.pages) ? data.pages : [];
    if (rawPages.length === 0) {
      throw new Error(`No pages returned for nHentai gallery ${id}`);
    }

    const entries: {
      number: number;
      path: string;
      originalIndex: number;
    }[] = rawPages.map((page: any, idx: number) => {
      const path =
        typeof page === "string"
          ? page.trim()
          : typeof page?.path === "string"
          ? page.path.trim()
          : "";
      if (!path) {
        throw new Error(`nHentai gallery ${id} page ${idx + 1} has no image path`);
      }
      const number =
        typeof page?.number === "number" && Number.isFinite(page.number)
          ? page.number
          : idx + 1;
      return { number, path, originalIndex: idx };
    });

    // Preserve API numbering when present; fall back to original order.
    entries.sort((a, b) => a.number - b.number || a.originalIndex - b.originalIndex);

    return entries.map((entry, idx: number) => {
      const imageUrl = resolveUrl(entry.path, PAGE_HOST);
      if (
        !/^https?:\/\//i.test(imageUrl) ||
        isWebRootUrl(imageUrl) ||
        /^\/+$/.test(entry.path)
      ) {
        throw new Error(`nHentai gallery ${id} page ${entry.number} has an invalid image path`);
      }
      return {
        index: idx,
        server: `Page ${entry.number}`,
        link: imageUrl,
        imageUrl,
        type: "image",
        headers: {
          Referer: `${BASE_URL}/`,
          "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
        },
      };
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("nHentai", "getStream", error);
  }
}

export const getPages = getStream;
