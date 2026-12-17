import { Post, ProviderContext } from "../types";
import { pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://kingcomix.com";
const COMMON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://kingcomix.com/",
};

// The site has no <article>/<post> cards on browse pages: posts are
// <div class="entry"> blocks with a cover <img> and an <h2 class="information">
// title link. Search results are <article class="thumb-block"> cards whose
// title lives in the anchor's title attribute (no h2 at all). Both are parsed
// here, with titles never left as "Untitled".
function parseCards($: any): Post[] {
  const posts: Post[] = [];
  const seen = new Set<string>();
  const push = (title: string, href: string, cover: string) => {
    if (!title || !href) return;
    const fullLink = resolveUrl(href, BASE_URL);
    if (seen.has(fullLink)) return;
    if (fullLink.includes("/category/") || fullLink.includes("/tag/")) return;
    seen.add(fullLink);
    const img = cover ? resolveUrl(cover, BASE_URL) : "";
    posts.push({
      title,
      link: fullLink,
      image: img,
      poster: img,
      cover: img,
      provider: "kingcomix",
      // Each comic is a single comic = 1 chapter. KingComix shows no
      // star rating or view count on list cards, so those stay unset
      // (2026-11-18).
      chapterCount: 1,
    });
  };

  $(".entry").each((_: number, el: any) => {
    const $el = $(el);
    const a = $el.find("h2.information a").first();
    const href = a.attr("href") || $el.find("a").first().attr("href") || "";
    const img = $el.find("img").first();
    const title =
      a.text().trim() ||
      $el.find("a").first().attr("title")?.trim() ||
      img.attr("alt")?.trim() ||
      "";
    push(title, href, pickImageSource(img));
  });

  $("article.thumb-block").each((_: number, el: any) => {
    const $el = $(el);
    const a = $el.find("a").first();
    const img = $el.find("img").first();
    const href = a.attr("href") || "";
    const title =
      a.attr("title")?.trim() ||
      img.attr("alt")?.trim() ||
      a.text().trim() ||
      "";
    push(title, href, pickImageSource(img));
  });

  return posts;
}

async function fetchList(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
): Promise<Post[]> {
  const res = await retryRequest(
    () =>
      providerContext.axios.get(url, {
        headers: { ...providerContext.commonHeaders, ...COMMON_HEADERS },
        signal,
        timeout: 15000,
      }),
    { signal, retries: 1 },
  );
  const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
  if (!html.trim()) throw new Error(`KingComix returned an empty page for ${url}`);
  const $ = providerContext.cheerio.load(html);
  return parseCards($);
}

function searchUrl(q: string, page: number): string {
  // WordPress pagination is `paged=`, NOT `page=` — `page=` is ignored
  // and the site returns page 1 every time (proved live 2026-11-18:
  // &page=2 returned the same first comic as page 1, &paged=2 a new one).
  return page > 1
    ? `${BASE_URL}/?s=${encodeURIComponent(q)}&paged=${page}`
    : `${BASE_URL}/?s=${encodeURIComponent(q)}`;
}

export async function getPosts({
  page = 1,
  filter = "/",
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
    // "search:mother|sister" merges several site searches (used for Incest:
    // the site has no incest tag and /?s=incest returns nothing, while mother
    // and sister searches return real family-themed comics).
    if (filter.startsWith("search:")) {
      const terms = filter.slice(7).split("|").map((s) => s.trim()).filter(Boolean);
      const seen = new Set<string>();
      const merged: Post[] = [];
      const results = await Promise.allSettled(
        terms.map((term) => fetchList(searchUrl(term, safePage), signal, providerContext)),
      );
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
        console.warn(`[KingComix] ${failures} search request(s) failed on page ${safePage}`);
      }
      return merged;
    }
    const url = safePage > 1
      ? (filter.includes("?") ? `${BASE_URL}${filter}&paged=${safePage}` : `${BASE_URL}${filter}page/${safePage}/`)
      : `${BASE_URL}${filter}`;
    return await fetchList(url, signal, providerContext);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("KingComix", "getPosts", error);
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
    return await fetchList(searchUrl(searchQuery.trim(), safePage), signal, providerContext);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("KingComix", "getSearchPosts", error);
  }
}
