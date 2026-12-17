import { ProviderContext } from "../types";
import { cleanHighResImageUrl } from "../cleanImage";
import { BASE_URL } from "./posts";
import { isWebRootUrl, pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export async function getStream({
  link,
  signal,
  providerContext,
}: {
  link: string;
  type?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<any[]> {
  try {
    const fullUrl = resolveUrl(link, BASE_URL);
    const res = await retryRequest(
      () =>
        providerContext.axios.get(fullUrl, {
          headers: {
            ...providerContext.commonHeaders,
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            Referer: `${BASE_URL}/`,
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );

    const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
    if (!html.trim()) throw new Error(`KingComix returned an empty comic page for ${fullUrl}`);
    const $ = providerContext.cheerio.load(html);
    const seen = new Set<string>();
    const pages: any[] = [];

    $(".entry-content img, .wp-block-image img, .single-content img, figure img").each((_, el) => {
      const $el = $(el);
      const width = parseInt($el.attr("width") || "0", 10);
      const height = parseInt($el.attr("height") || "0", 10);
      if ((width > 0 && width < 120) || (height > 0 && height < 120)) return;

      const raw = pickImageSource($el);
      if (!raw) return;
      const lower = raw.toLowerCase();
      if (
        /(?:logo|avatar|favicon|sprite|banner|advert|spinner|placeholder|dflazy|loading\.(?:gif|png|svg))/.test(
          lower,
        ) ||
        /\.svg(?:[?#]|$)/.test(lower)
      ) {
        return;
      }

      const resolved = resolveUrl(raw, BASE_URL);
      const cleaned = cleanHighResImageUrl(resolved);
      if (!cleaned || !/^https?:\/\//i.test(cleaned) || isWebRootUrl(cleaned) || seen.has(cleaned)) return;
      seen.add(cleaned);
      const idx = pages.length;
      pages.push({
        index: idx,
        server: `Page ${idx + 1}`,
        link: cleaned,
        imageUrl: cleaned,
        type: "image",
        headers: {
          Referer: `${BASE_URL}/`,
          "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
        },
      });
    });

    if (pages.length === 0) {
      throw new Error(`No reader pages found on KingComix page ${fullUrl}`);
    }
    return pages;
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("KingComix", "getStream", error);
  }
}

export const getPages = getStream;
