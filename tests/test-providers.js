// @ts-nocheck
/**
 * Offline, deterministic provider regression suite.
 *
 * All HTTP traffic is mocked through providerContext; no live sites or
 * third-party network access are used. Run with `npm test` after `npm run build`.
 */
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { createProviderContext, createKvStore } = require("./provider-test-context");

const rootDir = path.join(__dirname, "..");
const manifest = JSON.parse(
  fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"),
);
const nonMangaProviders = manifest
  .map((entry) => entry.value)
  .filter((name) => name !== "mangadex");

function load(provider, moduleName) {
  const modulePath = path.join(rootDir, "dist", provider, `${moduleName}.js`);
  delete require.cache[require.resolve(modulePath)];
  return require(modulePath);
}

function abortError() {
  const error = new Error("canceled");
  error.name = "CanceledError";
  error.code = "ERR_CANCELED";
  return error;
}

function httpError(status, message = `HTTP ${status}`) {
  const error = new Error(message);
  error.response = { status, statusText: `Status ${status}`, config: {} };
  return error;
}

/**
 * Build a mocked providerContext. `handler({method, url, data, config})` must
 * return either raw data, an Axios-like `{data, status}` object, or throw.
 */
function createMockContext(handler, options = {}) {
  const calls = [];
  const openWebViewCalls = [];
  const kvStore = options.kvStore || createKvStore();

  const normalize = (result) => {
    if (result && typeof result === "object" && "data" in result) {
      return { status: 200, statusText: "OK", headers: {}, ...result };
    }
    return { status: 200, statusText: "OK", headers: {}, data: result };
  };

  const invoke = async (method, url, data, config = {}) => {
    calls.push({ method, url, data, config });
    if (config.signal && config.signal.aborted) throw abortError();
    const result = await handler({ method, url, data, config });
    return normalize(result);
  };

  const axios = {
    get: (url, config = {}) => invoke("get", url, undefined, config),
    post: (url, data, config = {}) => invoke("post", url, data, config),
  };

  const openWebView = async (url, opts) => {
    openWebViewCalls.push({ url, opts });
    if (options.openWebView) return options.openWebView(url, opts);
    throw new Error(`Unexpected openWebView call for ${url}`);
  };

  const providerContext = createProviderContext({
    axios,
    openWebView,
    kvStore,
    ...(options.commonHeaders ? { commonHeaders: options.commonHeaders } : {}),
  });

  return { providerContext, calls, openWebViewCalls, kvStore };
}

function assertRequests(ctx, signal) {
  for (const call of ctx.calls) {
    assert.ok(
      Number.isFinite(call.config.timeout) && call.config.timeout > 0,
      `Missing positive timeout on ${call.method} ${call.url}`,
    );
    if (signal) {
      assert.equal(
        call.config.signal,
        signal,
        `Request ${call.method} ${call.url} did not forward AbortSignal`,
      );
    }
  }
}

