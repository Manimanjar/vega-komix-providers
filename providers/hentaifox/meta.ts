import { Info, ProviderContext } from "../types";
import { BASE_URL } from "./posts";
import { pickImageSource, resolveUrl, retryRequest } from "../http";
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
    if (!html.trim()) throw new Error(`HentaiFox returned an empty gallery page for ${fullUrl}`);
    const $ = providerContext.cheerio.load(html);
    const title =
      $(".gallery_right h1").first().text().trim() ||
      $("h1").first().text().trim() ||
      $('meta[property="og:title"]').attr("content")?.trim() ||
      "";
    if (!title) {
      throw new Error(`HentaiFox gallery page ${fullUrl} did not contain a title`);
    }
    const imgEl = $(".gallery_left img, .cover_div img").first();
    const image = resolveUrl(pickImageSource(imgEl), BASE_URL);

    const author =
      $(".artists a, .groups a")
        .first()
        .clone()
        .find(".t_badge")
        .remove()
        .end()
        .text()
        .trim() || undefined;

    const tagSet = new Set<string>();
    $(
      ".tags a, .categories a, .parodies a, .characters a, .tag_list li a, .tag_btn",
    ).each((_, el) => {
      const $el = $(el);
      const t = $el.clone().find(".t_badge").remove().end().text().trim();
      if (t) tagSet.add(t);
    });
    const tags = Array.from(tagSet);

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis:
        $('meta[name="description"]').attr("content")?.trim() ||
        $('meta[property="og:description"]').attr("content")?.trim() ||
        "",
      imdbId: fullUrl,
      type: "comic",
      author,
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
    throwProviderError("HentaiFox", "getMeta", error);
  }
}
