import { Info, Link, ProviderContext } from "../types";
import { isAbortError } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";
import { BASE_URL } from "./posts";

interface Chapter {
  title: string;
  link: string;
  chapterNumber?: number;
}

function extractChapters($: any, baseUrl: string): Chapter[] {
  const out: Chapter[] = [];
  const seen = new Set<string>();
  $(
    "li.wp-manga-chapter a, .wp-manga-chapter a, .listing-chapters_wrap a, .version-chap li a",
  ).each((_: number, el: any) => {
    const href = cleanText($(el).attr("href") || "");
    if (!href) return;
    let link: string;
    try {
      link = new URL(href, baseUrl).toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    seen.add(link);
    const match = link.match(/chapter[-/](\d+(?:[.-]\d+)?)/i);
    const fromUrl = match ? parseFloat(match[1].replace("-", ".")) : undefined;
    const rawTitle = cleanText($(el).text());
    const title =
      rawTitle && !/^read\s+(first|last)$/i.test(rawTitle)
        ? rawTitle
        : Number.isFinite(fromUrl)
          ? `Chapter ${fromUrl}`
          : `Chapter ${out.length + 1}`;
    const fromTitle = title.match(/chapter\s*#?\s*(\d+(?:[.-]\d+)?)/i);
    const chapterNumber = fromTitle
      ? parseFloat(fromTitle[1].replace("-", "."))
      : fromUrl;
    out.push({ title, link, chapterNumber });
  });
  return out;
}

function chapterNum(chapter: Chapter): number {
  return chapter.chapterNumber !== undefined && Number.isFinite(chapter.chapterNumber)
    ? chapter.chapterNumber
    : Number.MAX_SAFE_INTEGER;
}

function rowValue($: any, label: RegExp): string {
  let value = "";
  $(".post-content_item").each((_: number, el: any) => {
    if (value) return;
    const heading = cleanText($(el).find(".summary-heading").text());
    if (!label.test(heading)) return;
    value = cleanText($(el).find(".summary-content").text());
  });
  return value;
}

function parseCount(text: string): number | undefined {
  const match = text.match(/([\d.,]+)\s*([kKmM]?)\b/);
  if (!match) return undefined;
  let value = parseFloat(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return undefined;
  const suffix = match[2].toUpperCase();
  if (suffix === "K") value *= 1000;
  else if (suffix === "M") value *= 1000000;
  return Math.round(value);
}

async function fetchAjaxChapters(
  $: any,
  html: string,
  fullUrl: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Chapter[]> {
  const postId =
    cleanText($("#manga-chapters-holder, [id^='manga-chapters-holder']").first().attr("data-id") || "") ||
    cleanText($("input#wp-manga-post-id, input[name='wp-manga-post-id']").first().val() || "") ||
    (html.match(/"manga_id"\s*:\s*"(\d+)"/i)?.[1] || "") ||
    (html.match(/id=["']manga-chapters-holder["'][^>]*data-id=["'](\d+)["']/i)?.[1] || "");
  if (!postId) return [];
  const res = await providerContext.axios.post(
    `${BASE_URL}/wp-admin/admin-ajax.php`,
    `action=manga_get_chapters&manga=${encodeURIComponent(postId)}`,
    {
      headers: {
        ...providerContext.commonHeaders,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Referer: fullUrl,
      },
      signal,
      timeout: 15000,
    },
  );
  const ajaxHtml = typeof res.data === "string" ? res.data : String(res.data ?? "");
  if (!ajaxHtml.trim()) return [];
  return extractChapters(providerContext.cheerio.load(ajaxHtml), BASE_URL);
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
    const fullUrl = new URL(link, BASE_URL).toString();
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);

    const title =
      cleanText($(".post-title h1").first().text()) ||
      cleanText($("h1").first().text()) ||
      cleanText($("title").text().split("|")[0] || "");
    if (!title) throw new Error(`NovelCrow page ${fullUrl} did not contain a title`);

    const image = cleanComicImage(
      pickImg($(".summary_image img").first(), providerContext.cheerio) ||
        $('meta[property="og:image"]').attr("content") ||
        "",
      BASE_URL,
    );

    const synopsis =
      cleanText($(".description-summary .summary__content, .summary__content").first().text()) ||
      cleanText($('meta[name="description"]').attr("content") || "") ||
      "Read this comic on NovelCrow.";

    const author =
      rowValue($, /artist/i) ||
      cleanText($(".author-content a").first().text()) ||
      "NovelCrow";
    const status = rowValue($, /status/i) || undefined;
    let ratingText = "";
    for (const selector of [
      "#averagerate",
      '[property="ratingValue"]',
      ".post-total-rating .score",
      ".post-content_item .score",
      ".score",
    ]) {
      const el = $(selector).first();
      if (!el.length) continue;
      const value = cleanText(el.text());
      if (value) {
        ratingText = value;
        break;
      }
    }
    ratingText = ratingText || rowValue($, /rating/i);
    const ratingMatch = ratingText.match(/(\d+(?:\.\d+)?)/);
    const rating = ratingMatch ? ratingMatch[1] : undefined;

    const viewsText = rowValue($, /rank|view/i) || $(".post-content_item").text();
    const views = (() => {
      const m = viewsText.match(/([\d.,]+)\s*([kKmM]?)\s*views?/i);
      return m ? parseCount(`${m[1]} ${m[2]}`) : undefined;
    })();

    const tagSet = new Set<string>();
    $(".genres-content a, .genres a").each((_: number, el: any) => {
      const tag = cleanText($(el).text());
      if (tag) tagSet.add(tag);
    });
    const tags = Array.from(tagSet);

    let chapters = extractChapters($, BASE_URL);
    if (chapters.length === 0) {
      try {
        chapters = await fetchAjaxChapters($, html, fullUrl, providerContext, signal);
      } catch (error) {
        if (signal?.aborted || isAbortError(error, signal)) throw error;
      }
    }
    chapters.sort((a, b) => {
      const diff = chapterNum(a) - chapterNum(b);
      return diff !== 0 ? diff : a.link.localeCompare(b.link);
    });

    const directLinks: NonNullable<Link["directLinks"]> =
      chapters.length > 0
        ? chapters.map((chapter, index) => ({
            id: String(index + 1),
            title: chapter.title || `Chapter ${index + 1}`,
            link: chapter.link,
            chapterNumber:
              chapter.chapterNumber !== undefined && Number.isFinite(chapter.chapterNumber)
                ? chapter.chapterNumber
                : index + 1,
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
      linkList: [{ title: "Chapters", directLinks }],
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
    throwProviderError("NovelCrow", "getMeta", error);
  }
}
