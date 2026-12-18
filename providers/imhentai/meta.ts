import { Info, Link, ProviderContext } from "../types";
import { isAbortError } from "../http";
import { throwProviderError } from "../providerErrors";
import { cleanComicImage, cleanText, fetchHtml, pickImg } from "../comicUtils";
import { BASE_URL } from "./posts";

function tagText($: any, el: any): string {
  const clone = $(el).clone();
  clone.find(".split_tag, .badge, .rborder").remove();
  return cleanText(clone.text());
}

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
    const fullUrl = new URL(link, BASE_URL).toString();
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);

    const title =
      cleanText($(".right_details h1, h1").first().text()) ||
      cleanText($('meta[property="og:title"]').attr("content") || "") ||
      cleanText($("title").text().split("-")[0] || "");
    if (!title) throw new Error(`IMHentai gallery ${fullUrl} did not contain a title`);

    const image = cleanComicImage(
      pickImg($(".left_cover img").first(), providerContext.cheerio) ||
        $('meta[property="og:image"]').attr("content") ||
        "",
      BASE_URL,
    );

    const infoText = cleanText($(".right_details, .galleries_info").first().text());
    const pagesMatch = infoText.match(/Pages?\s*:\s*(\d+)/i);
    const pages = pagesMatch ? parseInt(pagesMatch[1], 10) : undefined;

    const tags: string[] = [];
    const seen = new Set<string>();
    $(".right_details a, .galleries_info a").each((_: number, el: any) => {
      const text = tagText($, el);
      if (!text || text.length > 80 || seen.has(text)) return;
      seen.add(text);
      tags.push(text);
    });

    const author =
      cleanText($(".right_details a[href^='/artist/'], .right_details a[href*='/artist/']").first().text()) ||
      cleanText($(".right_details a[href^='/group/'], .right_details a[href*='/group/']").first().text()) ||
      "IMHentai";

    const synopsis =
      cleanText($('meta[name="description"]').attr("content") || "") ||
      (pages ? `Read this ${pages}-page gallery on IMHentai.` : "Read this gallery on IMHentai.");

    const directLinks: NonNullable<Link["directLinks"]> = [
      {
        id: "1",
        title: title,
        link: fullUrl,
        chapterNumber: 1,
        type: "comic",
      },
    ];

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: fullUrl,
      type: "comic",
      author,
      tags,
      pages,
      totalChapters: 1,
      linkList: [{ title: "Gallery", directLinks }],
      chapters: directLinks.map((entry) => ({
        id: entry.id,
        title: entry.title,
        chapterNumber: entry.chapterNumber,
        link: entry.link,
      })),
      episodes: directLinks.map((entry) => ({
        id: entry.id,
        title: entry.title,
        chapterNumber: entry.chapterNumber,
        link: entry.link,
      })),
    };
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("IMHentai", "getMeta", error);
  }
}
