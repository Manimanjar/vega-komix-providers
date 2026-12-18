import { ProviderContext, Stream } from "../types";
import { isAbortError, isWebRootUrl, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  fetchHtml,
  isJunkImage,
  pickImg,
  toPageStreams,
  uniqueImages,
} from "../comicUtils";

export const BASE_URL = "https://ilikecomix.com";

function collectPages(html: string, providerContext: ProviderContext): string[] {
  const $ = providerContext.cheerio.load(html);
  const images: string[] = [];
  const seen = new Set<string>();

  const add = (rawUrl: string) => {
    const raw = (rawUrl || "").trim();
    if (!raw || /^data:/i.test(raw)) return;
    const absolute = resolveUrl(raw, BASE_URL);
    if (!/^https?:\/\//i.test(absolute)) return;
    if (!/\.(?:jpe?g|png|webp|gif)(?:\?|#|$)/i.test(absolute)) return;
    const clean = cleanComicImage(absolute, BASE_URL);
    if (
      !clean ||
      isJunkImage(clean) ||
      isWebRootUrl(clean) ||
      /avatar|logo|icon|placeholder/i.test(clean) ||
      seen.has(clean)
    ) {
      return;
    }
    seen.add(clean);
    images.push(clean);
  };

  $(".pswp-gallery__item a[href]").each((_: number, el: any) => {
    add($(el).attr("href") || "");
  });

  if (images.length === 0) {
    $(".pswp-gallery a[href]").each((_: number, el: any) => {
      const href = ($(el).attr("href") || "").trim();
      if (/\.(?:jpe?g|png|webp|gif)(?:\?|#|$)/i.test(href)) add(href);
    });
  }

  if (images.length === 0) {
    $(
      ".reading-content img, .wp-manga-chapter-img, .entry-content .pswp-gallery__item img",
    ).each((_: number, el: any) => {
      add(pickImg($(el), providerContext.cheerio));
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
      throw new Error(`Invalid ILikeComix chapter link: ${link}`);
    }
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const images = collectPages(html, providerContext);
    if (images.length === 0) {
      throw new Error(`No reader pages found on ILikeComix chapter ${fullUrl}`);
    }
    return toPageStreams(images, "ILikeComix", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("ILikeComix", "getStream", error);
  }
}

export const getPages = getStream;
