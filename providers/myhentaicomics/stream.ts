import { ProviderContext, Stream } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanText,
  fetchHtml,
  pickImg,
  toPageStreams,
} from "../comicUtils";

export const BASE_URL = "https://myhentaicomics.com";

const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif)(?:\?|$)/i;

function parsePages($: any): number | undefined {
  const match = cleanText($(".comic-description").text()).match(/Pages?\s*:\s*(\d+)/i);
  if (!match) return undefined;
  const value = parseInt(match[1], 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function buildFromCover(coverUrl: string, pages: number): string[] {
  const cleaned = coverUrl.trim();
  const match = cleaned.match(
    /^(https?:\/\/.+?)\/(?:thumbnail|original)\/(\d+)((?:[_-]\d+)?)\.(jpe?g|png|webp|gif)(\?[^#]*)?$/i,
  );
  if (!match) return [];
  const prefix = `${match[1]}/original/`;
  const width = match[2].length;
  const suffix = match[3] || "";
  const ext = match[4];
  const query = match[5] || "";
  const images: string[] = [];
  for (let i = 1; i <= pages; i++) {
    images.push(`${prefix}${String(i).padStart(width, "0")}${suffix}.${ext}${query}`);
  }
  return images;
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
      throw new Error(`Invalid MyHentaiComics gallery link: ${link}`);
    }
    const idMatch = fullUrl.match(/\/gallery\/(?:thumbnails|show)\/(\d+)/i);
    if (!idMatch) {
      throw new Error(`Invalid MyHentaiComics gallery link: ${fullUrl}`);
    }
    const id = idMatch[1];

    const isDetail = /\/gallery\/thumbnails\//i.test(fullUrl);
    const detailUrl = isDetail ? fullUrl : `${BASE_URL}/gallery/thumbnails/${id}`;
    const detailHtml = await fetchHtml(detailUrl, providerContext, signal);
    const $detail = providerContext.cheerio.load(detailHtml);

    const pages = parsePages($detail);
    if (!pages) {
      throw new Error(`MyHentaiComics gallery ${detailUrl} did not list a page count`);
    }

    const coverRaw =
      pickImg($detail(".comic-cover img, .comic-header .comic-cover img").first(), providerContext.cheerio) ||
      $detail('meta[property="og:image"]').attr("content") ||
      "";
    let images = buildFromCover(cleanComicImage(coverRaw, BASE_URL), pages);

    if (images.length === 0) {
      const viewerUrl = `${BASE_URL}/gallery/show/${id}/1`;
      const viewerHtml = await fetchHtml(viewerUrl, providerContext, signal);
      const $viewer = providerContext.cheerio.load(viewerHtml);
      let firstRaw = "";
      $viewer('img[src*="/mhc/images/"]').each((_: number, el: any) => {
        if (firstRaw) return;
        const src = ($viewer(el).attr("src") || "").trim();
        if (!src || /logomhc/i.test(src)) return;
        if (!IMAGE_EXT.test(src)) return;
        firstRaw = src;
      });
      images = buildFromCover(cleanComicImage(firstRaw, BASE_URL), pages);
    }

    if (images.length === 0) {
      throw new Error(`No reader pages found on MyHentaiComics gallery ${fullUrl}`);
    }

    return toPageStreams(images, "MyHentaiComics", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("MyHentaiComics", "getStream", error);
  }
}

export const getPages = getStream;
