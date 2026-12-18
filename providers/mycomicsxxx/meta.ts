import { Info, Link, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanPostImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://mycomicsxxx.com";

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
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);

    const title =
      cleanText($("h1.content").first().text()) ||
      cleanText($("h1").first().text()) ||
      cleanText($('meta[property="og:title"]').attr("content") || "") ||
      cleanText($("title").text().split("|")[0] || "");
    if (!title) {
      throw new Error(`MyComicsXXX comic ${fullUrl} did not contain a title`);
    }

    const firstGalleryAnchor = $(".gallery-comics li a[href]").first();
    const firstGalleryHref = cleanText(firstGalleryAnchor.attr("href") || "");
    const firstImg = $(".gallery-comics img, img.card-thumbnail").first();
    const image =
      (firstGalleryHref
        ? cleanComicImage(firstGalleryHref, BASE_URL)
        : "") ||
      cleanPostImage(pickImg(firstImg, providerContext.cheerio), BASE_URL) ||
      cleanComicImage($('meta[property="og:image"]').attr("content") || "", BASE_URL);

    const pageCount = $(".gallery-comics li a[href]").length;
    const pages = pageCount > 0 ? pageCount : undefined;

    const tags: string[] = [];
    const seenTags = new Set<string>();
    $(".terms a").each((_: number, el: any) => {
      const tag = cleanText($(el).text());
      if (tag && !seenTags.has(tag)) {
        seenTags.add(tag);
        tags.push(tag);
      }
    });

    const category =
      cleanText($(".terms a[rel='category'], .terms a[href*='/category/']").first().text()) ||
      "MyComicsXXX";

    const synopsis =
      cleanText($('meta[name="description"]').attr("content") || "") ||
      `Read ${title} online on MyComicsXXX${tags.length ? ` (${tags.join(", ")})` : ""}.`;

    const directLinks: NonNullable<Link["directLinks"]> = [
      {
        id: "1",
        title,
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
      author: category,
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
    throwProviderError("MyComicsXXX", "getMeta", error);
  }
}
