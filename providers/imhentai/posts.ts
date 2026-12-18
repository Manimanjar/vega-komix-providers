import { Post, ProviderContext } from "../types";
import { isAbortError } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanPostImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://imhentai.xxx";

export function parseThumbs(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "imhentai",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seen = new Set<string>();

  $(".thumb").each((_: number, el: any) => {
    const $el = $(el);
    const anchor = $el.find(".inner_thumb a[href^='/gallery/'], .inner_thumb a, a[href^='/gallery/']").first();
    const href = cleanText(anchor.attr("href") || "");
    if (!href) return;
    let link: string;
    try {
      link = new URL(href, baseUrl).toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    seen.add(link);

    const title =
      cleanText($el.find(".gallery_title a").first().text()) ||
      cleanText($el.find(".caption a").first().text()) ||
      cleanText($el.find(".inner_thumb img").first().attr("alt") || "") ||
      cleanText($el.find("img").first().attr("alt") || "");
    if (!title) return;

    const imgEl = $el
      .find(".inner_thumb img")
      .first()
      .length
      ? $el.find(".inner_thumb img").first()
      : $el.find("img[data-src], img.lazy").not(".thumb_flag").first();
    const image = coverImage(pickImg(imgEl, cheerio), baseUrl);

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

function coverImage(raw: string, baseUrl: string): string {
  const image = cleanPostImage(raw, baseUrl);
  if (!image) return "";
  // List cards use the smaller thumb.jpg next to cover.jpg in the same gallery folder.
  return image.replace(
    /\/thumb(\.(?:jpe?g|png|webp|gif))(\?[^#]*)?$/i,
    "/cover$1$2",
  );
}

function withPage(url: string, page: number): string {
  if (page <= 1) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("page", String(page));
    return parsed.toString();
  } catch {
    return `${url}${url.includes("?") ? "&" : "?"}page=${page}`;
  }
}

async function fetchList(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
): Promise<Post[]> {
  const html = await fetchHtml(url, providerContext, signal);
  return parseThumbs(html, providerContext.cheerio, "imhentai", BASE_URL);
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
    // "multi:/tag/mother/|/tag/sister/" merges several tag pages (used for
    // Family: IMHentai has no single family tag, only mother/sister/brother/father).
    if (rawFilter.startsWith("multi:")) {
      const parts = rawFilter
        .slice(6)
        .split("|")
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.length === 0) return [];
      const results = await Promise.allSettled(
        parts.map((part) => {
          const base = new URL(part, BASE_URL).toString();
          return fetchList(withPage(base, safePage), signal, providerContext);
        }),
      );
      const seen = new Set<string>();
      const merged: Post[] = [];
      let failures = 0;
      let firstError: any;
      for (const result of results) {
        if (result.status === "rejected") {
          failures++;
          firstError = firstError ?? result.reason;
          continue;
        }
        for (const post of result.value) {
          if (!seen.has(post.link)) {
            seen.add(post.link);
            merged.push(post);
          }
        }
      }
      if (failures === results.length && failures > 0) throw firstError;
      if (failures > 0 && merged.length === 0) throw firstError;
      if (failures > 0) {
        console.warn(
          `[IMHentai] ${failures} multi-tag request(s) failed on page ${safePage}`,
        );
      }
      return merged;
    }
    let url: string;
    if (rawFilter === "/" || rawFilter === "/home/" || rawFilter === "/home") {
      url = safePage > 1 ? `${BASE_URL}/home/?page=${safePage}` : `${BASE_URL}/`;
    } else {
      const base = new URL(rawFilter, BASE_URL).toString();
      url = withPage(base, safePage);
    }
    return await fetchList(url, signal, providerContext);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("IMHentai", "getPosts", error);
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
    const url = `${BASE_URL}/search/?key=${encodeURIComponent(query)}${safePage > 1 ? `&page=${safePage}` : ""}`;
    const html = await fetchHtml(url, providerContext, signal);
    return parseThumbs(html, providerContext.cheerio, "imhentai", BASE_URL);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("IMHentai", "getSearchPosts", error);
  }
}
