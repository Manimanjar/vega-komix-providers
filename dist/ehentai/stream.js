// @vega-provider ehentai
// @vega-version 1.4.0
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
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

// providers/ehentai/stream.ts
var stream_exports = {};
__export(stream_exports, {
  getPages: () => getPages,
  getStream: () => getStream
});


// providers/ehentai/posts.ts
var BASE_URL = "https://e-hentai.org";

// providers/ehentai/stream.ts
var DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
function getStream(_0) {
  return __async(this, arguments, function* ({
    link,
    signal,
    providerContext
  }) {
    const fullUrl = link.startsWith("http") ? link : `${BASE_URL}${link.startsWith("/") ? "" : "/"}${link}`;
    const res = yield providerContext.axios.get(fullUrl, {
      headers: {
        "User-Agent": DESKTOP_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: `${BASE_URL}/`
      },
      signal,
      timeout: 15e3
    });
    const $ = providerContext.cheerio.load(res.data);
    const viewerLinks = [];
    $("#gdt a, .gdtm a, .gdtl a").each((_, el) => {
      const href = $(el).attr("href");
      if (href && href.includes("/s/")) {
        viewerLinks.push(href);
      }
    });
    const pages = [];
    const maxPages = Math.min(viewerLinks.length, 120);
    const batchSize = 8;
    for (let i = 0; i < maxPages; i += batchSize) {
      const chunk = viewerLinks.slice(i, i + batchSize);
      const results = yield Promise.allSettled(
        chunk.map((vLink, idxInChunk) => __async(this, null, function* () {
          const pageIndex = i + idxInChunk;
          const pageRes = yield providerContext.axios.get(vLink, {
            headers: {
              "User-Agent": DESKTOP_UA,
              Referer: fullUrl
            },
            timeout: 12e3
          });
          const page$ = providerContext.cheerio.load(pageRes.data);
          const imgSrc = page$("#img").attr("src");
          return { pageIndex, imgSrc };
        }))
      );
      for (const r of results) {
        if (r.status === "fulfilled" && r.value.imgSrc) {
          pages.push({
            index: r.value.pageIndex,
            server: `Page ${r.value.pageIndex + 1}`,
            link: r.value.imgSrc,
            imageUrl: r.value.imgSrc,
            type: "image",
            headers: {
              Referer: fullUrl,
              "User-Agent": DESKTOP_UA
            }
          });
        }
      }
    }
    pages.sort((a, b) => a.index - b.index);
    return pages;
  });
}
__name(getStream, "getStream");
var getPages = getStream;
exports.getPages = getPages;
exports.getStream = getStream;
// Annotate the CommonJS export names for ESM import in node:
