import { Post, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import { cleanPostImage, cleanText, fetchHtml, pickImg } from "../comicUtils";

export const BASE_URL = "https://read.svscomics.com";

function parseViews(text: string): number | undefined {
  const match = text.match(/([\d][\d\s.,]*)\s*views?/i);
  if (!match) return undefined;
  const digits = match[1].replace(/[^\d]/g, "");
  const value = parseInt(digits, 10);
  return Number.isFinite(value) ? value : undefined;
}

function parseRating($el: any): number | undefined {
  const raw = cleanText($el.find(".ratingtypeplus").first().text());
  if (!raw) return undefined;
  const value = parseFloat(raw.replace(/[^\d.-]/g, ""));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseMovieItems(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "svscomics",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $(".movie-item").each((_: number, el: any) => {
    const $el = $(el);
    const linkEl = $el.find(".movie-item__link").first();
    const href = cleanText(linkEl.attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, baseUrl);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;

    const imgEl = $el.find(".movie-item__img img, img").first();
    const title =
      cleanText($el.find(".movie-item__title").first().text()) ||
      cleanText(imgEl.attr("alt") || "");
    if (!title) return;
    seen.add(link);

    const image = cleanPostImage(pickImg(imgEl, cheerio), baseUrl);
    const metaText = cleanText($el.find(".movie-item__meta").text());
    const views = parseViews(metaText);
    const rating = parseRating($el);

    posts.push({
      title,
      link,
      image,
      poster: image,
      cover: image,
      cornerTag: rating !== undefined ? `${rating}★` : undefined,
      provider: providerValue,
      rating,
      views,
      chapterCount: 1,
    });
  });

  return posts;
}

function listUrl(filter: string, page: number): string {
  const raw = cleanText(filter || "/") || "/";
  const base = resolveUrl(raw, BASE_URL).replace(/\/+$/, "");
  return page > 1 ? `${base}/page/${page}/` : `${base}/`;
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
    const html = await fetchHtml(listUrl(filter, safePage), providerContext, signal);
    return parseMovieItems(html, providerContext.cheerio, "svscomics", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("SVSComics", "getPosts", error);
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
  try {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    const url =
      safePage > 1
        ? `${BASE_URL}/search/${encodeURIComponent(query)}/page/${safePage}/`
        : `${BASE_URL}/search/${encodeURIComponent(query)}/`;
    const html = await fetchHtml(url, providerContext, signal);
    return parseMovieItems(html, providerContext.cheerio, "svscomics", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("SVSComics", "getSearchPosts", error);
  }
}
