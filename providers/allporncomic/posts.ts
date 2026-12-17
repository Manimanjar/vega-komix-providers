import { Post, ProviderContext } from "../types";
import {
  extractChapterNumber,
  isAbortError,
  pickImageSource,
  resolveUrl,
  throwIfAborted,
} from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://allporncomic.com";

export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${BASE_URL}/`,
};

/**
 * Fetch HTML with an optional Cloudflare WAF challenge fallback via WebView.
 * Timeouts, network failures and aborted requests are never mistaken for a
 * WAF challenge, and a retried response is revalidated before being returned.
 */
export async function fetchWithWafFallback(
  targetUrl: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
  allowWafDialog = false,
): Promise<string> {
  const fullUrl = resolveUrl(targetUrl, BASE_URL);
  throwIfAborted(signal);

  const isCfChallenge = (html: string): boolean => {
    if (!html || !html.trim()) return false;
    return (
      html.includes("cf-browser-verification") ||
      html.includes("challenge-running") ||
      html.includes("Just a moment...") ||
      html.includes("Enable JavaScript and cookies to continue") ||
      html.includes("cf-turnstile") ||
      html.includes("__cf_chl_")
    );
  };

  const request = async (
    extraHeaders: Record<string, string> = {},
  ): Promise<string> => {
    const res = await providerContext.axios.get(fullUrl, {
      headers: {
        ...BROWSER_HEADERS,
        ...providerContext.commonHeaders,
        ...extraHeaders,
      },
      signal,
      timeout: 12000,
    });
    const html =
      typeof res.data === "string" ? res.data : String(res.data ?? "");
    if (!html.trim()) {
      throw new Error(`AllPornComic returned an empty response for ${fullUrl}`);
    }
    return html;
  };

  const solveAndRetry = async (): Promise<string> => {
    throwIfAborted(signal);
    const solved = await providerContext.openWebView(fullUrl, {
      title: "Verifying AllPornComic Access...",
      description: "Please complete the verification challenge to continue.",
      headers: BROWSER_HEADERS,
      waitForCookie: "cf_clearance",
      timeoutMs: 45000,
      signal,
    });
    throwIfAborted(signal);
    const solvedHtml = typeof solved?.data === "string" ? solved.data : "";
    if (solvedHtml.trim() && !isCfChallenge(solvedHtml)) {
      return solvedHtml;
    }
    const retryHtml = await request({
      ...(solved?.userAgent ? { "User-Agent": solved.userAgent } : {}),
      ...(solved?.cookies ? { Cookie: solved.cookies } : {}),
    });
    if (isCfChallenge(retryHtml)) {
      throw new Error(
        `Cloudflare challenge is still active for AllPornComic page ${fullUrl}`,
      );
    }
    return retryHtml;
  };

  let html: string | undefined;
  try {
    html = await request();
  } catch (error: any) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    const status = error?.response?.status;
    // Only an explicit Cloudflare/edge block may open the WebView. A missing
    // response (timeout, DNS, socket, abort) is a normal request failure.
    if ((status === 403 || status === 503) && allowWafDialog) {
      return solveAndRetry();
    }
    throw error;
  }

  if (isCfChallenge(html)) {
    if (allowWafDialog) {
      return solveAndRetry();
    }
    throw new Error(
      `Cloudflare challenge blocked AllPornComic page ${fullUrl}`,
    );
  }
  return html;
}

import { cleanHighResImageUrl, cleanThumbnailUrl } from "../cleanImage";
export { cleanHighResImageUrl, cleanThumbnailUrl };

function extractCover(imgEl: any): string {
  const picked = pickImageSource(imgEl);
  if (picked && !picked.includes("dflazy")) return picked;
  const srcset = (
    imgEl.attr("data-srcset") ||
    imgEl.attr("srcset") ||
    ""
  ).trim();
  if (srcset) {
    const first = srcset.split(",")[0]?.trim()?.split(/\s+/)[0]?.trim();
    if (first && !first.includes("dflazy")) return first;
  }
  const src = (imgEl.attr("src") || "").trim();
  if (src && !src.includes("dflazy")) return src;
  return "";
}

/**
 * Parse Madara WordPress comic cards
 */
export function parseMadaraPosts(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "allporncomic",
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seenLinks = new Set<string>();

  $(".page-item-detail, .c-tabs-item__content, .badge-pos-1").each((_, el) => {
    const $el = $(el);
    const titleLink = $el.find(".post-title a, .item-thumb a").first();
    const href = titleLink.attr("href")?.trim();
    const title =
      titleLink.text().trim() ||
      titleLink.attr("title")?.trim() ||
      $el.find(".item-thumb a").attr("title")?.trim() ||
      $el.find("img").first().attr("alt")?.trim() ||
      "";

    if (!href || !title) return;
    const fullLink = resolveUrl(href, BASE_URL);
    if (!/^https?:\/\//i.test(fullLink) || seenLinks.has(fullLink)) return;
    seenLinks.add(fullLink);

    const imgEl = $el.find(".item-thumb img, img").first();
    const rawImg = extractCover(imgEl);
    const image = rawImg
      ? cleanThumbnailUrl(resolveUrl(rawImg, BASE_URL))
      : "";

    const latestChapter = $el
      .find(".list-chapter .chapter-item a")
      .first()
      .text()
      .trim();
    const rating = $el
      .find(".mdr-cg-rate, .score.total_votes, .score")
      .first()
      .text()
      .trim();
    const ratingNum = rating ? parseFloat(rating) : NaN;
    const chapterCount = extractChapterNumber(latestChapter);

    posts.push({
      title,
      link: fullLink,
      image,
      poster: image,
      cover: image,
      tag: latestChapter || undefined,
      cornerTag:
        Number.isFinite(ratingNum) && ratingNum > 0
          ? `${Math.round(ratingNum * 10) / 10}★`
          : undefined,
      provider: providerValue,
      rating:
        Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum : undefined,
      chapterCount,
    });
  });

  return posts;
}

function listTargetUrl(baseFilter: string, page: number): string {
  if (page <= 1) {
    return resolveUrl(baseFilter, BASE_URL);
  }
  if (baseFilter.includes("/porncomic/")) {
    const queryPart = baseFilter.includes("?")
      ? baseFilter.substring(baseFilter.indexOf("?"))
      : "";
    return `${BASE_URL}/porncomic/page/${page}/${queryPart}`;
  }
  if (baseFilter.includes("?")) {
    return `${BASE_URL}${baseFilter}${baseFilter.endsWith("&") ? "" : "&"}page=${page}`;
  }
  return `${BASE_URL}${baseFilter.replace(/\/$/, "")}/page/${page}/`;
}

export async function getPosts({
  filter,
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
    const baseFilter = filter || "/porncomic/?m_orderby=views";
    const targetUrl = listTargetUrl(
      baseFilter.startsWith("/") ? baseFilter : `/${baseFilter}`,
      safePage,
    );

    const html = await fetchWithWafFallback(
      targetUrl,
      providerContext,
      signal,
      true,
    );
    const posts = parseMadaraPosts(
      html,
      providerContext.cheerio,
      "allporncomic",
    );
    if (posts.length > 0) return posts;

    const taxonomyMatch = baseFilter.match(
      /^\/porncomic-(?:genre|category|tag)\/([^/?]+)\/?$/,
    );
    if (!taxonomyMatch) return posts;

    const slug = taxonomyMatch[1];
    let categoryError: unknown;
    if (!baseFilter.includes("/porncomic-category/")) {
      try {
        const catUrl =
          safePage > 1
            ? `${BASE_URL}/porncomic-category/${slug}/page/${safePage}/`
            : `${BASE_URL}/porncomic-category/${slug}/`;
        // Do not chain a second WebView challenge dialog in one request cycle.
        const catHtml = await fetchWithWafFallback(
          catUrl,
          providerContext,
          signal,
          false,
        );
        const catPosts = parseMadaraPosts(
          catHtml,
          providerContext.cheerio,
          "allporncomic",
        );
        if (catPosts.length > 0) return catPosts;
      } catch (error) {
        if (signal?.aborted || isAbortError(error, signal)) throw error;
        categoryError = error;
      }
    }

    try {
      const searchTerm = slug.replace(/-/g, " ");
      const searchFallbackUrl =
        safePage > 1
          ? `${BASE_URL}/page/${safePage}/?s=${encodeURIComponent(searchTerm)}&post_type=wp-manga`
          : `${BASE_URL}/?s=${encodeURIComponent(searchTerm)}&post_type=wp-manga`;
      const searchHtml = await fetchWithWafFallback(
        searchFallbackUrl,
        providerContext,
        signal,
        false,
      );
      const searchPosts = parseMadaraPosts(
        searchHtml,
        providerContext.cheerio,
        "allporncomic",
      );
      if (searchPosts.length > 0) return searchPosts;
      if (categoryError) throw categoryError;
      return searchPosts;
    } catch (error) {
      if (signal?.aborted || isAbortError(error, signal)) throw error;
      throw categoryError || error;
    }
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("AllPornComic", "getPosts", error);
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
  if (!searchQuery || !searchQuery.trim()) return [];
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
  const targetUrl =
    safePage > 1
      ? `${BASE_URL}/page/${safePage}/?s=${encodeURIComponent(
          searchQuery.trim(),
        )}&post_type=wp-manga`
      : `${BASE_URL}/?s=${encodeURIComponent(
          searchQuery.trim(),
        )}&post_type=wp-manga`;

  try {
    const html = await fetchWithWafFallback(
      targetUrl,
      providerContext,
      signal,
      true,
    );
    return parseMadaraPosts(
      html,
      providerContext.cheerio,
      "allporncomic",
    );
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("AllPornComic", "getSearchPosts", error);
  }
}
