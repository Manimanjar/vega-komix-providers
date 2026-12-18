import { Info, Link, ProviderContext } from "../types";
import { isAbortError, resolveUrl } from "../http";
import { throwProviderError } from "../providerErrors";
import { cleanPostImage, cleanText, fetchHtml, pickImg } from "../comicUtils";
import { BASE_URL, toMediumUrl } from "./posts";

function titleFromSegments(url: string): string {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname
      .split("/")
      .filter(Boolean)
      .filter((part) => part !== "comics");
    const last = parts[parts.length - 1] || "";
    return decodeURIComponent(last).replace(/[-_]+/g, " ").trim();
  } catch {
    return "";
  }
}

function findFirstChildUrl($: any, fullUrl: string): string | undefined {
  const selfPath = new URL(fullUrl).pathname.replace(/\/+$/, "");
  let child = "";
  $("a.a-click[href*='/comics/']").each((_: number, el: any) => {
    if (child) return;
    const href = ($(el).attr("href") || "").trim();
    if (!href) return;
    let candidate: string;
    try {
      candidate = new URL(href, BASE_URL).toString();
    } catch {
      return;
    }
    let candidatePath = "";
    try {
      candidatePath = new URL(candidate).pathname.replace(/\/+$/, "");
    } catch {
      return;
    }
    if (
      candidatePath === selfPath ||
      !candidatePath.startsWith(`${selfPath}/`) ||
      candidatePath.length <= selfPath.length + 1
    ) {
      return;
    }
    child = candidate;
  });
  return child || undefined;
}

function pageHasGallery($: any): boolean {
  if ($("a[href*='/pic/']").length > 0) return true;
  return (
    $("img[src*='/medium/']").length > 0 &&
    $("a.a-click[href*='/comics/']").length === 0
  );
}

function isDirectoryPage($: any): boolean {
  return (
    !pageHasGallery($) &&
    $("a.a-click[href*='/comics/']").length > 0
  );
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
    let fullUrl = resolveUrl(link, BASE_URL);
    let html = await fetchHtml(fullUrl, providerContext, signal);
    let $ = providerContext.cheerio.load(html);

    // Erofus browses nested /comics/<publisher>/<comic> directories. The app
    // has no folder screen, so if a directory card is opened, follow its first
    // child until a real leaf comic is reached (bounded to avoid loops).
    for (let depth = 0; depth < 5 && !pageHasGallery($); depth++) {
      if (!isDirectoryPage($)) break;
      const child = findFirstChildUrl($, fullUrl);
      if (!child) break;
      const childHtml = await fetchHtml(child, providerContext, signal);
      fullUrl = child;
      html = childHtml;
      $ = providerContext.cheerio.load(html);
    }

    if (!pageHasGallery($)) {
      throw new Error(
        `Erofus page ${fullUrl} is a directory; open a comic entry instead`,
      );
    }

    const title =
      cleanText($("title").text().split("|")[0] || "") ||
      titleFromSegments(fullUrl) ||
      cleanText($("img[src^='/thumb/']").first().attr("alt") || "");
    if (!title) throw new Error(`Erofus comic ${fullUrl} did not contain a title`);

    const firstImg = $("img[src^='/thumb/'], img[src^='/medium/'], img[data-src^='/thumb/'], img[data-src^='/medium/']").first();
    const rawImage = pickImg(firstImg, providerContext.cheerio);
    const image = rawImage
      ? cleanPostImage(toMediumUrl(rawImage, BASE_URL), BASE_URL)
      : "";

    const picLinks = new Set<string>();
    $("a[href^='/pic/'], a[href*='/pic/']").each((_: number, el: any) => {
      const href = ($(el).attr("href") || "").trim();
      if (href) picLinks.add(resolveUrl(href, BASE_URL));
    });
    const pages = picLinks.size || $("img[src^='/thumb/']").length || undefined;

    const synopsis =
      cleanText($('meta[name="description"]').attr("content") || "") ||
      "Read this comic on Erofus.";

    const tags: string[] = [];
    const seen = new Set<string>();
    try {
      const parts = new URL(fullUrl).pathname.split("/").filter(Boolean);
      for (const part of parts) {
        if (part === "comics") continue;
        const tag = decodeURIComponent(part).replace(/[-_]+/g, " ").trim();
        if (tag && !seen.has(tag)) {
          seen.add(tag);
          tags.push(tag);
        }
      }
    } catch {
      // tags are optional
    }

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
      author: "Erofus",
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
    throwProviderError("Erofus", "getMeta", error);
  }
}
