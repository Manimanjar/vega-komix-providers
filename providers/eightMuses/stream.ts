import { PageImage, ProviderContext } from "../types";
import { BASE_URL, COMMON_HEADERS } from "./posts";
import { resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

const MAX_GALLERY_PAGES = 10000;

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
    const idMatch = fullUrl.match(/\/g\/(\d+)/);
    if (!idMatch) throw new Error(`Invalid 8Muses gallery link: ${link}`);
    const id = idMatch[1];

    let totalPages = 0;
    try {
      const urlObj = new URL(fullUrl);
      const rawPages = urlObj.searchParams.get("pages");
      if (rawPages != null && rawPages.trim() !== "") {
        if (!/^\d+$/.test(rawPages.trim())) {
          throw new Error(`Invalid 8Muses pages parameter: ${rawPages}`);
        }
        totalPages = parseInt(rawPages.trim(), 10);
      }
    } catch (error: any) {
      if (error?.message?.startsWith("Invalid 8Muses")) throw error;
      throw new Error(`Invalid 8Muses URL: ${link}`);
    }

    // If pages not passed in query, fetch details page to read the real count.
    if (!totalPages || totalPages <= 0) {
      const res = await retryRequest(
        () =>
          providerContext.axios.get(fullUrl, {
            headers: {
              ...COMMON_HEADERS,
              ...providerContext.commonHeaders,
            },
            signal,
            timeout: 15000,
          }),
        { signal, retries: 1 },
      );
      const html = typeof res.data === "string" ? res.data : String(res.data ?? "");
      if (!html.trim()) throw new Error(`8Muses returned an empty gallery page for ${fullUrl}`);
      const jsonPagesMatch = html.match(/"pages"\s*:\s*(\d+)/i);
      if (jsonPagesMatch) {
        totalPages = parseInt(jsonPagesMatch[1], 10);
      } else {
        const textMatch = html.match(/(\d+)\s+pages?/i);
        if (textMatch) totalPages = parseInt(textMatch[1], 10);
      }
    }

    if (!Number.isSafeInteger(totalPages) || totalPages <= 0) {
      throw new Error(`Could not determine the page count for 8Muses gallery ${id}`);
    }
    if (totalPages > MAX_GALLERY_PAGES) {
      throw new Error(`Unreasonable 8Muses gallery page count: ${totalPages}`);
    }

    const pages: PageImage[] = [];
    for (let i = 1; i <= totalPages; i++) {
      pages.push({
        index: i - 1,
        imageUrl: resolveUrl(`${BASE_URL}/api/legacy-media/${id}/${i}`, BASE_URL),
        headers: {
          Referer: `${BASE_URL}/`,
          Origin: BASE_URL,
          "User-Agent": COMMON_HEADERS["User-Agent"],
        },
      });
    }

    return pages.map((page, index) => ({
      index: page.index,
      server: `8Muses Page ${index + 1}`,
      link: page.imageUrl,
      imageUrl: page.imageUrl,
      type: "image",
      headers: page.headers,
    }));
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("8Muses", "getStream", error);
  }
}

export const getPages = getStream;
