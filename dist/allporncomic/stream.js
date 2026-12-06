// @vega-provider allporncomic
// @vega-version 1.3.0
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropSymbols = Object.getOwnPropertySymbols;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __propIsEnum = Object.prototype.propertyIsEnumerable;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __spreadValues = (a, b) => {
  for (var prop in b || (b = {}))
    if (__hasOwnProp.call(b, prop))
      __defNormalProp(a, prop, b[prop]);
  if (__getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(b)) {
      if (__propIsEnum.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    }
  return a;
};
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// providers/allporncomic/stream.ts
var stream_exports = {};
__export(stream_exports, {
  getPages: () => getPages,
  getStream: () => getStream
});


// providers/cleanImage.ts
function cleanHighResImageUrl(url) {
  if (!url) return "";
  let clean = url.trim();
  const lower = clean.toLowerCase();
  if (lower.includes("dflazy") || lower.includes("1x1") || lower.endsWith(".svg") || lower.includes("spinner") || lower.includes("loading")) {
    return "";
  }
  clean = clean.replace(/-scaled(?:-\d+x\d+)?(\.[a-zA-Z0-9]+)(\?|$)/i, "$1$2");
  clean = clean.replace(/-\d+x\d+(\.[a-zA-Z0-9]+)(\?|$)/i, "$1$2");
  try {
    const isProtocolRelative = clean.startsWith("//");
    const testUrl = isProtocolRelative ? `https:${clean}` : clean;
    if (testUrl.startsWith("http://") || testUrl.startsWith("https://")) {
      const parsed = new URL(testUrl);
      const paramsToRemove = [
        "resize",
        "w",
        "width",
        "h",
        "height",
        "quality",
        "q",
        "strip",
        "fit",
        "crop",
        "max-width",
        "max-height",
        "zoom"
      ];
      let removedAny = false;
      for (const p of paramsToRemove) {
        if (parsed.searchParams.has(p)) {
          parsed.searchParams.delete(p);
          removedAny = true;
        }
      }
      if (parsed.searchParams.get("format") === "webp" && (removedAny || parsed.hostname.includes("wp.com") || parsed.hostname.includes("wordpress.com") || parsed.hostname.includes("i0.wp.com") || parsed.hostname.includes("i1.wp.com") || parsed.hostname.includes("i2.wp.com"))) {
        parsed.searchParams.delete("format");
        removedAny = true;
      }
      if (removedAny) {
        const searchStr = parsed.searchParams.toString();
        const base = `${parsed.origin}${parsed.pathname}`;
        clean = isProtocolRelative ? `${base.replace(/^https?:/, "")}${searchStr ? `?${searchStr}` : ""}` : `${base}${searchStr ? `?${searchStr}` : ""}`;
      }
    }
  } catch (e) {
    clean = clean.replace(
      /([?&])(?:resize|w|width|h|height|quality|q|format|strip)=[^&#]*/gi,
      "$1"
    );
    clean = clean.replace(/[?&]+$/, "").replace(/\?&/, "?");
  }
  return clean.trim();
}
__name(cleanHighResImageUrl, "cleanHighResImageUrl");
function cleanThumbnailUrl(url) {
  return cleanHighResImageUrl(url);
}
__name(cleanThumbnailUrl, "cleanThumbnailUrl");

// providers/allporncomic/posts.ts
var BASE_URL = "https://allporncomic.com";
var BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${BASE_URL}/`
};
function fetchWithWafFallback(targetUrl, providerContext, signal, allowWafDialog = false) {
  return __async(this, null, function* () {
    var _a;
    const fullUrl = targetUrl.startsWith("http") ? targetUrl : `${BASE_URL}${targetUrl.startsWith("/") ? "" : "/"}${targetUrl}`;
    const isCfChallenge = /* @__PURE__ */ __name((html) => !html || html.includes("cf-browser-verification") || html.includes("challenge-running") || html.includes("Just a moment...") || html.includes("Enable JavaScript and cookies to continue"), "isCfChallenge");
    const solveAndRetry = /* @__PURE__ */ __name(() => __async(this, null, function* () {
      if (!providerContext.openWebView) {
        throw new Error("Cloudflare verification required");
      }
      const solved = yield providerContext.openWebView(fullUrl, {
        title: "Verifying AllPornComic Access...",
        description: "Please complete the verification challenge to continue.",
        headers: BROWSER_HEADERS,
        waitForCookie: "cf_clearance",
        timeoutMs: 45e3
      });
      const solvedHtml = typeof (solved == null ? void 0 : solved.data) === "string" ? solved.data : "";
      if (solvedHtml && !isCfChallenge(solvedHtml)) {
        return solvedHtml;
      }
      const retryRes = yield providerContext.axios.get(fullUrl, {
        headers: __spreadValues(__spreadValues(__spreadValues(__spreadValues({}, BROWSER_HEADERS), providerContext.commonHeaders), (solved == null ? void 0 : solved.userAgent) ? { "User-Agent": solved.userAgent } : {}), (solved == null ? void 0 : solved.cookies) ? { Cookie: solved.cookies } : {}),
        signal,
        timeout: 1e4
      });
      return typeof retryRes.data === "string" ? retryRes.data : String(retryRes.data);
    }), "solveAndRetry");
    try {
      const res = yield providerContext.axios.get(fullUrl, {
        headers: __spreadValues(__spreadValues({}, BROWSER_HEADERS), providerContext.commonHeaders),
        signal,
        timeout: 9e3
      });
      const html = typeof res.data === "string" ? res.data : String(res.data);
      if (isCfChallenge(html) && allowWafDialog && providerContext.openWebView) {
        return yield solveAndRetry();
      }
      return html;
    } catch (err) {
      const status = (_a = err == null ? void 0 : err.response) == null ? void 0 : _a.status;
      const noResponse = !(err == null ? void 0 : err.response);
      if ((status === 403 || status === 503 || noResponse) && allowWafDialog && providerContext.openWebView) {
        return yield solveAndRetry();
      }
      throw err;
    }
  });
}
__name(fetchWithWafFallback, "fetchWithWafFallback");

// providers/allporncomic/stream.ts
function getStream(_0) {
  return __async(this, arguments, function* ({
    link,
    signal,
    providerContext
  }) {
    var _a;
    const html = yield fetchWithWafFallback(link, providerContext, signal, true);
    const $ = providerContext.cheerio.load(html);
    const pages = [];
    const seenUrls = /* @__PURE__ */ new Set();
    const imageSelectors = [
      ".reading-content img",
      ".page-break img",
      ".entry-content img",
      "div.text-left img",
      ".wp-manga-chapter-img"
    ].join(", ");
    const parseImages = /* @__PURE__ */ __name(($doc) => {
      $doc(imageSelectors).each((_, el) => {
        const rawSrc = ($doc(el).attr("data-full-url") || $doc(el).attr("data-orig-file") || $doc(el).attr("data-original") || $doc(el).attr("data-src") || $doc(el).attr("data-lazy-src") || $doc(el).attr("src") || "").trim();
        if (!rawSrc) return;
        const lower = rawSrc.toLowerCase();
        if (lower.includes("1x1") || lower.includes("gravatar") || lower.includes("logo") || lower.includes("dflazy.jpg") || lower.endsWith(".svg") || lower.includes("spinner") || lower.includes("loading")) {
          return;
        }
        const cleanSrc = cleanThumbnailUrl(rawSrc);
        if (!cleanSrc || seenUrls.has(cleanSrc)) return;
        seenUrls.add(cleanSrc);
        const fullUrl = cleanSrc.startsWith("//") ? `https:${cleanSrc}` : cleanSrc.startsWith("http") ? cleanSrc : `${BASE_URL}${cleanSrc.startsWith("/") ? "" : "/"}${cleanSrc}`;
        pages.push({
          index: pages.length,
          imageUrl: fullUrl,
          headers: {
            Referer: `${BASE_URL}/`,
            Origin: BASE_URL,
            "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
          }
        });
      });
    }, "parseImages");
    parseImages($);
    if (pages.length === 0) {
      const firstChapterHref = (_a = $(
        "li.wp-manga-chapter a, .wp-manga-chapter a, .version-chap li a, .listing-chapters_wrap a"
      ).first().attr("href")) == null ? void 0 : _a.trim();
      if (firstChapterHref && firstChapterHref !== link) {
        const chHtml = yield fetchWithWafFallback(firstChapterHref, providerContext, signal, true);
        parseImages(providerContext.cheerio.load(chHtml));
      }
    }
    return pages.map((page, index) => ({
      index,
      server: `AllPornComic Page ${index + 1}`,
      link: page.imageUrl,
      imageUrl: page.imageUrl,
      type: "image",
      headers: page.headers
    }));
  });
}
__name(getStream, "getStream");
var getPages = getStream;
exports.getPages = getPages;
exports.getStream = getStream;
// Annotate the CommonJS export names for ESM import in node:
