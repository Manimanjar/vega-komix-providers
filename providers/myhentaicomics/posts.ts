import { Post, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://myhentaicomics.com";

export function parseComicCards(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "myhentaicomics",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $('a[href*="/gallery/thumbnails/"]').each((_: number, el: any) => {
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

    const card = $a.find(".comic-thumb").length ? $a : $a.closest(".comic-inner");
    const $card = card.length ? card : $a;
    const title =
      cleanText($a.find(".comic-name").first().text()) ||
      cleanText($card.find(".comic-name").first().text()) ||
      cleanText($a.find("img").first().attr("alt") || "");
    if (!title) return;
    seen.add(link);

    const image = cleanPostImage(
      pickImg($a.find(".comic-thumb img, img").first(), cheerio),
      baseUrl,
    );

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

function withPage(base: string, page: number): string {
  if (page <= 1) return base;
  const [pathPart, queryPart = ""] = base.split("?");
  const path = pathPart.replace(/\/+$/, "");
  return `${path}/${page}${queryPart ? `?${queryPart}` : ""}`;
}

function listUrl(filter: string, page: number): string {
  const raw = cleanText(filter || "") || "/gallery";
  const base = resolveUrl(raw === "/" ? "/gallery" : raw, BASE_URL);
  return withPage(base, page);
}

function searchUrl(query: string, page: number): string {
  const encoded = encodeURIComponent(query);
  return page > 1
    ? `${BASE_URL}/search/${page}?query=${encoded}`
    : `${BASE_URL}/search?query=${encoded}`;
}

export async function getPosts({
  filter = "/gallery",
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
    return parseComicCards(html, providerContext.cheerio, "myhentaicomics", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("MyHentaiComics", "getPosts", error);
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
    return parseComicCards(html, providerContext.cheerio, "myhentaicomics", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("MyHentaiComics", "getSearchPosts", error);
  }
}
