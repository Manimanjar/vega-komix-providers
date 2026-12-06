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

  const $ = providerContext.cheerio.load(res.data);
  const title = $(".gallery_right h1").first().text().trim() || $("h1").first().text().trim() || "Comic Gallery";
  const imgEl = $(".gallery_left img, .cover_div img").first();
  let image = imgEl.attr("data-src") || imgEl.attr("src") || "";
  if (image.startsWith("//")) image = "https:" + image;
  else if (image.startsWith("/")) image = `${BASE_URL}${image}`;

  const author =
    $(".artists a, .groups a")
      .first()
      .clone()
      .find(".t_badge")
      .remove()
      .end()
      .text()
      .trim() || undefined;

  const tagSet = new Set<string>();
  $(
    ".tags a, .categories a, .parodies a, .characters a, .tag_list li a, .tag_btn",
  ).each((_, el) => {
    const $el = $(el);
    const t = $el.clone().find(".t_badge").remove().end().text().trim();
    if (t) tagSet.add(t);
  });
  const tags = Array.from(tagSet);

  return {
    title,
    image,
    poster: image,
    cover: image,
    synopsis: `Full comic gallery from ${title}.`,
    imdbId: fullUrl,
    type: "comic",
    author,
    tags: tags.length > 0 ? tags : ["Doujinshi", "Manga"],
    totalChapters: 1,
    linkList: [
      {
        title: "Chapters",
        directLinks: [
          {
            id: "1",
            title: title,
            chapterNumber: 1,
            link: fullUrl,
            type: "comic",
          },
        ],
      },
    ],
    chapters: [
      {
        id: "1",
        title: title,
        chapterNumber: 1,
        link: fullUrl,
      },
    ],
    episodes: [
      {
        id: "1",
        title: title,
        chapterNumber: 1,
        link: fullUrl,
      },
    ],
  };
}
