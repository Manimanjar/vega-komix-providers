import { PageImage, ProviderContext } from "../types";
import {
  BASE_URL,
  cleanThumbnailUrl,
  fetchAllPornComicPage,
  rewriteToBaseUrl,
} from "./posts";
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
    const requestedUrl = resolveUrl(link, BASE_URL);
    if (!/^https?:\/\//i.test(requestedUrl)) {
      throw new Error(`Invalid AllPornComic chapter link: ${link}`);
    }

    const collectPages = (
      html: string,
      baseUrl: string,
      pages: PageImage[],
      seen: Set<string>,
    ) => {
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

        const resolved = rewriteToBaseUrl(rawSrc, baseUrl);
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
            Referer: `${baseUrl}/`,
            Origin: baseUrl,
            "User-Agent":
              "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
          },
        });
      });
    };

    const pages: PageImage[] = [];
    const seenUrls = new Set<string>();

    const fetched = await fetchAllPornComicPage(
      requestedUrl,
      providerContext,
      signal,
      true,
    );
    const firstBaseUrl = fetched.baseUrl;
    collectPages(fetched.html, firstBaseUrl, pages, seenUrls);

    if (pages.length === 0) {
      // A chapter page normally contains reader images directly. If the link
      // is a series page instead, follow its oldest chapter (not the latest).
      const $ = providerContext.cheerio.load(fetched.html);
      const chapters: { link: string; chapterNumber?: number; index: number }[] =
        [];
      const seenChapterLinks = new Set<string>([
        rewriteToBaseUrl(requestedUrl, firstBaseUrl),
      ]);
      $(
        "li.wp-manga-chapter a, .wp-manga-chapter a, .version-chap li a, .listing-chapters_wrap a, #init-links a[href*='/chapter-'], .nav-links a[href*='/chapter-']",
      ).each((index, el) => {
        const rawHref = $(el).attr("href")?.trim();
        if (!rawHref) return;
        const chapterUrl = rewriteToBaseUrl(rawHref, firstBaseUrl);
        if (
          !/^https?:\/\//i.test(chapterUrl) ||
          seenChapterLinks.has(chapterUrl)
        ) {
          return;
        }
        seenChapterLinks.add(chapterUrl);
        const title = $(el).text().trim();
        const urlNumber = chapterUrl.match(/chapter[-/](\d+(?:[.-]\d+)?)/i);
        const parsedNumber = urlNumber
          ? parseFloat(urlNumber[1].replace("-", "."))
          : undefined;
        chapters.push({
          link: chapterUrl,
          chapterNumber:
            extractChapterNumber(title) ??
            (Number.isFinite(parsedNumber) ? parsedNumber : undefined),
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
        const chapterFetched = await fetchAllPornComicPage(
          firstChapter,
          providerContext,
          signal,
          false,
        );
        collectPages(
          chapterFetched.html,
          chapterFetched.baseUrl,
          pages,
          seenUrls,
        );
      }
    }

    if (pages.length === 0) {
      throw new Error(`No reader pages found on AllPornComic page ${requestedUrl}`);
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
