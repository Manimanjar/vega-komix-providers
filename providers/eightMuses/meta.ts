import { Info, ProviderContext } from "../types";
import { BASE_URL, COMMON_HEADERS } from "./posts";
import { resolveUrl, retryRequest } from "../http";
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
    const idMatch = fullUrl.match(/\/g\/(\d+)/);
    if (!idMatch) throw new Error(`Invalid 8Muses gallery link: ${link}`);
    const id = idMatch[1];

    const res = await retryRequest(
      () =>
        providerContext.axios.get(fullUrl, {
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
    if (!html.trim()) throw new Error(`8Muses returned an empty gallery page for ${fullUrl}`);
    const $ = providerContext.cheerio.load(html);

    const ogTitle = $('meta[property="og:title"]').attr("content")?.trim() || "";
    const cleanTitle = (value: string) =>
      value.replace(/\s*[|–-]\s*8Muses.*$/i, "").trim();
    const title =
      $("h1").first().text().trim() ||
      cleanTitle(ogTitle) ||
      cleanTitle($("title").text().trim()) ||
      "";
    if (!title) {
      throw new Error(`8Muses gallery ${id} did not contain a title`);
    }

    const synopsis =
      $('meta[name="description"]').attr("content")?.trim() ||
      $('meta[property="og:description"]').attr("content")?.trim() ||
      $(".description, p.summary").text().trim() ||
      "";

    const embeddedCover = html.match(
      /"cover(?:Url|_url|Image)?"\s*:\s*"([^"]+)"/i,
    )?.[1];
    const rawImage =
      $('meta[property="og:image"]').attr("content") ||
      $('meta[name="twitter:image"]').attr("content") ||
      embeddedCover ||
      "";
    const image = rawImage
      ? resolveUrl(rawImage, BASE_URL)
      : `${BASE_URL}/api/legacy-media/${id}/cover`;
    if (!/^https?:\/\//i.test(image)) {
      throw new Error(`8Muses gallery ${id} did not contain a cover image`);
    }

    const author =
      $('meta[name="author"]').attr("content")?.trim() ||
      $('a[href^="/artist/"]').first().text().trim() ||
      undefined;

    // Page count extraction
    let pages = 0;
    const jsonPagesMatch = html.match(/"pages"\s*:\s*(\d+)/i);
    if (jsonPagesMatch) {
      pages = parseInt(jsonPagesMatch[1], 10);
    } else {
      const textMatch = $("body").text().match(/(\d+)\s+pages?/i);
      if (textMatch) {
        pages = parseInt(textMatch[1], 10);
      }
    }

    // Rating extraction from embedded Next.js state
    const jsonRatingMatch = html.match(/"rating"\s*:\s*([\d.]+)/i);
    const ratingNum = jsonRatingMatch ? parseFloat(jsonRatingMatch[1]) : NaN;
    const rating =
      Number.isFinite(ratingNum) && ratingNum > 0
        ? String(Math.round(ratingNum * 10) / 10)
        : undefined;

    // Genres / tags (combine DOM /tag/ links and meta keywords, deduplicated)
    const tagSet = new Set<string>();
    $('a[href^="/tag/"]').each((_, el) => {
      const t = $(el).text().trim();
      if (t) tagSet.add(t);
    });
    const kw = $('meta[name="keywords"]').attr("content");
    if (kw) {
      kw.split(",")
        .map((t) => t.trim())
        .filter((t) => t && !t.includes("8Muse") && !t.includes("free online"))
        .forEach((t) => tagSet.add(t));
    }
    const tags = Array.from(tagSet);

    const readLink = pages > 0 ? `${BASE_URL}/g/${id}?pages=${pages}` : `${BASE_URL}/g/${id}`;

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: "",
      type: "comic",
      author,
      rating,
      tags,
      totalChapters: 1,
      linkList: [
        {
          title: "Complete Gallery",
          directLinks: [
            {
              title: `Read Complete Gallery (${pages > 0 ? pages + " Pages" : "Full"})`,
              link: readLink,
              type: "comic",
            },
          ],
        },
      ],
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("8Muses", "getMeta", error);
  }
}
