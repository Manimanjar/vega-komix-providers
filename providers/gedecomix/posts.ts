import { Post, ProviderContext } from "../types";
import { extractChapterNumber, isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://gedecomix.com";

function parseRating(text: string): number | undefined {
  const match = cleanText(text).match(/\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const value = parseFloat(match[0]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function chapterFromHref(href: string): number | undefined {
  const match =
    href.match(/-chapter-(\d+(?:\.\d+)?)(?:\/|$)/i) ||
    href.match(/\/chapter-(\d+(?:\.\d+)?)(?:\/|$)/i) ||
    href.match(/\/(\d+(?:\.\d+)?)-[^/]+\/?$/);
  if (!match) return undefined;
  const value = parseFloat(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

export function parseCards(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "gedecomix",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $("article.mc-card").each((_: number, el: any) => {
    const $el = $(el);
    const href =
      cleanText($el.attr("data-comic") || "") ||
      cleanText($el.find(".mc-card__cover").attr("href") || "") ||
      cleanText($el.find(".mc-card__title a").attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, baseUrl);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;

    const imgEl = $el.find(".mc-card__cover img, img.mc-card__img, img").first();
    const title =
      cleanText($el.find(".mc-card__title a").first().text()) ||
      cleanText(imgEl.attr("alt") || "") ||
      cleanText($el.find(".mc-card__title").first().text());
    if (!title) return;
    seen.add(link);

    const image = cleanPostImage(pickImg(imgEl, cheerio), baseUrl);
    const rating = parseRating(
      cleanText($el.find(".mc-card__rating").first().text()),
    );

    const latest = cleanText($el.attr("data-latest") || "");
    const chapterLink = $el.find(".mc-card__chapters a.mc-card__chapter").first();
    const latestHref = latest || cleanText(chapterLink.attr("href") || "");
    const latestText = cleanText(chapterLink.text());
    const chapterNumber =
      (latestHref ? chapterFromHref(latestHref) : undefined) ??
      extractChapterNumber(latestText);

    posts.push({
      title,
      link,
      image,
      poster: image,
      cover: image,
      provider: providerValue,
      rating,
      chapterCount:
        chapterNumber !== undefined && Number.isFinite(chapterNumber)
          ? Math.max(1, Math.floor(chapterNumber))
          : 1,
      tag: latestText || undefined,
    });
  });

  return posts;
}

function listUrl(filter: string, page: number): string {
  let raw = cleanText(filter || "") || "/";
  if (raw === "/") raw = "/porn-comics/";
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
  filter = "/porn-comics/",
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
    return parseCards(html, providerContext.cheerio, "gedecomix", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("GedeComix", "getPosts", error);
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
    return parseCards(html, providerContext.cheerio, "gedecomix", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("GedeComix", "getSearchPosts", error);
  }
}
