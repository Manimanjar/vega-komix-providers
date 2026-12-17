import { Post, ProviderContext } from "../types";
import { isWebRootUrl, parseJsonResponse, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_API = "https://api.hentaiser.app/v1";
export const APP_URL = "https://app.hentaiser.app";

const COMMON_HEADERS = {
  Accept: "application/json, text/plain, */*",
  Origin: APP_URL,
  Referer: `${APP_URL}/`,
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
};

export function extractGid(link: string): string {
  const raw = (link || "").trim();
  if (!raw) return "";
  const pathMatch = raw.match(/\/(?:books|book|gallery)\/([a-f0-9]{32})(?:[/?#]|$)/i);
  if (pathMatch) return pathMatch[1].toLowerCase();
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i--) {
      if (/^[a-f0-9]{32}$/i.test(segments[i])) return segments[i].toLowerCase();
    }
  } catch {
    const path = raw.split(/[?#]/)[0].replace(/\/+$/, "");
    const segment = path.split("/").filter(Boolean).pop() || "";
    if (/^[a-f0-9]{32}$/i.test(segment)) return segment.toLowerCase();
  }
  return "";
}

function resolveMediaUrl(path: string, host?: string): string {
  const raw = (path || "").trim();
  if (!raw || /^\/+$/.test(raw)) return "";
  const resolved = resolveUrl(raw, host || "https://media.hentaiser.app");
  return isWebRootUrl(resolved) ? "" : resolved;
}

function formatBook(book: any): Post | null {
  const gid = typeof book?.gid === "string" ? book.gid.trim() : "";
  if (!/^[a-f0-9]{32}$/i.test(gid)) return null;
  const title = typeof book?.title === "string" ? book.title.trim() : "";
  if (!title) return null;
  const host = typeof book?.host === "string" ? book.host : undefined;
  const imageUrl = resolveMediaUrl(book?.cover || "", host);
  const rawRating =
    typeof book?.rates === "number" ? book.rates : parseFloat(String(book?.rates ?? ""));
  return {
    title,
    link: `${BASE_API}/books/${gid}`,
    image: imageUrl,
    poster: imageUrl,
    cover: imageUrl,
    rating:
      Number.isFinite(rawRating) && rawRating > 0
        ? Math.round(rawRating * 10) / 10
        : undefined,
    views: typeof book?.views === "number" ? book.views : undefined,
    // Each book is a single gallery = 1 chapter.
    chapterCount: 1,
  };
}

async function fetchBookList(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
): Promise<Post[]> {
  const res = await retryRequest(
    () =>
      providerContext.axios.get(url, {
        headers: {
          ...providerContext.commonHeaders,
          ...COMMON_HEADERS,
        },
        signal,
        timeout: 15000,
      }),
    { signal, retries: 1 },
  );
  const data = parseJsonResponse(res.data, "Hentaiser API");
  if (!data || typeof data !== "object") {
    throw new Error("Hentaiser API returned an invalid response");
  }
  if (!Array.isArray(data.books)) {
    throw new Error("Hentaiser API response is missing the books list");
  }
  const posts: Post[] = [];
  for (const book of data.books) {
    const post = formatBook(book);
    if (post) posts.push(post);
  }
  if (data.books.length > 0 && posts.length === 0) {
    throw new Error(
      "Hentaiser API returned books without any valid gallery IDs",
    );
  }
  return posts;
}

export async function getPosts({
  page = 1,
  filter = "sort=views",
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
    // "multi:tags=mother|tags=sister" fetches several queries and merges them
    // (used for Family: the API's comma syntax is AND, so a single
    // tags=mother,sister,brother,father query returns only ~12 books that carry
    // all four tags; merging the four single-tag lists gives a full row).
    if ((filter || "").startsWith("multi:")) {
      const parts = filter.slice(6).split("|").map((s) => s.trim()).filter(Boolean);
      const seen = new Set<string>();
      const merged: Post[] = [];
      const results = await Promise.allSettled(
        parts.map((part) => fetchBookList(`${BASE_API}/books?${part}&page=${safePage}`, signal, providerContext)),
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
        console.warn(`[Hentaiser] ${failures} multi-tag request(s) failed on page ${safePage}`);
      }
      return merged;
    }
    const queryParam = filter || "sort=views";
    return await fetchBookList(`${BASE_API}/books?${queryParam}&page=${safePage}`, signal, providerContext);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("Hentaiser", "getPosts", error);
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
  if (!searchQuery || searchQuery.trim().length === 0) {
    return [];
  }
  try {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    const cleanQuery = searchQuery.trim();
    const url = `${BASE_API}/books?field=title&query=${encodeURIComponent(cleanQuery)}&page=${safePage}`;
    return await fetchBookList(url, signal, providerContext);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("Hentaiser", "getSearchPosts", error);
  }
}
