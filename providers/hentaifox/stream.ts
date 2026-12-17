import { ProviderContext } from "../types";
import { BASE_URL } from "./posts";
import {
  isAbortError,
  pickImageSource,
  resolveUrl,
  retryRequest,
} from "../http";
import { throwProviderError } from "../providerErrors";

function decodeAttrValue(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function extractInputValue(html: string, id: string): string {
  const tagRegex = new RegExp(`<input\\b[^>]*\\bid=["']${id}["'][^>]*>`, "i");
  const tag = html.match(tagRegex)?.[0] || "";
  const valueMatch = tag.match(/\bvalue=["']([^"']*)["']/i);
  if (valueMatch) return decodeAttrValue(valueMatch[1]).trim();
  const jsMatch = html.match(
    new RegExp(`["']?${id}["']?\\s*[:=]\\s*["']([^"']+)["']`, "i"),
  );
  return jsMatch ? decodeAttrValue(jsMatch[1]).trim() : "";
}

function extractAssignedObject(html: string, marker: RegExp): any | null {
  const match = marker.exec(html);
  if (!match) return null;
  const start = html.indexOf("{", match.index + match[0].length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const candidate = html.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractGTh(html: string): Record<string, string> {
  const parseJsonCall = html.match(
    /var\s+g_th\s*=\s*\$\.parseJSON\(\s*(['"])([\s\S]*?)\1\s*\)/i,
  );
  if (parseJsonCall) {
    try {
      const parsed = JSON.parse(parseJsonCall[2]);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {}
  }
  const direct = extractAssignedObject(html, /var\s+g_th\s*=\s*/i);
  if (direct && typeof direct === "object") return direct;
  const assigned = extractAssignedObject(html, /\bg_th\s*=\s*/i);
  if (assigned && typeof assigned === "object") return assigned;
  return {};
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
}): Promise<any[]> {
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
    const loadDir = extractInputValue(html, "load_dir");
    const loadId = extractInputValue(html, "load_id");
    const gTh = extractGTh(html);
    const pageKeys = Object.keys(gTh).sort((a, b) => {
      const na = Number(a);
      const nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return a.localeCompare(b, undefined, { numeric: true });
    });

    const pages: any[] = [];
    if (loadDir && loadId && pageKeys.length > 0) {
      // g_th values are "type,width,height" — e.g. "w,800,1120" or "j,752,1853".
      // The first char is the image type (w=webp, j=jpg, p=png) and the host is
      // i3.hentaifox.com (i.hentaifox.com 404s).
      pageKeys.forEach((key, index) => {
        const raw = String(gTh[key] || "");
        const typeCode = raw.split(",")[0].trim().toLowerCase();
        const ext =
          typeCode === "p" || typeCode === "png"
            ? "png"
            : typeCode === "w" || typeCode === "webp"
            ? "webp"
            : typeCode === "g" || typeCode === "gif"
            ? "gif"
            : "jpg";
        const cleanDir = loadDir.replace(/^\/+|\/+$/g, "");
        const cleanId = loadId.replace(/^\/+|\/+$/g, "");
        const imageUrl = `https://i3.hentaifox.com/${cleanDir}/${cleanId}/${encodeURIComponent(key)}.${ext}`;
        pages.push({
          index,
          server: `Page ${index + 1}`,
          link: imageUrl,
          imageUrl,
          type: "image",
          headers: {
            Referer: `${BASE_URL}/`,
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
          },
        });
      });
    } else {
      // Last-resort DOM fallback for full-size images only. Never emit
      // `.gallery_thumb` thumbnails as reader pages.
      const $ = providerContext.cheerio.load(html);
      const seenFallback = new Set<string>();
      $(".image_div img, #gallery_images img").each((_, el) => {
        const $el = $(el);
        if ($el.closest(".gallery_thumb, .thumb, .thumbnails").length > 0) {
          return;
        }
        const raw = pickImageSource($el);
        if (!raw) return;
        const lower = raw.toLowerCase();
        if (
          lower.includes("thumb") ||
          lower.includes("placeholder") ||
          lower.includes("spinner") ||
          /\.svg(?:[?#]|$)/.test(lower)
        ) {
          return;
        }
        const src = resolveUrl(raw, BASE_URL);
        if (!/^https?:\/\//i.test(src) || seenFallback.has(src)) return;
        seenFallback.add(src);
        const index = pages.length;
        pages.push({
          index,
          server: `Page ${index + 1}`,
          link: src,
          imageUrl: src,
          type: "image",
          headers: {
            Referer: `${BASE_URL}/`,
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
          },
        });
      });
    }

    if (pages.length === 0) {
      throw new Error(`Could not resolve HentaiFox reader pages for ${fullUrl}`);
    }
    return pages;
  } catch (error) {
    if (signal?.aborted || isAbortError(error, signal)) throw error;
    throwProviderError("HentaiFox", "getStream", error);
  }
}

export const getPages = getStream;
