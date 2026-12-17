import { Post, ProviderContext } from "../types";
import { pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://multporn.net";
const COMMON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://multporn.net/",
};

const ALLOWED_PATH = /^\/(?:(?:comics|hentai_manga|manga|hentai|pictures)\/|mp\d+)/i;

/**
 * Normalize and validate a MultPorn comic/series link. Absolute links on the
 * same site are accepted; artist/category/tag/game pages are rejected.
 */
export function normalizeMultpornLink(href: string): string | null {
  const raw = (href || "").trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, `${BASE_URL}/`);
  } catch {
    return null;
  }
  if (!/(^|\.)multporn\.net$/i.test(url.hostname)) return null;
  if (!ALLOWED_PATH.test(url.pathname)) return null;
  url.protocol = "https:";
  url.hash = "";
  return url.toString();
}

// Listings come in two layouts: /new and search use masonry .views-row cards,
// while /comics, /games and /hentai_manga use a <table class="views-view-grid">
// grid whose cells hold a <strong><a> title and an <a><img> cover. Parse both.
//
// Two traps found live (2026-11-18):
// - Search results mix real comics with artist pages (/user_content/, /authors_comics/),
//   category pages (/category*, /category_gay/, /category_hentai/), tag pages (/user_tags/)
//   and games (/games/) — those rows have no cover and no readable pages, so they
//   show up in the app as blank thumbnails that error on open. Only /comics/ and
//   /hentai_manga/ links are real comics; everything else is skipped in push().
// - /comics and /hentai_manga themselves are A-Z series indexes: every cell links
//   to a series page, not a comic, so tapping any of them returned 0 pages.
//   fetchIndexComics() opens each series page and lists the real comics inside.
function parseCards($: any): Post[] {
  const posts: Post[] = [];
  const seen = new Set<string>();
  const push = (title: string, href: string, cover: string) => {
    const fullLink = normalizeMultpornLink(href);
    if (!title || !fullLink || seen.has(fullLink)) return;
    seen.add(fullLink);
    const img = cover ? resolveUrl(cover, BASE_URL) : "";
    posts.push({
      title,
      link: fullLink,
      image: img,
      poster: img,
      cover: img,
      provider: "multporn",
      chapterCount: 1,
    });
  };

  $(".view-content .views-row, .masonry-item").each((_: number, el: any) => {
    const $el = $(el);
    const a =
      $el.find(".views-field-title a").first().length > 0
        ? $el.find(".views-field-title a").first()
        : $el.find("a").first();
    const href = a.attr("href") || "";
    const title =
      $el.find(".views-field-title a").first().text().trim() ||
      a.attr("title")?.trim() ||
      a.text().trim();
    const img = $el.find("img").first();
    push(title, href, pickImageSource(img));
  });

  $("table.views-view-grid td").each((_: number, el: any) => {
    const $el = $(el);
    const a =
      $el.find("strong a").first().length > 0
        ? $el.find("strong a").first()
        : $el.find("a").first();
    const href = a.attr("href") || "";
    const title =
      $el.find("strong a").first().text().trim() ||
      a.attr("title")?.trim() ||
      a.text().trim();
    const img = $el.find("img").first();
    push(title, href, pickImageSource(img));
  });

  return posts;
}

async function fetchList(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
  timeout = 12000,
): Promise<Post[]> {
  const res = await retryRequest(
    () =>
      providerContext.axios.get(url, {
        headers: { ...providerContext.commonHeaders, ...COMMON_HEADERS },
        signal,
        timeout,
      }),
    { signal, retries: 1 },
  );
  const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
  if (!html.trim()) throw new Error(`MultPorn returned an empty page for ${url}`);
  const $ = providerContext.cheerio.load(html);
  return parseCards($);
}

function searchUrl(q: string, page: number): string {
  return page > 1
    ? `${BASE_URL}/search?search_api_views_fulltext=${encodeURIComponent(q)}&page=${page - 1}`
    : `${BASE_URL}/search?search_api_views_fulltext=${encodeURIComponent(q)}`;
}

export async function getPosts({
  page = 1,
  filter = "/new",
  signal,
  providerContext,
}: {
  page?: number;
  filter?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  try {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    if (filter.startsWith("search:")) {
      return await fetchList(searchUrl(filter.slice(7).trim(), safePage), signal, providerContext, 12000);
    }
    const safeFilter = filter.startsWith("/") ? filter : `/${filter}`;
    const separator = safeFilter.includes("?") ? "&" : "?";
    const url =
      safePage > 1
        ? `${BASE_URL}${safeFilter}${separator}page=${safePage - 1}`
        : `${BASE_URL}${safeFilter}`;
    return await fetchList(url, signal, providerContext, 10000);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("MultPorn", "getPosts", error);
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
  if (!searchQuery?.trim()) return [];
  try {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    return await fetchList(searchUrl(searchQuery.trim(), safePage), signal, providerContext, 15000);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("MultPorn", "getSearchPosts", error);
  }
}
