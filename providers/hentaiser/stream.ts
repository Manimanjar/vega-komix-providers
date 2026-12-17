import { ProviderContext } from "../types";
import { BASE_API, APP_URL, extractGid } from "./posts";
import { isWebRootUrl, parseJsonResponse, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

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
}): Promise<any[]> {
  try {
    const gid = extractGid(link);
    if (!gid) throw new Error(`Invalid Hentaiser comic link: ${link}`);
    const url = `${BASE_API}/books/${gid}/pages`;

    const res = await retryRequest(
      () =>
        providerContext.axios.get(url, {
          headers: {
            ...providerContext.commonHeaders,
            Accept: "application/json, text/plain, */*",
            Origin: APP_URL,
            Referer: `${APP_URL}/`,
            "User-Agent":
              "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );

    const data = parseJsonResponse(res.data, `Hentaiser pages ${gid}`);
    const host = typeof data?.host === "string" ? data.host : "https://media.hentaiser.app";
    const rawPages = Array.isArray(data?.pages) ? data.pages : [];

    if (rawPages.length === 0) {
      throw new Error(`No pages returned for Hentaiser comic ${gid}`);
    }

    const headers = {
      Referer: `${APP_URL}/`,
      Origin: APP_URL,
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
    };

    return rawPages.map((pagePath: any, index: number) => {
      const rawPath = typeof pagePath === "string" ? pagePath : pagePath?.path || "";
      const imageUrl = resolveUrl(rawPath, host);
      if (
        !String(rawPath).trim() ||
        /^\/+$/.test(String(rawPath).trim()) ||
        !/^https?:\/\//i.test(imageUrl) ||
        isWebRootUrl(imageUrl)
      ) {
        throw new Error(`Hentaiser comic ${gid} page ${index + 1} has an invalid image path`);
      }
      return {
        index,
        server: `Hentaiser Page ${index + 1}`,
        link: imageUrl,
        imageUrl,
        type: "image",
        headers,
      };
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("Hentaiser", "getStream", error);
  }
}

export const getPages = getStream;