async function expectReject(fn, pattern) {
  let thrown = null;
  try {
    await fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, "Expected promise to reject");
  if (pattern) {
    assert.match(String(thrown.message || thrown), pattern);
  }
  return thrown;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ---------------------------------------------------------------------------
// Build / manifest / exports
// ---------------------------------------------------------------------------

test("dist manifest matches root manifest and every bundle is stamped", () => {
  const distManifest = JSON.parse(
    fs.readFileSync(path.join(rootDir, "dist", "manifest.json"), "utf8"),
  );
  assert.deepEqual(distManifest, manifest);

  for (const entry of manifest) {
    const dir = path.join(rootDir, "dist", entry.value);
    assert.ok(fs.existsSync(dir), `Missing dist folder for ${entry.value}`);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
    assert.ok(files.length > 0, `No bundles built for ${entry.value}`);
    for (const file of files) {
      const code = fs.readFileSync(path.join(dir, file), "utf8");
      assert.ok(
        code.startsWith(
          `// @vega-provider ${entry.value}\n// @vega-version ${entry.version}\n`,
        ),
        `Bad header in ${entry.value}/${file}`,
      );
    }
  }
});

test("all non-MangaDex provider dist modules load and export required API", () => {
  for (const name of nonMangaProviders) {
    const catalog = load(name, "catalog");
    assert.ok(Array.isArray(catalog.catalog) && catalog.catalog.length > 0, `${name}: empty catalog`);
    if (catalog.genres !== undefined) {
      assert.ok(Array.isArray(catalog.genres), `${name}: genres must be an array when exported`);
    }
    for (const item of [...catalog.catalog, ...(catalog.genres || [])]) {
      assert.equal(typeof item.title, "string");
      assert.equal(typeof item.filter, "string");
    }

    const posts = load(name, "posts");
    assert.equal(typeof posts.getPosts, "function", `${name}: getPosts`);
    assert.equal(typeof posts.getSearchPosts, "function", `${name}: getSearchPosts`);

    const meta = load(name, "meta");
    assert.equal(typeof meta.getMeta, "function", `${name}: getMeta`);

    const stream = load(name, "stream");
    assert.equal(typeof stream.getStream, "function", `${name}: getStream`);
  }
});

test("shared utility bundles load", () => {
  const headers = require(path.join(rootDir, "dist", "headers.js"));
  assert.equal(typeof headers.headers, "object");
  const context = require(path.join(rootDir, "dist", "providerContext.js"));
  assert.equal(typeof context.providerContext, "object");
  assert.equal(typeof context.providerContext.openWebView, "function");
  assert.equal(typeof context.providerContext.kvStore.get, "function");
});

// ---------------------------------------------------------------------------
// 8Muses
// ---------------------------------------------------------------------------

test("8Muses parses embedded Next.js state plus missed DOM cards and resolves protocol-relative covers", async () => {
  const posts = load("eightMuses", "posts");
  const html = `
    <script id="__NEXT_DATA__" type="application/json">
      {"props":{"pageProps":{"galleries":[{"id":"101","title":"Embedded One","slug":"embedded-one","coverUrl":"//cdn.8muses.io/one.jpg","pages":14}]}}}
    </script>
    <a href="/g/202"><img data-src="//cdn.8muses.io/two.jpg" alt="DOM Two"></a>
  `;
  const signal = new AbortController().signal;
  let call = 0;
  const ctx = createMockContext(({ url }) => {
    call++;
    assert.equal(url, "https://8muses.io/popular?page=2");
    return call === 1 ? html : html;
  }, { openWebView: undefined });

  // Handler always succeeds, but retryRequest only retries on rejection; one call expected.
  const result = await posts.getPosts({
    filter: "/popular",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(ctx.calls.length, 1);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((p) => p.link), [
    "https://8muses.io/g/101",
    "https://8muses.io/g/202",
  ]);
  assert.equal(result[0].image, "https://cdn.8muses.io/one.jpg");
  assert.equal(result[0].tag, "14P");
  assert.equal(result[1].image, "https://cdn.8muses.io/two.jpg");
  assertRequests(ctx, signal);
});

test("8Muses stream returns every detected page (no 10-page default), validates query and failures", async () => {
  const stream = load("eightMuses", "stream");
  const signal = new AbortController().signal;
  const galleryHtml = `<script>window.__DATA__ = {"pages": 27, "title": "X"};</script>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://8muses.io/g/777");
    return galleryHtml;
  });
  const pages = await stream.getStream({
    link: "https://8muses.io/g/777",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(pages.length, 27);
  assert.equal(pages[0].imageUrl, "https://8muses.io/api/legacy-media/777/1");
  assert.equal(pages[26].imageUrl, "https://8muses.io/api/legacy-media/777/27");
  assertRequests(ctx, signal);

  // Explicit ?pages=3 skips the detail request.
  const ctx2 = createMockContext(() => {
    throw new Error("should not fetch");
  });
  const three = await stream.getStream({
    link: "https://8muses.io/g/777?pages=3",
    providerContext: ctx2.providerContext,
  });
  assert.equal(three.length, 3);
  assert.equal(ctx2.calls.length, 0);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://8muses.io/g/777?pages=abc",
        providerContext: ctx2.providerContext,
      }),
    /Invalid 8Muses pages parameter/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://8muses.io/g/777?pages=999999",
        providerContext: ctx2.providerContext,
      }),
    /Unreasonable 8Muses gallery page count/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://8muses.io/g/777",
        providerContext: createMockContext(() => "<html>No count here</html>").providerContext,
      }),
    /Could not determine the page count/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://8muses.io/g/",
        providerContext: ctx2.providerContext,
      }),
    /Invalid 8Muses gallery link/i,
  );
});

test("8Muses meta extracts metadata and rejects failed/empty pages", async () => {
  const meta = load("eightMuses", "meta");
  const signal = new AbortController().signal;
  const html = `
    <html><head>
      <meta property="og:title" content="My Comic – 8Muses">
      <meta name="description" content="A real description">
      <meta property="og:image" content="//cdn.8muses.io/cover.jpg">
      <meta name="keywords" content="incest, 3d, 8Muses free online">
    </head><body>
      <h1>My Comic</h1>
      <a href="/tag/incest">Incest</a>
      <div>42 pages</div>
      <script>{"rating": 4.56, "pages": 42}</script>
    </body></html>
  `;
  const ctx = createMockContext(() => html);
  const info = await meta.getMeta({
    link: "https://8muses.io/g/555",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(info.title, "My Comic");
  assert.equal(info.image, "https://cdn.8muses.io/cover.jpg");
  assert.equal(info.rating, "4.6");
  assert.ok(info.tags.includes("Incest"));
  assert.ok(info.linkList[0].directLinks[0].link.includes("?pages=42"));
  assertRequests(ctx, signal);

  const failCtx = createMockContext(() => {
    throw httpError(404, "not found");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://8muses.io/g/555",
        signal,
        providerContext: failCtx.providerContext,
      }),
    /8Muses getMeta failed/i,
  );
});

// ---------------------------------------------------------------------------
// AllPornComic
// ---------------------------------------------------------------------------

test("AllPornComic parses Madara cards, ratings, chapter numbers and cleans image URLs safely", () => {
  const posts = load("allporncomic", "posts");
  const cheerio = require("cheerio");
  const html = `
    <div class="page-item-detail">
      <div class="item-thumb">
        <a href="https://allporncomic.com/porncomic/test-comic/" title="Test Comic">
          <img data-src="https://cdn.allporncomic.com/loading-banner/cover-350x476.jpg?w=350&h=476&token=abc&format=webp">
        </a>
      </div>
      <div class="post-title"><h3><a href="/porncomic/test-comic/">Test Comic</a></h3></div>
      <span class="score total_votes">4.8</span>
      <div class="list-chapter"><div class="chapter-item">
        <a href="/porncomic/test-comic/vol-2-chapter-15/">Vol. 2 Chapter 15</a>
      </div></div>
    </div>
  `;
  const parsed = posts.parseMadaraPosts(html, cheerio, "allporncomic");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].link, "https://allporncomic.com/porncomic/test-comic/");
  assert.equal(parsed[0].chapterCount, 15);
  assert.equal(parsed[0].rating, 4.8);
  assert.ok(parsed[0].image.startsWith("https://cdn.allporncomic.com/loading-banner/cover.jpg"));
  assert.ok(parsed[0].image.includes("token=abc"));
  assert.ok(!parsed[0].image.includes("w=350"));
  assert.ok(!parsed[0].image.includes("format=webp"), "format=webp stripped when other resize params were removed");
});

test("AllPornComic pagination, abort and WAF handling avoid dialogs and revalidate solved HTML", async () => {
  const posts = load("allporncomic", "posts");
  const signal = new AbortController().signal;

  const card = (id, title) => `
    <div class="page-item-detail">
      <div class="item-thumb"><a href="/porncomic/${id}/" title="${title}">
        <img data-src="https://cdn.allporncomic.com/${id}.jpg">
      </a></div>
      <div class="post-title"><h3><a href="/porncomic/${id}/">${title}</a></h3></div>
    </div>`;

  // Page 2 routing.
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://allporncomic.com/porncomic/page/2/?m_orderby=views");
    return card("item-2", "Item Two");
  });
  const result = await posts.getPosts({
    filter: "/porncomic/?m_orderby=views",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].title, "Item Two");
  assertRequests(ctx, signal);

  // Abort must not open the WAF WebView.
  const controller = new AbortController();
  controller.abort();
  let webviewCalled = 0;
  const abortCtx = createMockContext(
    () => {
      throw abortError();
    },
    {
      openWebView: async () => {
        webviewCalled++;
        return { data: "", cookies: "", cookieMap: {}, userAgent: "", url: "" };
      },
    },
  );
  await expectReject(() =>
    posts.getPosts({
      filter: "/porncomic/?m_orderby=views",
      page: 1,
      signal: controller.signal,
      providerContext: abortCtx.providerContext,
    }),
  );
  assert.equal(webviewCalled, 0);
  assert.equal(abortCtx.openWebViewCalls.length, 0);

  // Challenge -> WebView returns another challenge -> retry still challenged -> throw.
  const challenge = "<html><title>Just a moment...</title></html>";
  const challengedCtx = createMockContext(
    ({ url }) => (url.includes("s=") ? card("search", "Search") : challenge),
    {
      openWebView: async () => ({
        data: challenge,
        cookies: "cf_clearance=1",
        cookieMap: {},
        userAgent: "UA",
        url: "https://allporncomic.com/",
      }),
    },
  );
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/porncomic/?m_orderby=views",
        page: 1,
        signal,
        providerContext: challengedCtx.providerContext,
      }),
    /still active/i,
  );
  assert.equal(challengedCtx.openWebViewCalls.length, 1);
});

test("AllPornComic meta fetches chapters via AJAX with signal and sorts them; stream filters non-reader images", async () => {
  const meta = load("allporncomic", "meta");
  const stream = load("allporncomic", "stream");
  const signal = new AbortController().signal;

  const seriesHtml = `
    <html><head><meta property="og:title" content="Series Title"></head>
    <body>
      <div class="post-title"><h1>Series Title</h1></div>
      <div class="summary_image"><img data-src="https://cdn.allporncomic.com/series.jpg"></div>
      <div class="description-summary"><p>Real synopsis</p></div>
      <div class="genres-content"><a>Hentai</a><a>Hentai</a><a>3D</a></div>
      <div class="score">4.2</div>
      <div id="manga-chapters-holder" data-id="42"></div>
    </body></html>`;
  const ajaxHtml = `
    <ul class="version-chap">
      <li class="wp-manga-chapter"><a href="https://allporncomic.com/porncomic/series/ch-3/">Chapter 3</a></li>
      <li class="wp-manga-chapter"><a href="https://allporncomic.com/porncomic/series/ch-1/">Chapter 1</a></li>
      <li class="wp-manga-chapter"><a href="https://allporncomic.com/porncomic/series/ch-2/">Chapter 2</a></li>
    </ul>`;
  const ctx = createMockContext(({ method, url, data }) => {
    if (method === "get") return seriesHtml;
    assert.ok(url.endsWith("/wp-admin/admin-ajax.php"));
    assert.ok(String(data).includes("manga=42"));
    return ajaxHtml;
  });
  const info = await meta.getMeta({
    link: "https://allporncomic.com/porncomic/series/",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(info.title, "Series Title");
  assert.equal(info.rating, "4.2");
  assert.deepEqual(info.tags, ["Hentai", "3D"]);
  assert.equal(info.linkList[0].directLinks.length, 3);
  assert.deepEqual(
    info.linkList[0].directLinks.map((l) => l.title),
    ["Chapter 1", "Chapter 2", "Chapter 3"],
  );
  assert.deepEqual(info.linkList[0].directLinks.map((l) => l.chapterNumber), [1, 2, 3]);
  assertRequests(ctx, signal);

  const streamHtml = `
    <div class="reading-content">
      <img data-src="https://cdn.allporncomic.com/pages/1.jpg">
      <img data-src="https://cdn.allporncomic.com/pages/2.jpg">
      <img src="https://cdn.allporncomic.com/gravatar/logo.png">
      <img src="data:image/gif;base64,AAAA">
      <img data-src="https://cdn.allporncomic.com/dflazy.jpg">
      <img data-src="https://cdn.allporncomic.com/pages/3.jpg">
    </div>`;
  const streamCtx = createMockContext(() => streamHtml);
  const pages = await stream.getStream({
    link: "https://allporncomic.com/porncomic/series/ch-1/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.equal(pages.length, 3);
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://cdn.allporncomic.com/pages/1.jpg",
      "https://cdn.allporncomic.com/pages/2.jpg",
      "https://cdn.allporncomic.com/pages/3.jpg",
    ],
  );
  assertRequests(streamCtx, signal);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://allporncomic.com/porncomic/series/ch-1/",
        signal,
        providerContext: createMockContext(() => "<div>empty</div>").providerContext,
      }),
    /No reader pages found/i,
  );
});

// ---------------------------------------------------------------------------
// E-Hentai
// ---------------------------------------------------------------------------

function ehListPage(startGid, count, nextCursor) {
  let rows = "";
  for (let i = 0; i < count; i++) {
    const gid = startGid + i;
    const token = (gid.toString(16) + "abcdef").slice(0, 10).padEnd(10, "0");
    rows += `
      <tr>
        <td class="gl1t"><a href="https://e-hentai.org/g/${gid}/${token}/">
          <img src="data:image/gif;base64,AA" data-src="https://ehgt.org/t/${gid}.jpg">
        </a></td>
        <td><a href="https://e-hentai.org/g/${gid}/${token}/">
          <div class="glink">Title ${gid} &#039;quoted&#039;</div>
        </a></td>
      </tr>`;
  }
  const next = nextCursor
    ? `<a href="https://e-hentai.org/?next=${nextCursor}">Next &gt;</a>`
    : "";
  return `<html><body><table class="itg">${rows}</table>${next}</body></html>`;
}

test("E-Hentai parser dedupes rows, decodes titles and prefers lazy cover", () => {
  const posts = load("ehentai", "posts");
  const cheerio = require("cheerio");
  const html = ehListPage(100, 2, null).replace(
    "</table>",
    `<tr><td class="gl1t"><a href="https://e-hentai.org/g/100/64abcdef00/"><img data-src="https://ehgt.org/t/100.jpg"></a></td><td><div class="glink">Title 100 &#039;quoted&#039;</div></td></tr></table>`,
  );
  const parsed = posts.parseRows(cheerio.load(html));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, "Title 100 'quoted'");
  assert.equal(parsed[0].image, "https://ehgt.org/t/100.jpg");
});

