import { ProviderContext } from "../types";
import { BASE_URL } from "./posts";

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
  const fullUrl = link.startsWith("http") ? link : `${BASE_URL}${link.startsWith("/") ? "" : "/"}${link}`;
  const res = await providerContext.axios.get(fullUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Referer: `${BASE_URL}/`,
    },
    signal,
    timeout: 15000,
  });

  const html = res.data;
  const pages: any[] = [];
  const seen = new Set<string>();

  const extractFromHtml = async (pageHtml: string, pageUrl: string, allowSeriesFollow: boolean) => {
    const xmlMatch =
      pageHtml.match(/configUrl["']?\s*[:=]\s*["']([^"']+)["']/i) ||
      pageHtml.match(/["']((?:\\?\/juicebox\\?\/xml\\?\/field\\?\/node\\?\/\d+\\?\/field_\w+\\?\/full[^"']*))["']/i);

    if (xmlMatch) {
      const xmlPath = xmlMatch[1].replace(/\\\//g, "/");
      const xmlUrl = xmlPath.startsWith("http")
        ? xmlPath
        : `${BASE_URL}${xmlPath.startsWith("/") ? "" : "/"}${xmlPath}`;
      try {
        const xmlRes = await providerContext.axios.get(xmlUrl, {
          headers: {
            ...providerContext.commonHeaders,
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
            Accept: "application/xml, text/xml, */*",
            Referer: pageUrl,
          },
          signal,
          timeout: 10000,
        });

        const xmlText = typeof xmlRes.data === "string" ? xmlRes.data : String(xmlRes.data);
        const imageTagRegex = /<image\b([^>]*)>/gi;
        let tagMatch: RegExpExecArray | null;
        while ((tagMatch = imageTagRegex.exec(xmlText)) !== null) {
          const attrs = tagMatch[1];
          const linkM = attrs.match(/\blinkURL="([^"]+)"/i);
          const largeM = attrs.match(/\blargeImageURL="([^"]+)"/i);
          const imgM = attrs.match(/\bimageURL="([^"]+)"/i);
          let imgUrl = (linkM?.[1] || largeM?.[1] || imgM?.[1] || "").trim();
          if (!imgUrl) continue;
          if (imgUrl.startsWith("//")) imgUrl = "https:" + imgUrl;
          else if (imgUrl.startsWith("/")) imgUrl = `${BASE_URL}${imgUrl}`;

          if (!seen.has(imgUrl)) {
            seen.add(imgUrl);
            const idx = pages.length;
            pages.push({
              index: idx,
              server: `Page ${idx + 1}`,
              link: imgUrl,
              imageUrl: imgUrl,
              type: "image",
              headers: {
                Referer: `${BASE_URL}/`,
                "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
              },
            });
          }
        }
      } catch {}
    }

    if (pages.length === 0) {
      const $ = providerContext.cheerio.load(pageHtml);
      $(
        ".jb-idx-thb img, .gallery-item img, .field-name-field-images img, .field-name-field-com-pages img, .field-name-field-img img, .node-comics .content img",
      ).each((_, el) => {
        const parentHref = $(el).closest("a").attr("href")?.trim() || "";
        let raw =
          (/\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(parentHref) ? parentHref : "") ||
          $(el).attr("data-src") ||
          $(el).attr("data-original") ||
          $(el).attr("src") ||
          "";
        if (!raw || raw.includes("logo") || raw.endsWith(".svg")) return;
        if (raw.startsWith("//")) raw = "https:" + raw;
        else if (raw.startsWith("/")) raw = `${BASE_URL}${raw}`;
        if (raw && !seen.has(raw)) {
          seen.add(raw);
          const idx = pages.length;
          pages.push({
            index: idx,
            server: `Page ${idx + 1}`,
            link: raw,
            imageUrl: raw,
            type: "image",
            headers: {
              Referer: `${BASE_URL}/`,
              "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
            },
          });
        }
      });

      // If still empty and this is a series page, follow the first comic link
      if (pages.length === 0 && allowSeriesFollow) {
        const firstSubHref = $(
          "table.views-view-grid td strong a, table.views-view-grid td a, .views-row strong a, .views-row a",
        )
          .filter((_, el) => /^\/(?:(?:comics|hentai_manga|manga|hentai|pictures)\/|mp\d+)/.test($(el).attr("href")?.trim() || ""))
          .first()
          .attr("href")
          ?.trim();
        if (firstSubHref) {
          const subUrl = firstSubHref.startsWith("http")
            ? firstSubHref
            : `${BASE_URL}${firstSubHref.startsWith("/") ? "" : "/"}${firstSubHref}`;
          if (subUrl !== pageUrl) {
            try {
              const subRes = await providerContext.axios.get(subUrl, {
                headers: {
                  ...providerContext.commonHeaders,
                  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
                  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                  Referer: pageUrl,
                },
                signal,
                timeout: 10000,
              });
              await extractFromHtml(String(subRes.data), subUrl, false);
            } catch {}
          }
        }
      }
    }
  };

  await extractFromHtml(typeof html === "string" ? html : String(html), fullUrl, true);
  return pages;
}

export const getPages = getStream;
