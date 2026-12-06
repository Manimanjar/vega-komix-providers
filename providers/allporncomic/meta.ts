import { Info, Link, ProviderContext } from "../types";
import { BASE_URL, BROWSER_HEADERS, cleanThumbnailUrl, fetchWithWafFallback } from "./posts";

export async function getMeta({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const html = await fetchWithWafFallback(link, providerContext, undefined, true);
  const $ = providerContext.cheerio.load(html);

  const title =
    $(".post-title h1").first().text().trim() ||
    $("h1").first().text().trim() ||
    $('meta[property="og:title"]').attr("content")?.split("-")[0]?.trim() ||
    "AllPornComic Title";

  const rawImage =
    $(".summary_image img").attr("data-src") ||
    $(".summary_image img").attr("data-lazy-src") ||
    $(".summary_image img").attr("src") ||
    $('meta[property="og:image"]').attr("content") ||
    "";
  const image = cleanThumbnailUrl(rawImage);

  const synopsis =
    $(".description-summary p, .summary__content p, .manga-excerpt p")
      .map((_, el) => $(el).text().trim())
      .get()
      .filter(Boolean)
      .join("\n\n") ||
    $('meta[name="description"]').attr("content") ||
    "Read this comic on AllPornComic.";

  const author =
    $(".author-content a").first().text().trim() ||
    $(".artist-content a").first().text().trim() ||
    "AllPornComic";

  const status = $(".post-status .summary-content").first().text().trim();

  // Rating & views (user, 2026-11-18): Madara shows the score in
  // .score (same class as the list cards) and the view count in the
  // summary's Views row. Views may use K/M suffixes (e.g. "1.2K").
  let rating: string | undefined;
  const scoreText = $(".post-rating .score, .summary_content .score, .score")
    .first()
    .text()
    .trim();
  const scoreNum = scoreText ? parseFloat(scoreText) : NaN;
  if (Number.isFinite(scoreNum) && scoreNum > 0) {
    rating = String(Math.round(scoreNum * 10) / 10);
  }
  let views: number | undefined;
  $(".post-content_item, .summary_content .post-content_item, .post-content .post-content_item").each((_, el) => {
    if (views != null) return;
    const t = $(el).text().replace(/\s+/g, " ").trim();
    const m = t.match(/views?\s*:?\s*([\d,.]+)\s*([kKmM]?)\b/i);
    if (!m) return;
    let n = parseFloat(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) return;
    const suffix = (m[2] || "").toUpperCase();
    if (suffix === "K") n *= 1000;
    else if (suffix === "M") n *= 1000000;
    views = Math.round(n);
  });

  const tagSet = new Set<string>();
  $(".genres-content a, .tags-content a").each((_, el) => {
    const t = $(el).text().trim();
    if (t) tagSet.add(t);
  });
  const tags = Array.from(tagSet);

  // Extract chapters from list
  const chapters: { id?: string; title: string; link: string; chapterNumber?: number }[] = [];
  const seenChapterLinks = new Set<string>();

  $("li.wp-manga-chapter a, .wp-manga-chapter a, .version-chap li a, .listing-chapters_wrap a").each((_, el) => {
    const chapLink = $(el).attr("href")?.trim();
    const chapTitle = $(el).text().trim();

    if (chapLink && !seenChapterLinks.has(chapLink)) {
      seenChapterLinks.add(chapLink);
      chapters.push({
        title: chapTitle || `Chapter ${chapters.length + 1}`,
        link: chapLink,
      });
    }
  });

  // If no chapters found in initial HTML, try AJAX endpoint using manga postId
  if (chapters.length === 0) {
    const holderId = $("#manga-chapters-holder").attr("data-id")?.trim();
    const inputId = $('input#wp-manga-post-id, input[name="wp-manga-post-id"]').val();
    const shortlink = $('link[rel="shortlink"]').attr("href") || "";
    const shortlinkMatch = shortlink.match(/[?&]p=(\d+)/);
    const htmlMatch = html.match(/id=["']manga-chapters-holder["'][^>]*data-id=["'](\d+)["']/i) || html.match(/manga_id\s*:\s*(\d+)/i);
    const postId = holderId || (inputId ? String(inputId).trim() : "") || (shortlinkMatch ? shortlinkMatch[1] : "") || (htmlMatch ? htmlMatch[1] : "");

    if (postId) {
      try {
        const ajaxRes = await providerContext.axios.post(
          `${BASE_URL}/wp-admin/admin-ajax.php`,
          `action=manga_get_chapters&manga=${encodeURIComponent(postId)}`,
          {
            headers: {
              ...BROWSER_HEADERS,
              ...providerContext.commonHeaders,
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              Referer: link,
            },
            timeout: 10000,
          }
        );

        if (ajaxRes && ajaxRes.data) {
          const ajaxHtml = typeof ajaxRes.data === "string" ? ajaxRes.data : String(ajaxRes.data);
          const ajax$ = providerContext.cheerio.load(ajaxHtml);
          ajax$("li.wp-manga-chapter a, .wp-manga-chapter a, .version-chap li a, .listing-chapters_wrap a").each((_, el) => {
            const chapLink = ajax$(el).attr("href")?.trim();
            const chapTitle = ajax$(el).text().trim();

            if (chapLink && !seenChapterLinks.has(chapLink)) {
              seenChapterLinks.add(chapLink);
              chapters.push({
                title: chapTitle || `Chapter ${chapters.length + 1}`,
                link: chapLink,
              });
            }
          });
        }
      } catch (err) {
        console.warn("AllPornComic AJAX chapters fetch error:", err);
      }
    }
  }

  // Chapters on Madara are listed descending (latest first). Reverse to ascending reading order.
  let sortedChapters: { id?: string; title: string; link: string; chapterNumber?: number }[] = [];
  if (chapters.length > 0) {
    sortedChapters = [...chapters].reverse();
  } else {
    // If comic has only 1 merged gallery or returns 0 chapter links, return single chapter entry
    sortedChapters = [
      {
        id: "1",
        title: title,
        chapterNumber: 1,
        link: link,
      },
    ];
  }

  const directLinks = sortedChapters.map((ch, idx) => ({
    title: ch.title || `Chapter ${idx + 1}`,
    link: ch.link,
    chapterNumber: ch.chapterNumber ?? (idx + 1),
    type: "comic" as const,
  }));

  const linkList: Link[] = [
    {
      title: "Chapters",
      directLinks,
    },
  ];

  return {
    title,
    image,
    poster: image,
    cover: image,
    synopsis,
    imdbId: "",
    type: "comic",
    author,
    tags,
    status,
    rating,
    views,
    totalChapters: directLinks.length,
    linkList,
  };
}
