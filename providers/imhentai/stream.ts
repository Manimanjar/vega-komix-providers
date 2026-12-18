import { ProviderContext, Stream } from "../types";
import { isAbortError } from "../http";
import { throwProviderError } from "../providerErrors";
import { fetchHtml, toPageStreams } from "../comicUtils";
import { BASE_URL } from "./posts";

const EXT_BY_CODE: Record<string, string> = {
  w: "webp",
  j: "jpg",
  p: "png",
  g: "gif",
};

function parseGTh(html: string): Record<string, string> | undefined {
  const match =
    html.match(/g_th\s*=\s*\$\.parseJSON\(\s*'([^']+)'\s*\)/) ||
    html.match(/g_th\s*=\s*\$\.parseJSON\(\s*"([^"]+)"\s*\)/);
  if (!match) return undefined;
  try {
    const parsed = JSON.parse(match[1]);
    if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
  } catch {
    // ignore malformed map and fall back to viewer images
  }
  return undefined;
}

function basePrefixFromCover(url: string): string {
  const clean = (url || "").trim().split("?")[0].split("#")[0];
  return clean.replace(/\/cover\.(?:jpe?g|png|webp|gif)$/i, "").replace(/\/+$/, "");
}

function basePrefixFromViewerImage(url: string): string {
  const clean = (url || "").trim().split("?")[0].split("#")[0];
  return clean.replace(/\/\d+\.(?:jpe?g|png|webp|gif)$/i, "").replace(/\/+$/, "");
}

function buildFromGTh(gTh: Record<string, string>, prefix: string): string[] {
  const keys = Object.keys(gTh).filter((k) => /^\d+$/.test(k));
  keys.sort((a, b) => Number(a) - Number(b));
  const images: string[] = [];
  for (const key of keys) {
    const value = String(gTh[key] || "");
    const code = value.split(",")[0]?.trim().toLowerCase();
    const ext = EXT_BY_CODE[code] || "jpg";
    images.push(`${prefix}/${Number(key)}.${ext}`);
  }
  return images;
}

export async function getStream({
  link,
  signal,
  providerContext,
}: {
  link: string;
  type?: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<Stream[]> {
  try {
    const fullUrl = new URL(link, BASE_URL).toString();
    const html = await fetchHtml(fullUrl, providerContext, signal);
    const $ = providerContext.cheerio.load(html);

    const cover =
      $(".left_cover img").first().attr("data-src") ||
      $(".left_cover img").first().attr("src") ||
      "";
    let prefix = basePrefixFromCover(cover);
    if (!prefix) {
      const gimg = $("#gimg, img#gimg").first().attr("src") || "";
      prefix = basePrefixFromViewerImage(gimg);
    }

    let gTh = parseGTh(html);
    let images = gTh && prefix ? buildFromGTh(gTh, prefix) : [];

    // Some viewer variants only expose the map on the /view/ page.
    if (images.length === 0) {
      const id = fullUrl.match(/\/(?:gallery|view)\/(\d+)/)?.[1];
      if (id && !/\/view\//.test(fullUrl)) {
        const viewUrl = `${BASE_URL}/view/${id}/1/`;
        const viewHtml = await fetchHtml(viewUrl, providerContext, signal);
        const $view = providerContext.cheerio.load(viewHtml);
        const gimg = $view("#gimg, img#gimg").first().attr("src") || "";
        const viewPrefix = basePrefixFromViewerImage(gimg) || prefix;
        gTh = parseGTh(viewHtml);
        if (gTh && viewPrefix) images = buildFromGTh(gTh, viewPrefix);
        if (images.length === 0 && /^https?:\/\//i.test(gimg)) images = [gimg];
      }
    }

    if (images.length === 0) {
      throw new Error(`No reader pages found on IMHentai gallery ${fullUrl}`);
    }

    return toPageStreams(images, "IMHentai", `${BASE_URL}/`);
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("IMHentai", "getStream", error);
  }
}

export const getPages = getStream;
