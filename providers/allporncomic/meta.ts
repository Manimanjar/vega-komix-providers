import { Info, Link, ProviderContext } from "../types";
import {
  BASE_URL,
  BROWSER_HEADERS,
  cleanThumbnailUrl,
  fetchAllPornComicPage,
  rewriteToBaseUrl,
} from "./posts";
import {
  isFallbackHost,
  resolveDomainPlan,
} from "./settings";
import {
  extractChapterNumber,
  isAbortError,
  pickImageSource,
  resolveUrl,
} from "../http";
import { throwProviderError } from "../providerErrors";

interface ParsedChapter {
  title: string;
  link: string;
  chapterNumber?: number;
}

const CHAPTER_SELECTOR =
  "li.wp-manga-chapter a, .wp-manga-chapter a, .version-chap li a, .listing-chapters_wrap a";

const NAV_CHAPTER_SELECTOR =
  "#init-links a[href*='/chapter-'], .nav-links a[href*='/chapter-']";

function chapterNumberFromUrl(url: string): number | undefined {
  const match = url.match(/chapter[-/](\d+(?:[.-]\d+)?)/i);
  if (!match) return undefined;
  const value = parseFloat(match[1].replace("-", "."));
  return Number.isFinite(value) ? value : undefined;
}

function collectChapters(
  $: any,
  chapters: ParsedChapter[],
  seenLinks: Set<string>,
  baseUrl: string,
  selector = CHAPTER_SELECTOR,
): void {
  $(selector).each((_: number, el: any) => {
    const rawLink = $(el).attr("href")?.trim();
    if (!rawLink) return;
    const chapterLink = rewriteToBaseUrl(rawLink, baseUrl);
    if (!/^https?:\/\//i.test(chapterLink) || seenLinks.has(chapterLink)) {
      return;
    }
    seenLinks.add(chapterLink);
    const rawTitle = $(el).text().replace(/\s+/g, " ").trim();
    const urlNumber = chapterNumberFromUrl(chapterLink);
    let title = rawTitle;
    if (!title || /^read\s+(?:first|last)$/i.test(title)) {
      title = urlNumber !== undefined ? `Chapter ${urlNumber}` : "";
    }
    if (!title) title = `Chapter ${chapters.length + 1}`;
    chapters.push({
      title,
      link: chapterLink,
      chapterNumber:
        extractChapterNumber(title) ??
        urlNumber,
    });
  });
}

function sortChapters(chapters: ParsedChapter[]): ParsedChapter[] {
  if (chapters.length <= 1) return [...chapters];
  const numbered = chapters.filter(
    (chapter) =>
      chapter.chapterNumber !== undefined &&
      Number.isFinite(chapter.chapterNumber),
  ).length;
  const allNumbered = numbered === chapters.length;
  if (!allNumbered) {
    // Madara listings are normally newest-first; reverse for reading order.
    return [...chapters].reverse();
  }
  return chapters
    .map((chapter, index) => ({ chapter, index }))
    .sort(
      (a, b) =>
        (a.chapter.chapterNumber as number) -
          (b.chapter.chapterNumber as number) || a.index - b.index,
    )
    .map(({ chapter }) => chapter);
}

