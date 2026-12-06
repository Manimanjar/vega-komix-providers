// @vega-provider multporn
// @vega-version 1.4.0
"use strict";
var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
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
var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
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

// providers/multporn/stream.ts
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

// providers/multporn/posts.ts
var BASE_URL = "https://multporn.net";

// providers/multporn/stream.ts
function getStream(_0) {
  return __async(this, arguments, function* ({
    link,
    signal,
    providerContext
  }) {
    const fullUrl = link.startsWith("http") ? link : `${BASE_URL}${link.startsWith("/") ? "" : "/"}${link}`;
    const res = yield providerContext.axios.get(fullUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: `${BASE_URL}/`
      },
      signal,
      timeout: 15e3
    });
    const html = res.data;
    const pages = [];
    const seen = /* @__PURE__ */ new Set();
    const extractFromHtml = /* @__PURE__ */ __name((pageHtml, pageUrl, allowSeriesFollow) => __async(this, null, function* () {
      var _a;
      const xmlMatch = pageHtml.match(/configUrl["']?\s*[:=]\s*["']([^"']+)["']/i) || pageHtml.match(/["']((?:\\?\/juicebox\\?\/xml\\?\/field\\?\/node\\?\/\d+\\?\/field_\w+\\?\/full[^"']*))["']/i);
      if (xmlMatch) {
        const xmlPath = xmlMatch[1].replace(/\\\//g, "/");
        const xmlUrl = xmlPath.startsWith("http") ? xmlPath : `${BASE_URL}${xmlPath.startsWith("/") ? "" : "/"}${xmlPath}`;
        try {
          const xmlRes = yield providerContext.axios.get(xmlUrl, {
            headers: __spreadProps(__spreadValues({}, providerContext.commonHeaders), {
              "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
              Accept: "application/xml, text/xml, */*",
              Referer: pageUrl
            }),
            signal,
            timeout: 1e4
          });
          const xmlText = typeof xmlRes.data === "string" ? xmlRes.data : String(xmlRes.data);
          const imageTagRegex = /<image\b([^>]*)>/gi;
          let tagMatch;
          while ((tagMatch = imageTagRegex.exec(xmlText)) !== null) {
            const attrs = tagMatch[1];
            const linkMatch = attrs.match(/\blinkURL="([^"]+)"/i);
            const imageMatch = attrs.match(/\bimageURL="([^"]+)"/i);
            let imgUrl = ((linkMatch == null ? void 0 : linkMatch[1]) || (imageMatch == null ? void 0 : imageMatch[1]) || "").trim();
            if (!imgUrl) continue;
            if (imgUrl.startsWith("//")) imgUrl = "https:" + imgUrl;
            else if (imgUrl.startsWith("/")) imgUrl = `${BASE_URL}${imgUrl}`;
            imgUrl = cleanHighResImageUrl(imgUrl) || imgUrl;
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
                  "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
                }
              });
            }
          }
        } catch (e) {
        }
      }
      if (pages.length === 0) {
        const $ = providerContext.cheerio.load(pageHtml);
        $(
          ".jb-idx-thb img, .gallery-item img, .field-name-field-images img, .field-name-field-com-pages img, .field-name-field-img img, .node-comics .content img"
        ).each((_, el) => {
          let raw = $(el).attr("data-full-url") || $(el).attr("data-original") || $(el).attr("data-src") || $(el).attr("src") || "";
          if (!raw || raw.includes("logo") || raw.endsWith(".svg")) return;
          if (raw.startsWith("//")) raw = "https:" + raw;
          else if (raw.startsWith("/")) raw = `${BASE_URL}${raw}`;
          raw = cleanHighResImageUrl(raw);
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
                "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
              }
            });
          }
        });
        if (pages.length === 0 && allowSeriesFollow) {
          const firstSubHref = (_a = $("table.views-view-grid td strong a, table.views-view-grid td a").first().attr("href")) == null ? void 0 : _a.trim();
          if (firstSubHref && /^\/(comics|hentai_manga|pictures)\//.test(firstSubHref)) {
            const subUrl = firstSubHref.startsWith("http") ? firstSubHref : `${BASE_URL}${firstSubHref.startsWith("/") ? "" : "/"}${firstSubHref}`;
            if (subUrl !== pageUrl) {
              try {
                const subRes = yield providerContext.axios.get(subUrl, {
                  headers: __spreadProps(__spreadValues({}, providerContext.commonHeaders), {
                    "User-Agent": "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    Referer: pageUrl
                  }),
                  signal,
                  timeout: 1e4
                });
                yield extractFromHtml(String(subRes.data), subUrl, false);
              } catch (e) {
              }
            }
          }
        }
      }
    }), "extractFromHtml");
    yield extractFromHtml(typeof html === "string" ? html : String(html), fullUrl, true);
    return pages;
  });
}
__name(getStream, "getStream");
var getPages = getStream;
exports.getPages = getPages;
exports.getStream = getStream;
// Annotate the CommonJS export names for ESM import in node:
