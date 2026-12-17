import { Info, ProviderContext } from "../types";
import { API_V2, BASE_URL, THUMB_HOST } from "./posts";
import { isWebRootUrl, parseJsonResponse, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

const COMMON_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "application/json, text/html, */*",
  Referer: "https://nhentai.net/",
};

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
    const fullUrl = link.startsWith("http") ? link : `${BASE_URL}${link.startsWith("/") ? "" : "/"}${link}`;
    const idMatch = fullUrl.match(/\/g\/(\d+)/);
    if (!idMatch) throw new Error(`Invalid nHentai gallery link: ${link}`);
    const id = idMatch[1];

    const res = await retryRequest(
      () =>
        providerContext.axios.get(`${API_V2}/galleries/${id}`, {
          headers: { ...providerContext.commonHeaders, ...COMMON_HEADERS },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );
    const data = parseJsonResponse(res.data, `nHentai gallery ${id}`);
    if (!data || typeof data !== "object") {
      throw new Error(`nHentai gallery ${id} returned an empty payload`);
    }
    if (data.error) throw new Error(`nhentai v2: ${data.error}`);

    const title = String(
      data.title?.pretty ||
        data.title?.english ||
        data.title?.japanese ||
        "",
    ).trim();
    if (!title) {
      throw new Error(`nHentai gallery ${id} is missing a title`);
    }
    const coverPath =
      typeof data.cover === "string" ? data.cover : data.cover?.path || data.thumbnail?.path || "";
    const cleanCoverPath = String(coverPath).trim().replace(/^\/+/, "");
    const image = cleanCoverPath ? `${THUMB_HOST}/${cleanCoverPath}` : "";
    if (!image || !/^https?:\/\//i.test(image) || isWebRootUrl(image)) {
      throw new Error(`nHentai gallery ${id} is missing a cover image`);
    }

    const rawTags = Array.isArray(data.tags) ? data.tags : [];
    const normalizeTag = (t: any): string => {
      if (typeof t === "string") return t.trim();
      return typeof t?.name === "string" ? t.name.trim() : "";
    };
    const tagSet = new Set<string>(rawTags.map(normalizeTag).filter(Boolean));
    const tags = Array.from(tagSet);
    const artists: string[] = rawTags
      .filter((t: any) => t?.type === "artist")
      .map(normalizeTag)
      .filter(Boolean);
    const parodies: string[] = rawTags
      .filter((t: any) => t?.type === "parody")
      .map(normalizeTag)
      .filter(Boolean);
    const numPages =
      Number.isFinite(Number(data.num_pages)) && Number(data.num_pages) > 0
        ? Number(data.num_pages)
        : Array.isArray(data.pages) && data.pages.length > 0
        ? data.pages.length
        : 1;

    const synopsisParts = [`Doujinshi gallery containing ${numPages} pages.`];
    if (artists.length) synopsisParts.push(`Artist: ${artists.join(", ")}.`);
    if (parodies.length) synopsisParts.push(`Parody: ${parodies.join(", ")}.`);

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis: synopsisParts.join(" "),
      imdbId: id,
      type: "comic",
      author: artists[0] || undefined,
      tags,
      cast: artists,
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
    throwProviderError("nHentai", "getMeta", error);
  }
}