async function fetchAjaxChapters({
  baseUrl,
  fullUrl,
  postId,
  signal,
  providerContext,
}: {
  baseUrl: string;
  fullUrl: string;
  postId: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<ParsedChapter[]> {
  let host = "";
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    host = "";
  }
  const isMirror = isFallbackHost(host);
  const requests: Array<{
    url: string;
    data: string;
    headers: Record<string, string>;
  }> = [];

  if (isMirror) {
    // Newer Madara mirror loads chapters from the post's own ajax route.
    const pagePath = (() => {
      try {
        const parsed = new URL(fullUrl);
        return `${baseUrl.replace(/\/+$/, "")}${parsed.pathname.replace(/\/+$/, "")}/ajax/chapters/?t=1`;
      } catch {
        return "";
      }
    })();
    if (pagePath) {
      requests.push({
        url: pagePath,
        data: "",
        headers: {
          ...BROWSER_HEADERS,
          ...providerContext.commonHeaders,
          Accept: "*/*",
          "X-Requested-With": "XMLHttpRequest",
          Referer: fullUrl,
        },
      });
    }
  }

  requests.push({
    url: `${baseUrl}/wp-admin/admin-ajax.php`,
    data: `action=manga_get_chapters&manga=${encodeURIComponent(postId)}`,
    headers: {
      ...BROWSER_HEADERS,
      ...providerContext.commonHeaders,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Referer: fullUrl,
    },
  });

  for (const request of requests) {
    try {
      const ajaxRes = await providerContext.axios.post(
        request.url,
        request.data,
        {
          headers: request.headers,
          signal,
          timeout: 15000,
        },
      );
      if (!ajaxRes || !ajaxRes.data) continue;
      const ajaxHtml =
        typeof ajaxRes.data === "string"
          ? ajaxRes.data
          : String(ajaxRes.data);
      if (!ajaxHtml.trim()) continue;
      const ajax$ = providerContext.cheerio.load(ajaxHtml);
      const found: ParsedChapter[] = [];
      const seen = new Set<string>();
      collectChapters(ajax$, found, seen, baseUrl);
      if (found.length > 0) return found;
    } catch (error) {
      if (signal?.aborted || isAbortError(error, signal)) throw error;
      // Try the next endpoint; chapter metadata must not fail the page.
    }
  }
  return [];
}

export async function getMeta({
  link,
  signal,
  providerContext,
}: {
  link: string;
  provider?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Info> {
  try {
    const requestedUrl = resolveUrl(link, BASE_URL);
    if (!/^https?:\/\//i.test(requestedUrl)) {
      throw new Error(`Invalid AllPornComic link: ${link}`);
    }
    const fetched = await fetchAllPornComicPage(
      requestedUrl,
      providerContext,
      signal,
      true,
    );
    const baseUrl = fetched.baseUrl;
    const fullUrl = rewriteToBaseUrl(requestedUrl, baseUrl);
    const $ = providerContext.cheerio.load(fetched.html);

    const title =
      $(".post-title h1").first().text().trim() ||
      $("h1").first().text().trim() ||
      $('meta[property="og:title"]').attr("content")?.split("-")[0]?.trim() ||
      "";
    if (!title) {
      throw new Error(`AllPornComic page ${fullUrl} did not contain a title`);
    }

    const imgEl = $(".summary_image img").first();
    const rawImage =
      pickImageSource(imgEl) ||
      $('meta[property="og:image"]').attr("content") ||
      "";
    const image = rawImage
      ? cleanThumbnailUrl(rewriteToBaseUrl(rawImage, baseUrl))
      : "";

    const synopsis =
      $(".description-summary p, .summary__content p, .manga-excerpt p")
        .map((_, el) => $(el).text().trim())
        .get()
        .filter(Boolean)
        .join("\n\n") ||
      $(".summary__content").first().text().replace(/\s+/g, " ").trim() ||
      $('meta[name="description"]').attr("content") ||
      "Read this comic on AllPornComic.";

    const author =
      $(".author-content a").first().text().trim() ||
      $(".artist-content a").first().text().trim() ||
      $("a[href*='/comic-author/']").first().text().trim() ||
      "AllPornComic";

    const status =
      $(".post-status .summary-content").first().text().trim() ||
      $(".post-content_item")
        .filter((_, el) => /status/i.test($(el).find(".summary-heading").text()))
        .find(".summary-content")
        .first()
        .text()
        .trim();

    // Rating & views: Madara shows the score in .score (same class as the list
    // cards) and the view count in the summary's Views row. Views may use K/M
    // suffixes (e.g. "1.2K").
    let rating: string | undefined;
    const scoreText = $(".post-rating .score, .summary_content .score, .score")
      .first()
      .text()
      .trim();
    const scoreNum = scoreText ? parseFloat(scoreText) : NaN;
    if (Number.isFinite(scoreNum) && scoreNum > 0) {
      rating = String(Math.round(scoreNum * 10) / 10);
    }
    let views: number | undefined;
    $(
      ".post-content_item, .summary_content .post-content_item, .post-content .post-content_item",
    ).each((_, el) => {
      if (views != null) return;
      const t = $(el).text().replace(/\s+/g, " ").trim();
      const m =
        t.match(/views?\s*:?\s*([\d,.]+)\s*([kKmM]?)\b/i) ||
        t.match(/has\s+([\d,.]+)\s*([kKmM]?)\s+.*views?/i);
      if (!m) return;
      let n = parseFloat(m[1].replace(/,/g, ""));
      if (!Number.isFinite(n)) return;
      const suffix = (m[2] || "").toUpperCase();
      if (suffix === "K") n *= 1000;
      else if (suffix === "M") n *= 1000000;
      views = Math.round(n);
    });

    const tagSet = new Set<string>();
    $(".genres-content a, .tags-content a").each((_, el) => {
      const t = $(el).text().trim();
      if (t) tagSet.add(t);
    });
    const tags = Array.from(tagSet);

    // Chapters from the full list markup.
    const chapters: ParsedChapter[] = [];
    const seenChapterLinks = new Set<string>();
    collectChapters($, chapters, seenChapterLinks, baseUrl);
    const hasListChapters = chapters.length > 0;

    // Fallback chapter links from the "Read First"/"Read Last" navigation,
    // used by the allporncomics.co mirror's detail pages.
    const navChapters: ParsedChapter[] = [];
    const seenNavLinks = new Set<string>();
    if (!hasListChapters) {
      collectChapters(
        $,
        navChapters,
        seenNavLinks,
        baseUrl,
        NAV_CHAPTER_SELECTOR,
      );
    }

    // If the full chapter list is not in the initial HTML, try the Madara
    // chapter endpoints on the working domain (and the alternate in auto mode).
    if (!hasListChapters) {
      const holderId = $(
        "#manga-chapters-holder, [id^='manga-chapters-holder']",
      )
        .first()
        .attr("data-id")
        ?.trim();
      const inputId = $(
        'input#wp-manga-post-id, input[name="wp-manga-post-id"]',
      ).val();
      const shortlink = $('link[rel="shortlink"]').attr("href") || "";
      const shortlinkMatch = shortlink.match(/[?&]p=(\d+)/);
      const mangaVarMatch = fetched.html.match(/"manga_id"\s*:\s*"(\d+)"/i);
      const htmlMatch =
        fetched.html.match(
          /id=["']manga-chapters-holder["'][^>]*data-id=["'](\d+)["']/i,
        ) || fetched.html.match(/manga_id\s*:\s*(\d+)/i);
      const postId =
        holderId ||
        (inputId ? String(inputId).trim() : "") ||
        (mangaVarMatch ? mangaVarMatch[1] : "") ||
        (shortlinkMatch ? shortlinkMatch[1] : "") ||
        (htmlMatch ? htmlMatch[1] : "");

      if (postId) {
        const plan = await resolveDomainPlan(providerContext);
        const ajaxBases: string[] = [baseUrl];
        if (plan.mode === "auto") {
          for (const candidate of plan.candidates) {
            if (!ajaxBases.includes(candidate)) ajaxBases.push(candidate);
          }
        }
        for (const ajaxBase of ajaxBases) {
          try {
            const ajaxFound = await fetchAjaxChapters({
              baseUrl: ajaxBase,
              fullUrl,
              postId,
              signal,
              providerContext,
            });
            if (ajaxFound.length > 0) {
              for (const ch of ajaxFound) {
                if (seenChapterLinks.has(ch.link)) continue;
                seenChapterLinks.add(ch.link);
                chapters.push(ch);
              }
              break;
            }
          } catch (error) {
            if (signal?.aborted || isAbortError(error, signal)) throw error;
          }
        }
      }
    }

    const finalChapters =
      chapters.length > 0 ? chapters : navChapters;
    const sorted = sortChapters(finalChapters);
    const directLinks: NonNullable<Link["directLinks"]> =
      sorted.length > 0
        ? sorted.map((ch, idx) => ({
            id: String(idx + 1),
            title: ch.title || `Chapter ${idx + 1}`,
            link: ch.link,
            chapterNumber:
              ch.chapterNumber !== undefined &&
              Number.isFinite(ch.chapterNumber)
                ? ch.chapterNumber
                : idx + 1,
            type: "comic" as const,
          }))
        : [
            {
              id: "1",
              title,
              link: fullUrl,
              chapterNumber: 1,
              type: "comic" as const,
            },
          ];

    const linkList: Link[] = [
      {
        title: "Chapters",
        directLinks,
      },
    ];

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: fullUrl,
      type: "comic",
      author,
      tags,
      status,
      rating,
      views,
      totalChapters: directLinks.length,
      linkList,
      chapters: directLinks.map((entry) => ({
        id: entry.id,
        title: entry.title,
        chapterNumber: entry.chapterNumber,
        link: entry.link,
      })),
      episodes: directLinks.map((entry) => ({
        id: entry.id,
        title: entry.title,
        chapterNumber: entry.chapterNumber,
        link: entry.link,
      })),
    };
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("AllPornComic", "getMeta", error);
  }
}
