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

export const BASE_URL = "https://gedecomix.com";

export function collectPages(html: string, providerContext: ProviderContext): string[] {
  const $ = providerContext.cheerio.load(html);
  const images: string[] = [];
  const seen = new Set<string>();

  const add = (rawUrl: string) => {
    const raw = (rawUrl || "").trim();
    if (!raw || /^data:/i.test(raw)) return;
    const absolute = resolveUrl(raw, BASE_URL);
    if (!/^https?:\/\//i.test(absolute)) return;
    const clean = cleanComicImage(absolute, BASE_URL);
    if (
      !clean ||
      isJunkImage(clean) ||
      isWebRootUrl(clean) ||
      /gedecomix-logo/i.test(clean) ||
      seen.has(clean)
    ) {
      return;
    }
    seen.add(clean);
    images.push(clean);
  };

  $(".mc-rpage__img, figure.mc-rpage img, .mc-reader img, .reading-content img").each(
    (_: number, el: any) => {
      add(pickImg($(el), providerContext.cheerio));
    },
  );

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
      throw new Error(`Invalid GedeComix chapter link: ${link}`);
    }
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const images = collectPages(html, providerContext);
    if (images.length === 0) {
      throw new Error(`No reader pages found on GedeComix chapter ${fullUrl}`);
    }
    return toPageStreams(images, "GedeComix", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("GedeComix", "getStream", error);
  }
}

export const getPages = getStream;
