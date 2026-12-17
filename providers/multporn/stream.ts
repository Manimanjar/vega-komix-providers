import { ProviderContext } from "../types";
import { BASE_URL, normalizeMultpornLink } from "./posts";
import { isAbortError, isWebRootUrl, pickImageSource, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

const HTML_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

const PAGE_HEADERS = {
  Referer: `${BASE_URL}/`,
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
};

function decodeXmlAttribute(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0?39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCharCode(parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, num) => {
      try {
        return String.fromCharCode(parseInt(num, 10));
      } catch {
        return "";
      }
    })
    .replace(/&amp;/gi, "&");
}

function getXmlAttribute(attrs: string, name: string): string {
  const match = attrs.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"),
  );
  if (!match) return "";
  return decodeXmlAttribute(match[1] ?? match[2] ?? "").trim();
}

function isLikelyImageUrl(raw: string): boolean {
  const lower = (raw || "").toLowerCase();
  if (!lower || /^data:/i.test(lower)) return false;
  if (
    /(?:logo|avatar|favicon|sprite|banner|advert|spinner|placeholder|dflazy|loading\.(?:gif|png|svg))/.test(
      lower,
    )
  ) {
    return false;
  }
  if (/\.svg(?:[?#]|$)/.test(lower)) return false;
  return true;
}

async function fetchHtml(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext,
  accept = HTML_HEADERS.Accept,
  timeout = 12000,
): Promise<string> {
  const res = await retryRequest(
    () =>
      providerContext.axios.get(url, {
        headers: {
          ...providerContext.commonHeaders,
          ...HTML_HEADERS,
          Accept: accept,
          Referer: `${BASE_URL}/`,
        },
        signal,
        timeout,
      }),
    { signal, retries: 1 },
  );
  const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
  if (!html.trim()) throw new Error(`MultPorn returned an empty response for ${url}`);
  return html;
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
    const firstHtml = await fetchHtml(fullUrl, signal, providerContext);
    const pages: any[] = [];
    const seen = new Set<string>();
    let xmlError: any = null;

    const addPage = (rawUrl: string): void => {
      if (!rawUrl) return;
      const imageUrl = resolveUrl(rawUrl, BASE_URL);
      if (
        !isLikelyImageUrl(imageUrl) ||
        isWebRootUrl(imageUrl) ||
        seen.has(imageUrl)
      ) {
        return;
      }
      seen.add(imageUrl);
      const idx = pages.length;
      pages.push({
        index: idx,
        server: `Page ${idx + 1}`,
        link: imageUrl,
        imageUrl,
        type: "image",
        headers: { ...PAGE_HEADERS },
      });
    };

    const extractFromHtml = async (
      pageHtml: string,
      pageUrl: string,
      allowSeriesFollow: boolean,
      depth = 0,
    ): Promise<void> => {
      const xmlMatch =
        pageHtml.match(/configUrl["']?\s*[:=]\s*["']([^"']+)["']/i) ||
        pageHtml.match(/configUrl["']?[^>]*\bvalue=["']([^"']+)["']/i) ||
        pageHtml.match(
          /["']((?:\\?\/juicebox\\?\/xml\\?\/field\\?\/node\\?\/\d+\\?\/field_\w+\\?\/full[^"']*))["']/i,
        ) ||
        pageHtml.match(/["']((?:\\?\/)?juicebox(?:\\?\/)[^"']+\.xml[^"']*)["']/i);

      if (xmlMatch) {
        const xmlPath = xmlMatch[1].replace(/\\\//g, "/");
        const xmlUrl = resolveUrl(xmlPath, BASE_URL);
        try {
          const xmlText = await fetchHtml(
            xmlUrl,
            signal,
            providerContext,
            "application/xml, text/xml, */*",
            10000,
          );
          const imageTagRegex = /<image\b([^>]*)>/gi;
          let tagMatch: RegExpExecArray | null;
          while ((tagMatch = imageTagRegex.exec(xmlText)) !== null) {
            const attrs = tagMatch[1];
            const large = getXmlAttribute(attrs, "largeImageURL");
            const image = getXmlAttribute(attrs, "imageURL");
            const linkUrl = getXmlAttribute(attrs, "linkURL");
            // linkURL is often a click-through page, so only use it when it
            // actually looks like an image and no full-size image URL exists.
            const candidate =
              large ||
              image ||
              (/\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(linkUrl) ? linkUrl : "");
            if (candidate) addPage(candidate);
          }
        } catch (error) {
          if (isAbortError(error, signal)) throw error;
          xmlError = error;
          console.warn(`[MultPorn] Juicebox XML fetch failed for ${xmlUrl}:`, (error as any)?.message || error);
        }
      }

      if (pages.length === 0) {
        const $ = providerContext.cheerio.load(pageHtml);
        $(
          ".gallery-item img, .field-name-field-images img, .field-name-field-com-pages img, .field-name-field-img img, .node-comics .content img",
        ).each((_, el) => {
          const $el = $(el);
          const parentHref = $el.closest("a").attr("href")?.trim() || "";
          let raw =
            (/\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i.test(parentHref) ? parentHref : "") ||
            pickImageSource($el);
          if (!raw || !isLikelyImageUrl(raw)) return;
          addPage(raw);
        });
      }

      // If still empty and this is a series page, follow the first allowed
      // sub-comic link once (absolute links included).
      if (pages.length === 0 && allowSeriesFollow && depth === 0) {
        const $ = providerContext.cheerio.load(pageHtml);
        let firstSubUrl = "";
        $(
          "table.views-view-grid td strong a, table.views-view-grid td a, .views-row strong a, .views-row a, .view-content a, .field-name-field-comics a",
        ).each((_, el) => {
          if (firstSubUrl) return;
          const candidate = normalizeMultpornLink($(el).attr("href")?.trim() || "");
          if (candidate && candidate !== pageUrl) firstSubUrl = candidate;
        });
        if (firstSubUrl) {
          const subHtml = await fetchHtml(firstSubUrl, signal, providerContext);
          await extractFromHtml(subHtml, firstSubUrl, false, depth + 1);
        }
      }
    };

    await extractFromHtml(firstHtml, fullUrl, true);

    if (pages.length === 0) {
      if (xmlError) {
        throw new Error(
          `No pages found on MultPorn page ${fullUrl}; Juicebox XML failed: ${xmlError?.message || xmlError}`,
        );
      }
      throw new Error(`No reader pages found on MultPorn page ${fullUrl}`);
    }
    return pages;
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("MultPorn", "getStream", error);
  }
}

export const getPages = getStream;
