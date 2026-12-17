import { Post, ProviderContext } from "../types";
import { parseJsonResponse, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://nhentai.net";
export const API_V2 = "https://nhentai.net/api/v2";
// Tag ids resolved from the v2 API (GET /api/v2/galleries/{id} -> tags[]).
export const TAG_INCEST = 22942;

const COMMON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "application/json, text/html, */*",
  Referer: "https://nhentai.net/",
};

export const THUMB_HOST = "https://t3.nhentai.net";

function formatGallery(g: any): Post | null {
  const rawId = g?.id;
  if (rawId == null || !/^\d+$/.test(String(rawId))) return null;
  const id = String(rawId);
  const thumbPath =
    typeof g.thumbnail === "string" ? g.thumbnail : g.thumbnail?.path || "";
  const cover = thumbPath
    ? `${THUMB_HOST}/${thumbPath.replace(/^\/+/, "")}`
    : "";
  const title = String(
    g.title?.english || g.english_title || g.title?.pretty || g.title?.japanese || "",
  ).trim();
  if (!title) return null;
  return {
    title,
    link: `${BASE_URL}/g/${id}/`,
    image: cover,
    poster: cover,
    cover,
    tag: g.num_pages ? `${g.num_pages}P` : undefined,
    provider: "nhentai",
    // Each gallery is a single gallery = 1 chapter. nHentai shows no
    // star rating or view count, so those stay unset (user, 2026-11-18).
    chapterCount: 1,
  };
}

function formatGalleries(data: any): Post[] {
  const list = resultList(data);
  if (list === null) {
    throw new Error("nHentai API response is missing a gallery list");
  }
  const posts: Post[] = [];
  for (const gallery of list) {
    const post = formatGallery(gallery);
    if (post) posts.push(post);
  }
  return posts;
}

async function fetchV2(
  path: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<any> {
  const res = await retryRequest(
    () =>
      providerContext.axios.get(`${API_V2}${path}`, {
        headers: { ...providerContext.commonHeaders, ...COMMON_HEADERS },
        signal,
        timeout: 15000,
      }),
    { signal, retries: 1 },
  );
  const data = parseJsonResponse(res.data, "nHentai API");
  if (data?.error) throw new Error(`nhentai v2: ${data.error}`);
  return data;
}

function resultList(data: any): any[] | null {
  if (Array.isArray(data?.result)) return data.result;
  if (Array.isArray(data?.galleries)) return data.galleries;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data)) return data;
  return null;
}

function buildListPath(filter: string, page: number): string {
  const f = (filter || "recent").trim();
  if (f === "popular" || f === "sort=popular") {
    // /galleries/popular returns only the top 5; the search endpoint with
    // sort=popular returns a full 25-row page of the most-favorited galleries.
    return `/search?query=${encodeURIComponent("*")}&sort=popular&page=${page}`;
  }
  if (f.startsWith("tag:")) {
    const tagId = f.slice(4).trim();
    return `/galleries/tagged?tag_id=${encodeURIComponent(tagId)}&page=${page}&per_page=25`;
  }
  if (f.startsWith("search:")) {
    const q = f.slice(7).trim();
    return `/search?query=${encodeURIComponent(q)}&page=${page}`;
  }
  if (f === "recent" || f === "sort=recent" || f === "") {
    return `/galleries?page=${page}&per_page=25`;
  }
  // Legacy filters such as "language:english" / "tag:doujinshi" become v2 searches.
  return `/search?query=${encodeURIComponent(f)}&page=${page}`;
}

export async function getPosts({
  page = 1,
  filter = "recent",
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
    const data = await fetchV2(buildListPath(filter, safePage), providerContext, signal);
    return formatGalleries(data);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("nHentai", "getPosts", error);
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
    const data = await fetchV2(
      `/search?query=${encodeURIComponent(searchQuery.trim())}&page=${safePage}`,
      providerContext,
      signal,
    );
    return formatGalleries(data);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("nHentai", "getSearchPosts", error);
  }
}
