import { Info, Link, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import { cleanComicImage, cleanText, fetchHtml, pickImg } from "../comicUtils";
import { BASE_URL } from "./posts";

interface Chapter {
  title: string;
  link: string;
  chapterNumber: number;
}

function parseDescription(text: string): string {
  const match = text.match(/Description:\s*(.+?)(?:\s+Read Online|\s+Explore the Complete|$)/i);
  return cleanText(match?.[1] || "");
}

function parseViews(text: string): number | undefined {
  const match = text.match(/([\d][\d\s.,]*)\s*views?/i);
  if (!match) return undefined;
  const value = parseInt(match[1].replace(/[^\d]/g, ""), 10);
  return Number.isFinite(value) ? value : undefined;
}

function parseAuthor(text: string): string | undefined {
  const match = text.match(/Artist:\s*(.+?)(?=\s+(?:Cartoon|Characters|Tags|Category|Download|Description):|$)/i);
  const value = cleanText(match?.[1] || "");
  return value || undefined;
}

function collectChapters($: any, fullUrl: string): Chapter[] {
  let comicPath = "";
  try {
    comicPath = new URL(fullUrl).pathname.replace(/\/+$/, "");
  } catch {
    comicPath = "";
  }
  const chapters: Chapter[] = [];
  const seen = new Set<string>();
  $("a[href*='/chapter-']").each((_: number, el: any) => {
    const href = cleanText($(el).attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, BASE_URL);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    // Only chapter links belonging to this comic.
    if (comicPath) {
      try {
        if (!new URL(link).pathname.startsWith(`${comicPath}/`)) return;
      } catch {
        return;
      }
    }
    const text = cleanText($(el).text());
    if (!text || /^\+?\s*\d+\s+more$/i.test(text)) return;
    seen.add(link);
    const numMatch = link.match(/\/chapter[-/](\d+(?:[.-]\d+)?)/i) || text.match(/chapter\s*(\d+(?:[.-]\d+)?)/i);
    const num = numMatch ? parseFloat(numMatch[1].replace("-", ".")) : NaN;
    const chapterNumber = Number.isFinite(num) ? num : chapters.length + 1;
    chapters.push({ title: text, link, chapterNumber });
  });
  chapters.sort((a, b) => a.chapterNumber - b.chapterNumber || a.link.localeCompare(b.link));
  return chapters;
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
      cleanText($("h1.inner-page__title, h1").first().text()) ||
      cleanText($('meta[property="og:title"]').attr("content") || "") ||
      cleanText($("title").text() || "");
    if (!title) throw new Error(`SVSComics page ${fullUrl} did not contain a title`);

    const image = cleanComicImage(
      pickImg($(".inner-page__img img").first(), providerContext.cheerio) ||
        $(".inner-page__main img").first().attr("src") ||
        $('meta[property="og:image"]').attr("content") ||
        "",
      BASE_URL,
    );

    const mainText = cleanText($(".inner-page__main").text());
    const synopsis =
      parseDescription(mainText) ||
      cleanText($('meta[name="description"]').attr("content") || "") ||
      "Read this comic on SVSComics.";
    const author = parseAuthor(mainText) || "SVSComics";
    const views = parseViews(mainText);
    const ratingRaw = cleanText($(".ratingtypeplus").first().text());
    const ratingVal = ratingRaw ? parseFloat(ratingRaw.replace(/[^\d.-]/g, "")) : NaN;
    const rating = Number.isFinite(ratingVal) && ratingVal > 0 ? String(ratingVal) : undefined;

    const tags: string[] = [];
    const seenTags = new Set<string>();
    $("a[href*='/tags/']").each((_: number, el: any) => {
      const tag = cleanText($(el).text());
      if (tag && !seenTags.has(tag)) {
        seenTags.add(tag);
        tags.push(tag);
      }
    });

    const chapters = collectChapters($, fullUrl);
    const directLinks: NonNullable<Link["directLinks"]> =
      chapters.length > 0
        ? chapters.map((chapter, index) => ({
            id: String(index + 1),
            title: chapter.title || `Chapter ${index + 1}`,
            link: chapter.link,
            chapterNumber: chapter.chapterNumber,
            type: "comic" as const,
          }))
        : [
            {
              id: "1",
              title,
              link: fullUrl,
              chapterNumber: 1,
              type: "comic" as const,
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
      rating,
      views,
      totalChapters: directLinks.length,
      linkList: [{ title: "Chapters", directLinks }],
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
    throwProviderError("SVSComics", "getMeta", error);
  }
}
