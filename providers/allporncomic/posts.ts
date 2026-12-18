import { Post, ProviderContext } from "../types";
import {
  extractChapterNumber,
  isAbortError,
  pickImageSource,
  resolveUrl,
  throwIfAborted,
} from "../http";
import { throwProviderError } from "../providerErrors";
import { cleanHighResImageUrl, cleanThumbnailUrl } from "../cleanImage";
import {
  ACTIVE_DOMAIN_KEY,
  ACTIVE_DOMAIN_PREF_KEY,
  FALLBACK_DOMAIN,
  PREFERRED_DOMAIN_KEY,
  PRIMARY_DOMAIN,
  normalizeDomainBase,
  resolveDomainPlan,
  rewriteAllPornComicUrl,
} from "./settings";

export const BASE_URL = PRIMARY_DOMAIN;
export const FALLBACK_BASE_URL = FALLBACK_DOMAIN;

export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${BASE_URL}/`,
};

export { cleanHighResImageUrl, cleanThumbnailUrl };

/** Rewrite an AllPornComic link to the currently selected/failover domain. */
export function rewriteToBaseUrl(rawUrl: string, baseUrl: string): string {
  return rewriteAllPornComicUrl(rawUrl, baseUrl);
}

function isCfChallengeHtml(html: string): boolean {
  if (!html || !html.trim()) return false;
  return (
    html.includes("cf-browser-verification") ||
    html.includes("challenge-running") ||
    html.includes("Just a moment...") ||
    html.includes("JavaScript and cookies to continue") ||
    html.includes("cf-turnstile") ||
    html.includes("__cf_chl_")
  );
}

function shouldFailoverError(error: any, signal?: AbortSignal): boolean {
  if (signal?.aborted || isAbortError(error, signal)) return false;
  const status = error?.response?.status;
  if (typeof status !== "number") return true;
  return status === 403 || status === 408 || status === 429 || status >= 500;
}

/**
 * Fetch one URL from a specific AllPornComic domain. Challenge handling is
 * bounded by the caller's shared WebView budget so one request cycle can open
 * at most one verification WebView across both domains.
 */
async function fetchOnBase(
  targetUrl: string,
  baseUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
  allowWafDialog: boolean,
  webViewBudget: { used: boolean },
): Promise<string> {
  const fullUrl = rewriteToBaseUrl(targetUrl, baseUrl);
  throwIfAborted(signal);
  const request = async (
    extraHeaders: Record<string, string> = {},
  ): Promise<string> => {
    const res = await providerContext.axios.get(fullUrl, {
      headers: {
        ...BROWSER_HEADERS,
        ...providerContext.commonHeaders,
        Referer: `${baseUrl.replace(/\/+$/, "")}/`,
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
    if (!allowWafDialog || webViewBudget.used) {
      throw new Error(`Cloudflare challenge blocked AllPornComic page ${fullUrl}`);
    }
    webViewBudget.used = true;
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
    if (solvedHtml.trim() && !isCfChallengeHtml(solvedHtml)) {
      return solvedHtml;
    }
    const retryHtml = await request({
      ...(solved?.userAgent ? { "User-Agent": solved.userAgent } : {}),
      ...(solved?.cookies ? { Cookie: solved.cookies } : {}),
    });
    if (isCfChallengeHtml(retryHtml)) {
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
      if (!webViewBudget.used) return solveAndRetry();
    }
    throw error;
  }

  if (isCfChallengeHtml(html)) {
    if (allowWafDialog) {
      if (!webViewBudget.used) return solveAndRetry();
      throw new Error(`Cloudflare challenge blocked AllPornComic page ${fullUrl}`);
    }
    throw new Error(`Cloudflare challenge blocked AllPornComic page ${fullUrl}`);
  }
  return html;
}

async function rememberActiveDomain(
  providerContext: ProviderContext,
  baseUrl: string,
): Promise<void> {
  const kv = providerContext.kvStore;
  if (!kv) return;
  try {
    const current = await kv.get<string>(ACTIVE_DOMAIN_KEY);
    const preferred =
      normalizeDomainBase(await kv.get<string>(PREFERRED_DOMAIN_KEY)) || "";
    const savedPreferred = await kv.get<string>(ACTIVE_DOMAIN_PREF_KEY);
    if (current !== baseUrl) await kv.set(ACTIVE_DOMAIN_KEY, baseUrl);
    if (savedPreferred !== preferred) {
      await kv.set(ACTIVE_DOMAIN_PREF_KEY, preferred);
    }
  } catch {
    // Persisting the last working domain must never break scraping.
  }
}

/**
 * Fetch an AllPornComic URL using the configured manual/automatic domain.
 * In auto mode the request alternates between both domains on network errors,
 * WAF challenges, 403/5xx responses and empty responses, and remembers the
 * working domain via kvStore for future requests.
 */
export async function fetchAllPornComicPage(
  targetUrl: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
  allowWafDialog = false,
): Promise<{ html: string; baseUrl: string }> {
  throwIfAborted(signal);
  const plan = await resolveDomainPlan(providerContext);
  const webViewBudget = { used: false };
  const errors: any[] = [];
  const tried = new Set<string>();

  for (const baseUrl of plan.candidates) {
    if (!baseUrl || tried.has(baseUrl)) continue;
    tried.add(baseUrl);
    throwIfAborted(signal);
    try {
      const html = await fetchOnBase(
        targetUrl,
        baseUrl,
        providerContext,
        signal,
        allowWafDialog,
        webViewBudget,
      );
      if (plan.mode === "auto") {
        await rememberActiveDomain(providerContext, baseUrl);
      }
      return { html, baseUrl };
    } catch (error: any) {
      if (signal?.aborted || isAbortError(error, signal)) throw error;
      errors.push(error);
      if (!shouldFailoverError(error, signal)) throw error;
    }
  }

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    const messages = errors
      .map((error) => (error?.message ? String(error.message) : String(error)))
      .filter(Boolean);
    throw new Error(
      messages.join(" | ") || `AllPornComic request failed for ${targetUrl}`,
    );
  }
  throw new Error(`AllPornComic request failed for ${targetUrl}`);
}

/**
 * Backwards-compatible helper returning HTML only. When baseUrl is provided,
 * only that domain is used; otherwise the configured failover logic runs.
 */
export async function fetchWithWafFallback(
  targetUrl: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
  allowWafDialog = false,
  baseUrl?: string,
): Promise<string> {
  if (baseUrl) {
    return fetchOnBase(
      targetUrl,
      baseUrl,
      providerContext,
      signal,
      allowWafDialog,
      { used: false },
    );
  }
  const fetched = await fetchAllPornComicPage(
    targetUrl,
    providerContext,
    signal,
    allowWafDialog,
  );
  return fetched.html;
}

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

function cleanText(value: string): string {
  return (value || "").replace(/\s+/g, " ").trim();
}

function isBadgeLink(href: string): boolean {
  return /\/comic-(?:tag|genre|category|author|artist|release)\//i.test(href);
}

function pickCardLink($el: any): { linkEl: any; href: string; title: string } {
  const anchors = $el.find(".post-title a, .item-thumb a, .tab-thumb a");
  let fallback: any = null;

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors.eq(i);
    const href = (a.attr("href") || "").trim();
    if (!href || isBadgeLink(href)) continue;
    const text = cleanText(a.text());
    // Prefer an anchor with meaningful text: some cards put flag/badge
    // anchors before the real title link inside .post-title.
    if (text && !/^[\p{Emoji}\u200d\ufe0f\s]+$/u.test(text)) {
      return { linkEl: a, href, title: text };
    }
    if (!fallback) fallback = a;
  }

  if (!fallback) return { linkEl: null, href: "", title: "" };
  const href = (fallback.attr("href") || "").trim();
  const title =
    cleanText(fallback.attr("title") || "") ||
    cleanText(fallback.find("img").first().attr("alt") || "") ||
    cleanText($el.find("img").first().attr("alt") || "") ||
    cleanText(fallback.text());
  return { linkEl: fallback, href, title };
}

/**
 * Parse Madara WordPress comic cards.
 */
export function parseMadaraPosts(
  html: string,
  cheerio: ProviderContext["cheerio"],
  providerValue = "allporncomic",
  baseUrl = BASE_URL,
): Post[] {
  const $ = cheerio.load(html || "");
  const posts: Post[] = [];
  const seenLinks = new Set<string>();

  $(".page-item-detail, .c-tabs-item__content, .badge-pos-1").each((_, el) => {
    const $el = $(el);
    const picked = pickCardLink($el);
    const { href, title } = picked;
    if (!href || !title) return;

    const fullLink = rewriteToBaseUrl(href, baseUrl);
    if (!/^https?:\/\//i.test(fullLink) || seenLinks.has(fullLink)) return;
    seenLinks.add(fullLink);

    const imgEl = $el.find(".item-thumb img, .tab-thumb img, img").first();
    const rawImg = extractCover(imgEl);
    const image = rawImg
      ? cleanThumbnailUrl(rewriteToBaseUrl(rawImg, baseUrl))
      : "";

    const latestChapter = $el
      .find(".list-chapter .chapter-item a, .chapter-item a")
      .first()
      .text()
      .trim();
    const rating = $el
      .find(".mdr-cg-rate, .score.total_votes, .post-total-rating .score, .score")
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

    const fetched = await fetchAllPornComicPage(
      targetUrl,
      providerContext,
      signal,
      true,
    );
    const posts = parseMadaraPosts(
      fetched.html,
      providerContext.cheerio,
      "allporncomic",
      fetched.baseUrl,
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
        const catFetched = await fetchAllPornComicPage(
          catUrl,
          providerContext,
          signal,
          false,
        );
        const catPosts = parseMadaraPosts(
          catFetched.html,
          providerContext.cheerio,
          "allporncomic",
          catFetched.baseUrl,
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
      const searchFetched = await fetchAllPornComicPage(
        searchFallbackUrl,
        providerContext,
        signal,
        false,
      );
      const searchPosts = parseMadaraPosts(
        searchFetched.html,
        providerContext.cheerio,
        "allporncomic",
        searchFetched.baseUrl,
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
    const fetched = await fetchAllPornComicPage(
      targetUrl,
      providerContext,
      signal,
      true,
    );
    return parseMadaraPosts(
      fetched.html,
      providerContext.cheerio,
      "allporncomic",
      fetched.baseUrl,
    );
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("AllPornComic", "getSearchPosts", error);
  }
}
