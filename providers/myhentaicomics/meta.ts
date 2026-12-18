import { Info, Link, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://myhentaicomics.com";

function parsePages(text: string): number | undefined {
  const match = text.match(/Pages?\s*:\s*(\d+)/i);
  if (!match) return undefined;
  const value = parseInt(match[1], 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function extractGalleryId(url: string): string | undefined {
  const match = url.match(/\/gallery\/(?:thumbnails|show)\/(\d+)/i);
  return match?.[1];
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
    const fullUrl = resolveUrl(link, BASE_URL);
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);

    const title =
      cleanText($(".comic-cover h1, .comic-description h1, h1").first().text()) ||
      cleanText($(".comic-name").first().text()) ||
      cleanText($('meta[property="og:title"]').attr("content") || "");
    if (!title) {
      throw new Error(`MyHentaiComics gallery ${fullUrl} did not contain a title`);
    }

    let image = cleanComicImage(
      pickImg($(".comic-cover img, .comic-header .comic-cover img").first(), providerContext.cheerio) ||
        $('meta[property="og:image"]').attr("content") ||
        "",
      BASE_URL,
    );
    if (/\/thumbnail\/\d+\./i.test(image)) {
      image = image.replace(/\/thumbnail\//i, "/original/");
    }

    const descriptionText = cleanText($(".comic-description").text());
    const pages = parsePages(descriptionText);

    const tags: string[] = [];
    const seenTags = new Set<string>();
    $(
      '.comic-description a[href*="/gallery/category/"], .comic-description a[href*="/gallery/group/"], .comic-description a[href*="/gallery/parody/"]',
    ).each((_: number, el: any) => {
      const tag = cleanText($(el).text());
      if (tag && !seenTags.has(tag)) {
        seenTags.add(tag);
        tags.push(tag);
      }
    });

    const authors: string[] = [];
    const seenAuthors = new Set<string>();
    $('.comic-description a[href*="/gallery/artist/"]').each((_: number, el: any) => {
      const author = cleanText($(el).text());
      if (author && !seenAuthors.has(author)) {
        seenAuthors.add(author);
        authors.push(author);
      }
    });
    const author = authors.join(", ") || "MyHentaiComics";

    const synopsis =
      cleanText($('meta[name="description"]').attr("content") || "") ||
      `Read ${title}${pages ? `, a ${pages}-page hentai comic,` : ""} on MyHentaiComics.`;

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
    throwProviderError("MyHentaiComics", "getMeta", error);
  }
}