test("E-Hentai cursor walk handles page 55 without any cap and skips ratings on intermediate pages", async () => {
  const posts = load("ehentai", "posts");
  const signal = new AbortController().signal;
  const gdataPosts = [];
  const ctx = createMockContext(({ method, url, data }) => {
    if (method === "post") {
      gdataPosts.push(data);
      return {
        data: {
          gmetadata: (data.gidlist || []).map(([gid]) => ({ gid, rating: 4.25 })),
        },
      };
    }
    if (!url.includes("next=")) {
      return ehListPage(1000, 1, "2000");
    }
    const m = url.match(/next=(\d+)/);
    const pageNum = Math.round((Number(m[1]) - 2000) / 10) + 2; // cursor 2000 => page 2
    const startGid = 1000 + (pageNum - 1);
    const isLast = pageNum >= 80;
    return ehListPage(startGid, 1, isLast ? null : String(Number(m[1]) + 10));
  });

  const result = await posts.getPosts({
    filter: "/popular",
    page: 55,
    signal,
    providerContext: ctx.providerContext,
  });
  // page 1 + cursors for pages 2..55 = 55 GETs
  const getCalls = ctx.calls.filter((c) => c.method === "get");
  const postCalls = ctx.calls.filter((c) => c.method === "post");
  assert.equal(getCalls.length, 55);
  assert.equal(postCalls.length, 1, "only the requested page should fetch ratings");
  assert.equal(result.length, 1);
  assert.ok(result[0].link.startsWith("https://e-hentai.org/g/1054/"));
  assert.equal(result[0].rating, 4.3);
  assertRequests(ctx, signal);
});

test("E-Hentai caches cursors between pages and returns [] only at true end", async () => {
  const posts = load("ehentai", "posts");
  const kvStore = createKvStore();
  const ctx = createMockContext(
    ({ method, url }) => {
      if (method === "post") return { data: { gmetadata: [] } };
      if (!url.includes("next=")) return ehListPage(500, 1, "900");
      if (url.includes("next=900")) return ehListPage(501, 1, "901");
      if (url.includes("next=901")) return ehListPage(502, 1, null);
      throw new Error(`unexpected URL ${url}`);
    },
    { kvStore },
  );
  const p1 = await posts.getPosts({
    filter: "/popular",
    page: 1,
    providerContext: ctx.providerContext,
  });
  assert.ok(p1[0].link.includes("/g/500/"));
  const p2 = await posts.getPosts({
    filter: "/popular",
    page: 2,
    providerContext: ctx.providerContext,
  });
  assert.ok(p2[0].link.includes("/g/501/"));
  const p3 = await posts.getPosts({
    filter: "/popular",
    page: 3,
    providerContext: ctx.providerContext,
  });
  assert.ok(p3[0].link.includes("/g/502/"));
  const p4 = await posts.getPosts({
    filter: "/popular",
    page: 4,
    providerContext: ctx.providerContext,
  });
  assert.deepEqual(p4, []);
  // 4 GETs total (page 4 fetch fails? page 4 cursor cached from p3? p3 is last no cursor, so page4 cold-walk sees end).
  // Caching avoids re-walking page 1/2 for p2/p3.
  assert.ok(ctx.calls.filter((c) => c.method === "get").length <= 6);
});

test("E-Hentai chunks gdata ratings into batches of 25", async () => {
  const posts = load("ehentai", "posts");
  const batches = [];
  const ctx = createMockContext(({ method, data }) => {
    if (method === "post") {
      batches.push(data.gidlist.length);
      return {
        data: {
          gmetadata: data.gidlist.map(([gid]) => ({ gid, rating: 3.5 })),
        },
      };
    }
    return ehListPage(3000, 31, null);
  });
  const result = await posts.getPosts({
    filter: "/",
    page: 1,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 31);
  assert.deepEqual(batches, [25, 6]);
  assert.ok(result.every((post) => post.rating === 3.5));
  assert.ok(result.every((post) => post.chapterCount === 1));
});

test("E-Hentai fsearch merges parallel terms and surfaces failures instead of silent empty pages", async () => {
  const posts = load("ehentai", "posts");
  let failB = false;
  const ctx = createMockContext(({ method, url }) => {
    if (method === "post") return { data: { gmetadata: [] } };
    if (url.includes("f_search=b")) {
      if (failB) throw httpError(503, "down");
      return ehListPage(7001, 1, null);
    }
    if (url.includes("f_search=a")) return ehListPage(7000, 1, null);
    throw new Error(`unexpected ${url}`);
  });

  const both = await posts.getPosts({
    filter: "fsearch:a|b",
    page: 1,
    providerContext: ctx.providerContext,
  });
  assert.equal(both.length, 2);

  failB = true;
  const partial = await posts.getPosts({
    filter: "fsearch:a|b",
    page: 1,
    providerContext: ctx.providerContext,
  });
  assert.equal(partial.length, 1);
  assert.ok(partial[0].link.includes("/g/7000/"));

  const allFail = createMockContext(({ method }) => {
    if (method === "post") return { data: { gmetadata: [] } };
    throw httpError(404, "missing");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "fsearch:a|b",
        page: 1,
        providerContext: allFail.providerContext,
      }),
    /E-Hentai getPosts failed/i,
  );

  // A successful empty term + a failed term must not masquerade as end-of-list.
  const emptyAndFail = createMockContext(({ method, url }) => {
    if (method === "post") return { data: { gmetadata: [] } };
    if (url.includes("f_search=a")) return ehListPage(8000, 0, null);
    throw httpError(404, "missing");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "fsearch:a|b",
        page: 1,
        providerContext: emptyAndFail.providerContext,
      }),
    /E-Hentai getPosts failed/i,
  );
});

test("E-Hentai meta uses gdata, falls back to HTML, and throws instead of fabricating defaults", async () => {
  const meta = load("ehentai", "meta");
  const signal = new AbortController().signal;
  const gdataCtx = createMockContext(({ method, url, config }) => {
    if (method === "post") {
      assert.equal(url, "https://api.e-hentai.org/api.php");
      assert.ok(config.timeout > 0);
      return {
        data: {
          gmetadata: [
            {
              gid: 1234,
              title: "A &#039;Great&#039; Gallery",
              thumb: "https://ehgt.org/thumb.jpg",
              tags: ["western", ["female:big breasts"], null],
              filecount: "18",
              rating: 4.56,
            },
          ],
        },
      };
    }
    throw new Error("HTML should not be fetched when gdata succeeds");
  });
  const info = await meta.getMeta({
    link: "https://e-hentai.org/g/1234/abcdef1234/",
    signal,
    providerContext: gdataCtx.providerContext,
  });
  assert.equal(info.title, "A 'Great' Gallery");
  assert.equal(info.image, "https://ehgt.org/thumb.jpg");
  assert.equal(info.rating, "4.6");
  assert.deepEqual(info.tags, ["western", "female:big breasts"]);
  assert.match(info.synopsis, /18 pages/);
  assertRequests(gdataCtx, signal);

  const htmlFallbackCtx = createMockContext(({ method }) => {
    if (method === "post") throw httpError(404, "gdata down");
    return `<html><body>
      <h1 id="gn">Fallback &#039;Title&#039;</h1>
      <div id="gd1"><div style="background:url('https://ehgt.org/fallback.jpg')"></div></div>
      <div id="taglist"><a>tag one</a><a>tag two</a></div>
    </body></html>`;
  });
  const fallbackInfo = await meta.getMeta({
    link: "https://e-hentai.org/g/1234/abcdef1234/",
    providerContext: htmlFallbackCtx.providerContext,
  });
  assert.equal(fallbackInfo.title, "Fallback 'Title'");
  assert.equal(fallbackInfo.image, "https://ehgt.org/fallback.jpg");
  assert.deepEqual(fallbackInfo.tags, ["tag one", "tag two"]);

  const failingCtx = createMockContext(() => {
    throw httpError(404, "not found");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://e-hentai.org/g/1234/abcdef1234/",
        providerContext: failingCtx.providerContext,
      }),
    /E-Hentai getMeta failed/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://e-hentai.org/g/not-a-gallery",
        providerContext: falingOr(failingCtx).providerContext,
      }),
    /Invalid E-Hentai gallery link/i,
  );
});

