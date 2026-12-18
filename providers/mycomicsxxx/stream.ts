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

export const BASE_URL = "https://mycomicsxxx.com";

function collectPages(html: string, providerContext: ProviderContext): string[] {
  const $ = providerContext.cheerio.load(html);
  const images: string[] = [];
  const seen = new Set<string>();

  const add = (rawUrl: string) => {
    const raw = (rawUrl || "").trim();
    if (!raw) return;
    const absolute = resolveUrl(raw, BASE_URL);
    if (!/^https?:\/\//i.test(absolute)) return;
    const clean = cleanComicImage(absolute, BASE_URL);
    if (!clean || isJunkImage(clean) || seen.has(clean)) return;
    seen.add(clean);
    images.push(clean);
  };

  $(".gallery-comics li a[href]").each((_: number, el: any) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href) return;
    if (!/\.(?:jpe?g|png|webp|gif)(?:\?|#|$)/i.test(href)) return;
    add(href);
  });

  if (images.length === 0) {
    $(".content.margin img, main img").each((_: number, el: any) => {
      const src = ($(el).attr("src") || $(el).attr("data-src") || "").trim();
      if (!src || !/\/wp-content\/uploads\//i.test(src)) return;
      add(src);
    });
  }

  return uniqueImages(images);
}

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
    if (!/^https?:\/\//i.test(fullUrl)) {
      throw new Error(`Invalid MyComicsXXX comic link: ${link}`);
    }
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const images = collectPages(html, providerContext);
    if (images.length === 0) {
      throw new Error(`No reader pages found on MyComicsXXX comic ${fullUrl}`);
    }
    return toPageStreams(images, "MyComicsXXX", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("MyComicsXXX", "getStream", error);
  }
}

export const getPages = getStream;
