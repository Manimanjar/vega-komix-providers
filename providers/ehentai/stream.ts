import { ProviderContext } from "../types";
import { BASE_URL } from "./posts";
import { isAbortError, isWebRootUrl, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

const BROWSER_UA =
  "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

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
    const galleryMatch = fullUrl.match(/\/g\/(\d+)\/([a-f0-9]+)/i);
    if (!galleryMatch) {
      throw new Error(`Invalid E-Hentai gallery link: ${link}`);
    }

    const res = await retryRequest(
      () =>
        providerContext.axios.get(fullUrl, {
          headers: {
            "User-Agent": BROWSER_UA,
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            Referer: `${BASE_URL}/`,
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1, delayMs: 300 },
    );

    const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
    if (!html.trim()) {
      throw new Error(`E-Hentai returned an empty gallery page for ${fullUrl}`);
    }
    const $ = providerContext.cheerio.load(html);
    const viewerLinks: string[] = [];
    const seenViewers = new Set<string>();

    $("#gdt a, .gdtm a, .gdtl a").each((_, el) => {
      const rawHref = $(el).attr("href")?.trim();
      if (!rawHref) return;
      const href = resolveUrl(rawHref, fullUrl);
      if (!href.includes("/s/") || seenViewers.has(href)) return;
      seenViewers.add(href);
      viewerLinks.push(href);
    });

    if (viewerLinks.length === 0) {
      throw new Error(`No E-Hentai reader pages found for ${fullUrl}`);
    }

    // Fetch every viewer page in concurrent batches of 8. Each /s/ viewer page
    // takes ~0.4s, so batches of 4 made a 100-page gallery wait ~10s+ for its
    // page list. Kept at 8, not higher: e-hentai.org rate-limits aggressive
    // parallel hits. A failed viewer page is retried and then reported as an
    // explicit error rather than silently dropping a page from the gallery.
    const pages: any[] = [];
    const batchSize = 8;
    for (let i = 0; i < viewerLinks.length; i += batchSize) {
      const batch = viewerLinks.slice(i, i + batchSize);
      const batchPages = await Promise.all(
        batch.map(async (vLink, idxInBatch) => {
          const pageIndex = i + idxInBatch;
          try {
            const pageRes = await retryRequest(
              () =>
                providerContext.axios.get(vLink, {
                  headers: {
                    "User-Agent": BROWSER_UA,
                    Accept:
                      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    Referer: fullUrl,
                  },
                  signal,
                  timeout: 12000,
                }),
              { signal, retries: 1, delayMs: 300 },
            );
            const pageHtml =
              typeof pageRes.data === "string"
                ? pageRes.data
                : String(pageRes.data ?? "");
            if (!pageHtml.trim()) {
              throw new Error("empty viewer page");
            }
            const page$ = providerContext.cheerio.load(pageHtml);
            const imgSrc = page$("#img").attr("src")?.trim();
            if (!imgSrc) {
              throw new Error("viewer page did not contain the page image");
            }
            const resolvedImg = resolveUrl(imgSrc, BASE_URL);
            if (!/^https?:\/\//i.test(resolvedImg) || isWebRootUrl(resolvedImg)) {
              throw new Error("viewer page contained an invalid page image URL");
            }
            return {
              index: pageIndex,
              server: `Page ${pageIndex + 1}`,
              link: resolvedImg,
              imageUrl: resolvedImg,
              type: "image",
              headers: {
                Referer: fullUrl,
                "User-Agent": BROWSER_UA,
              },
            };
          } catch (error) {
            if (signal?.aborted || isAbortError(error, signal)) throw error;
            const message =
              (error as any)?.message || String(error);
            throw new Error(
              `Failed to load E-Hentai viewer page ${pageIndex + 1} (${vLink}): ${message}`,
            );
          }
        }),
      );
      pages.push(...batchPages);
    }

    return pages;
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("E-Hentai", "getStream", error);
  }
}

export const getPages = getStream;