function falingOr(ctx) {
  return ctx;
}

test("E-Hentai stream resolves all viewer pages beyond 120 and propagates viewer failures", async () => {
  const stream = load("ehentai", "stream");
  const signal = new AbortController().signal;
  const viewerCount = 135;
  const links = Array.from(
    { length: viewerCount },
    (_, i) => `<a href="https://e-hentai.org/s/abc${i}/1234-${i}">${i + 1}</a>`,
  ).join("");
  const galleryHtml = `<div id="gdt">${links}</div>`;
  const ctx = createMockContext(({ url, config }) => {
    if (url.includes("/g/1234/")) return galleryHtml;
    const m = url.match(/\/s\/abc(\d+)\//);
    assert.ok(m, `unexpected viewer URL ${url}`);
    return `<img id="img" src="https://i.e-hentai.org/full/${m[1]}.jpg">`;
  });
  const pages = await stream.getStream({
    link: "https://e-hentai.org/g/1234/abcdef1234/",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(pages.length, viewerCount);
  assert.equal(pages[0].imageUrl, "https://i.e-hentai.org/full/0.jpg");
  assert.equal(pages[viewerCount - 1].imageUrl, `https://i.e-hentai.org/full/${viewerCount - 1}.jpg`);
  assertRequests(ctx, signal);

  const noPagesCtx = createMockContext(() => "<html>no viewer links</html>");
  await expectReject(
    () =>
      stream.getStream({
        link: "https://e-hentai.org/g/1234/abcdef1234/",
        providerContext: noPagesCtx.providerContext,
      }),
    /No E-Hentai reader pages found/i,
  );

  const brokenViewerCtx = createMockContext(({ url }) => {
    if (url.includes("/g/1234/")) {
      return `<div id="gdt"><a href="https://e-hentai.org/s/abc0/1234-0">1</a><a href="https://e-hentai.org/s/abc1/1234-1">2</a></div>`;
    }
    if (url.includes("abc1")) throw httpError(404, "viewer gone");
    return `<img id="img" src="https://i.e-hentai.org/full/0.jpg">`;
  });
  await expectReject(
    () =>
      stream.getStream({
        link: "https://e-hentai.org/g/1234/abcdef1234/",
        providerContext: brokenViewerCtx.providerContext,
      }),
    /Failed to load E-Hentai viewer page 2/i,
  );
});

// ---------------------------------------------------------------------------
// Hentaiser
// ---------------------------------------------------------------------------

const HENTAISER_GID = "0123456789abcdef0123456789abcdef";

test("Hentaiser resolves absolute/protocol-relative media and validates API payloads", async () => {
  const posts = load("hentaiser", "posts");
  const signal = new AbortController().signal;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://api.hentaiser.app/v1/books?sort=views&page=2");
    return {
      books: [
        {
          gid: HENTAISER_GID,
          title: "Book One",
          cover: "https://cdn.example/cover.jpg",
          host: "https://media.hentaiser.app",
          rates: "4.25",
          views: 88,
        },
        { gid: "not-a-gid", title: "Bad", cover: "/bad.jpg" },
      ],
    };
  });
  const result = await posts.getPosts({
    filter: "sort=views",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].cover, "https://cdn.example/cover.jpg");
  assert.equal(result[0].rating, 4.3);
  assert.equal(result[0].views, 88);
  assert.equal(result[0].link, `https://api.hentaiser.app/v1/books/${HENTAISER_GID}`);
  assertRequests(ctx, signal);

  const protocolCtx = createMockContext(() => ({
    books: [{ gid: HENTAISER_GID, title: "Rel", cover: "//cdn.example/rel.jpg" }],
  }));
  const rel = await posts.getPosts({
    filter: "sort=views",
    page: 1,
    providerContext: protocolCtx.providerContext,
  });
  assert.equal(rel[0].cover, "https://cdn.example/rel.jpg");

  await expectReject(
    () =>
      posts.getPosts({
        filter: "sort=views",
        page: 1,
        providerContext: createMockContext(() => ({ books: [{ gid: "bad", title: "x" }] })).providerContext,
      }),
    /without any valid gallery IDs/i,
  );
  await expectReject(
    () =>
      posts.getPosts({
        filter: "sort=views",
        page: 1,
        providerContext: createMockContext(() => ({ nope: [] })).providerContext,
      }),
    /missing the books list/i,
  );
  await expectReject(
    () =>
      posts.getPosts({
        filter: "sort=views",
        page: 1,
        providerContext: createMockContext(() => "<html>not json</html>").providerContext,
      }),
    /invalid JSON/i,
  );
});

test("Hentaiser multi-tag merges in parallel and fails if all terms fail", async () => {
  const posts = load("hentaiser", "posts");
  const ctx = createMockContext(({ url }) => {
    if (url.includes("tags=mother")) {
      return { books: [{ gid: HENTAISER_GID, title: "Mother", cover: "/m.jpg" }] };
    }
    throw httpError(404, "missing sister");
  });
  const partial = await posts.getPosts({
    filter: "multi:tags=mother|tags=sister",
    page: 1,
    providerContext: ctx.providerContext,
  });
  assert.equal(partial.length, 1);
  assert.equal(partial[0].title, "Mother");
  assert.equal(ctx.calls.length, 2, "multi-tag requests should run in parallel");

  const allFail = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "multi:tags=mother|tags=sister",
        page: 1,
        providerContext: allFail.providerContext,
      }),
    /Hentaiser getPosts failed/i,
  );
});

