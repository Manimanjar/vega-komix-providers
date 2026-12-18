import { Post, ProviderContext } from "../types";
import { extractChapterNumber, isAbortError } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanPostImage,
  cleanText,
  fetchHtml,
  naturalCompare,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://novelcrow.com";

function parseRating($: any, el: any): number | undefined {
  const text = cleanText($(el).find(".post-total-rating .score, .score, .total_votes").first().text());
  const value = parseFloat(text);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 10) / 10 : undefined;
}

export function parseMadaraPosts(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "novelcrow",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $(".page-item-detail, .c-tabs-item__content").each((_: number, el: any) => {
    const $el = $(el);
    const anchor = $el.find(".post-title h3 a, .post-title a").first();
    const href = cleanText(anchor.attr("href") || "");
    const title =
      cleanText(anchor.text()) ||
      cleanText($el.find(".item-thumb a").attr("title") || "") ||
      cleanText($el.find("img").first().attr("alt") || "");
    if (!href || !title) return;
    const link = new URL(href, baseUrl).toString();
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    seen.add(link);

    const imgEl = $el.find(".item-thumb img, .c-image-hover img, img").first();
    const image = cleanPostImage(pickImg(imgEl, cheerio), baseUrl);

    const latestChapter = cleanText(
      $el.find(".list-chapter .chapter-item a, .chapter-item a").first().text(),
    );
    const chapterCount = extractChapterNumber(latestChapter);
    const rating = parseRating($, $el);

    posts.push({
      title,
      link,
      image,
      poster: image,
      cover: image,
      tag: latestChapter || undefined,
      cornerTag: rating !== undefined ? `${rating}★` : undefined,
      provider: providerValue,
      rating,
      chapterCount,
    });
  });

  return posts;
}

function listUrl(filter: string, page: number): string {
  const raw = (filter || "/").trim() || "/";
  const base = /^https?:\/\//i.test(raw) ? raw : `${BASE_URL}${raw.startsWith("/") ? "" : "/"}${raw}`;
  if (page <= 1) return base;
  const [pathPart, queryPart = ""] = base.split("?");
  const slashPath = pathPart.replace(/\/+$/, "");
  if (queryPart) {
    return `${slashPath}/page/${page}/${queryPart ? `?${queryPart}` : ""}`;
  }
  return `${slashPath}/page/${page}/`;
}

function searchUrl(query: string): string {
  return `${BASE_URL}/?s=${encodeURIComponent(query)}&post_type=wp-manga`;
}

export async function getPosts({
  filter = "/",
  page = 1,
  signal,
  providerContext,
}: {
  filter?: string;
  page?: number;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  try {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    const rawFilter = cleanText(filter || "/") || "/";
    if (rawFilter.startsWith("search:")) {
      const query = rawFilter.slice(7).trim();
      // NovelCrow's search returns one fixed result page; page=2 repeats page 1.
      if (!query || safePage > 1) return [];
      const html = await fetchHtml(searchUrl(query), providerContext, signal);
      return parseMadaraPosts(html, providerContext.cheerio, "novelcrow", BASE_URL);
    }
    const html = await fetchHtml(listUrl(rawFilter, safePage), providerContext, signal);
    return parseMadaraPosts(html, providerContext.cheerio, "novelcrow", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("NovelCrow", "getPosts", error);
  }
}

export async function getSearchPosts({
  searchQuery,
  page = 1,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page?: number;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const query = cleanText(searchQuery || "");
  if (!query) return [];
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
  // NovelCrow's search returns one fixed result page; page=2 is ignored by
  // the site and would repeat page 1, so stop after the first page.
  if (safePage > 1) return [];
  try {
    const html = await fetchHtml(searchUrl(query), providerContext, signal);
    return parseMadaraPosts(html, providerContext.cheerio, "novelcrow", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("NovelCrow", "getSearchPosts", error);
  }
}

export { cleanComicImage, naturalCompare };
