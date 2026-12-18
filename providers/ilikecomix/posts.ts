import { Post, ProviderContext } from "../types";
import { extractChapterNumber, isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://ilikecomix.com";

function cleanIlikeImage(raw: string, baseUrl: string): string {
  return cleanComicImage(raw, baseUrl);
}

function parseRating(text: string): number | undefined {
  const match = cleanText(text).match(/\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const value = parseFloat(match[0]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseSearchRating(text: string): number | undefined {
  const cleaned = cleanText(text);
  const match =
    cleaned.match(/(\d+(?:\.\d+)?)\s*out of 5/i) ||
    cleaned.match(/Rated\s+(\d+(?:\.\d+)?)/i) ||
    cleaned.match(/(\d+(?:\.\d+)?)/);
  if (!match) return undefined;
  const value = parseFloat(match[1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseArchiveCards(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "ilikecomix",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $(".nrn-manga-card").each((_: number, el: any) => {
    const $el = $(el);
    const titleAnchor = $el.find(".nrn-card-title a").first();
    const coverAnchor = $el.find("a.nrn-card-cover").first();
    const href =
      cleanText(titleAnchor.attr("href") || "") ||
      cleanText(coverAnchor.attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, baseUrl);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;

    const imgEl = $el.find("img.nrn-card-img, img").first();
    const title =
      cleanText(titleAnchor.text()) ||
      cleanText(imgEl.attr("alt") || "").replace(/\s+cover$/i, "") ||
      cleanText($el.find(".nrn-card-title").first().text());
    if (!title) return;
    seen.add(link);

    const image = cleanIlikeImage(pickImg(imgEl, cheerio), baseUrl);
    const rating = parseRating(
      cleanText($el.find(".nrn-rating-num").first().text()),
    );
    const latestChapterText =
      cleanText($el.find(".nrn-card-chapters .nrn-chapter-link").first().text()) ||
      cleanText($el.find(".nrn-card-chapters").first().text());
    const parsedChapter = latestChapterText
      ? extractChapterNumber(latestChapterText)
      : undefined;
    const chapterCount =
      parsedChapter !== undefined && Number.isFinite(parsedChapter) && parsedChapter > 0
        ? Math.max(1, Math.floor(parsedChapter))
        : 1;

    posts.push({
      title,
      link,
      image,
      poster: image,
      cover: image,
      provider: providerValue,
      rating,
      chapterCount,
      tag: latestChapterText || undefined,
    });
  });

  return posts;
}

export function parseSearchCards(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "ilikecomix",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $("article.post").each((_: number, el: any) => {
    const $el = $(el);
    const anchor = $el
      .find(".post-title a, .entry-title a, h2.entry-title a, h2 a")
      .first();
    const href = cleanText(anchor.attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, baseUrl);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;

    const imgEl = $el.find("img").first();
    const title =
      cleanText(anchor.text()) ||
      cleanText(anchor.attr("title") || "") ||
      cleanText(imgEl.attr("alt") || "");
    if (!title) return;
    seen.add(link);

    const image = cleanIlikeImage(pickImg(imgEl, cheerio), baseUrl);
    const rating = parseSearchRating(
      cleanText($el.find(".hdp-search-rating").first().text()),
    );

    posts.push({
      title,
      link,
      image,
      poster: image,
      cover: image,
      provider: providerValue,
      rating,
      chapterCount: 1,
    });
  });

  return posts;
}

function listUrl(filter: string, page: number): string {
  let raw = cleanText(filter || "") || "/c-book/western-eroticism/";
  if (raw === "/") raw = "/c-book/western-eroticism/";
  const base = resolveUrl(raw, BASE_URL);
  if (page <= 1) return base;
  const qIndex = base.indexOf("?");
  const pathRaw = qIndex >= 0 ? base.slice(0, qIndex) : base;
  const query = qIndex >= 0 ? base.slice(qIndex) : "";
  const path = pathRaw.replace(/\/+$/, "");
  return `${path}/page/${page}/${query}`;
}

function searchUrl(query: string, page: number): string {
  const encoded = encodeURIComponent(query);
  return page > 1
    ? `${BASE_URL}/page/${page}/?s=${encoded}`
    : `${BASE_URL}/?s=${encoded}`;
}

export async function getPosts({
  filter = "/c-book/western-eroticism/",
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
    const rawFilter = cleanText(filter || "") || "/c-book/western-eroticism/";
    if (rawFilter.startsWith("search:")) {
      const query = rawFilter.slice(7).trim();
      if (!query) return [];
      const html = await fetchHtml(searchUrl(query, safePage), providerContext, signal);
      const searchCards = parseSearchCards(html, providerContext.cheerio, "ilikecomix", BASE_URL);
      if (searchCards.length > 0) return searchCards;
      return parseArchiveCards(html, providerContext.cheerio, "ilikecomix", BASE_URL);
    }
    const html = await fetchHtml(listUrl(rawFilter, safePage), providerContext, signal);
    const cards = parseArchiveCards(html, providerContext.cheerio, "ilikecomix", BASE_URL);
    if (cards.length > 0) return cards;
    return parseSearchCards(html, providerContext.cheerio, "ilikecomix", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("ILikeComix", "getPosts", error);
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
    const html = await fetchHtml(searchUrl(query, safePage), providerContext, signal);
    const cards = parseSearchCards(html, providerContext.cheerio, "ilikecomix", BASE_URL);
    if (cards.length > 0) return cards;
    return parseArchiveCards(html, providerContext.cheerio, "ilikecomix", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("ILikeComix", "getSearchPosts", error);
  }
}