test("Hentaiser meta/stream validate gids, parse tags safely and never fabricate defaults", async () => {
  const meta = load("hentaiser", "meta");
  const stream = load("hentaiser", "stream");
  const signal = new AbortController().signal;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, `https://api.hentaiser.app/v1/books/${HENTAISER_GID}`);
    return {
      gid: HENTAISER_GID,
      title: "Real Book",
      cover: "/cover.jpg",
      host: "https://media.hentaiser.app",
      tags: ["first", { name: "second" }, null],
      description: "Desc",
      pages: 20,
      rates: "0.0",
      lang: "en",
    };
  });
  const info = await meta.getMeta({
    link: `https://app.hentaiser.app/books/${HENTAISER_GID}`,
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Real Book");
  assert.equal(info.image, "https://media.hentaiser.app/cover.jpg");
  assert.deepEqual(info.tags, ["first", "second"]);
  assert.equal(info.rating, undefined);
  assertRequests(metaCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://app.hentaiser.app/books/not-valid",
        providerContext: metaCtx.providerContext,
      }),
    /Invalid Hentaiser comic link/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: `https://app.hentaiser.app/books/${HENTAISER_GID}`,
        providerContext: createMockContext(() => ({ gid: HENTAISER_GID, title: "" })).providerContext,
      }),
    /missing a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: `https://app.hentaiser.app/books/${HENTAISER_GID}`,
        providerContext: createMockContext(() => ({})).providerContext,
      }),
    /Failed to retrieve book metadata/i,
  );

  const streamCtx = createMockContext(({ url }) => {
    assert.equal(url, `https://api.hentaiser.app/v1/books/${HENTAISER_GID}/pages`);
    return {
      host: "https://media.hentaiser.app",
      pages: ["/p/1.jpg", "https://cdn.example/p2.jpg", { path: "p/3.jpg" }],
    };
  });
  const pages = await stream.getStream({
    link: `https://app.hentaiser.app/books/${HENTAISER_GID}`,
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://media.hentaiser.app/p/1.jpg",
      "https://cdn.example/p2.jpg",
      "https://media.hentaiser.app/p/3.jpg",
    ],
  );
  assertRequests(streamCtx, signal);
  await expectReject(
    () =>
      stream.getStream({
        link: `https://app.hentaiser.app/books/${HENTAISER_GID}`,
        providerContext: createMockContext(() => ({ pages: [] })).providerContext,
      }),
    /No pages returned/i,
  );
});

// ---------------------------------------------------------------------------
// HentaiFox
// ---------------------------------------------------------------------------

test("HentaiFox lists/search paginate, parse lazy covers and merge multi-tag requests", async () => {
  const posts = load("hentaifox", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="lc_galleries">
      <div class="thumb">
        <a class="t_cat" href="/category/western/">Western</a>
        <a href="/gallery/1234/"><img src="data:image/gif;base64,AA" data-src="//cdn.hentaifox.com/1.jpg"></a>
        <div class="caption"><div class="g_title"><a href="/gallery/1234/">Gallery One</a></div></div>
      </div>
      <div class="thumb">
        <a href="/gallery/1234/"><img src="https://hentaifox.com/1.jpg"></a>
        <div class="caption"><div class="g_title"><a>Duplicate</a></div></div>
      </div>
    </div>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://hentaifox.com/category/western/pag/3/");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/category/western/",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].link, "https://hentaifox.com/gallery/1234/");
  assert.equal(result[0].image, "https://cdn.hentaifox.com/1.jpg");
  assert.equal(result[0].title, "Gallery One");
  assertRequests(ctx, signal);

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://hentaifox.com/search/?q=cat&page=2");
    return html;
  });
  const search = await posts.getSearchPosts({
    searchQuery: "cat",
    page: 2,
    providerContext: searchCtx.providerContext,
  });
  assert.equal(search.length, 1);

  const multiCtx = createMockContext(({ url }) => {
    if (url.includes("/tag/mother/pag/3/")) return html;
    throw httpError(404, "missing");
  });
  const partial = await posts.getPosts({
    filter: "multi:/tag/mother/|/tag/sister/",
    page: 2,
    providerContext: multiCtx.providerContext,
  });
  assert.equal(partial.length, 1);
  assert.equal(multiCtx.calls.length, 2);

  const allFail = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "multi:/tag/mother/|/tag/sister/",
        page: 1,
        providerContext: allFail.providerContext,
      }),
    /HentaiFox getPosts failed/i,
  );
});

test("HentaiFox meta rejects missing titles and stream resolves typed g_th pages in order", async () => {
  const meta = load("hentaifox", "meta");
  const stream = load("hentaifox", "stream");
  const signal = new AbortController().signal;

  const metaHtml = `<html><head><meta name="description" content="desc"></head><body>
    <div class="gallery_right"><h1>Fox Title</h1></div>
    <div class="gallery_left"><img data-src="https://cdn.hentaifox.com/cover.jpg"></div>
    <div class="tags"><a>Tag <span class="t_badge">1</span></a></div>
  </body></html>`;
  const metaCtx = createMockContext(() => metaHtml);
  const info = await meta.getMeta({
    link: "https://hentaifox.com/gallery/1234/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Fox Title");
  assert.equal(info.image, "https://cdn.hentaifox.com/cover.jpg");
  assert.deepEqual(info.tags, ["Tag"]);
  assert.equal(info.synopsis, "desc");
  assertRequests(metaCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://hentaifox.com/gallery/1234/",
        providerContext: createMockContext(() => "<html><body>no title</body></html>").providerContext,
      }),
    /did not contain a title/i,
  );

  const streamHtml = `
    <input id="load_dir" value="/001/">
    <input id="load_id" value="1234">
    <script>
      var g_th = $.parseJSON('{"3":"p,10,10","1":"j,10,10","10":"w,10,10","2":"g,10,10"}');
    </script>`;
  const streamCtx = createMockContext(() => streamHtml);
  const pages = await stream.getStream({
    link: "https://hentaifox.com/gallery/1234/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://i3.hentaifox.com/001/1234/1.jpg",
      "https://i3.hentaifox.com/001/1234/2.gif",
      "https://i3.hentaifox.com/001/1234/3.png",
      "https://i3.hentaifox.com/001/1234/10.webp",
    ],
  );
  assertRequests(streamCtx, signal);

  // DOM fallback excludes thumbnail containers and placeholders.
  const fallbackHtml = `
    <div class="gallery_thumb"><img src="https://cdn.hentaifox.com/thumbs/1.jpg"></div>
    <div class="image_div"><img data-src="https://cdn.hentaifox.com/full/1.jpg"></div>
    <div class="image_div"><img src="https://cdn.hentaifox.com/full/placeholder.gif"></div>`;
  const fallback = await stream.getStream({
    link: "https://hentaifox.com/gallery/1234/",
    providerContext: createMockContext(() => fallbackHtml).providerContext,
  });
  assert.deepEqual(fallback.map((p) => p.imageUrl), ["https://cdn.hentaifox.com/full/1.jpg"]);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://hentaifox.com/gallery/1234/",
        providerContext: createMockContext(() => "<html>none</html>").providerContext,
      }),
    /Could not resolve HentaiFox reader pages/i,
  );
});

