import { Info, ProviderContext } from "../types";
import { BASE_API, APP_URL, extractGid } from "./posts";
import { parseJsonResponse, resolveUrl, retryRequest } from "../http";
import { throwProviderError } from "../providerErrors";

const COMMON_HEADERS = {
  Accept: "application/json, text/plain, */*",
  Origin: APP_URL,
  Referer: `${APP_URL}/`,
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
};

function parseTags(raw: any): string[] {
  const values: string[] = [];
  const add = (value: any) => {
    if (typeof value !== "string") return;
    for (const part of value.split("|")) {
      const trimmed = part.trim();
      if (trimmed) values.push(trimmed);
    }
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") add(item);
      else if (typeof item?.name === "string") add(item.name);
    }
  } else {
    add(raw);
  }
  return Array.from(new Set(values));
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
    const gid = extractGid(link);
    if (!gid) throw new Error(`Invalid Hentaiser comic link: ${link}`);
    const url = `${BASE_API}/books/${gid}`;

    const res = await retryRequest(
      () =>
        providerContext.axios.get(url, {
          headers: {
            ...providerContext.commonHeaders,
            ...COMMON_HEADERS,
          },
          signal,
          timeout: 15000,
        }),
      { signal, retries: 1 },
    );

    const data = parseJsonResponse(res.data, `Hentaiser book ${gid}`);
    if (!data || !data.gid) {
      throw new Error(`Failed to retrieve book metadata for gid: ${gid}`);
    }

    const title =
      typeof data.title === "string" && data.title.trim()
        ? data.title.trim()
        : "";
    if (!title) {
      throw new Error(`Hentaiser book ${gid} is missing a title`);
    }
    const host =
      typeof data.host === "string" && data.host.trim()
        ? data.host
        : "https://media.hentaiser.app";
    const image = data.cover ? resolveUrl(data.cover, host) : "";
    if (!image || !/^https?:\/\//i.test(image) || /^\/+$/.test(String(data.cover).trim())) {
      throw new Error(`Hentaiser book ${gid} is missing a cover image`);
    }

    const tagList = parseTags(data.tags);

    const synopsisParts = [
      data.description || null,
      data.lang ? `Language: ${String(data.lang).toUpperCase()}` : null,
      data.pages ? `Total Pages: ${data.pages}` : null,
      data.rates && data.rates !== "0.0" ? `Rating: ★ ${data.rates}` : null,
      data.views ? `Views: ${typeof data.views === "number" ? data.views.toLocaleString() : data.views}` : null,
    ].filter(Boolean);

    const synopsis =
      synopsisParts.join("\n\n") ||
      (data.pages ? `Comic containing ${data.pages} pages.` : "");

    const readPagesLink = `${BASE_API}/books/${gid}/pages`;

    return {
      title,
      image,
      poster: image,
      cover: image,
      synopsis,
      imdbId: gid,
      type: "comic",
      status: "COMPLETED",
      // Rating & views as proper fields too (user, 2026-11-18) so the
      // app shows them as badges next to the synopsis, not only inside
      // the synopsis text.
      rating: (() => {
        const r =
          typeof data.rates === "number"
            ? data.rates
            : parseFloat(String(data.rates ?? ""));
        return Number.isFinite(r) && r > 0
          ? String(Math.round(r * 10) / 10)
          : undefined;
      })(),
      views: typeof data.views === "number" ? data.views : undefined,
      totalChapters: 1,
      tags: tagList,
      linkList: [
        {
          title: "Full Comic",
          directLinks: [
            {
              title: `Read Complete Comic (${data.pages || "All"} Pages)`,
              link: readPagesLink,
            },
          ],
        },
      ],
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    throwProviderError("Hentaiser", "getMeta", error);
  }
}
