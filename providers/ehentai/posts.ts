import { Post, ProviderContext } from "../types";
import {
  isAbortError,
  pickImageSource,
  resolveUrl,
  retryRequest,
} from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://e-hentai.org";
export const API_URL = "https://api.e-hentai.org/api.php";

// E-Hentai double-encodes some titles: both the list pages and the official
// gdata API return the literal string &#039; in titles. Decode a second time.
export function decodeEntities(s: string): string {
  return s
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#0?34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => {
      try {
        return String.fromCharCode(parseInt(n, 10));
      } catch {
        return "";
      }
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => {
      try {
        return String.fromCharCode(parseInt(n, 16));
      } catch {
        return "";
      }
    });
}

const COMMON_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "https://e-hentai.org/",
};

// Each gallery is one <tr> in table.itg. The old selector listed ".itg tr,
// .gl1t, .gl2t, .itg .gl1c" — the same gallery matched as a row AND as its
// cells, so Popular returned 74 rows for 25 galleries. Iterate only rows
// that contain a .glink title div. The title must come from .glink itself:
// the row's first <a> is the thumbnail anchor (empty text), which is why
// titles used to come out as "Gallery".
export function parseRows($: any): Post[] {
  const posts: Post[] = [];
  const seen = new Set<string>();
  $(".itg tr").each((_: number, el: any) => {
    const $row = $(el);
    const glink = $row.find(".glink").first();
    if (glink.length === 0) return; // header/footer rows
    const title = decodeEntities(glink.text().trim());
    if (!title) return;
    const rawHref = $row.find("a[href*='/g/']").first().attr("href");
    if (!rawHref) return;
    const href = resolveUrl(rawHref, BASE_URL);
    if (!/\/g\/\d+\/[a-f0-9]+/i.test(href) || seen.has(href)) return;
    seen.add(href);
    const img = $row.find("img").first();
    // Thumbnails are lazy-loaded: src is a 1px transparent placeholder gif and
    // the real address is in data-src. Prefer data-src and drop data: URIs.
    const rawCover = pickImageSource(img);
    const cover = rawCover ? resolveUrl(rawCover, BASE_URL) : "";
    posts.push({
      title,
      link: href,
      image: cover,
      poster: cover,
      cover,
      provider: "ehentai",
    });
  });
  return posts;
}

// Rating & chapter count (user, 2026-11-18): the list's star sprite
// (.ir background-position) is not a reliable rating decoder, so the
// exact rating comes from the official gdata API, which takes up to 25
// galleries in ONE batch call. Best-effort: a failed call leaves posts
// without a rating instead of breaking the list. Every E-Hentai gallery
// is a single gallery = 1 chapter.
async function attachRatings(
  posts: Post[],
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
): Promise<void> {
  if (posts.length === 0) return;
  const gidlist: [number, string][] = [];
  const byGid = new Map<number, Post>();
  for (const post of posts) {
    const m = post.link.match(/\/g\/(\d+)\/([a-f0-9]+)/i);
    if (!m) continue;
    const gid = parseInt(m[1], 10);
    if (byGid.has(gid)) continue;
    gidlist.push([gid, m[2]]);
    byGid.set(gid, post);
    post.chapterCount = 1;
  }
  for (const post of posts) {
    if (post.chapterCount == null) post.chapterCount = 1;
  }
  if (gidlist.length === 0) return;

  // The gdata API accepts at most 25 gids per request.
  for (let i = 0; i < gidlist.length; i += 25) {
    const chunk = gidlist.slice(i, i + 25);
    try {
      const apiRes = await retryRequest(
        () =>
          providerContext.axios.post(
            API_URL,
            { method: "gdata", gidlist: chunk, namespace: 1 },
            {
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
                Accept: "application/json, */*",
              },
              signal,
              timeout: 15000,
            },
          ),
        { signal, retries: 1, delayMs: 250 },
      );
      const gmetadata = apiRes.data?.gmetadata;
      if (!Array.isArray(gmetadata)) {
        console.warn("[E-Hentai] gdata response did not include gmetadata");
        continue;
      }
      for (const g of gmetadata) {
        const post = byGid.get(Number(g?.gid));
        if (!post) continue;
        const rating =
          typeof g.rating === "number" ? g.rating : parseFloat(g.rating);
        if (Number.isFinite(rating) && rating > 0) {
          post.rating = Math.round(rating * 10) / 10;
        }
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error, signal)) throw error;
      // Rating is enrichment only; a failed gdata call must not break the list.
      console.warn(
        "[E-Hentai] Failed to load ratings for gallery batch:",
        (error as any)?.message || error,
      );
    }
  }
}

// --- Cursor pagination -----------------------------------------------------
// E-Hentai IGNORES ?page=N entirely (proved live 2026-11-18: /popular?page=0,
// ?page=1 and ?page=2 all returned the same first gallery). The site
// paginates with a `next=<gid>` cursor taken from the page's "Next >" link;
// a page with no "Next" link is the last page (e.g. /popular is a single
// page of ~73 galleries). Cursors are cached in kvStore — the sandbox
// re-evaluates modules, so module-level state does not survive — keyed by
// list + page number, so scrolling to page N fetches exactly that page.

function withCursor(baseUrl: string, cursor: string): string {
  return `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}next=${cursor}`;
}

function extractNextCursor($: any): string | null {
  let next: string | null = null;
  $("a").each((_: number, el: any) => {
    if (next) return;
    const href = ($(el).attr("href") || "").replace(/&amp;/g, "&");
    const m = href.match(/[?&]next=(\d+)/);
    if (m) next = m[1];
  });
  return next;
}

function cursorKey(listKey: string, page: number): string {
  return `ehCursor:${listKey}:${page}`;
}

async function getCursor(
  kvStore: any,
  listKey: string,
  page: number,
): Promise<string | null> {
  try {
    const v = await kvStore.get(cursorKey(listKey, page));
    return typeof v === "string" && /^\d+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

async function setCursor(
  kvStore: any,
  listKey: string,
  page: number,
  cursor: string,
): Promise<void> {
  try {
    await kvStore.set(cursorKey(listKey, page), cursor);
  } catch {
    // Cache is best-effort; a failed write just means the next scroll
    // walks forward again.
  }
}

async function fetchListPage(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
  includeRatings = true,
): Promise<{ posts: Post[]; nextCursor: string | null }> {
  const res = await retryRequest(
    () =>
      providerContext.axios.get(url, {
        headers: { ...providerContext.commonHeaders, ...COMMON_HEADERS },
        signal,
        timeout: 15000,
      }),
    { signal, retries: 1, delayMs: 300 },
  );
  const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
  if (!html.trim()) {
    throw new Error(`E-Hentai returned an empty page for ${url}`);
  }
  const $ = providerContext.cheerio.load(html);
  const posts = parseRows($);
  if (includeRatings) {
    await attachRatings(posts, signal, providerContext);
  }
  return { posts, nextCursor: extractNextCursor($) };
}

// Fetch exactly app-page `page` of one list (identified by `listKey`, fetched
// from `baseUrl`). Page 1 needs no cursor; later pages use the cached cursor
// for that page. On a cache miss (fresh install, cleared storage, or a jump
// to a page never visited) walk forward from page 1 following "Next" links
// and caching each cursor, skipping pages whose next cursor is already cached,
// until the requested page — or return [] if the list genuinely runs out
// first, so the app stops scrolling instead of repeating page 1 forever.
async function fetchCursorPage(
  listKey: string,
  baseUrl: string,
  page: number,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
): Promise<Post[]> {
  const kvStore = providerContext.kvStore;
  if (page <= 1) {
    const { posts, nextCursor } = await fetchListPage(
      baseUrl,
      signal,
      providerContext,
    );
    if (nextCursor) await setCursor(kvStore, listKey, 2, nextCursor);
    return posts;
  }

  const cached = await getCursor(kvStore, listKey, page);
  if (cached) {
    const { posts, nextCursor } = await fetchListPage(
      withCursor(baseUrl, cached),
      signal,
      providerContext,
    );
    if (nextCursor) await setCursor(kvStore, listKey, page + 1, nextCursor);
    return posts;
  }

  let currentPage = 1;
  let currentCursor: string | null = null;
  const seenCursors = new Set<string>();

  while (true) {
    if (currentPage === page && currentCursor) {
      const { posts, nextCursor } = await fetchListPage(
        withCursor(baseUrl, currentCursor),
        signal,
        providerContext,
      );
      if (nextCursor) {
        await setCursor(kvStore, listKey, page + 1, nextCursor);
      }
      return posts;
    }

    // If we already cached the cursor for the next page, skip fetching the
    // current page: its only purpose would be discovering that cursor.
    const nextCached = await getCursor(kvStore, listKey, currentPage + 1);
    if (nextCached && currentPage < page) {
      currentPage++;
      currentCursor = nextCached;
      continue;
    }

    if (currentCursor) {
      if (seenCursors.has(currentCursor)) {
        throw new Error("E-Hentai pagination cursor loop detected");
      }
      seenCursors.add(currentCursor);
    }

    const url = currentCursor ? withCursor(baseUrl, currentCursor) : baseUrl;
    const isRequestedPage = currentPage === page;
    const { posts, nextCursor } = await fetchListPage(
      url,
      signal,
      providerContext,
      isRequestedPage,
    );
    if (isRequestedPage) {
      if (nextCursor) await setCursor(kvStore, listKey, page + 1, nextCursor);
      return posts;
    }
    if (!nextCursor) {
      // Genuine end of the list before the requested page.
      return [];
    }
    await setCursor(kvStore, listKey, currentPage + 1, nextCursor);
    if (nextCursor === currentCursor || seenCursors.has(nextCursor)) {
      throw new Error("E-Hentai pagination cursor loop detected");
    }
    currentCursor = nextCursor;
    currentPage++;
  }
}

function listBaseUrl(filter: string): string {
  return filter.startsWith("/")
    ? `${BASE_URL}${filter}`
    : `${BASE_URL}/${filter}`;
}

export async function getPosts({
  page = 1,
  filter = "?f_cats=511",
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
    // "fsearch:mother|sister|brother" merges several f_search queries (used
    // for Incest: the site's search returns "No hits" for the word incest
    // itself, while mother/sister/brother searches return real results).
    if (filter.startsWith("fsearch:")) {
      const terms = filter
        .slice(8)
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      if (terms.length === 0) return [];
      const results = await Promise.allSettled(
        terms.map((term) =>
          fetchCursorPage(
            `s:${encodeURIComponent(term)}`,
            `${BASE_URL}/?f_search=${encodeURIComponent(term)}`,
            safePage,
            signal,
            providerContext,
          ),
        ),
      );
      const seen = new Set<string>();
      const merged: Post[] = [];
      let failures = 0;
      let firstError: unknown;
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
          `[E-Hentai] ${failures} fsearch term request(s) failed on page ${safePage}`,
        );
      }
      return merged;
    }
    return await fetchCursorPage(
      `f:${encodeURIComponent(filter)}`,
      listBaseUrl(filter),
      safePage,
      signal,
      providerContext,
    );
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("E-Hentai", "getPosts", error);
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
    return await fetchCursorPage(
      `s:${encodeURIComponent(searchQuery.trim())}`,
      `${BASE_URL}/?f_search=${encodeURIComponent(searchQuery.trim())}`,
      safePage,
      signal,
      providerContext,
    );
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("E-Hentai", "getSearchPosts", error);
  }
}