// ---------------------------------------------------------------------------
// nHentai
// ---------------------------------------------------------------------------

test("nHentai API list/search validate JSON and gallery ids", async () => {
  const posts = load("nhentai", "posts");
  const signal = new AbortController().signal;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://nhentai.net/api/v2/search?query=*&sort=popular&page=2");
    return {
      result: [
        {
          id: 123,
          title: { english: "English Title", pretty: "Pretty" },
          thumbnail: "/thumb/1.jpg",
          num_pages: 20,
        },
        { id: "bad", title: {} },
      ],
    };
  });
  const result = await posts.getPosts({
    filter: "popular",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].title, "English Title");
  assert.equal(result[0].link, "https://nhentai.net/g/123/");
  assert.equal(result[0].image, "https://t3.nhentai.net/thumb/1.jpg");
  assert.equal(result[0].chapterCount, 1);
  assertRequests(ctx, signal);

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://nhentai.net/api/v2/search?query=witch&page=1");
    return { result: [] };
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "witch",
      page: 1,
      providerContext: searchCtx.providerContext,
    }),
    [],
  );

  await expectReject(
    () =>
      posts.getPosts({
        filter: "recent",
        page: 1,
        providerContext: createMockContext(() => ({ unexpected: [] })).providerContext,
      }),
    /missing a gallery list/i,
  );
  await expectReject(
    () =>
      posts.getPosts({
        filter: "recent",
        page: 1,
        providerContext: createMockContext(() => "<html>challenge</html>").providerContext,
      }),
    /invalid JSON/i,
  );
});

test("nHentai meta/stream parse tags safely, sort pages and reject empty paths", async () => {
  const meta = load("nhentai", "meta");
  const stream = load("nhentai", "stream");
  const signal = new AbortController().signal;
  const gallery = {
    id: 55,
    title: { pretty: "Gallery" },
    cover: { path: "galleries/55/cover.jpg" },
    num_pages: 2,
    tags: [{ name: "artist", type: "artist" }, "plain", null, { name: "tag", type: "tag" }],
    pages: [{ number: 2, path: "galleries/55/2.jpg" }, { number: 1, path: "galleries/55/1.jpg" }],
  };
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://nhentai.net/api/v2/galleries/55");
    return gallery;
  });
  const info = await meta.getMeta({
    link: "https://nhentai.net/g/55/",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(info.title, "Gallery");
  assert.equal(info.image, "https://t3.nhentai.net/galleries/55/cover.jpg");
  assert.deepEqual(info.tags, ["artist", "plain", "tag"]);
  assert.equal(info.author, "artist");
  assertRequests(ctx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://nhentai.net/not-gallery",
        providerContext: ctx.providerContext,
      }),
    /Invalid nHentai gallery link/i,
  );

  const pages = await stream.getStream({
    link: "https://nhentai.net/g/55/",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://i3.nhentai.net/galleries/55/1.jpg",
      "https://i3.nhentai.net/galleries/55/2.jpg",
    ],
  );
  assertRequests(ctx, signal);
  await expectReject(
    () =>
      stream.getStream({
        link: "https://nhentai.net/g/55/",
        providerContext: createMockContext(() => ({ pages: [] })).providerContext,
      }),
    /No pages returned/i,
  );
});

// ---------------------------------------------------------------------------
// KingComix
// ---------------------------------------------------------------------------

