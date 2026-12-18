import { ProviderContext, Stream } from "../types";
import { isAbortError, pickImageSource } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  fetchHtml,
  isJunkImage,
  toPageStreams,
  uniqueImages,
} from "../comicUtils";
import { BASE_URL } from "./posts";

function extractPages(html: string, providerContext: ProviderContext, baseUrl: string): string[] {
  const $ = providerContext.cheerio.load(html);
  const images: string[] = [];
  const seen = new Set<string>();
  $(".reading-content img, .wp-manga-chapter-img, .page-break img").each(
    (_: number, el: any) => {
      const raw = pickImageSource($(el));
      if (!raw) return;
      const clean = cleanComicImage(raw, baseUrl);
      if (!clean || isJunkImage(clean) || seen.has(clean)) return;
      seen.add(clean);
      images.push(clean);
    },
  );
  return uniqueImages(images);
}

function firstChapterFromSeries(html: string, providerContext: ProviderContext): string | undefined {
  const $ = providerContext.cheerio.load(html);
  const chapters: { link: string; num: number }[] = [];
  const seen = new Set<string>();
  $(
    "li.wp-manga-chapter a, .wp-manga-chapter a, .listing-chapters_wrap a, #init-links a[href*='/chapter-'], .nav-links a[href*='/chapter-']",
  ).each((_: number, el: any) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href) return;
    let link: string;
    try {
      link = new URL(href, BASE_URL).toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    seen.add(link);
    const m = link.match(/chapter[-/](\d+(?:[.-]\d+)?)/i);
    const num = m ? parseFloat(m[1].replace("-", ".")) : 999999;
    chapters.push({ link, num });
  });
  chapters.sort((a, b) => a.num - b.num);
  return chapters[0]?.link;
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
    const fullUrl = new URL(link, BASE_URL).toString();
    const html = await fetchHtml(fullUrl, providerContext, signal);
    let images = extractPages(html, providerContext, BASE_URL);

    if (images.length === 0) {
      const firstChapter = firstChapterFromSeries(html, providerContext);
      if (firstChapter) {
        const chapterHtml = await fetchHtml(firstChapter, providerContext, signal);
        images = extractPages(chapterHtml, providerContext, BASE_URL);
      }
    }

    if (images.length === 0) {
      throw new Error(`No reader pages found on NovelCrow page ${fullUrl}`);
    }
    return toPageStreams(images, "NovelCrow", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("NovelCrow", "getStream", error);
  }
}

export const getPages = getStream;
