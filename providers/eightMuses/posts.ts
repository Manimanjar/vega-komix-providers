import { Post, ProviderContext } from "../types";
import { pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export const BASE_URL = "https://8muses.io";

export const COMMON_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${BASE_URL}/`,
};

function looksLikeGallery(item: any): boolean {
  if (!item || typeof item !== "object") return false;
  const id = item.id;
  if (id == null || !/^\d+$/.test(String(id))) return false;
  if (typeof item.title !== "string" || !item.title.trim()) return false;
  return (
    typeof item.slug === "string" ||
    typeof item.coverUrl === "string" ||
    typeof item.cover === "string" ||
    typeof item.pages === "number" ||
    typeof item.chapters === "number"
  );
}

function collectGalleryRecords(node: any, records: any[], maxDepth = 12): void {
  if (maxDepth < 0 || node == null) return;
  if (Array.isArray(node)) {
    for (const item of node) collectGalleryRecords(item, records, maxDepth - 1);
    return;
  }
  if (typeof node !== "object") return;
  if (looksLikeGallery(node)) records.push(node);
  for (const value of Object.values(node)) {
    if (value && typeof value === "object") {
      collectGalleryRecords(value, records, maxDepth - 1);
    }
  }
}

/**
 * Extract balanced JSON objects from a text/script payload. Unlike a global
 * quote unescape this leaves escaped strings intact until JSON.parse validates
 * each individual candidate object.
 */
function collectJsonObjectsFromText(text: string, records: any[]): void {
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("{", i);
    if (start < 0) return;
    let depth = 0;
    let inString = false;
    let quote = "";
    let escaped = false;
    let end = -1;
    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === quote) inString = false;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inString = true;
        quote = ch;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) return;
    const candidate = text.slice(start, end + 1);
    if (candidate.includes('"id"') && candidate.includes('"title"')) {
      try {
        collectGalleryRecords(JSON.parse(candidate), records);
      } catch {
        // Not valid JSON (e.g. CSS/JS object); continue scanning.
      }
    }
    i = end + 1;
  }
}

function extractEmbeddedRecords(html: string): any[] {
  const records: any[] = [];

  const nextDataMatch = html.match(
    /<script[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (nextDataMatch) {
    try {
      collectGalleryRecords(JSON.parse(nextDataMatch[1]), records);
    } catch {}
  }

  const pushRegex = /self\.__next_f\.push\(\[\s*1\s*,\s*"((?:\\.|[^"\\])*)"\s*\]\)/g;
  let pushMatch: RegExpExecArray | null;
  while ((pushMatch = pushRegex.exec(html)) !== null) {
    try {
      const payload = JSON.parse(`"${pushMatch[1]}"`);
      try {
        collectGalleryRecords(JSON.parse(payload), records);
      } catch {
        collectJsonObjectsFromText(payload, records);
      }
    } catch {
      // Ignore malformed RSC chunk and let the remaining chunks / DOM fallback
      // recover the cards.
    }
  }

  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = scriptRegex.exec(html)) !== null) {
    const script = scriptMatch[1];
    if (!script.includes('"id"') || !script.includes('"title"')) continue;
    try {
      collectGalleryRecords(JSON.parse(script), records);
    } catch {
      collectJsonObjectsFromText(script, records);
    }
  }

  return records;
}

/**
 * Extract items from 8muses HTML using embedded Next.js state and DOM cards.
 */
export function parse8MusesHtml(
  html: string,
  cheerio: ProviderContext["cheerio"],
): Post[] {
  const posts: Post[] = [];
  const seenIds = new Set<string>();

  const pushRecord = (item: any) => {
    const id = String(item.id).trim();
    if (!/^\d+$/.test(id) || seenIds.has(id)) return;
    seenIds.add(id);

    const rawCover =
      (typeof item.coverUrl === "string" && item.coverUrl) ||
      (typeof item.cover === "string" && item.cover) ||
      "";
    const cover = rawCover
      ? resolveUrl(rawCover, BASE_URL)
      : `${BASE_URL}/api/legacy-media/${id}/cover`;
    const postImg = cover || `${BASE_URL}/api/legacy-media/${id}/cover`;
    const itemRating =
      typeof item.rating === "number" && item.rating > 0
        ? Math.round(item.rating * 10) / 10
        : undefined;
    const itemChapters =
      typeof item.chapters === "number" && item.chapters > 0 ? item.chapters : 1;
    posts.push({
      title: item.title,
      link: `${BASE_URL}/g/${id}`,
      image: postImg,
      poster: postImg,
      cover: postImg,
      tag: typeof item.pages === "number" && item.pages > 0 ? `${item.pages}P` : undefined,
      cornerTag: itemRating ? `${itemRating}★` : item.author || "8Muses",
      rating: itemRating,
      views: typeof item.views === "number" ? item.views : undefined,
      provider: "eightMuses",
      chapterCount: itemChapters,
    });
  };

  for (const record of extractEmbeddedRecords(html || "")) {
    pushRecord(record);
  }

  // Always run the DOM pass too: if the embedded state only yielded some
  // records, cards missed by JSON parsing are still recovered.
  const $ = cheerio.load(html || "");
  $('a[href*="/g/"]').each((_, el) => {
    const href = $(el).attr("href")?.trim();
    if (!href) return;
    const idMatch = href.match(/\/g\/(\d+)/);
    const id = idMatch ? idMatch[1] : "";
    if (!id || seenIds.has(id)) return;
    seenIds.add(id);

    const img = $(el).find("img").first();
    const title =
      $(el).find("strong").first().text().trim() ||
      ($(el).find(".cover").attr("aria-label") || "").replace(/\s+cover\s*$/i, "").trim() ||
      img.attr("alt")?.trim() ||
      $(el).attr("title")?.trim() ||
      `Comic #${id}`;

    const rawImg = pickImageSource(img);
    const cover = rawImg
      ? resolveUrl(rawImg, BASE_URL)
      : `${BASE_URL}/api/legacy-media/${id}/cover`;

    posts.push({
      title,
      link: `${BASE_URL}/g/${id}`,
      image: cover,
      poster: cover,
      cover,
      provider: "eightMuses",
      cornerTag: "8Muses",
      chapterCount: 1,
    });
  });

  return posts;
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
    const path = filter || "/popular";
    const base = `${BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
    const separator = base.includes("?") ? "&" : "?";
    const targetUrl = `${base}${separator}page=${safePage}`;

    const res = await retryRequest(
      () =>
        providerContext.axios.get(targetUrl, {
          headers: {
            ...COMMON_HEADERS,
            ...providerContext.commonHeaders,
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );
    const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
    if (!html.trim()) throw new Error(`8Muses returned an empty page for ${targetUrl}`);
    return parse8MusesHtml(html, providerContext.cheerio);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("8Muses", "getPosts", error);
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
  try {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    const targetUrl = `${BASE_URL}/search?q=${encodeURIComponent(
      searchQuery.trim(),
    )}&page=${safePage}`;

    const res = await retryRequest(
      () =>
        providerContext.axios.get(targetUrl, {
          headers: {
            ...COMMON_HEADERS,
            ...providerContext.commonHeaders,
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );
    const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
    if (!html.trim()) throw new Error(`8Muses returned an empty search page for ${targetUrl}`);
    return parse8MusesHtml(html, providerContext.cheerio);
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("8Muses", "getSearchPosts", error);
  }
}