test("KingComix parses both card layouts, uses paged pagination and merges searches", async () => {
  const posts = load("kingcomix", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="entry">
      <h2 class="information"><a href="/comic/one/">One</a></h2>
      <img src="data:image/gif;base64,AA" data-src="//cdn.kingcomix.com/one.jpg">
    </div>
    <article class="thumb-block">
      <a href="https://kingcomix.com/comic/two/" title="Two"></a>
      <img data-src="https://cdn.kingcomix.com/two.jpg">
    </article>
    <a href="/category/fake/">Category</a>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://kingcomix.com/?s=family&paged=2");
    return html;
  });
  const result = await posts.getSearchPosts({
    searchQuery: "family",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((p) => p.link), [
    "https://kingcomix.com/comic/one/",
    "https://kingcomix.com/comic/two/",
  ]);
  assert.equal(result[0].image, "https://cdn.kingcomix.com/one.jpg");
  assertRequests(ctx, signal);

  const multiCtx = createMockContext(({ url }) => {
    if (url.includes("s=mother")) return html;
    throw httpError(404, "missing");
  });
  const partial = await posts.getPosts({
    filter: "search:mother|sister",
    page: 1,
    providerContext: multiCtx.providerContext,
  });
  assert.equal(partial.length, 2);
  await expectReject(
    () =>
      posts.getPosts({
        filter: "search:mother|sister",
        page: 1,
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /KingComix getPosts failed/i,
  );
});

test("KingComix meta/stream extract real fields, reject missing titles and filter non-page images", async () => {
  const meta = load("kingcomix", "meta");
  const stream = load("kingcomix", "stream");
  const signal = new AbortController().signal;
  const metaHtml = `
    <html><head><meta property="og:description" content="desc"></head><body>
      <h1 class="entry-title">King Title</h1>
      <div class="post-thumbnail"><img data-src="https://cdn.kingcomix.com/cover.jpg"></div>
      <a rel="category tag" href="/category/x/">Category</a>
      <div class="entry-content"><p>This is a long enough synopsis paragraph.</p></div>
      <strong>4.4</strong>
    </body></html>`;
  const metaCtx = createMockContext(() => metaHtml);
  const info = await meta.getMeta({
    link: "https://kingcomix.com/comic/one/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "King Title");
  assert.equal(info.image, "https://cdn.kingcomix.com/cover.jpg");
  assert.deepEqual(info.tags, ["Category"]);
  assert.match(info.synopsis, /long enough synopsis/);
  assertRequests(metaCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://kingcomix.com/comic/one/",
        providerContext: createMockContext(() => "<html>no title</html>").providerContext,
      }),
    /did not contain a title/i,
  );

  const streamHtml = `
    <div class="entry-content">
      <img data-src="https://cdn.kingcomix.com/pages/1.jpg">
      <img data-src="https://cdn.kingcomix.com/pages/2.jpg">
      <img src="https://cdn.kingcomix.com/logo.png">
      <img width="80" src="https://cdn.kingcomix.com/pages/3.jpg">
      <img data-src="https://cdn.kingcomix.com/pages/3.jpg">
    </div>`;
  const streamCtx = createMockContext(() => streamHtml);
  const pages = await stream.getStream({
    link: "https://kingcomix.com/comic/one/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://cdn.kingcomix.com/pages/1.jpg",
      "https://cdn.kingcomix.com/pages/2.jpg",
      "https://cdn.kingcomix.com/pages/3.jpg",
    ],
  );
  assertRequests(streamCtx, signal);
  await expectReject(
    () =>
      stream.getStream({
        link: "https://kingcomix.com/comic/one/",
        providerContext: createMockContext(() => "<div class='entry-content'></div>").providerContext,
      }),
    /No reader pages found/i,
  );
});

// ---------------------------------------------------------------------------
// MultPorn
// ---------------------------------------------------------------------------

test("MultPorn accepts absolute same-site links, rejects external/category links and paginates", async () => {
  const posts = load("multporn", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="view-content">
      <div class="views-row">
        <div class="views-field-title"><a href="https://multporn.net/comics/absolute-one">Absolute</a></div>
        <img src="data:image/gif;base64,AA" data-src="//cdn.multporn.net/one.jpg">
      </div>
      <div class="views-row">
        <a href="/comics/relative-two" title="Relative">Relative</a>
        <img data-src="https://cdn.multporn.net/two.jpg">
      </div>
      <div class="views-row"><a href="https://other-site.example/comics/bad">External</a></div>
      <div class="views-row"><a href="/category/gay/">Category</a></div>
    </div>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://multporn.net/new?page=1");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/new",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.deepEqual(result.map((p) => p.link), [
    "https://multporn.net/comics/absolute-one",
    "https://multporn.net/comics/relative-two",
  ]);
  assert.equal(result[0].image, "https://cdn.multporn.net/one.jpg");
  assertRequests(ctx, signal);

  await expectReject(
    () =>
      posts.getPosts({
        filter: "/new",
        page: 1,
        providerContext: createMockContext(() => {
          throw httpError(500, "down");
        }).providerContext,
      }),
    /MultPorn getPosts failed/i,
  );
});

test("MultPorn meta accepts absolute sub-comic links and rejects missing title", async () => {
  const meta = load("multporn", "meta");
  const signal = new AbortController().signal;
  const html = `
    <html><head><meta name="description" content="desc"></head><body>
      <h1 id="page-title">Series Title</h1>
      <div class="field-name-field-images"><img data-src="https://cdn.multporn.net/cover.jpg"></div>
      <div class="field-name-field-body"><div class="field-item">Real synopsis body.</div></div>
      <table class="views-view-grid"><tr><td>
        <strong><a href="https://multporn.net/comics/sub-one">Sub One</a></strong>
      </td></tr></table>
    </body></html>`;
  const ctx = createMockContext(({ url }) => {
    // Simulate a normal gallery page with Juicebox marker so the series grid is ignored.
    assert.equal(url, "https://multporn.net/comics/series");
    return html.replace("<h1", '<script>configUrl: "x"</script><h1');
  });
  const info = await meta.getMeta({
    link: "https://multporn.net/comics/series",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(info.title, "Series Title");
  assert.equal(info.synopsis, "Real synopsis body.");
  assert.equal(info.linkList[0].directLinks[0].link, "https://multporn.net/comics/series");
  assertRequests(ctx, signal);

  const seriesCtx = createMockContext(() => html);
  const seriesInfo = await meta.getMeta({
    link: "https://multporn.net/comics/series",
    providerContext: seriesCtx.providerContext,
  });
  assert.deepEqual(
    seriesInfo.linkList[0].directLinks.map((l) => l.link),
    ["https://multporn.net/comics/sub-one"],
  );

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://multporn.net/comics/series",
        providerContext: createMockContext(() => "<html>no heading</html>").providerContext,
      }),
    /did not contain a title/i,
  );
});

test("MultPorn stream prefers Juicebox largeImageURL, falls back to full-size DOM and never emits thumbnails", async () => {
  const stream = load("multporn", "stream");
  const signal = new AbortController().signal;
  const pageHtml = `
    <script>configUrl: "/juicebox/xml/field/node/1/field_images/full.xml"</script>
    <div class="jb-idx-thb"><img data-src="https://cdn.multporn.net/thumb.jpg"></div>`;
  const xml = `<juicebox>
    <image imageURL="https://cdn.multporn.net/small/1.jpg" largeImageURL="https://cdn.multporn.net/large/1.jpg" linkURL="https://multporn.net/comics/one"/>
    <image imageURL="https://cdn.multporn.net/small/2.jpg" linkURL="https://cdn.multporn.net/large/2.jpg"/>
    <image linkURL="https://cdn.multporn.net/large/3.jpg"/>
    <image linkURL="https://multporn.net/comics/click-through"/>
  </juicebox>`;
  const ctx = createMockContext(({ url, config }) => {
    if (url.includes(".xml")) {
      assert.equal(config.timeout > 0, true);
      return xml;
    }
    return pageHtml;
  });
  const pages = await stream.getStream({
    link: "https://multporn.net/comics/one",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.deepEqual(pages.map((p) => p.imageUrl), [
    "https://cdn.multporn.net/large/1.jpg",
    "https://cdn.multporn.net/small/2.jpg",
    "https://cdn.multporn.net/large/3.jpg",
  ]);
  assertRequests(ctx, signal);

  const fallbackHtml = `
    <div class="gallery-item"><a href="https://cdn.multporn.net/full/1.jpg"><img data-src="https://cdn.multporn.net/thumb/1.jpg"></a></div>
    <div class="field-name-field-images"><img data-lazy-src="https://cdn.multporn.net/full/2.jpg"></div>
    <div class="jb-idx-thb"><img data-src="https://cdn.multporn.net/thumb/3.jpg"></div>`;
  const fallback = await stream.getStream({
    link: "https://multporn.net/comics/one",
    providerContext: createMockContext(() => fallbackHtml).providerContext,
  });
  assert.deepEqual(fallback.map((p) => p.imageUrl), [
    "https://cdn.multporn.net/full/1.jpg",
    "https://cdn.multporn.net/full/2.jpg",
  ]);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://multporn.net/comics/one",
        providerContext: createMockContext(({ url }) => {
          if (url.includes(".xml")) throw httpError(404, "xml missing");
          return '<script>configUrl: "/juicebox/xml/field/node/1/field_images/full.xml"</script><html>no images at all</html>';
        }).providerContext,
      }),
    /No pages found on MultPorn page.*Juicebox XML failed/i,
  );
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

(async () => {
  let passed = 0;
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      console.log(`✓ ${name}`);
    } catch (error) {
      failed++;
      console.error(`✗ ${name}`);
      console.error(error && error.stack ? error.stack : error);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
