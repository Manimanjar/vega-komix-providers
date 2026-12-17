import { Info, Link, ProviderContext } from "../types";
import {
  BASE_URL,
  BROWSER_HEADERS,
  cleanThumbnailUrl,
  fetchWithWafFallback,
} from "./posts";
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

function collectChapters(
  $: any,
  chapters: ParsedChapter[],
  seenLinks: Set<string>,
): void {
  $(CHAPTER_SELECTOR).each((_: number, el: any) => {
    const rawLink = $(el).attr("href")?.trim();
    if (!rawLink) return;
    const chapterLink = resolveUrl(rawLink, BASE_URL);
    if (!/^https?:\/\//i.test(chapterLink) || seenLinks.has(chapterLink)) {
      return;
    }
    seenLinks.add(chapterLink);
    const title =
      $(el).text().replace(/\s+/g, " ").trim() ||
      `Chapter ${chapters.length + 1}`;
    chapters.push({
      title,
      link: chapterLink,
      chapterNumber: extractChapterNumber(title),
    });
  });
}

function sortChapters(chapters: ParsedChapter[]): ParsedChapter[] {
  if (chapters.length <= 1) return [...chapters];
  const allNumbered = chapters.every(
    (chapter) =>
      chapter.chapterNumber !== undefined &&
      Number.isFinite(chapter.chapterNumber),
  );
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
    const fullUrl = resolveUrl(link, BASE_URL);
    if (!/^https?:\/\//i.test(fullUrl)) {
      throw new Error(`Invalid AllPornComic link: ${link}`);
    }
    const html = await fetchWithWafFallback(
      fullUrl,
      providerContext,
      signal,
      true,
    );
    const $ = providerContext.cheerio.load(html);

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
      ? cleanThumbnailUrl(resolveUrl(rawImage, BASE_URL))
      : "";

    const synopsis =
      $(".description-summary p, .summary__content p, .manga-excerpt p")
        .map((_, el) => $(el).text().trim())
        .get()
        .filter(Boolean)
        .join("\n\n") ||
      $('meta[name="description"]').attr("content") ||
      "Read this comic on AllPornComic.";

    const author =
      $(".author-content a").first().text().trim() ||
      $(".artist-content a").first().text().trim() ||
      "AllPornComic";

    const status = $(".post-status .summary-content").first().text().trim();

    // Rating & views (user, 2026-11-18): Madara shows the score in
    // .score (same class as the list cards) and the view count in the
    // summary's Views row. Views may use K/M suffixes (e.g. "1.2K").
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
      const m = t.match(/views?\s*:?\s*([\d,.]+)\s*([kKmM]?)\b/i);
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

    // Extract chapters from list
    const chapters: ParsedChapter[] = [];
    const seenChapterLinks = new Set<string>();
    collectChapters($, chapters, seenChapterLinks);

    // If no chapters found in initial HTML, try AJAX endpoint using manga postId
    if (chapters.length === 0) {
      const holderId = $("#manga-chapters-holder").attr("data-id")?.trim();
      const inputId = $('input#wp-manga-post-id, input[name="wp-manga-post-id"]').val();
      const shortlink = $('link[rel="shortlink"]').attr("href") || "";
      const shortlinkMatch = shortlink.match(/[?&]p=(\d+)/);
      const htmlMatch =
        html.match(
          /id=["']manga-chapters-holder["'][^>]*data-id=["'](\d+)["']/i,
        ) || html.match(/manga_id\s*:\s*(\d+)/i);
      const postId =
        holderId ||
        (inputId ? String(inputId).trim() : "") ||
        (shortlinkMatch ? shortlinkMatch[1] : "") ||
        (htmlMatch ? htmlMatch[1] : "");

      if (postId) {
        const ajaxRes = await providerContext.axios.post(
          `${BASE_URL}/wp-admin/admin-ajax.php`,
          `action=manga_get_chapters&manga=${encodeURIComponent(postId)}`,
          {
            headers: {
              ...BROWSER_HEADERS,
              ...providerContext.commonHeaders,
              "Content-Type":
                "application/x-www-form-urlencoded; charset=UTF-8",
              Referer: fullUrl,
            },
            signal,
            timeout: 15000,
          },
        );

        if (ajaxRes && ajaxRes.data) {
          const ajaxHtml =
            typeof ajaxRes.data === "string"
              ? ajaxRes.data
              : String(ajaxRes.data);
          const ajax$ = providerContext.cheerio.load(ajaxHtml);
          collectChapters(ajax$, chapters, seenChapterLinks);
        }
      }
    }

    const sorted = sortChapters(chapters);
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
