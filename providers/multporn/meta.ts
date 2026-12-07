import { Info, ProviderContext } from "../types";
import { BASE_URL } from "./posts";

export async function getMeta({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const fullUrl = link.startsWith("http") ? link : `${BASE_URL}${link.startsWith("/") ? "" : "/"}${link}`;
  const res = await providerContext.axios.get(fullUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Referer: `${BASE_URL}/`,
    },
    timeout: 15000,
  });

  const html = typeof res.data === "string" ? res.data : String(res.data);
  const $ = providerContext.cheerio.load(html);
  const title = $("#page-title, h1").first().text().trim() || "Comic Gallery";
  const imgEl = $(".field-name-field-images img, .field-items img, table.views-view-grid img").first();
  let image = imgEl.attr("src") || imgEl.attr("data-src") || "";
  if (image.startsWith("//")) image = "https:" + image;
  else if (image.startsWith("/")) image = `${BASE_URL}${image}`;

  const author =
    $(".field-name-field-author a").first().text().trim() ||
    $(".field-name-field-artist a").first().text().trim() ||
    undefined;

  const avgText = $(".fivestar-summary .average-rating span").first().text().trim();
  const avgNum = avgText ? parseFloat(avgText) : NaN;
  const rating =
    Number.isFinite(avgNum) && avgNum > 0
      ? String(Math.round(avgNum * 10) / 10)
      : undefined;

  const tagSet = new Set<string>();
  $(
    ".field-name-field-category a, .field-name-field-tags a, .field-name-field-user-tags a, .field-name-field-characters a, .field-name-field-com-group a",
  ).each((_, el) => {
    const t = $(el).text().trim();
    if (t) tagSet.add(t);
  });
  const tags = Array.from(tagSet);

  const hasJuicebox = /configUrl["']?\s*[:=]/i.test(html);
  const directLinks: {
    id: string;
    title: string;
    chapterNumber: number;
    link: string;
    type: "comic";
  }[] = [];

  if (!hasJuicebox) {
    const seenSubLinks = new Set<string>();
    const addSubLink = (a: any) => {
      const href = a.attr("href")?.trim() || "";
      if (!href || !/^\/(?:(?:comics|hentai_manga|manga|hentai|pictures)\/|mp\d+)/.test(href)) return;
      const subUrl = href.startsWith("http")
        ? href
        : `${BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
      if (subUrl === fullUrl || seenSubLinks.has(subUrl)) return;
      seenSubLinks.add(subUrl);
      const subTitle = a.text().trim() || `Chapter ${directLinks.length + 1}`;
      directLinks.push({
        id: String(directLinks.length + 1),
        title: subTitle,
        chapterNumber: directLinks.length + 1,
        link: subUrl,
        type: "comic",
      });
    };

    $("table.views-view-grid td, .views-row").each((_, el) => {
      const a =
        $(el).find("strong a").first().length > 0
          ? $(el).find("strong a").first()
          : $(el).find("a").first();
      addSubLink(a);
    });
  }

  if (directLinks.length === 0) {
    directLinks.push({
      id: "1",
      title: title,
      chapterNumber: 1,
      link: fullUrl,
      type: "comic",
    });
  }

  return {
    title,
    image,
    poster: image,
    cover: image,
    synopsis: `Read ${title} in full color.`,
    imdbId: fullUrl,
    type: "comic",
    author,
    rating,
    tags: tags.length > 0 ? tags : ["Western Comics"],
    totalChapters: directLinks.length,
    linkList: [
      {
        title: "Chapters",
        directLinks,
      },
    ],
    chapters: directLinks,
    episodes: directLinks,
  };
}
