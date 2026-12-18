import { ProviderContext, Stream } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  fetchHtml,
  isJunkImage,
  toPageStreams,
  uniqueImages,
} from "../comicUtils";
import { BASE_URL } from "./posts";

const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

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
}): Promise<Stream[]> {
  try {
    const fullUrl = resolveUrl(link, BASE_URL);
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);
    const images: string[] = [];
    const seen = new Set<string>();

    const add = (rawUrl: string) => {
      if (!rawUrl) return;
      const absolute = resolveUrl(rawUrl.trim(), BASE_URL);
      if (!/^https?:\/\//i.test(absolute) || !IMAGE_EXT.test(absolute)) return;
      const clean = cleanComicImage(absolute, BASE_URL);
      if (!clean || isJunkImage(clean) || seen.has(clean)) return;
      seen.add(clean);
      images.push(clean);
    };

    // Each gallery entry is an <a href="full image"> wrapping a thumb img.
    $(".inner-page__text a[href], #gallery-container a[href]").each(
      (_: number, el: any) => {
        const href = ($(el).attr("href") || "").trim();
        if (href && IMAGE_EXT.test(href) && !/\/thumbs\//i.test(href)) {
          add(href);
          return;
        }
        const img = $(el).find("img").first();
        const full = img.attr("data-full") || img.attr("data-src") || img.attr("src") || "";
        if (full && !/\/thumbs\//i.test(full)) add(full);
      },
    );

    if (images.length === 0) {
      $(".inner-page__text img, #gallery-container img").each((_: number, el: any) => {
        const full =
          $(el).attr("data-full") ||
          $(el).attr("data-src") ||
          $(el).attr("data-thumb") ||
          $(el).attr("src") ||
          "";
        if (full && !/\/thumbs\//i.test(full)) add(full);
      });
    }

    const pages = uniqueImages(images);
    if (pages.length === 0) {
      throw new Error(`No reader pages found on SVSComics page ${fullUrl}`);
    }
    return toPageStreams(pages, "SVSComics", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("SVSComics", "getStream", error);
  }
}

export const getPages = getStream;
