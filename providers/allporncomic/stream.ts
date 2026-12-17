import { PageImage, ProviderContext } from "../types";
import { BASE_URL, cleanThumbnailUrl, fetchWithWafFallback } from "./posts";
import {
  extractChapterNumber,
  isAbortError,
  isWebRootUrl,
  pickImageSource,
  resolveUrl,
} from "../http";
import { throwProviderError } from "../providerErrors";

function isReaderImageUrl(raw: string): boolean {
  const lower = raw.toLowerCase();
  return !(
    lower.includes("gravatar") ||
    lower.includes("logo") ||
    lower.includes("dflazy.jpg") ||
    lower.includes("spinner") ||
    lower.includes("placeholder") ||
    lower.endsWith(".svg") ||
    /(?:^|[-_/])1x1(?:[-_.]|$)/.test(lower)
  );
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
}): Promise<any[]> {
  try {
    const fullUrl = resolveUrl(link, BASE_URL);
    if (!/^https?:\/\//i.test(fullUrl)) {
      throw new Error(`Invalid AllPornComic chapter link: ${link}`);
    }

    const collectPages = (html: string, pages: PageImage[], seen: Set<string>) => {
      const $doc = providerContext.cheerio.load(html);
      const selector = [
        ".reading-content img",
        ".wp-manga-chapter-img",
        ".page-break img",
        "div.text-left img",
      ].join(", ");

      $doc(selector).each((_, el) => {
        const rawSrc = pickImageSource($doc(el));
        if (!rawSrc || !isReaderImageUrl(rawSrc)) return;

        const resolved = resolveUrl(rawSrc, BASE_URL);
        const cleanSrc = cleanThumbnailUrl(resolved);
        if (
          !/^https?:\/\//i.test(cleanSrc) ||
          isWebRootUrl(cleanSrc) ||
          seen.has(cleanSrc)
        ) {
          return;
        }
        seen.add(cleanSrc);

        pages.push({
          index: pages.length,
          imageUrl: cleanSrc,
          headers: {
            Referer: `${BASE_URL}/`,
            Origin: BASE_URL,
            "User-Agent":
              "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
          },
        });
      });
    };

    const pages: PageImage[] = [];
    const seenUrls = new Set<string>();

    const html = await fetchWithWafFallback(
      fullUrl,
      providerContext,
      signal,
      true,
    );
    collectPages(html, pages, seenUrls);

    if (pages.length === 0) {
      // A chapter page normally contains reader images directly. If the link
      // is a series page instead, follow its oldest chapter (not the latest).
      const $ = providerContext.cheerio.load(html);
      const chapters: { link: string; chapterNumber?: number; index: number }[] =
        [];
      const seenChapterLinks = new Set<string>([fullUrl]);
      $(
        "li.wp-manga-chapter a, .wp-manga-chapter a, .version-chap li a, .listing-chapters_wrap a",
      ).each((index, el) => {
        const rawHref = $(el).attr("href")?.trim();
        if (!rawHref) return;
        const chapterUrl = resolveUrl(rawHref, BASE_URL);
        if (
          !/^https?:\/\//i.test(chapterUrl) ||
          seenChapterLinks.has(chapterUrl)
        ) {
          return;
        }
        seenChapterLinks.add(chapterUrl);
        const title = $(el).text().trim();
        chapters.push({
          link: chapterUrl,
          chapterNumber: extractChapterNumber(title),
          index,
        });
      });
      chapters.sort((a, b) => {
        if (a.chapterNumber !== undefined && b.chapterNumber !== undefined) {
          return a.chapterNumber - b.chapterNumber;
        }
        if (a.chapterNumber !== undefined) return -1;
        if (b.chapterNumber !== undefined) return 1;
        return b.index - a.index;
      });
      const firstChapter = chapters[0]?.link;
      if (firstChapter) {
        const chapterHtml = await fetchWithWafFallback(
          firstChapter,
          providerContext,
          signal,
          false,
        );
        collectPages(chapterHtml, pages, seenUrls);
      }
    }

    if (pages.length === 0) {
      throw new Error(`No reader pages found on AllPornComic page ${fullUrl}`);
    }

    return pages.map((page, index) => ({
      index,
      server: `AllPornComic Page ${index + 1}`,
      link: page.imageUrl,
      imageUrl: page.imageUrl,
      type: "image",
      headers: page.headers,
    }));
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("AllPornComic", "getStream", error);
  }
}

export const getPages = getStream;
