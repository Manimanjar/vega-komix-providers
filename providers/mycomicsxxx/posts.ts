import { Post, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://mycomicsxxx.com";

export function parseCards(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "mycomicsxxx",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $("ul.cards li.card-box, li.card-box").each((_: number, el: any) => {
    const $el = $(el);
    let anchor = $el
      .find("a[href]")
      .not(".card-category")
      .filter((_: number, a: any) => $(a).find("img, .card-title").length > 0)
      .first();
    if (!anchor.length) {
      anchor = $el.find("a[href]").not(".card-category").first();
    }
    const href = cleanText(anchor.attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, baseUrl);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;

    const imgEl = $el.find("img.card-thumbnail, img").first();
    const title =
      cleanText(anchor.attr("title") || "") ||
      cleanText($el.find(".card-title").first().text()) ||
      cleanText(imgEl.attr("alt") || "");
    if (!title) return;
    seen.add(link);

    const image = cleanPostImage(pickImg(imgEl, cheerio), baseUrl);

    posts.push({
      title,
      link,
      image,
      poster: image,
      cover: image,
      provider: providerValue,
      chapterCount: 1,
    });
  });

  return posts;
}

function listUrl(filter: string, page: number): string {
  const raw = cleanText(filter || "") || "/";
  const base = resolveUrl(raw, BASE_URL);
  if (page <= 1) return base;
  const [pathPart, queryPart = ""] = base.split("?");
  const path = pathPart.replace(/\/+$/, "");
  return `${path}/page/${page}/${queryPart ? `?${queryPart}` : ""}`;
}

function searchUrl(query: string, page: number): string {
  const encoded = encodeURIComponent(query);
  return page > 1
    ? `${BASE_URL}/page/${page}/?s=${encoded}`
    : `${BASE_URL}/?s=${encoded}`;
}

function isSearchResultsPage(html: string): boolean {
  return /<h2[^>]*class=["'][^"']*\bcards-text\b[^"']*["'][^>]*>\s*Search\s*:/i.test(html);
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
    const rawFilter = cleanText(filter || "") || "/";
    if (rawFilter.startsWith("search:")) {
      const query = rawFilter.slice(7).trim();
      if (!query) return [];
      const html = await fetchHtml(searchUrl(query, safePage), providerContext, signal);
      // WordPress redirects search pages past the last page to the home page.
      if (safePage > 1 && isSearchResultsPage(html) === false) return [];
      return parseCards(html, providerContext.cheerio, "mycomicsxxx", BASE_URL);
    }
    const html = await fetchHtml(listUrl(rawFilter, safePage), providerContext, signal);
    return parseCards(html, providerContext.cheerio, "mycomicsxxx", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("MyComicsXXX", "getPosts", error);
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
    if (safePage > 1 && isSearchResultsPage(html) === false) return [];
    return parseCards(html, providerContext.cheerio, "mycomicsxxx", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("MyComicsXXX", "getSearchPosts", error);
  }
}
