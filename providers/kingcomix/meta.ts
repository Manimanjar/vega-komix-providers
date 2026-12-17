import { Info, ProviderContext } from "../types";
import { BASE_URL } from "./posts";
import { isWebRootUrl, pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

export async function getMeta({
  link,
  signal,
  providerContext,
}: {
  link: string;
  provider?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Info> {
  try {
    const fullUrl = resolveUrl(link, BASE_URL);
    const res = await retryRequest(
      () =>
        providerContext.axios.get(fullUrl, {
          headers: {
            ...providerContext.commonHeaders,
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            Referer: `${BASE_URL}/`,
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );

    const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
    if (!html.trim()) throw new Error(`KingComix returned an empty comic page for ${fullUrl}`);
    const $ = providerContext.cheerio.load(html);
    const title =
      $("h1.entry-title, h1").first().text().trim() ||
      $('meta[property="og:title"]').attr("content")?.trim() ||
      "";
    if (!title) {
      throw new Error(`KingComix comic page ${fullUrl} did not contain a title`);
    }
    let image = "";
    const rejectCover = (raw: string) =>
      !raw ||
      /(?:logo|avatar|favicon|sprite|banner|advert|spinner|placeholder|dflazy)/i.test(raw) ||
      /\.svg(?:[?#]|$)/i.test(raw);
    for (const el of $(".post-thumbnail img, article img, .entry-content img").toArray()) {
      const raw = pickImageSource($(el));
      if (rejectCover(raw)) continue;
      const resolved = resolveUrl(raw, BASE_URL);
      if (/^https?:\/\//i.test(resolved) && !isWebRootUrl(resolved)) {
        image = resolved;
        break;
      }
    }
    if (!image) {
      const ogImage =
        $('meta[property="og:image"]').attr("content")?.trim() ||
        $('meta[name="twitter:image"]').attr("content")?.trim() ||
        "";
      if (!rejectCover(ogImage)) {
        const resolved = resolveUrl(ogImage, BASE_URL);
        if (/^https?:\/\//i.test(resolved) && !isWebRootUrl(resolved)) {
          image = resolved;
        }
      }
    }

    const tagSet = new Set<string>();
    $(
      'a[rel="category tag"], a[rel="tag"], .entry-categories a, .entry-tags a, .post-tags a, .cat-links a, .tags-links a, article a[href*="/category/"], article a[href*="/tag/"]',
    ).each((_, el) => {
      const t = $(el).text().trim();
      if (t) tagSet.add(t);
    });
    const tags = Array.from(tagSet);

    const synopsis =
      $(".entry-content p")
        .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
        .get()
        .filter((text) => text.length >= 20)
        .slice(0, 3)
        .join("\n\n") ||
      $('meta[name="description"]').attr("content")?.trim() ||
      $('meta[property="og:description"]').attr("content")?.trim() ||
      "";

    const ratingText = $(".post-ratings strong, .post-rating .score, .rating-score")
      .first()
      .text()
      .trim();
    const ratingNum = ratingText ? parseFloat(ratingText) : NaN;
    const rating =
      Number.isFinite(ratingNum) && ratingNum > 0
        ? String(Math.round(ratingNum * 10) / 10)
        : undefined;

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: fullUrl,
      type: "comic",
      rating,
      tags,
      totalChapters: 1,
      linkList: [
        {
          title: "Chapters",
          directLinks: [
            {
              id: "1",
              title: title,
              chapterNumber: 1,
              link: fullUrl,
              type: "comic",
            },
          ],
        },
      ],
      chapters: [
        {
          id: "1",
          title: title,
          chapterNumber: 1,
          link: fullUrl,
        },
      ],
      episodes: [
        {
          id: "1",
          title: title,
          chapterNumber: 1,
          link: fullUrl,
        },
      ],
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("KingComix", "getMeta", error);
  }
}
