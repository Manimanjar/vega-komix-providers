import { Post, ProviderContext } from "../types";
import { pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://hentaifox.com";
const COMMON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://hentaifox.com/",
};

// The site added a category badge link (<a class="t_cat" href="/category/...">)
// as the FIRST anchor inside every .thumb, so taking the first <a> returns a
// category page instead of the gallery. The gallery link is always the anchor
// whose href starts with /gallery/.
function parseThumbs($: any): Post[] {
  const posts: Post[] = [];
  const seen = new Set<string>();
  $(".lc_galleries .thumb, .overview .thumb").each((_: number, el: any) => {
    const $el = $(el);
    const a =
      $el.find('a[href*="/gallery/"]').first().length > 0
        ? $el.find('a[href*="/gallery/"]').first()
        : $el.find(".inner_thumb a").first();
    const href = a.attr("href")?.trim();
    if (!href) return;
    const fullLink = resolveUrl(href, BASE_URL);
    if (!/\/gallery\/\d+/i.test(fullLink) || seen.has(fullLink)) return;
    seen.add(fullLink);
    const title =
      $el.find(".caption .g_title a").first().text().trim() ||
      $el.find("h2 a").first().text().trim() ||
      a.attr("title")?.trim() ||
      $el.find("img").first().attr("alt")?.trim() ||
      "";
    if (!title) return;
    const img = $el.find("img").first();
    const cover = pickImageSource(img) ? resolveUrl(pickImageSource(img), BASE_URL) : "";

    posts.push({
      title,
      link: fullLink,
      image: cover,
      poster: cover,
      cover,
      provider: "hentaifox",
      // Each gallery is a single gallery = 1 chapter. HentaiFox shows
      // no star rating or view count, so those stay unset (2026-11-18).
      chapterCount: 1,
    });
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
  if (!html.trim()) throw new Error(`HentaiFox returned an empty page for ${url}`);
  const $ = providerContext.cheerio.load(html);
  return parseThumbs($);
}

function listUrl(pathPart: string, page: number): string {
  const p = pathPart.endsWith("/") ? pathPart : `${pathPart}/`;
  // The site's /pag/N/ is OFF BY ONE: /pag/2/ returns page 1's content
  // and /pag/3/ returns page 2's (proved live 2026-11-18: / and /pag/2/
  // share the same first gallery, /pag/3/ a new one). So page N lives at
  // /pag/(N+1)/.
  return page > 1 ? `${BASE_URL}${p}pag/${page + 1}/` : `${BASE_URL}${p}`;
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
    // "multi:/tag/mother/|/tag/sister/" merges several tag pages (used for
    // Family: the site has no single "family" tag, only mother/sister/brother/father).
    if (filter.startsWith("multi:")) {
      const parts = filter.slice(6).split("|").map((s) => s.trim()).filter(Boolean);
      const seen = new Set<string>();
      const merged: Post[] = [];
      const results = await Promise.allSettled(
        parts.map((part) => fetchList(listUrl(part, safePage), signal, providerContext)),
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
        console.warn(`[HentaiFox] ${failures} multi-tag request(s) failed on page ${safePage}`);
      }
      return merged;
    }
    return await fetchList(listUrl(filter, safePage), signal, providerContext);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("HentaiFox", "getPosts", error);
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
    // Search pagination is `?page=N` on the search URL — the old
    // /search/pag/N/?q=... format 404s on page 2+ (proved live 2026-11-18),
    // which is why search only ever returned page 1.
    const url = safePage > 1
      ? `${BASE_URL}/search/?q=${encodeURIComponent(searchQuery.trim())}&page=${safePage}`
      : `${BASE_URL}/search/?q=${encodeURIComponent(searchQuery.trim())}`;
    return await fetchList(url, signal, providerContext);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("HentaiFox", "getSearchPosts", error);
  }
}
