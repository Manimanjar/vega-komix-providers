import { Info, Link, ProviderContext } from "../types";
import { extractChapterNumber, isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import {
  cleanComicImage,
  cleanText,
  fetchHtml,
  pickImg,
} from "../comicUtils";

export const BASE_URL = "https://gedecomix.com";

function parseCount(text: string): number | undefined {
  const match = cleanText(text).match(/([\d.,]+)\s*([kKmM]?)/);
  if (!match) return undefined;
  let value = parseFloat(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return undefined;
  const suffix = match[2].toUpperCase();
  if (suffix === "K") value *= 1000;
  else if (suffix === "M") value *= 1000000;
  return Math.round(value);
}

function rowValues($: any, label: RegExp): string[] {
  const values: string[] = [];
  const seen = new Set<string>();
  $(".mc-terms__row").each((_: number, el: any) => {
    const labelText = cleanText($(el).find("dt").text());
    if (!label.test(labelText)) return;
    const links = $(el).find("dd a");
    if (links.length) {
      links.each((_: number, a: any) => {
        const text = cleanText($(a).text());
        if (text && !seen.has(text)) {
          seen.add(text);
          values.push(text);
        }
      });
      return;
    }
    const text = cleanText($(el).find("dd").text());
    if (text && !seen.has(text)) {
      seen.add(text);
      values.push(text);
    }
  });
  return values;
}

interface Chapter {
  title: string;
  link: string;
  chapterNumber: number;
}

function chapterNumberFromLink(link: string, title: string): number | undefined {
  const hrefMatch =
    link.match(/-chapter-(\d+(?:\.\d+)?)(?:\/|$)/i) ||
    link.match(/\/chapter-(\d+(?:\.\d+)?)(?:\/|$)/i) ||
    link.match(/\/(\d+(?:\.\d+)?)-[^/]+\/?$/);
  if (hrefMatch) {
    const value = parseFloat(hrefMatch[1]);
    if (Number.isFinite(value)) return value;
  }
  return extractChapterNumber(title);
}

function collectChapters($: any, fullUrl: string, title: string): Chapter[] {
  const chapters: Chapter[] = [];
  const seen = new Set<string>();
  $("a.mc-chapter__link").each((_: number, el: any) => {
    const href = cleanText($(el).attr("href") || "");
    if (!href) return;
    const link = resolveUrl(href, BASE_URL);
    if (!/^https?:\/\//i.test(link) || seen.has(link)) return;
    seen.add(link);
    const rawText = cleanText($(el).text());
    const num = chapterNumberFromLink(link, rawText);
    const chapterNumber = num !== undefined ? num : chapters.length + 1;
    const chapterTitle = num !== undefined ? `Chapter ${num}` : rawText.slice(0, 80) || `Chapter ${chapters.length + 1}`;
    chapters.push({ title: chapterTitle, link, chapterNumber });
  });
  chapters.sort((a, b) => a.chapterNumber - b.chapterNumber || a.link.localeCompare(b.link));
  if (chapters.length === 0) {
    chapters.push({ title, link: fullUrl, chapterNumber: 1 });
  }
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
      cleanText($("h1#mc-title").first().text()) ||
      cleanText($("h1").first().text()) ||
      cleanText($('meta[property="og:title"]').attr("content") || "") ||
      cleanText($("title").text().split(" - ")[0] || "");
    if (!title) {
      throw new Error(`GedeComix comic ${fullUrl} did not contain a title`);
    }

    const image = cleanComicImage(
      pickImg($(".mc-hero__img, .mc-hero__cover img, .mc-hero img").first(), providerContext.cheerio) ||
        $('meta[property="og:image"]').attr("content") ||
        "",
      BASE_URL,
    );

    const summary =
      cleanText($(".mc-summary").first().text()).replace(/^Summary\s+/i, "") ||
      cleanText($('meta[name="description"]').attr("content") || "");
    const synopsis = summary || `Read ${title} online on GedeComix.`;

    const authors = rowValues($, /artist/i);
    const author =
      authors.join(", ") ||
      cleanText($('a[href*="/comics-artist/"]').first().text()) ||
      "GedeComix";

    const status =
      cleanText($(".mc-tag--status, .mc-hero__body .mc-tag--status").first().text()) ||
      undefined;

    const ratingRaw = cleanText(
      $('[data-mc="avg"], .mc-stats [data-mc="avg"], .mc-hero [data-mc="avg"]').first().text(),
    );
    const ratingMatch = ratingRaw.match(/\d+(?:\.\d+)?/);
    const rating = ratingMatch ? ratingMatch[0] : undefined;

    const statsText = cleanText($(".mc-stats").first().text());
    const viewsMatch = statsText.match(/([\d.,]+\s*[kKmM]?)\s*total views/i);
    const views = viewsMatch ? parseCount(viewsMatch[1]) : undefined;

    const tags = rowValues($, /genre|tag/i);

    const chapters = collectChapters($, fullUrl, title);
    const directLinks: NonNullable<Link["directLinks"]> = chapters.map(
      (chapter, index) => ({
        id: String(index + 1),
        title: chapter.title,
        link: chapter.link,
        chapterNumber: chapter.chapterNumber,
        type: "comic" as const,
      }),
    );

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
      status,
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
    throwProviderError("GedeComix", "getMeta", error);
  }
}
