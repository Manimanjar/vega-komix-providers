import { Info, Link, ProviderContext } from "../types";
import { extractChapterNumber, isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanText,
  fetchHtml,
} from "../comicUtils";

export const BASE_URL = "https://ilikecomix.com";

function parseRatingText(text: string): string | undefined {
  const cleaned = cleanText(text);
  const match =
    cleaned.match(/Average\s+(\d+(?:\.\d+)?)\s+out of 5/i) ||
    cleaned.match(/rated\s+(\d+(?:\.\d+)?)\s+out of 5/i) ||
    cleaned.match(/(\d+(?:\.\d+)?)\s+out of 5/i) ||
    cleaned.match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*5)?$/);
  return match ? match[1] : undefined;
}

function parseRating($: any): string | undefined {
  const selectors = [
    ".mrs__sr[data-mrs-sr]",
    ".entry-content .mrs__sr",
    ".mrs__sr",
    "[data-mrs-avg]",
    ".mrs__avg strong",
    ".mrs__avg",
  ];
  for (const selector of selectors) {
    const el = $(selector).first();
    if (!el.length) continue;
    const parsed = parseRatingText(el.text());
    if (parsed) return parsed;
  }
  const clone = $(".entry-content, #content").first().clone();
  clone.find("script, style, ins, iframe").remove();
  return parseRatingText(clone.text());
}

function parseCount(text: string): number | undefined {
  const match = cleanText(text).match(/([\d.,]+)\s*([kKmM]?)/);
  if (!match) return undefined;
  let value = parseFloat(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return undefined;
  const suffix = match[2].toUpperCase();
  if (suffix === "K") value *= 1000;
  else if (suffix === "M") value *= 1000000;
  return Math.round(value);
}

function parseViews($: any): number | undefined {
  const countEl = $(
    ".entry-content .kjpvc-counter .kjpvc-count, .kjpvc-counter .kjpvc-count",
  ).first();
  if (countEl.length) {
    const count = parseCount(countEl.text());
    if (count !== undefined) return count;
  }
  const counter = $(".entry-content .kjpvc-counter, .kjpvc-counter").first();
  if (!counter.length) return undefined;
  const text = cleanText(counter.text());
  const match = text.match(/([\d.,]+\s*[kKmM]?)\s*views?/i);
  return match ? parseCount(match[1]) : undefined;
}

interface Chapter {
  title: string;
  link: string;
  chapterNumber: number;
}

function collectChapters($: any, fullUrl: string, title: string): Chapter[] {
  const chapters: Chapter[] = [];
  const seen = new Set<string>();

  $("a.hdp-wmc__chapter-btn, a[data-wmc-slug]").each((_: number, el: any) => {
    const href = cleanText($(el).attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, BASE_URL);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    seen.add(link);

    const titleText =
      cleanText($(el).attr("data-wmc-short-title") || "") ||
      cleanText($(el).attr("data-wmc-full-title") || "") ||
      cleanText($(el).find(".hdp-wmc__chapter-num-text").first().text()) ||
      cleanText($(el).text());
    const num = extractChapterNumber(titleText);
    const chapterNumber =
      num !== undefined && Number.isFinite(num)
        ? num
        : chapters.length + 1;
    const chapterTitle =
      titleText || (num !== undefined ? `Chapter ${num}` : `Chapter ${chapters.length + 1}`);
    chapters.push({ title: chapterTitle, link, chapterNumber });
  });

  chapters.sort((a, b) => a.chapterNumber - b.chapterNumber || a.link.localeCompare(b.link));
  if (chapters.length === 0) {
    chapters.push({ title, link: fullUrl, chapterNumber: 1 });
  }
  return chapters;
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
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);

    const title =
      cleanText($("h1.post-title a, h1.entry-title a").first().text()) ||
      cleanText($("h1.post-title, h1.entry-title, h1").first().text()) ||
      cleanText($('meta[property="og:title"]').attr("content") || "") ||
      cleanText($("title").text().split(" - ")[0] || "");
    if (!title) {
      throw new Error(`ILikeComix comic ${fullUrl} did not contain a title`);
    }

    const coverRaw =
      cleanText($("[data-comic-cover]").first().attr("data-comic-cover") || "") ||
      cleanText($("[data-post-cover]").first().attr("data-post-cover") || "") ||
      cleanText($('meta[property="og:image"]').attr("content") || "");
    const image = cleanComicImage(coverRaw, BASE_URL);

    const synopsis =
      cleanText($('meta[name="description"]').attr("content") || "") ||
      `Read ${title} online on ILikeComix.`;

    const tags: string[] = [];
    const seenTags = new Set<string>();
    $(".hdp-post-tags__list a, .post-tag a, .post-category a, .post-category").each(
      (_: number, el: any) => {
        if ($(el).hasClass("post-category") && $(el).find("a").length) return;
        const tag = cleanText($(el).text());
        if (tag && tag.length <= 60 && !seenTags.has(tag)) {
          seenTags.add(tag);
          tags.push(tag);
        }
      },
    );

    const rating = parseRating($);
    const views = parseViews($);
    const chapters = collectChapters($, fullUrl, title);
    const directLinks: NonNullable<Link["directLinks"]> = chapters.map(
      (chapter, index) => ({
        id: String(index + 1),
        title: chapter.title,
        link: chapter.link,
        chapterNumber: chapter.chapterNumber,
        type: "comic" as const,
      }),
    );

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: fullUrl,
      type: "comic",
      author: "ILikeComix",
      tags,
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
    throwProviderError("ILikeComix", "getMeta", error);
  }
}
