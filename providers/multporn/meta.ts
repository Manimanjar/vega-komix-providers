import { Info, ProviderContext } from "../types";
import { BASE_URL, normalizeMultpornLink } from "./posts";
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
    if (!html.trim()) throw new Error(`MultPorn returned an empty comic page for ${fullUrl}`);
    const $ = providerContext.cheerio.load(html);
    const title =
      $("#page-title, h1").first().text().trim() ||
      $('meta[property="og:title"]').attr("content")?.trim() ||
      "";
    if (!title) {
      throw new Error(`MultPorn comic page ${fullUrl} did not contain a title`);
    }
    const imgEl = $(".field-name-field-images img, .field-items img, table.views-view-grid img").first();
    const image = resolveUrl(pickImageSource(imgEl), BASE_URL);

    const author =
      $(".field-name-field-author a").first().text().trim() ||
      $(".field-name-field-artist a").first().text().trim() ||
      undefined;

    const avgText = $(".fivestar-summary .average-rating span").first().text().trim();
    const avgNum = avgText ? parseFloat(avgText) : NaN;
    const rating =
      Number.isFinite(avgNum) && avgNum > 0
        ? String(Math.round(avgNum * 10) / 10)
        : undefined;

    const tagSet = new Set<string>();
    $(
      ".field-name-field-category a, .field-name-field-tags a, .field-name-field-user-tags a, .field-name-field-characters a, .field-name-field-com-group a",
    ).each((_, el) => {
      const t = $(el).text().trim();
      if (t) tagSet.add(t);
    });
    const tags = Array.from(tagSet);

    const bodyText = $(
      ".field-name-field-body .field-item, .field-name-field-body, .field-name-body .field-item, .field-name-body",
    )
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();
    const synopsis =
      bodyText ||
      $('meta[name="description"]').attr("content")?.trim() ||
      $('meta[property="og:description"]').attr("content")?.trim() ||
      "";

    const hasJuicebox = /configUrl["']?\s*[:=]/i.test(html);
    const directLinks: {
      id: string;
      title: string;
      chapterNumber: number;
      link: string;
      type: "comic";
    }[] = [];
    const seenSubLinks = new Set<string>([fullUrl]);

    const addSubLink = (a: any) => {
      const href = a.attr("href")?.trim() || "";
      const subUrl = normalizeMultpornLink(href);
      if (!subUrl || seenSubLinks.has(subUrl)) return;
      seenSubLinks.add(subUrl);
      const subTitle = a.text().trim() || `Chapter ${directLinks.length + 1}`;
      directLinks.push({
        id: String(directLinks.length + 1),
        title: subTitle,
        chapterNumber: directLinks.length + 1,
        link: subUrl,
        type: "comic",
      });
    };

    if (!hasJuicebox) {
      $("table.views-view-grid td, .views-row").each((_, el) => {
        const $el = $(el);
        const a =
          $el.find("strong a").first().length > 0
            ? $el.find("strong a").first()
            : $el.find("a").first();
        addSubLink(a);
      });
      // Some series layouts put sub-comic links outside the grid.
      if (directLinks.length === 0) {
        $(".view-content a, .field-name-field-comics a, .node-comics a").each((_, el) => {
          addSubLink($(el));
        });
      }
    }

    if (directLinks.length === 0) {
      directLinks.push({
        id: "1",
        title: title,
        chapterNumber: 1,
        link: fullUrl,
        type: "comic",
      });
    }

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: fullUrl,
      type: "comic",
      author,
      rating,
      tags,
      totalChapters: directLinks.length,
      linkList: [
        {
          title: "Chapters",
          directLinks,
        },
      ],
      chapters: directLinks,
      episodes: directLinks,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("MultPorn", "getMeta", error);
  }
}
