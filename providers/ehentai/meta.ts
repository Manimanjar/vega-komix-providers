import { Info, ProviderContext } from "../types";
import { BASE_URL, API_URL, decodeEntities } from "./posts";
import {
  isAbortError,
  pickImageSource,
  resolveUrl,
  retryRequest,
} from "../http";
import { throwProviderError } from "../providerErrors";

const GALLERY_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: `${BASE_URL}/`,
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
    const fullUrl = resolveUrl(link, BASE_URL);
    const m = fullUrl.match(/\/g\/(\d+)\/([a-f0-9]+)/i);
    if (!m) throw new Error(`Invalid E-Hentai gallery link: ${link}`);
    const gid = parseInt(m[1], 10);
    const token = m[2];

    let title = "";
    let image = "";
    let tags: string[] = [];
    let filecount: number | undefined;
    let rating: string | undefined;
    let metadataError: unknown;

    try {
      const apiRes = await retryRequest(
        () =>
          providerContext.axios.post(
            API_URL,
            {
              method: "gdata",
              gidlist: [[gid, token]],
              namespace: 1,
            },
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
        { signal, retries: 1, delayMs: 300 },
      );

      const gdata = apiRes.data?.gmetadata?.[0];
      if (!gdata) throw new Error("E-Hentai gdata returned no metadata");
      title = decodeEntities(gdata.title || gdata.title_jpn || "").trim();
      if (typeof gdata.thumb === "string") {
        image = resolveUrl(gdata.thumb, BASE_URL);
      }
      if (Array.isArray(gdata.tags)) {
        tags = Array.from(
          new Set(
            gdata.tags
              .flatMap((item: any) =>
                typeof item === "string" ? [item] : Array.isArray(item) ? item : [],
              )
              .filter((t: unknown): t is string => typeof t === "string")
              .map((t: string) => t.trim())
              .filter(Boolean),
          ),
        );
      }
      const count = parseInt(String(gdata.filecount ?? ""), 10);
      if (Number.isFinite(count) && count > 0) filecount = count;

      const rawRating =
        typeof gdata.rating === "number"
          ? gdata.rating
          : parseFloat(String(gdata.rating ?? ""));
      if (Number.isFinite(rawRating) && rawRating > 0) {
        rating = String(Math.round(rawRating * 10) / 10);
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error, signal)) throw error;
      metadataError = error;
    }

    if (!title || !image) {
      try {
        const htmlRes = await retryRequest(
          () =>
            providerContext.axios.get(fullUrl, {
              headers: {
                ...GALLERY_HEADERS,
                ...providerContext.commonHeaders,
              },
              signal,
              timeout: 15000,
            }),
          { signal, retries: 1, delayMs: 300 },
        );
        const html =
          typeof htmlRes.data === "string"
            ? htmlRes.data
            : String(htmlRes.data ?? "");
        if (!html.trim()) throw new Error("E-Hentai returned an empty gallery page");
        const $ = providerContext.cheerio.load(html);
        if (!title) {
          title = decodeEntities(
            $("#gn").text().trim() || $("#gj").text().trim() || "",
          ).trim();
        }
        if (!image) {
          const imgStyle = $("#gd1 div").attr("style") || "";
          const bgMatch = imgStyle.match(/url\(([^)]+)\)/);
          if (bgMatch) {
            image = resolveUrl(bgMatch[1].replace(/['"]/g, "").trim(), BASE_URL);
          } else {
            const img = $("#gd1 img").first();
            const raw = pickImageSource(img);
            if (raw) image = resolveUrl(raw, BASE_URL);
          }
        }
        if (tags.length === 0) {
          const tagSet = new Set<string>();
          $("#taglist a, .gt a").each((_, el) => {
            const t = $(el).text().trim();
            if (t) tagSet.add(t);
          });
          tags = Array.from(tagSet);
        }
      } catch (error) {
        if (signal?.aborted || isAbortError(error, signal)) throw error;
        if (!title) throw metadataError || error;
      }
    }

    if (!title || !image) {
      throw (
        metadataError ||
        new Error(`Could not read complete E-Hentai metadata for gallery ${gid}`)
      );
    }

    const synopsis =
      filecount && filecount > 0
        ? `Read ${title} with ${filecount} pages.`
        : `Read ${title}.`;

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: fullUrl,
      type: "comic",
      tags,
      rating,
      totalChapters: 1,
      linkList: [
        {
          title: "Chapters",
          directLinks: [
            {
              id: "1",
              title,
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
          title,
          chapterNumber: 1,
          link: fullUrl,
        },
      ],
      episodes: [
        {
          id: "1",
          title,
          chapterNumber: 1,
          link: fullUrl,
        },
      ],
    };
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("E-Hentai", "getMeta", error);
  }
}
