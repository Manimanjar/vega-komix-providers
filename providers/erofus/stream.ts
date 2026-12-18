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

export function toMediumUrl(raw: string): string {
  const resolved = resolveUrl(raw, BASE_URL);
  if (!/^https?:\/\//i.test(resolved)) return "";
  return resolved.replace(/\/thumb\//i, "/medium/");
}

function collectLeafPages(html: string, providerContext: ProviderContext): string[] {
  const $ = providerContext.cheerio.load(html);
  const images: string[] = [];
  const seen = new Set<string>();

  // Prefer the ordered /pic/ links; each card's thumbnail shares the exact
  // same path under /thumb/, and the full image lives under /medium/.
  $("a[href*='/pic/']").each((_: number, el: any) => {
    const $a = $(el);
    const img = $a.find("img[src^='/thumb/'], img[src*='/thumb/'], img").first();
    const raw = img.attr("src") || "";
    if (!raw.includes("/thumb/")) return;
    const full = cleanComicImage(toMediumUrl(raw), BASE_URL);
    if (!full || isJunkImage(full) || seen.has(full)) return;
    seen.add(full);
    images.push(full);
  });

  if (images.length === 0) {
    $("img[src^='/thumb/'], img[src*='/thumb/']").each((_: number, el: any) => {
      const raw = $(el).attr("src") || "";
      const full = cleanComicImage(toMediumUrl(raw), BASE_URL);
      if (!full || isJunkImage(full) || seen.has(full)) return;
      seen.add(full);
      images.push(full);
    });
  }

  // Direct viewer image pages already contain /medium/ images.
  if (images.length === 0) {
    $("img[src^='/medium/'], img[src*='/medium/']").each((_: number, el: any) => {
      const raw = $(el).attr("src") || "";
      const full = cleanComicImage(resolveUrl(raw, BASE_URL), BASE_URL);
      if (!full || isJunkImage(full) || seen.has(full)) return;
      seen.add(full);
      images.push(full);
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
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const images = collectLeafPages(html, providerContext);
    if (images.length === 0) {
      throw new Error(`No reader pages found on Erofus comic ${fullUrl}`);
    }
    return toPageStreams(images, "Erofus", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("Erofus", "getStream", error);
  }
}

export const getPages = getStream;
