import { Post, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import { cleanPostImage, cleanText, fetchHtml, pickImg } from "../comicUtils";

export const BASE_URL = "https://www.erofus.com";

export function toMediumUrl(raw: string, baseUrl = BASE_URL): string {
  const resolved = resolveUrl(raw, baseUrl);
  if (!/^https?:\/\//i.test(resolved)) return "";
  return resolved.replace(/\/thumb\//i, "/medium/");
}

export function parseCards(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "erofus",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $("a.a-click[href*='/comics/'], a.a-click[href^='/comics']").each((_: number, el: any) => {
    const $a = $(el);
    const href = cleanText($a.attr("href") || "");
    if (!href) return;
    let link: string;
    try {
      link = new URL(href, baseUrl).toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;

    const imgEl = $a.find(".thumbnail img, img").first();
    const title =
      cleanText($a.find(".thumbnail-title").first().text()) ||
      cleanText($a.attr("title") || "") ||
      cleanText(imgEl.attr("alt") || "") ||
      "";
    if (!title) return;
    seen.add(link);

    const rawImage = pickImg(imgEl, cheerio);
    const image = rawImage
      ? cleanPostImage(toMediumUrl(rawImage, baseUrl), baseUrl)
      : "";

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

function searchUrl(query: string, page: number): string {
  const pagePart = page > 1 ? `&page=${page}` : "";
  return `${BASE_URL}/?search=${encodeURIComponent(query)}${pagePart}`;
}

function pageUrl(base: string, page: number): string {
  if (page <= 1) return base;
  return `${base}${base.includes("?") ? "&" : "?"}page=${page}`;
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
    const raw = cleanText(filter || "/") || "/";
    const url = raw.startsWith("search:")
      ? searchUrl(raw.slice(7).trim(), safePage)
      : pageUrl(new URL(raw, BASE_URL).toString(), safePage);
    const html = await fetchHtml(url, providerContext, signal);
    return parseCards(html, providerContext.cheerio, "erofus", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("Erofus", "getPosts", error);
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
    return parseCards(html, providerContext.cheerio, "erofus", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("Erofus", "getSearchPosts", error);
  }
}
