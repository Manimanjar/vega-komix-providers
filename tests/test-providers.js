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

test("all comic provider catalogs expose Incest and Family filters", () => {
  for (const name of nonMangaProviders) {
    const catalog = load(name, "catalog");
    const titles = [...catalog.catalog, ...(catalog.genres || [])].map((item) =>
      item.title.toLowerCase(),
    );
    assert.ok(
      titles.some((title) => title.includes("incest")),
      `${name}: missing Incest catalog entry`,
    );
    assert.ok(
      titles.some((title) => title.includes("family")),
      `${name}: missing Family catalog entry`,
    );
  }
});

test("new comic providers expose verified Family and Incest filters", () => {
  const expected = {
    novelcrow: { incest: "/comic-genre/incest/", family: "search:family" },
    imhentai: {
      incest: "/tag/incest/",
      family: "multi:/tag/mother/|/tag/sister/|/tag/brother/|/tag/father/",
    },
    erofus: { incest: "search:incest", family: "search:family" },
    svscomics: { incest: "/tags/incest/", family: "/tags/family/" },
    myhentaicomics: { incest: "search:incest", family: "/gallery/category/2094" },
    mycomicsxxx: { incest: "/tag/incest/", family: "search:family" },
    gedecomix: { incest: "/comics-tag/incest/", family: "/comics-tag/family/" },
    ilikecomix: { incest: "/comics-tag/incest/", family: "/comics-tag/family/" },
  };
  for (const [name, filters] of Object.entries(expected)) {
    const catalog = load(name, "catalog");
    const entries = [...catalog.catalog, ...(catalog.genres || [])];
    const incest = entries.find((item) => /incest/i.test(item.title));
    const family = entries.find((item) => /family/i.test(item.title));
    assert.equal(incest?.filter, filters.incest, `${name}: Incest filter`);
    assert.equal(family?.filter, filters.family, `${name}: Family filter`);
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

test("AllPornComic fails over from .com to .co, rewrites links, and remembers the working domain", async () => {
  const posts = load("allporncomic", "posts");
  const settings = load("allporncomic", "settings");
  const signal = new AbortController().signal;

  // Rewriting between the two permalink schemes.
  assert.equal(
    posts.rewriteToBaseUrl("https://allporncomic.com/porncomic/test-comic/", "https://allporncomics.co"),
    "https://allporncomics.co/manga/test-comic/",
  );
  assert.equal(
    posts.rewriteToBaseUrl("https://allporncomics.co/comic-genre/incest/", "https://allporncomic.com"),
    "https://allporncomic.com/porncomic-genre/inceste/",
  );
  assert.equal(
    posts.rewriteToBaseUrl("https://allporncomics.co/popular-comics/page/2/", "https://allporncomic.com"),
    "https://allporncomic.com/porncomic/page/2/?m_orderby=views",
  );

  const coCard = `
    <div class="page-item-detail">
      <div class="item-thumb"><a href="https://allporncomics.co/manga/co-comic/" title="Co Comic">
        <img data-src="https://cdn.allporncomics.co/co.jpg">
      </a></div>
      <div class="post-title"><h3><a href="/manga/co-comic/">Co Comic</a></h3></div>
    </div>`;
  const ctx = createMockContext(({ url }) => {
    if (url.includes("allporncomic.com")) {
      throw new Error("connect ECONNREFUSED");
    }
    if (url.includes("/page/2/")) {
      assert.ok(url.startsWith("https://allporncomics.co/latest/page/2/"), url);
    } else {
      assert.equal(url, "https://allporncomics.co/latest/");
    }
    return coCard;
  });
  const result = await posts.getPosts({
    filter: "/porncomic/?m_orderby=latest",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].title, "Co Comic");
  assert.equal(result[0].link, "https://allporncomics.co/manga/co-comic/");
  assert.deepEqual(
    ctx.calls.map((c) => c.url),
    [
      "https://allporncomic.com/porncomic/page/2/?m_orderby=latest",
      "https://allporncomics.co/latest/page/2/",
    ],
  );
  assert.equal(
    await ctx.providerContext.kvStore.get(settings.ACTIVE_DOMAIN_KEY),
    "https://allporncomics.co",
  );

  // Next request starts on the remembered working mirror.
  const again = await posts.getPosts({
    filter: "/porncomic/?m_orderby=latest",
    page: 1,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(again.length, 1);
  assert.equal(ctx.calls[ctx.calls.length - 1].url, "https://allporncomics.co/latest/");
});

test("AllPornComic manual mode uses only the selected domain; auto prefers the selected domain first", async () => {
  const posts = load("allporncomic", "posts");
  const settings = load("allporncomic", "settings");
  const signal = new AbortController().signal;
  const card = `<div class="page-item-detail"><div class="item-thumb"><a href="https://allporncomic.com/porncomic/x/" title="X"><img src="https://cdn.allporncomic.com/x.jpg"></a></div><div class="post-title"><h3><a href="https://allporncomic.com/porncomic/x/">X</a></h3></div></div>`;

  // Manual mode on the mirror: a failure must NOT silently switch to .com.
  const manualKv = createKvStore({
    [settings.DOMAIN_MODE_KEY]: "manual",
    [settings.PREFERRED_DOMAIN_KEY]: "allporncomics.co",
  });
  const manualCtx = createMockContext(() => { throw new Error("down"); }, { kvStore: manualKv });
  await expectReject(() =>
    posts.getPosts({ filter: "/porncomic/", page: 1, signal, providerContext: manualCtx.providerContext }),
  );
  assert.deepEqual(
    manualCtx.calls.map((c) => c.url),
    ["https://allporncomics.co/latest/"],
  );

  // Auto mode with .co preferred tries .co first and rewrites before requesting.
  const autoKv = createKvStore({
    [settings.DOMAIN_MODE_KEY]: "auto",
    [settings.PREFERRED_DOMAIN_KEY]: "allporncomics.co",
  });
  const autoCtx = createMockContext(() => card, { kvStore: autoKv });
  const got = await posts.getPosts({
    filter: "/porncomic/?m_orderby=views",
    page: 1,
    signal,
    providerContext: autoCtx.providerContext,
  });
  assert.equal(got.length, 1);
  assert.equal(got[0].link, "https://allporncomics.co/manga/x/");
  assert.deepEqual(
    autoCtx.calls.map((c) => c.url),
    ["https://allporncomics.co/popular-comics/"],
  );
  assert.equal(await autoKv.get(settings.ACTIVE_DOMAIN_KEY), "https://allporncomics.co");

  // Settings schema advertises the mode and preferred domain controls.
  const schema = await settings.getSettingsSchema({});
  assert.deepEqual(schema.map((f) => f.key), ["domainMode", "preferredDomain"]);
});

test("AllPornComic WAF challenge failover shares one WebView budget across both domains", async () => {
  const posts = load("allporncomic", "posts");
  const signal = new AbortController().signal;
  const challenge = "<html><title>Just a moment...</title></html>";
  const ctx = createMockContext(() => challenge, {
    openWebView: async () => ({
      data: challenge,
      cookies: "cf_clearance=1",
      cookieMap: {},
      userAgent: "UA",
      url: "https://allporncomic.com/",
    }),
  });
  await expectReject(() =>
    posts.getPosts({ filter: "/porncomic/", page: 1, signal, providerContext: ctx.providerContext }),
  );
  assert.equal(ctx.openWebViewCalls.length, 1);
  assert.equal(ctx.openWebViewCalls[0].url, "https://allporncomic.com/porncomic/");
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
// NovelCrow
// ---------------------------------------------------------------------------

test("NovelCrow lists, paginates, parses Madara cards and search pages", async () => {
  const posts = load("novelcrow", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="page-item-detail" data-post-id="11">
      <div class="item-thumb"><a href="/comic/one/" title="One"><img data-src="https://cdn.novelcrow.com/one-350x476.jpg?resize=350,476&token=a"></a></div>
      <div class="post-title"><h3><a href="/comic/one/">One Comic</a></h3></div>
      <span class="score">4.6</span>
      <div class="list-chapter"><div class="chapter-item"><a href="/comic/one/chapter-3/">Chapter 3</a></div></div>
    </div>
    <div class="page-item-detail" data-post-id="12">
      <div class="item-thumb"><a href="https://novelcrow.com/comic/two/"><img src="https://cdn.novelcrow.com/two.jpg"></a></div>
      <div class="post-title"><h3><a href="https://novelcrow.com/comic/two/">Two Comic</a></h3></div>
      <span class="score">0</span>
      <div class="list-chapter"><div class="chapter-item"><a href="/comic/two/chapter-12/">Chapter 12</a></div></div>
    </div>
    <div class="page-item-detail"><div class="item-thumb"><a href="/comic/no-title/"><img src="https://cdn.novelcrow.com/x.jpg"></a></div></div>
    <div class="page-item-detail"><div class="item-thumb"><a href="/comic/one/"><img src="https://cdn.novelcrow.com/dup.jpg"></a></div><div class="post-title"><h3><a href="/comic/one/">Duplicate</a></h3></div></div>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/comic-genre/western-v2/page/2/");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/comic-genre/western-v2/",
    page: 2,
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "One Comic");
  assert.equal(result[0].link, "https://novelcrow.com/comic/one/");
  assert.equal(result[0].rating, 4.6);
  assert.equal(result[0].chapterCount, 3);
  assert.equal(result[0].tag, "Chapter 3");
  assert.equal(result[0].image, "https://cdn.novelcrow.com/one.jpg?token=a");
  assert.equal(result[1].title, "Two Comic");
  assert.equal(result[1].rating, undefined);
  assert.equal(result[1].chapterCount, 12);
  assertRequests(ctx, signal);

  const rootCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/page/2/");
    return html;
  });
  assert.equal(
    (await posts.getPosts({ filter: "/", page: 2, providerContext: rootCtx.providerContext })).length,
    2,
  );

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/?s=mania%20comic&post_type=wp-manga");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: " mania comic ",
        page: 1,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(searchCtx, signal);

  const familyCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/?s=family&post_type=wp-manga");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "search:family",
        page: 1,
        signal,
        providerContext: familyCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(familyCtx, signal);

  const searchPage2Ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/page/2/?s=mania&post_type=wp-manga");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "mania",
        page: 2,
        providerContext: searchPage2Ctx.providerContext,
      })
    ).length,
    2,
  );
  const searchFilterPage2Ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/page/2/?s=family&post_type=wp-manga");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "search:family",
        page: 2,
        providerContext: searchFilterPage2Ctx.providerContext,
      })
    ).length,
    2,
  );
  const noRequestCtx = createMockContext(() => {
    throw new Error("empty search must not hit the site");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "   ",
      page: 1,
      providerContext: noRequestCtx.providerContext,
    }),
    [],
  );
  assert.equal(noRequestCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/", page: 1, providerContext: errCtx.providerContext }),
    /NovelCrow getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /NovelCrow getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("NovelCrow meta sorts chapters, falls back to AJAX and stream filters reader images", async () => {
  const meta = load("novelcrow", "meta");
  const stream = load("novelcrow", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><title>Fallback | NovelCrow</title></head><body>
      <div class="post-title"><h1>Hell Match</h1></div>
      <div class="summary_image"><img data-src="https://cdn.novelcrow.com/cover.jpg"></div>
      <div class="description-summary"><div class="summary__content">A real synopsis.</div></div>
      <span class="score">0</span>
      <span id="averagerate" property="ratingValue">4.4</span>
      <div class="genres-content"><a href="/genre/western/">Western</a><a href="/genre/anal/">Anal</a></div>
      <div class="post-content_item"><div class="summary-heading">Artists</div><div class="summary-content">Jane Doe</div></div>
      <div class="post-content_item"><div class="summary-heading">Status</div><div class="summary-content">OnGoing</div></div>
      <div class="post-content_item"><div class="summary-heading">Rank</div><div class="summary-content">N/A, it has 4.2K views</div></div>
      <ul class="listing-chapters_wrap">
        <li class="wp-manga-chapter"><a href="/comic/hell/chapter-2/">Chapter 2</a></li>
        <li class="wp-manga-chapter"><a href="/comic/hell/chapter-1/">Chapter 1</a></li>
        <li class="wp-manga-chapter"><a href="/comic/hell/chapter-2/">Chapter 2</a></li>
      </ul>
    </body></html>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/comic/hell/");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://novelcrow.com/comic/hell/",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(info.title, "Hell Match");
  assert.equal(info.image, "https://cdn.novelcrow.com/cover.jpg");
  assert.equal(info.author, "Jane Doe");
  assert.equal(info.status, "OnGoing");
  assert.equal(info.rating, "4.4");
  assert.equal(info.views, 4200);
  assert.equal(info.synopsis, "A real synopsis.");
  assert.deepEqual(info.tags, ["Western", "Anal"]);
  assert.deepEqual(
    info.linkList[0].directLinks.map((l) => [l.title, l.chapterNumber, l.link]),
    [
      ["Chapter 1", 1, "https://novelcrow.com/comic/hell/chapter-1/"],
      ["Chapter 2", 2, "https://novelcrow.com/comic/hell/chapter-2/"],
    ],
  );
  assert.equal(info.totalChapters, 2);
  assertRequests(ctx, signal);

  const ajaxDetail = detailHtml.replace(
    /<ul class="listing-chapters_wrap">[\s\S]*?<\/ul>/,
    '<div id="manga-chapters-holder" data-id="77"></div>',
  );
  const ajaxHtml =
    '<ul><li class="wp-manga-chapter"><a href="/comic/hell/chapter-2/">Chapter 2</a></li><li class="wp-manga-chapter"><a href="/comic/hell/chapter-1/">Chapter 1</a></li></ul>';
  const ajaxCtx = createMockContext(({ method, url, data }) => {
    if (method === "post") {
      assert.equal(url, "https://novelcrow.com/wp-admin/admin-ajax.php");
      assert.equal(data, "action=manga_get_chapters&manga=77");
      return ajaxHtml;
    }
    return ajaxDetail;
  });
  const ajaxInfo = await meta.getMeta({
    link: "https://novelcrow.com/comic/hell/",
    signal,
    providerContext: ajaxCtx.providerContext,
  });
  assert.deepEqual(
    ajaxInfo.linkList[0].directLinks.map((l) => l.link),
    [
      "https://novelcrow.com/comic/hell/chapter-1/",
      "https://novelcrow.com/comic/hell/chapter-2/",
    ],
  );
  assert.equal(ajaxCtx.calls.length, 2);
  const postCall = ajaxCtx.calls[1];
  assert.equal(postCall.method, "post");
  assert.equal(postCall.config.signal, signal);
  assert.ok(postCall.config.timeout > 0);
  assert.equal(postCall.config.headers.Referer, "https://novelcrow.com/comic/hell/");
  assertRequests(ajaxCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://novelcrow.com/comic/empty/",
        providerContext: createMockContext(() => "<html><body><div>nothing</div></body></html>")
          .providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://novelcrow.com/comic/hell/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /NovelCrow getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortMetaCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://novelcrow.com/comic/hell/",
        signal: controller.signal,
        providerContext: abortMetaCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortMetaCtx.calls.length, 0);

  const readerHtml = `
    <div class="reading-content">
      <img class="wp-manga-chapter-img" data-src="https://cdn.novelcrow.com/pages/1.jpg">
      <img data-src="https://cdn.novelcrow.com/pages/2.webp">
      <img src="data:image/gif;base64,AA">
      <img data-src="https://cdn.novelcrow.com/pages/1.jpg">
      <img src="https://cdn.novelcrow.com/logo.png">
    </div>`;
  const streamCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://novelcrow.com/comic/hell/chapter-1/");
    return readerHtml;
  });
  const pages = await stream.getStream({
    link: "https://novelcrow.com/comic/hell/chapter-1/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    ["https://cdn.novelcrow.com/pages/1.jpg", "https://cdn.novelcrow.com/pages/2.webp"],
  );
  assert.equal(pages[0].headers.Referer, "https://novelcrow.com/");
  assertRequests(streamCtx, signal);

  const seriesHtml = `
    <div class="post-title"><h1>Hell Match</h1></div>
    <ul class="listing-chapters_wrap">
      <li class="wp-manga-chapter"><a href="/comic/hell/chapter-3/">Chapter 3</a></li>
      <li class="wp-manga-chapter"><a href="/comic/hell/chapter-1/">Chapter 1</a></li>
      <li class="wp-manga-chapter"><a href="/comic/hell/chapter-2/">Chapter 2</a></li>
    </ul>`;
  const fallbackCtx = createMockContext(({ url }) => {
    if (url === "https://novelcrow.com/comic/hell/") return seriesHtml;
    assert.equal(url, "https://novelcrow.com/comic/hell/chapter-1/");
    return readerHtml;
  });
  const fallbackPages = await stream.getStream({
    link: "https://novelcrow.com/comic/hell/",
    signal,
    providerContext: fallbackCtx.providerContext,
  });
  assert.equal(fallbackPages.length, 2);
  assert.equal(fallbackCtx.calls.length, 2);
  assertRequests(fallbackCtx, signal);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://novelcrow.com/comic/hell/",
        providerContext: createMockContext(
          () => '<div class="post-title"><h1>Empty</h1></div>',
        ).providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://novelcrow.com/comic/hell/chapter-1/",
        signal: controller.signal,
        providerContext: abortMetaCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortMetaCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// IMHentai
// ---------------------------------------------------------------------------

test("IMHentai lists, paginates categories/search and parses gallery thumbs", async () => {
  const posts = load("imhentai", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="thumb">
      <div class="inner_thumb"><a href="/gallery/101/"><img data-src="https://m11.imhentai.xxx/034/hash1/thumb.jpg"></a></div>
      <div class="gallery_title"><a href="/gallery/101/">Gallery One</a></div>
    </div>
    <div class="thumb">
      <div class="inner_thumb"><a href="https://imhentai.xxx/gallery/102/"><img src="https://m11.imhentai.xxx/034/hash2/thumb.jpg"></a></div>
      <div class="caption"><a href="https://imhentai.xxx/gallery/102/">Gallery Two</a></div>
    </div>
    <div class="thumb">
      <div class="inner_thumb"><a href="/gallery/101/"><img src="https://m11.imhentai.xxx/dup.jpg"></a></div>
      <div class="gallery_title"><a href="/gallery/101/">Duplicate</a></div>
    </div>
    <div class="thumb"><div class="inner_thumb"><a href="/gallery/103/"><img src="https://m11.imhentai.xxx/alt.jpg" alt="Alt Title"></a></div></div>
    <div class="thumb"><div class="inner_thumb"><a href="/gallery/104/">No title</a></div></div>`;
  const rootCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://imhentai.xxx/home/?page=2");
    return html;
  });
  const home = await posts.getPosts({
    filter: "/",
    page: 2,
    signal,
    providerContext: rootCtx.providerContext,
  });
  assert.equal(home.length, 3);
  assert.deepEqual(
    home.map((p) => p.link),
    [
      "https://imhentai.xxx/gallery/101/",
      "https://imhentai.xxx/gallery/102/",
      "https://imhentai.xxx/gallery/103/",
    ],
  );
  assert.equal(home[0].title, "Gallery One");
  assert.equal(home[0].image, "https://m11.imhentai.xxx/034/hash1/cover.jpg");
  assert.equal(home[1].title, "Gallery Two");
  assert.equal(home[1].image, "https://m11.imhentai.xxx/034/hash2/cover.jpg");
  assert.equal(home[2].title, "Alt Title");
  assertRequests(rootCtx, signal);

  const catCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://imhentai.xxx/category/western/?page=3");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/category/western/",
        page: 3,
        providerContext: catCtx.providerContext,
      })
    ).length,
    3,
  );

  const multiCtx = createMockContext(({ url }) => {
    assert.ok(
      url === "https://imhentai.xxx/tag/mother/?page=2" ||
        url === "https://imhentai.xxx/tag/sister/?page=2",
      `Unexpected URL ${url}`,
    );
    return html;
  });
  const merged = await posts.getPosts({
    filter: "multi:/tag/mother/|/tag/sister/",
    page: 2,
    signal,
    providerContext: multiCtx.providerContext,
  });
  assert.equal(merged.length, 3);
  assert.equal(multiCtx.calls.length, 2);
  assertRequests(multiCtx, signal);

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://imhentai.xxx/search/?key=dragon%20ball&page=2");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "dragon ball",
        page: 2,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    3,
  );
  assertRequests(searchCtx, signal);

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "  ",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "gone");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/", page: 1, providerContext: errCtx.providerContext }),
    /IMHentai getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /IMHentai getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("IMHentai meta parses pages/tags/author and stream builds typed g_th pages with viewer fallback", async () => {
  const meta = load("imhentai", "meta");
  const stream = load("imhentai", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><meta name="description" content="A real gallery description."></head><body>
      <div class="left_cover"><img data-src="https://m11.imhentai.xxx/034/hash/cover.jpg"></div>
      <div class="right_details">
        <h1>Gallery Title</h1>
        <div>Pages: 32</div>
        <div><a href="/artist/jane/">Jane Doe</a></div>
        <a href="/tag/western/" class="tag"><span class="split_tag">Tag</span> Western</a>
        <a href="/tag/anal/"><span class="badge">Tag</span> Anal</a>
      </div>
    </body></html>`;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://imhentai.xxx/gallery/1806468/");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://imhentai.xxx/gallery/1806468/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Gallery Title");
  assert.equal(info.image, "https://m11.imhentai.xxx/034/hash/cover.jpg");
  assert.equal(info.author, "Jane Doe");
  assert.equal(info.pages, 32);
  assert.equal(info.synopsis, "A real gallery description.");
  assert.equal(info.linkList[0].directLinks[0].link, "https://imhentai.xxx/gallery/1806468/");
  assert.ok(info.tags.includes("Western"));
  assert.ok(info.tags.includes("Anal"));
  assert.ok(!info.tags.some((tag) => /split_tag|badge/i.test(tag)));
  assertRequests(metaCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://imhentai.xxx/gallery/1806468/",
        providerContext: createMockContext(() => "<html><body><div>no title</div></body></html>")
          .providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://imhentai.xxx/gallery/1806468/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /IMHentai getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://imhentai.xxx/gallery/1806468/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);

  const galleryHtml = `
    <div class="left_cover"><img data-src="https://m11.imhentai.xxx/034/hash/cover.jpg"></div>
    <script>var g_th = $.parseJSON('{"1":"j","2":"w","10":"p","3":"g,123"}');</script>`;
  const galleryCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://imhentai.xxx/gallery/1806468/");
    return galleryHtml;
  });
  const pages = await stream.getStream({
    link: "https://imhentai.xxx/gallery/1806468/",
    signal,
    providerContext: galleryCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://m11.imhentai.xxx/034/hash/1.jpg",
      "https://m11.imhentai.xxx/034/hash/2.webp",
      "https://m11.imhentai.xxx/034/hash/3.gif",
      "https://m11.imhentai.xxx/034/hash/10.png",
    ],
  );
  assertRequests(galleryCtx, signal);

  const viewerHtml = `
    <img id="gimg" src="https://m11.imhentai.xxx/034/hash/1.jpg">
    <script>var g_th = $.parseJSON('{"1":"j","2":"w"}');</script>`;
  const fallbackCtx = createMockContext(({ url }) => {
    if (url === "https://imhentai.xxx/gallery/1806468/") {
      return '<div class="left_cover"><img data-src="https://m11.imhentai.xxx/034/hash/cover.jpg"></div>';
    }
    assert.equal(url, "https://imhentai.xxx/view/1806468/1/");
    return viewerHtml;
  });
  const fallbackPages = await stream.getStream({
    link: "https://imhentai.xxx/gallery/1806468/",
    providerContext: fallbackCtx.providerContext,
  });
  assert.deepEqual(
    fallbackPages.map((p) => p.imageUrl),
    ["https://m11.imhentai.xxx/034/hash/1.jpg", "https://m11.imhentai.xxx/034/hash/2.webp"],
  );
  assert.equal(fallbackCtx.calls.length, 2);
  assert.equal(fallbackCtx.calls[1].url, "https://imhentai.xxx/view/1806468/1/");

  const viewCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://imhentai.xxx/view/1806468/1/");
    return viewerHtml;
  });
  const viewerPages = await stream.getStream({
    link: "https://imhentai.xxx/view/1806468/1/",
    providerContext: viewCtx.providerContext,
  });
  assert.equal(viewerPages.length, 2);
  assert.equal(viewCtx.calls.length, 1);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://imhentai.xxx/gallery/1806468/",
        providerContext: createMockContext(({ url }) => {
          if (url === "https://imhentai.xxx/gallery/1806468/") {
            return '<div class="left_cover"><img data-src="https://m11.imhentai.xxx/034/hash/cover.jpg"></div>';
          }
          assert.equal(url, "https://imhentai.xxx/view/1806468/1/");
          return "<html><body>no viewer images</body></html>";
        }).providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://imhentai.xxx/gallery/1806468/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /IMHentai getStream failed/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://imhentai.xxx/gallery/1806468/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// Erofus
// ---------------------------------------------------------------------------

test("Erofus lists directory cards, paginates sorted/search filters and parses cards", async () => {
  const posts = load("erofus", "posts");
  const signal = new AbortController().signal;
  const html = `
    <a class="a-click" href="/comics/various-authors/author-a">
      <div class="thumbnail"><img data-src="https://www.erofus.com/thumb/1/one.jpeg"></div>
      <div class="thumbnail-title">Author A</div>
    </a>
    <a class="a-click" href="https://www.erofus.com/comics/various-authors/author-b" title="Author B">
      <div class="thumbnail"><img src="https://www.erofus.com/thumb/2/two.jpeg" alt="Ignored"></div>
    </a>
    <a class="a-click" href="/comics/various-authors/author-a"><div class="thumbnail-title">Duplicate</div></a>
    <a class="a-click" href="/comics/various-authors/no-title"><div class="thumbnail"><img src="https://www.erofus.com/thumb/3/three.jpeg"></div></a>
    <a href="/comics/not-click/">Skip</a>`;
  const rootCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://www.erofus.com/?page=2");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/",
    page: 2,
    signal,
    providerContext: rootCtx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "Author A");
  assert.equal(result[0].link, "https://www.erofus.com/comics/various-authors/author-a");
  assert.equal(result[0].image, "https://www.erofus.com/medium/1/one.jpeg");
  assert.equal(result[1].title, "Author B");
  assert.equal(result[1].link, "https://www.erofus.com/comics/various-authors/author-b");
  assert.equal(result[1].image, "https://www.erofus.com/medium/2/two.jpeg");
  assertRequests(rootCtx, signal);

  const filterCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://www.erofus.com/?search=milf&page=2");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "search:milf",
        page: 2,
        providerContext: filterCtx.providerContext,
      })
    ).length,
    2,
  );

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://www.erofus.com/?search=3d%20comics&page=2");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "3d comics",
        page: 2,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(searchCtx, signal);

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "  ",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/", page: 1, providerContext: errCtx.providerContext }),
    /Erofus getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /Erofus getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("Erofus meta follows bounded nested comic directories and rejects unresolved directories", async () => {
  const meta = load("erofus", "meta");
  const signal = new AbortController().signal;
  const rootHtml = `
    <title>Directory</title>
    <a class="a-click" href="/comics/various-authors"><span>Self</span></a>
    <a class="a-click" href="/comics/various-authors/author-a"><span>Author A</span></a>`;
  const authorHtml = `
    <title>Author Directory</title>
    <a class="a-click" href="/comics/various-authors/author-a/leaf-comic"><span>Leaf Comic</span></a>
    <a class="a-click" href="/comics/other-author/x"><span>Unrelated</span></a>`;
  const leafHtml = `
    <html><head><title>Leaf Comic | Erofus</title><meta name="description" content="Leaf description"></head><body>
      <a href="/pic/100/one"><img src="/thumb/61828/one.jpeg"></a>
      <a href="/pic/100/two"><img src="/thumb/61828/two.jpeg"></a>
      <img src="/thumb/61828/junk-logo.png">
    </body></html>`;
  const ctx = createMockContext(({ url }) => {
    if (url === "https://www.erofus.com/comics/various-authors") return rootHtml;
    if (url === "https://www.erofus.com/comics/various-authors/author-a") return authorHtml;
    if (url === "https://www.erofus.com/comics/various-authors/author-a/leaf-comic") {
      return leafHtml;
    }
    throw new Error(`Unexpected URL ${url}`);
  });
  const info = await meta.getMeta({
    link: "https://www.erofus.com/comics/various-authors",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.equal(ctx.calls.length, 3);
  assert.equal(info.title, "Leaf Comic");
  assert.equal(
    info.imdbId,
    "https://www.erofus.com/comics/various-authors/author-a/leaf-comic",
  );
  assert.equal(
    info.linkList[0].directLinks[0].link,
    "https://www.erofus.com/comics/various-authors/author-a/leaf-comic",
  );
  assert.equal(info.pages, 2);
  assert.equal(info.image, "https://www.erofus.com/medium/61828/one.jpeg");
  assert.equal(info.synopsis, "Leaf description");
  assert.deepEqual(info.tags, ["various authors", "author a", "leaf comic"]);
  assertRequests(ctx, signal);

  const depthCtx = createMockContext(({ url }) => {
    const parsed = new URL(url);
    return `<title>Dir</title><a class="a-click" href="${parsed.pathname}/next"><span>Next</span></a>`;
  });
  const thrown = await expectReject(
    () =>
      meta.getMeta({
        link: "https://www.erofus.com/comics/root",
        providerContext: depthCtx.providerContext,
      }),
    /is a directory/i,
  );
  assert.match(thrown.message, /Erofus getMeta failed/i);
  assert.equal(depthCtx.calls.length, 6);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://www.erofus.com/comics/nothing",
        providerContext: createMockContext(() => "<html><body>nothing here</body></html>")
          .providerContext,
      }),
    /is a directory/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://www.erofus.com/comics/various-authors",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /Erofus getMeta failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://www.erofus.com/comics/a",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("Erofus stream maps leaf thumbnails to medium full pages, fallbacks and errors", async () => {
  const stream = load("erofus", "stream");
  const signal = new AbortController().signal;
  const leafHtml = `
    <a href="/pic/100/one"><img src="/thumb/61828/one.jpeg"></a>
    <a href="/pic/100/two"><img data-src="/thumb/61828/two.jpeg" src="data:image/gif;base64,AA"></a>
    <a href="/pic/100/dup"><img src="/thumb/61828/one.jpeg"></a>
    <a href="/pic/100/logo"><img src="/thumb/61828/logo.png"></a>`;
  const ctx = createMockContext(({ url }) => {
    assert.equal(url, "https://www.erofus.com/comics/a/b");
    return leafHtml;
  });
  const pages = await stream.getStream({
    link: "https://www.erofus.com/comics/a/b",
    signal,
    providerContext: ctx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://www.erofus.com/medium/61828/one.jpeg",
      "https://www.erofus.com/medium/61828/two.jpeg",
    ],
  );
  assertRequests(ctx, signal);

  const thumbFallback = await stream.getStream({
    link: "https://www.erofus.com/comics/a/c",
    providerContext: createMockContext(
      () =>
        '<img src="/thumb/1/a.jpeg"><img src="/thumb/1/b.jpeg"><img src="/thumb/1/logo.png">',
    ).providerContext,
  });
  assert.deepEqual(
    thumbFallback.map((p) => p.imageUrl),
    ["https://www.erofus.com/medium/1/a.jpeg", "https://www.erofus.com/medium/1/b.jpeg"],
  );

  const mediumFallback = await stream.getStream({
    link: "https://www.erofus.com/comics/a/d",
    providerContext: createMockContext(
      () => '<img src="/medium/2/c.jpeg"><img src="/medium/2/site-logo.png">',
    ).providerContext,
  });
  assert.deepEqual(
    mediumFallback.map((p) => p.imageUrl),
    ["https://www.erofus.com/medium/2/c.jpeg"],
  );

  await expectReject(
    () =>
      stream.getStream({
        link: "https://www.erofus.com/comics/a/b",
        providerContext: createMockContext(() => "<div>no images</div>").providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://www.erofus.com/comics/a/b",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /Erofus getStream failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      stream.getStream({
        link: "https://www.erofus.com/comics/a/b",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// SVSComics
// ---------------------------------------------------------------------------

test("SVSComics lists/paginates, parses movie items and searches", async () => {
  const posts = load("svscomics", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="movie-item">
      <a class="movie-item__link" href="/mega-milk-drah-navlag-743/">
        <div class="movie-item__img"><img data-src="https://read.svscomics.com/uploads/posts/2026-02/cover.webp"></div>
      </a>
      <h3 class="movie-item__title">Mega Milk</h3>
      <div class="movie-item__meta">45,423 views <span class="ratingtypeplus">22</span> rating</div>
    </div>
    <div class="movie-item">
      <a class="movie-item__link" href="https://read.svscomics.com/second-comic-2/">
        <div class="movie-item__img"><img src="https://read.svscomics.com/uploads/posts/second.webp" alt="Second Comic"></div>
      </a>
      <div class="movie-item__meta">1,200 views <span class="ratingtypeplus">0</span> rating</div>
    </div>
    <div class="movie-item">
      <a class="movie-item__link" href="/mega-milk-drah-navlag-743/"><div class="movie-item__title">Dup</div></a>
    </div>
    <div class="movie-item"><a href="/no-link-class/">Skipped</a></div>`;
  const rootCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://read.svscomics.com/page/2/");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/",
    page: 2,
    signal,
    providerContext: rootCtx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "Mega Milk");
  assert.equal(result[0].link, "https://read.svscomics.com/mega-milk-drah-navlag-743/");
  assert.equal(result[0].image, "https://read.svscomics.com/uploads/posts/2026-02/cover.webp");
  assert.equal(result[0].views, 45423);
  assert.equal(result[0].rating, undefined);
  assert.equal(result[0].cornerTag, undefined);
  assert.equal(result[1].title, "Second Comic");
  assert.equal(result[1].views, 1200);
  assert.equal(result[1].rating, undefined);
  assertRequests(rootCtx, signal);

  const catCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://read.svscomics.com/cartoon/page/2/");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/cartoon/",
        page: 2,
        providerContext: catCtx.providerContext,
      })
    ).length,
    2,
  );

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://read.svscomics.com/search/a%20b/page/2/");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "a b",
        page: 2,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(searchCtx, signal);

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: " ",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/", page: 1, providerContext: errCtx.providerContext }),
    /SVSComics getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /SVSComics getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("SVSComics meta extracts details and scoped chapters; stream collects gallery images", async () => {
  const meta = load("svscomics", "meta");
  const stream = load("svscomics", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><meta name="description" content="Meta description fallback"></head><body>
      <h1 class="inner-page__title">Eric's Dream</h1>
      <div class="inner-page__img"><img data-src="https://read.svscomics.com/uploads/posts/cover.webp"></div>
      <div class="inner-page__main">
        Description: A real synopsis. Read Online
        Artist: corruption3dx Tags: dildo, lesbian Category: 3D
        <a href="https://read.svscomics.com/tags/dildo/">dildo</a>
        <a href="/tags/lesbian/">lesbian</a>
        <span>12,345 views</span>
        <span class="ratingtypeplus">15</span>
        Chapters
        <a href="/erics-dream-1273/chapter-2/">Chapter 2 - Bimbo</a>
        <a href="/erics-dream-1273/chapter-1/">Chapter 1 - Katie</a>
        <a href="/erics-dream-1273/chapter-2/">Chapter 2 - duplicate</a>
        <a href="/other-comic-999/chapter-9/">Other comic</a>
        <a href="/erics-dream-1273/chapter-2/">+22 more</a>
      </div>
    </body></html>`;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://read.svscomics.com/erics-dream-1273/");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://read.svscomics.com/erics-dream-1273/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Eric's Dream");
  assert.equal(info.image, "https://read.svscomics.com/uploads/posts/cover.webp");
  assert.equal(info.author, "corruption3dx");
  assert.equal(info.rating, undefined);
  assert.equal(info.views, 12345);
  assert.equal(info.synopsis, "A real synopsis.");
  assert.deepEqual(info.tags, ["dildo", "lesbian"]);
  assert.deepEqual(
    info.linkList[0].directLinks.map((l) => [l.title, l.chapterNumber, l.link]),
    [
      [
        "Chapter 1 - Katie",
        1,
        "https://read.svscomics.com/erics-dream-1273/chapter-1/",
      ],
      [
        "Chapter 2 - Bimbo",
        2,
        "https://read.svscomics.com/erics-dream-1273/chapter-2/",
      ],
    ],
  );
  assertRequests(metaCtx, signal);

  const singleHtml = `
    <h1 class="inner-page__title">Single Comic</h1>
    <div class="inner-page__img"><img src="https://read.svscomics.com/uploads/posts/single.webp"></div>
    <div class="inner-page__main"><meta name="description" content="Ignored"></div>`;
  const singleCtx = createMockContext(() => singleHtml);
  const single = await meta.getMeta({
    link: "https://read.svscomics.com/single-1/",
    providerContext: singleCtx.providerContext,
  });
  assert.deepEqual(
    single.linkList[0].directLinks.map((l) => [l.link, l.chapterNumber]),
    [["https://read.svscomics.com/single-1/", 1]],
  );

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://read.svscomics.com/x/",
        providerContext: createMockContext(() => "<html><body><div>none</div></body></html>")
          .providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://read.svscomics.com/x/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /SVSComics getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://read.svscomics.com/x/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);

  const chapterHtml = `
    <div class="inner-page__text">
      <a href="https://read.svscomics.com/uploads/posts/2026-12/1.webp"><img src="https://read.svscomics.com/uploads/posts/thumbs/1.webp"></a>
      <a href="/x/thumbs/ignored.jpg"><img data-full="https://read.svscomics.com/uploads/posts/2026-12/2.webp"></a>
      <a href="https://read.svscomics.com/uploads/posts/2026-12/1.webp"><img src="https://read.svscomics.com/uploads/posts/thumbs/1.webp"></a>
      <a href="/not-an-image/page"><img data-src="https://read.svscomics.com/uploads/posts/2026-12/3.webp"></a>
      <a href="https://read.svscomics.com/static/logo.png"><span>logo</span></a>
      <a href="data:image/gif;base64,AA"><span>data</span></a>
    </div>`;
  const streamCtx = createMockContext(({ url }) => {
    assert.equal(
      url,
      "https://read.svscomics.com/erics-dream-1273/chapter-2/",
    );
    return chapterHtml;
  });
  const pages = await stream.getStream({
    link: "https://read.svscomics.com/erics-dream-1273/chapter-2/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://read.svscomics.com/uploads/posts/2026-12/1.webp",
      "https://read.svscomics.com/uploads/posts/2026-12/2.webp",
      "https://read.svscomics.com/uploads/posts/2026-12/3.webp",
    ],
  );
  assertRequests(streamCtx, signal);

  const fallbackHtml = `<div class="inner-page__text">
    <img data-full="https://read.svscomics.com/uploads/posts/5.webp">
    <img data-src="https://read.svscomics.com/uploads/posts/thumbs/6.webp">
    <img src="https://read.svscomics.com/uploads/posts/6.webp">
  </div>`;
  const fallbackPages = await stream.getStream({
    link: "https://read.svscomics.com/x/chapter-1/",
    providerContext: createMockContext(() => fallbackHtml).providerContext,
  });
  assert.deepEqual(
    fallbackPages.map((p) => p.imageUrl),
    [
      "https://read.svscomics.com/uploads/posts/5.webp",
      "https://read.svscomics.com/uploads/posts/6.webp",
    ],
  );

  await expectReject(
    () =>
      stream.getStream({
        link: "https://read.svscomics.com/x/chapter-1/",
        providerContext: createMockContext(() => '<div class="inner-page__text"></div>')
          .providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://read.svscomics.com/x/chapter-1/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /SVSComics getStream failed/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://read.svscomics.com/x/chapter-1/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// MyHentaiComics
// ---------------------------------------------------------------------------

test("MyHentaiComics lists/paginates/search and parses cards with query images", async () => {
  const posts = load("myhentaicomics", "posts");
  const signal = new AbortController().signal;
  const html = `
    <div class="comic-inner">
      <a href="/gallery/thumbnails/65281">
        <div class="comic-thumb"><img src="https://cdn.myhentaicomics.com/mhc/images/One/thumbnail/001.jpg?23"><div class="number-of-pages">12 pages</div></div>
        <div class="comic-info"><h2 class="comic-name">Comic One</h2></div>
      </a>
    </div>
    <div class="comic-inner">
      <a href="https://myhentaicomics.com/gallery/thumbnails/65282">
        <div class="comic-thumb"><img src="https://cdn.myhentaicomics.com/mhc/images/Two/thumbnail/001.jpg?23"></div>
        <div class="comic-info"><h2 class="comic-name">Comic Two</h2></div>
      </a>
    </div>
    <a href="/gallery/thumbnails/65281"><div class="comic-thumb"><img src="https://cdn.myhentaicomics.com/dup.jpg?23"></div><h2 class="comic-name">Dup</h2></a>
    <a href="/gallery/thumbnails/65283"><div class="comic-thumb"><img src="https://cdn.myhentaicomics.com/no-title.jpg?23"></div></a>
    <a href="/gallery/category/14">Category link</a>`;
  const listCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery/category/14/2");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/gallery/category/14",
    page: 2,
    signal,
    providerContext: listCtx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "Comic One");
  assert.equal(result[0].link, "https://myhentaicomics.com/gallery/thumbnails/65281");
  assert.equal(
    result[0].image,
    "https://cdn.myhentaicomics.com/mhc/images/One/original/001.jpg?23",
  );
  assert.equal(
    result[1].image,
    "https://cdn.myhentaicomics.com/mhc/images/Two/original/001.jpg?23",
  );
  assert.equal(result[1].title, "Comic Two");
  assert.equal(result[1].link, "https://myhentaicomics.com/gallery/thumbnails/65282");
  assertRequests(listCtx, signal);

  const rootCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/",
        page: 1,
        providerContext: rootCtx.providerContext,
      })
    ).length,
    2,
  );

  const filterSearchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/search?query=incest");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "search:incest",
        page: 1,
        signal,
        providerContext: filterSearchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(filterSearchCtx, signal);

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/search/2?query=family%20guy");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "family guy",
        page: 2,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(searchCtx, signal);

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/gallery", page: 1, providerContext: errCtx.providerContext }),
    /MyHentaiComics getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /MyHentaiComics getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/gallery",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("MyHentaiComics meta converts covers and stream builds padded original pages with viewer fallback", async () => {
  const meta = load("myhentaicomics", "meta");
  const stream = load("myhentaicomics", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><meta name="description" content="A real MHC description."></head><body>
      <div class="comic-cover"><img src="https://cdn.myhentaicomics.com/mhc/images/Test Title/thumbnail/001.jpg?23"></div>
      <div class="comic-description">
        <h1>Test Title</h1>
        <div>Categories: <a href="/gallery/category/14">Furry</a> <a href="/gallery/category/19">Futanari</a></div>
        <div>Artists: <a href="/gallery/artist/9402">Finkitu</a> <a href="/gallery/artist/9403">LordFink</a></div>
        <div>Groups: <a href="/gallery/group/2">Western</a></div>
        <div>Pages: 12</div>
      </div>
    </body></html>`;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery/thumbnails/65281");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://myhentaicomics.com/gallery/thumbnails/65281",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Test Title");
  assert.equal(
    info.image,
    "https://cdn.myhentaicomics.com/mhc/images/Test Title/original/001.jpg?23",
  );
  assert.equal(info.pages, 12);
  assert.equal(info.author, "Finkitu, LordFink");
  assert.deepEqual(info.tags, ["Furry", "Futanari", "Western"]);
  assert.equal(info.synopsis, "A real MHC description.");
  assertRequests(metaCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://myhentaicomics.com/gallery/thumbnails/65281",
        providerContext: createMockContext(() => "<html><body><div>no title</div></body></html>")
          .providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://myhentaicomics.com/gallery/thumbnails/65281",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /MyHentaiComics getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://myhentaicomics.com/gallery/thumbnails/65281",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);

  const streamCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery/thumbnails/65281");
    return detailHtml;
  });
  const pages = await stream.getStream({
    link: "https://myhentaicomics.com/gallery/thumbnails/65281",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.equal(pages.length, 12);
  assert.equal(
    pages[0].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Test Title/original/001.jpg?23",
  );
  assert.equal(
    pages[11].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Test Title/original/012.jpg?23",
  );
  assert.equal(streamCtx.calls.length, 1);
  assertRequests(streamCtx, signal);

  const showCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery/thumbnails/65281");
    return detailHtml;
  });
  const showPages = await stream.getStream({
    link: "https://myhentaicomics.com/gallery/show/65281/1",
    providerContext: showCtx.providerContext,
  });
  assert.equal(showPages.length, 12);
  assert.equal(showCtx.calls[0].url, "https://myhentaicomics.com/gallery/thumbnails/65281");

  const suffixedDetail = `
    <div class="comic-cover"><img src="https://cdn.myhentaicomics.com/mhc/images/Incestibles/thumbnail/001_002.jpg?23"></div>
    <div class="comic-description"><h1>Incestibles</h1><div>Pages: 3</div></div>`;
  const suffixedCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery/thumbnails/15424");
    return suffixedDetail;
  });
  const suffixedInfo = await meta.getMeta({
    link: "https://myhentaicomics.com/gallery/thumbnails/15424",
    providerContext: suffixedCtx.providerContext,
  });
  assert.equal(
    suffixedInfo.image,
    "https://cdn.myhentaicomics.com/mhc/images/Incestibles/original/001_002.jpg?23",
  );
  assert.equal(suffixedInfo.pages, 3);
  const suffixedCtx2 = createMockContext(({ url }) => {
    assert.equal(url, "https://myhentaicomics.com/gallery/thumbnails/15424");
    return suffixedDetail;
  });
  const suffixedPages = await stream.getStream({
    link: "https://myhentaicomics.com/gallery/thumbnails/15424",
    providerContext: suffixedCtx2.providerContext,
  });
  assert.equal(suffixedPages.length, 3);
  assert.equal(
    suffixedPages[0].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Incestibles/original/001_002.jpg?23",
  );
  assert.equal(
    suffixedPages[1].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Incestibles/original/002_002.jpg?23",
  );
  assert.equal(
    suffixedPages[2].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Incestibles/original/003_002.jpg?23",
  );

  const viewerDetail = `
    <div class="comic-cover"><img src="https://cdn.myhentaicomics.com/odd/cover.jpg"></div>
    <div class="comic-description">Pages: 3</div>`;
  const viewerHtml = `
    <img src="https://cdn.myhentaicomics.com/mhc/images/logomhc/thumbnail/001.jpg">
    <img src="https://cdn.myhentaicomics.com/mhc/images/Fallback/original/001.jpg?23">`;
  const viewerCtx = createMockContext(({ url }) => {
    if (url === "https://myhentaicomics.com/gallery/thumbnails/777") return viewerDetail;
    assert.equal(url, "https://myhentaicomics.com/gallery/show/777/1");
    return viewerHtml;
  });
  const viewerPages = await stream.getStream({
    link: "https://myhentaicomics.com/gallery/thumbnails/777",
    providerContext: viewerCtx.providerContext,
  });
  assert.equal(viewerPages.length, 3);
  assert.equal(
    viewerPages[0].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Fallback/original/001.jpg?23",
  );
  assert.equal(
    viewerPages[2].imageUrl,
    "https://cdn.myhentaicomics.com/mhc/images/Fallback/original/003.jpg?23",
  );
  assert.equal(viewerCtx.calls.length, 2);
  assert.equal(viewerCtx.calls[1].url, "https://myhentaicomics.com/gallery/show/777/1");

  await expectReject(
    () =>
      stream.getStream({
        link: "https://myhentaicomics.com/gallery/other/777",
        providerContext: createMockContext(() => detailHtml).providerContext,
      }),
    /Invalid MyHentaiComics gallery link/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://myhentaicomics.com/gallery/thumbnails/777",
        providerContext: createMockContext(
          () => '<div class="comic-description">No page count</div>',
        ).providerContext,
      }),
    /did not list a page count/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://myhentaicomics.com/gallery/thumbnails/777",
        providerContext: createMockContext(({ url }) => {
          if (url === "https://myhentaicomics.com/gallery/thumbnails/777") return viewerDetail;
          assert.equal(url, "https://myhentaicomics.com/gallery/show/777/1");
          return "<html><body>no images</body></html>";
        }).providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://myhentaicomics.com/gallery/thumbnails/65281",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /MyHentaiComics getStream failed/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://myhentaicomics.com/gallery/thumbnails/65281",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// MyComicsXXX
// ---------------------------------------------------------------------------

test("MyComicsXXX lists/paginates/search and parses card boxes", async () => {
  const posts = load("mycomicsxxx", "posts");
  const signal = new AbortController().signal;
  const html = `
    <h2 class="cards-text">Search: family</h2>
    <ul class="cards">
      <li class="card-box">
        <a class="card-category" href="https://mycomicsxxx.com/category/slug/">Slug</a>
        <a href="https://mycomicsxxx.com/comic-one/" title="Comic One"><img class="card-thumbnail" src="https://mycomicsxxx.com/wp-content/uploads/one.jpg"><p class="card-title">Comic One Text</p></a>
      </li>
      <li class="card-box">
        <a class="card-category" href="/category/other/">Other</a>
        <a href="/comic-two/"><img class="card-thumbnail" src="https://mycomicsxxx.com/wp-content/uploads/two.jpg"><p class="card-title">Comic Two</p></a>
      </li>
      <li class="card-box">
        <a class="card-category" href="/category/dup/">Dup</a>
        <a href="/comic-one/" title="Dup"><img src="https://mycomicsxxx.com/wp-content/uploads/dup.jpg"><p class="card-title">Dup</p></a>
      </li>
      <li class="card-box"><a class="card-category" href="/category/no/">No comic</a></li>
    </ul>`;
  const rootCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/page/2/");
    return html;
  });
  const result = await posts.getPosts({
    filter: "/",
    page: 2,
    signal,
    providerContext: rootCtx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "Comic One");
  assert.equal(result[0].link, "https://mycomicsxxx.com/comic-one/");
  assert.equal(result[0].image, "https://mycomicsxxx.com/wp-content/uploads/one.jpg");
  assert.equal(result[1].title, "Comic Two");
  assert.equal(result[1].link, "https://mycomicsxxx.com/comic-two/");
  assertRequests(rootCtx, signal);

  const catCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/category/slug/page/2/");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/category/slug/",
        page: 2,
        providerContext: catCtx.providerContext,
      })
    ).length,
    2,
  );

  const queryFilterCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/page/2/?s=test");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/?s=test",
        page: 2,
        providerContext: queryFilterCtx.providerContext,
      })
    ).length,
    2,
  );

  const searchFilterCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/page/2/?s=family");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "search:family",
        page: 2,
        providerContext: searchFilterCtx.providerContext,
      })
    ).length,
    2,
  );

  const searchOverflowCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/page/3/?s=family");
    return '<h2 class="cards-text">Latest</h2><ul class="cards"><li class="card-box">home</li></ul>';
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "family",
      page: 3,
      providerContext: searchOverflowCtx.providerContext,
    }),
    [],
  );

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/page/2/?s=big%20breast");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "big breast",
        page: 2,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(searchCtx, signal);

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "  ",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/", page: 1, providerContext: errCtx.providerContext }),
    /MyComicsXXX getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /MyComicsXXX getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("MyComicsXXX meta/stream extract gallery links, tags, fallback uploads and errors", async () => {
  const meta = load("mycomicsxxx", "meta");
  const stream = load("mycomicsxxx", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><meta name="description" content="MyComicsXXX description"></head><body>
      <h1 class="content">Comic Title</h1>
      <ul class="gallery-comics">
        <li><a href="https://mycomicsxxx.com/wp-content/uploads/p1.jpg"><img src="https://mycomicsxxx.com/wp-content/uploads/p1-300x203.jpg"></a></li>
        <li><a href="https://mycomicsxxx.com/wp-content/uploads/p2.jpg"><img src="https://mycomicsxxx.com/wp-content/uploads/p2-300x203.jpg"></a></li>
        <li><a href="https://mycomicsxxx.com/wp-content/uploads/p3.jpg"><img src="https://mycomicsxxx.com/wp-content/uploads/p3-300x203.jpg"></a></li>
      </ul>
      <div class="terms">
        <a href="/category/slug/" rel="category">Slug</a>
        <a href="/tag/3d/" rel="tag">3D</a>
        <a href="/tag/elf/" rel="tag">Elf</a>
      </div>
    </body></html>`;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/eliana-the-elf-3-sedes-ds/");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://mycomicsxxx.com/eliana-the-elf-3-sedes-ds/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Comic Title");
  assert.equal(info.image, "https://mycomicsxxx.com/wp-content/uploads/p1.jpg");
  assert.equal(info.pages, 3);
  assert.equal(info.author, "Slug");
  assert.deepEqual(info.tags, ["Slug", "3D", "Elf"]);
  assert.equal(info.synopsis, "MyComicsXXX description");
  assert.equal(
    info.linkList[0].directLinks[0].link,
    "https://mycomicsxxx.com/eliana-the-elf-3-sedes-ds/",
  );
  assertRequests(metaCtx, signal);

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://mycomicsxxx.com/x/",
        providerContext: createMockContext(
          () => '<html><body><div class="terms">none</div></body></html>',
        ).providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://mycomicsxxx.com/x/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /MyComicsXXX getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://mycomicsxxx.com/x/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);

  const streamHtml = `
    <ul class="gallery-comics">
      <li><a href="/wp-content/uploads/1.jpg">One</a></li>
      <li><a href="/wp-content/uploads/1.jpg">Duplicate</a></li>
      <li><a href="/wp-content/uploads/logo.png">Junk</a></li>
      <li><a href="/read-more/">Text</a></li>
      <li><a href="https://mycomicsxxx.com/wp-content/uploads/2.webp">Two</a></li>
    </ul>`;
  const streamCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://mycomicsxxx.com/eliana-the-elf-3-sedes-ds/");
    return streamHtml;
  });
  const pages = await stream.getStream({
    link: "https://mycomicsxxx.com/eliana-the-elf-3-sedes-ds/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://mycomicsxxx.com/wp-content/uploads/1.jpg",
      "https://mycomicsxxx.com/wp-content/uploads/2.webp",
    ],
  );
  assertRequests(streamCtx, signal);

  const fallbackHtml = `
    <div class="content margin">
      <img src="https://mycomicsxxx.com/wp-content/uploads/a.jpg">
      <img src="https://mycomicsxxx.com/wp-content/uploads/b.jpg">
      <img src="https://other.example/x.jpg">
    </div>`;
  const fallbackPages = await stream.getStream({
    link: "https://mycomicsxxx.com/x/",
    providerContext: createMockContext(() => fallbackHtml).providerContext,
  });
  assert.deepEqual(
    fallbackPages.map((p) => p.imageUrl),
    [
      "https://mycomicsxxx.com/wp-content/uploads/a.jpg",
      "https://mycomicsxxx.com/wp-content/uploads/b.jpg",
    ],
  );

  await expectReject(
    () =>
      stream.getStream({
        link: "https://mycomicsxxx.com/x/",
        providerContext: createMockContext(() => '<ul class="gallery-comics"></ul>')
          .providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://mycomicsxxx.com/x/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /MyComicsXXX getStream failed/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://mycomicsxxx.com/x/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// GedeComix
// ---------------------------------------------------------------------------

test("GedeComix lists/sorts/searches and parses article cards", async () => {
  const posts = load("gedecomix", "posts");
  const signal = new AbortController().signal;
  const html = `
    <article class="mc-card" data-comic="https://gedecomix.com/porncomic/secret-desire-nandof/" data-latest="https://gedecomix.com/porncomic/secret-desire-nandof/7-secret-desire-chapter-7/">
      <a class="mc-card__cover" href="https://gedecomix.com/porncomic/secret-desire-nandof/"><img class="mc-card__img" src="https://gedecomix.com/static/2026/08/001-21-386x556.webp" alt="Secret"></a>
      <h3 class="mc-card__title"><a href="/porncomic/secret-desire-nandof/">Secret Desires [NandoF]</a></h3>
      <span class="mc-card__rating">4.7</span>
      <div class="mc-card__chapters"><a class="mc-card__chapter" href="https://gedecomix.com/porncomic/secret-desire-nandof/7-secret-desire-chapter-7/">Chapter 7</a></div>
    </article>
    <article class="mc-card" data-comic="https://gedecomix.com/porncomic/other/">
      <h3 class="mc-card__title"><a href="/porncomic/other/">Other Comic</a></h3>
      <img src="/static/other.webp" alt="Other">
      <span class="mc-card__rating">N/A</span>
      <div class="mc-card__chapters"><a class="mc-card__chapter" href="/porncomic/other/3-other-chapter-3/">Chapter 3</a></div>
    </article>
    <article class="mc-card" data-comic="/porncomic/secret-desire-nandof/"><h3 class="mc-card__title"><a href="/porncomic/secret-desire-nandof/">Dup</a></h3></article>
    <article class="mc-card"><h3 class="mc-card__title"><a href="/porncomic/no-title/"></a></h3></article>`;
  const defaultCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://gedecomix.com/porn-comics/page/2/");
    return html;
  });
  const root = await posts.getPosts({
    filter: "/",
    page: 2,
    signal,
    providerContext: defaultCtx.providerContext,
  });
  assert.equal(root.length, 2);
  assert.equal(root[0].title, "Secret Desires [NandoF]");
  assert.equal(root[0].link, "https://gedecomix.com/porncomic/secret-desire-nandof/");
  assert.equal(root[0].image, "https://gedecomix.com/static/2026/08/001-21.webp");
  assert.equal(root[0].rating, 4.7);
  assert.equal(root[0].chapterCount, 7);
  assert.equal(root[0].tag, "Chapter 7");
  assert.equal(root[1].title, "Other Comic");
  assert.equal(root[1].link, "https://gedecomix.com/porncomic/other/");
  assert.equal(root[1].image, "https://gedecomix.com/static/other.webp");
  assert.equal(root[1].rating, undefined);
  assert.equal(root[1].chapterCount, 3);
  assertRequests(defaultCtx, signal);

  const sortCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://gedecomix.com/porn-comics/page/2/?m_orderby=views");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/porn-comics/?m_orderby=views",
        page: 2,
        providerContext: sortCtx.providerContext,
      })
    ).length,
    2,
  );

  const genreCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://gedecomix.com/comics-genre/western/page/3/");
    return html;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/comics-genre/western/",
        page: 3,
        providerContext: genreCtx.providerContext,
      })
    ).length,
    2,
  );

  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://gedecomix.com/page/2/?s=secret%20desire");
    return html;
  });
  assert.equal(
    (
      await posts.getSearchPosts({
        searchQuery: "secret desire",
        page: 2,
        signal,
        providerContext: searchCtx.providerContext,
      })
    ).length,
    2,
  );
  assertRequests(searchCtx, signal);

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: " ",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () => posts.getPosts({ filter: "/porn-comics/", page: 1, providerContext: errCtx.providerContext }),
    /GedeComix getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /GedeComix getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/porn-comics/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("GedeComix meta extracts terms/stats/chapters and stream filters reader images", async () => {
  const meta = load("gedecomix", "meta");
  const stream = load("gedecomix", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><meta property="og:image" content="https://gedecomix.com/static/og.webp"></head><body>
      <h1 id="mc-title">Secret Desires [NandoF]</h1>
      <img class="mc-hero__img" src="https://gedecomix.com/static/2026/08/001-21-386x556.webp">
      <span class="mc-tag--status">Completed</span>
      <span data-mc="avg">4.7</span>
      <div class="mc-stats">4.7 38 ratings 376.2K total views 376.4K views / month</div>
      <div class="mc-summary">Summary A real GedeComix synopsis.</div>
      <dl class="mc-terms">
        <div class="mc-terms__row"><dt>Genre(s)</dt><dd><a href="/comics-genre/western/">3D</a></dd></div>
        <div class="mc-terms__row"><dt>Artist(s)</dt><dd><a href="/comics-artist/nandof/">NandoF</a></dd></div>
        <div class="mc-terms__row"><dt>Tags</dt><dd><a href="/comics-tag/incest/">Incest</a> <a href="/comics-tag/milf/">Milf</a></dd></div>
      </dl>
      <a class="mc-chapter__link" href="/porncomic/secret-desire-nandof/2-secret-desire-chapter-2/">Chapter 2</a>
      <a class="mc-chapter__link" href="/porncomic/secret-desire-nandof/1-secret-desire-chapter-1/">Chapter 1</a>
      <a class="mc-chapter__link" href="/porncomic/secret-desire-nandof/1-secret-desire-chapter-1/">Chapter 1 duplicate</a>
    </body></html>`;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://gedecomix.com/porncomic/secret-desire-nandof/");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://gedecomix.com/porncomic/secret-desire-nandof/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Secret Desires [NandoF]");
  assert.equal(info.image, "https://gedecomix.com/static/2026/08/001-21.webp");
  assert.equal(info.author, "NandoF");
  assert.equal(info.status, "Completed");
  assert.equal(info.rating, "4.7");
  assert.equal(info.views, 376200);
  assert.equal(info.synopsis, "A real GedeComix synopsis.");
  assert.deepEqual(info.tags, ["3D", "Incest", "Milf"]);
  assert.deepEqual(
    info.linkList[0].directLinks.map((l) => [l.title, l.chapterNumber, l.link]),
    [
      [
        "Chapter 1",
        1,
        "https://gedecomix.com/porncomic/secret-desire-nandof/1-secret-desire-chapter-1/",
      ],
      [
        "Chapter 2",
        2,
        "https://gedecomix.com/porncomic/secret-desire-nandof/2-secret-desire-chapter-2/",
      ],
    ],
  );
  assertRequests(metaCtx, signal);

  const singleHtml = `
    <h1 id="mc-title">Standalone</h1>
    <div class="mc-summary">Summary Only one chapter.</div>`;
  const single = await meta.getMeta({
    link: "https://gedecomix.com/porncomic/standalone/",
    providerContext: createMockContext(() => singleHtml).providerContext,
  });
  assert.deepEqual(
    single.linkList[0].directLinks.map((l) => [l.title, l.chapterNumber, l.link]),
    [["Standalone", 1, "https://gedecomix.com/porncomic/standalone/"]],
  );

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://gedecomix.com/porncomic/x/",
        providerContext: createMockContext(() => "<html><body><div>none</div></body></html>")
          .providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://gedecomix.com/porncomic/x/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /GedeComix getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://gedecomix.com/porncomic/x/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);

  const chapterHtml = `
    <div class="mc-reader">
      <img class="mc-rpage__img" data-src="https://gedecomix.com/static/WP-manga/data/manga_1/hash/001.webp">
      <img class="mc-rpage__img" src="https://gedecomix.com/static/WP-manga/data/manga_1/hash/002.webp">
      <img class="mc-rpage__img" data-src="https://gedecomix.com/static/WP-manga/data/manga_1/hash/001.webp">
      <img class="mc-rpage__img" src="data:image/gif;base64,AA">
      <img class="mc-rpage__img" src="https://gedecomix.com/static/gedecomix-logo.webp">
      <img class="mc-rpage__img" src="https://gedecomix.com/static/site-logo.webp">
    </div>`;
  const streamCtx = createMockContext(({ url }) => {
    assert.equal(
      url,
      "https://gedecomix.com/porncomic/secret-desire-nandof/1-secret-desire-chapter-1/",
    );
    return chapterHtml;
  });
  const pages = await stream.getStream({
    link: "https://gedecomix.com/porncomic/secret-desire-nandof/1-secret-desire-chapter-1/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://gedecomix.com/static/WP-manga/data/manga_1/hash/001.webp",
      "https://gedecomix.com/static/WP-manga/data/manga_1/hash/002.webp",
    ],
  );
  assertRequests(streamCtx, signal);

  await expectReject(
    () =>
      stream.getStream({
        link: "https://gedecomix.com/porncomic/x/1-x-chapter-1/",
        providerContext: createMockContext(() => '<div class="mc-reader"></div>').providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://gedecomix.com/porncomic/x/1-x-chapter-1/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /GedeComix getStream failed/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://gedecomix.com/porncomic/x/1-x-chapter-1/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

// ---------------------------------------------------------------------------
// ILikeComix
// ---------------------------------------------------------------------------

test("ILikeComix lists/searches/paginates, parses archive and post cards", async () => {
  const posts = load("ilikecomix", "posts");
  const signal = new AbortController().signal;
  const archiveHtml = `
    <article class="nrn-manga-card">
      <a class="nrn-card-cover" href="https://ilikecomix.com/western-eroticism/mania-melkor-mancin/">
        <img class="nrn-card-img" src="https://ilikecomix.com/comic/2026/08/Mania-33-240x360.webp" alt="Mania cover">
      </a>
      <h2 class="nrn-card-title"><a href="https://ilikecomix.com/western-eroticism/mania-melkor-mancin/">Mania [Melkor Mancin]</a></h2>
      <div class="nrn-card-chapters"><a class="nrn-chapter-link" href="#">Chapter 44</a><a class="nrn-chapter-link" href="#">Chapter 43</a></div>
      <span class="nrn-rating-num">4.4</span>
    </article>
    <article class="nrn-manga-card">
      <a class="nrn-card-cover" href="/3d-cgi-comics/second/"><img class="nrn-card-img" srcset="/comic/2020/01/second-150x230.webp 150w, /comic/2020/01/second-240x360.webp 240w" alt="Second Comic cover"></a>
      <span class="nrn-rating-num">N/A</span>
    </article>
    <article class="nrn-manga-card">
      <a class="nrn-card-cover" href="https://ilikecomix.com/western-eroticism/mania-melkor-mancin/"><img class="nrn-card-img" src="https://ilikecomix.com/dup.webp" alt="Dup"></a>
    </article>`;
  const archiveCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://ilikecomix.com/c-book/3d-cgi-comics/page/2/");
    return archiveHtml;
  });
  const result = await posts.getPosts({
    filter: "/c-book/3d-cgi-comics/",
    page: 2,
    signal,
    providerContext: archiveCtx.providerContext,
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].title, "Mania [Melkor Mancin]");
  assert.equal(result[0].link, "https://ilikecomix.com/western-eroticism/mania-melkor-mancin/");
  assert.equal(result[0].image, "https://ilikecomix.com/comic/2026/08/Mania-33.webp");
  assert.equal(result[0].rating, 4.4);
  assert.equal(result[0].chapterCount, 44);
  assert.equal(result[1].title, "Second Comic");
  assert.equal(result[1].link, "https://ilikecomix.com/3d-cgi-comics/second/");
  assert.equal(result[1].image, "https://ilikecomix.com/comic/2020/01/second.webp");
  assert.equal(result[1].rating, undefined);
  assert.equal(result[1].chapterCount, 1);
  assertRequests(archiveCtx, signal);

  const defaultCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://ilikecomix.com/c-book/western-eroticism/");
    return archiveHtml;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/",
        page: 1,
        providerContext: defaultCtx.providerContext,
      })
    ).length,
    2,
  );

  const searchHtml = `
    <article id="post-1" class="post">
      <h2 class="post-title entry-title"><a href="https://ilikecomix.com/western-eroticism/mania-melkor-mancin/">Mania [Melkor Mancin]</a></h2>
      <img src="https://ilikecomix.com/comic/2026/08/Mania-33-346x332-392x600-q72.webp">
      <p class="hdp-search-rating"><span class="screen-reader-text">Rated 4.5 out of 5 (45 ratings)</span><span aria-hidden="true">4.5</span></p>
    </article>
    <article class="post">
      <h2 class="entry-title"><a href="/3d-cgi-comics/second/" title="Second Comic">Second Comic</a></h2>
      <p class="hdp-search-rating">4.2 out of 5</p>
    </article>`;
  const searchCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://ilikecomix.com/page/2/?s=mania");
    return searchHtml;
  });
  const searched = await posts.getSearchPosts({
    searchQuery: "mania",
    page: 2,
    signal,
    providerContext: searchCtx.providerContext,
  });
  assert.equal(searched.length, 2);
  assert.equal(searched[0].title, "Mania [Melkor Mancin]");
  assert.equal(searched[0].image, "https://ilikecomix.com/comic/2026/08/Mania-33.webp");
  assert.equal(searched[0].rating, 4.5);
  assert.equal(searched[1].title, "Second Comic");
  assert.equal(searched[1].link, "https://ilikecomix.com/3d-cgi-comics/second/");
  assert.equal(searched[1].rating, 4.2);
  assertRequests(searchCtx, signal);

  const fallbackCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://ilikecomix.com/?s=mania");
    return searchHtml;
  });
  assert.equal(
    (
      await posts.getPosts({
        filter: "/?s=mania",
        page: 1,
        providerContext: fallbackCtx.providerContext,
      })
    ).length,
    2,
  );

  const noQueryCtx = createMockContext(() => {
    throw new Error("empty search must not fetch");
  });
  assert.deepEqual(
    await posts.getSearchPosts({
      searchQuery: "  ",
      page: 1,
      providerContext: noQueryCtx.providerContext,
    }),
    [],
  );
  assert.equal(noQueryCtx.calls.length, 0);

  const errCtx = createMockContext(() => {
    throw httpError(404, "missing");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/c-book/western-eroticism/",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /ILikeComix getPosts failed/i,
  );
  await expectReject(
    () =>
      posts.getSearchPosts({
        searchQuery: "x",
        page: 1,
        providerContext: errCtx.providerContext,
      }),
    /ILikeComix getSearchPosts failed/i,
  );

  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      posts.getPosts({
        filter: "/c-book/western-eroticism/",
        page: 1,
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
});

test("ILikeComix meta extracts cover/tags/rating and WMC or single chapters; stream collects pswp pages", async () => {
  const meta = load("ilikecomix", "meta");
  const stream = load("ilikecomix", "stream");
  const signal = new AbortController().signal;
  const detailHtml = `
    <html><head><meta name="description" content="An ILikeComix description."><meta property="og:image" content="https://ilikecomix.com/og.jpg"></head><body>
      <h1 class="post-title entry-title"><a href="https://ilikecomix.com/western-eroticism/mania/">Mania [Melkor Mancin]</a></h1>
      <div data-post-cover="https://ilikecomix.com/comic/2026/08/Mania-33-240x360.webp" data-comic-cover="https://ilikecomix.com/comic/2026/08/Mania-33.webp"></div>
      <div class="hdp-post-tags__list"><a href="/comics-tag/bigboobs/">Big Boobs</a><a href="/comics-tag/milf/">Milf</a></div>
      <span class="post-category"><a href="/c-book/western-eroticism/">Western</a></span>
      <div class="entry-content">
        <div class="mrs-bar">
          <div class="kjpvc-counter" data-post-id="1140559"><span class="kjpvc-count">18.9K</span> <span class="kjpvc-label">views</span></div>
        </div>
        Average 4.6 out of 5 from 12 votes
      </div>
      <div class="hdp-wmc">
        <a class="hdp-wmc__chapter-btn" href="https://ilikecomix.com/western-eroticism/mania/?chapter=ch-2-9671" data-wmc-slug="ch-2-9671" data-wmc-short-title="Chapter 2">2</a>
        <a class="hdp-wmc__chapter-btn" href="https://ilikecomix.com/western-eroticism/mania/?chapter=ch-1-9670" data-wmc-slug="ch-1-9670" data-wmc-short-title="Chapter 1">1</a>
      </div>
    </body></html>`;
  const metaCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://ilikecomix.com/western-eroticism/mania/");
    return detailHtml;
  });
  const info = await meta.getMeta({
    link: "https://ilikecomix.com/western-eroticism/mania/",
    signal,
    providerContext: metaCtx.providerContext,
  });
  assert.equal(info.title, "Mania [Melkor Mancin]");
  assert.equal(info.image, "https://ilikecomix.com/comic/2026/08/Mania-33.webp");
  assert.equal(info.rating, "4.6");
  assert.equal(info.views, 18900);
  assert.deepEqual(info.tags, ["Big Boobs", "Milf", "Western"]);
  assert.equal(info.synopsis, "An ILikeComix description.");
  assert.deepEqual(
    info.linkList[0].directLinks.map((l) => [l.title, l.chapterNumber, l.link]),
    [
      [
        "Chapter 1",
        1,
        "https://ilikecomix.com/western-eroticism/mania/?chapter=ch-1-9670",
      ],
      [
        "Chapter 2",
        2,
        "https://ilikecomix.com/western-eroticism/mania/?chapter=ch-2-9671",
      ],
    ],
  );
  assertRequests(metaCtx, signal);

  const singleHtml = `
    <h1 class="post-title entry-title"><a href="https://ilikecomix.com/western-eroticism/long-night/">A Long Night</a></h1>
    <div data-post-cover="https://ilikecomix.com/comic/2026/11/image001-50.webp"></div>`;
  const single = await meta.getMeta({
    link: "https://ilikecomix.com/western-eroticism/long-night/",
    providerContext: createMockContext(() => singleHtml).providerContext,
  });
  assert.equal(single.title, "A Long Night");
  assert.deepEqual(
    single.linkList[0].directLinks.map((l) => [l.title, l.chapterNumber, l.link]),
    [["A Long Night", 1, "https://ilikecomix.com/western-eroticism/long-night/"]],
  );
  assert.equal(single.rating, undefined);
  assert.equal(single.views, undefined);

  const mrsHtml = `
    <h1 class="post-title entry-title"><a href="https://ilikecomix.com/western-eroticism/mrs/">Mrs Rating</a></h1>
    <div data-comic-cover="https://ilikecomix.com/comic/mrs.webp"></div>
    <div class="entry-content">
      <p class="mrs__summary">
        <span class="mrs__sr" data-mrs-sr>Average 4.8 out of 5 from 5 votes</span>
        <span class="mrs__avg" aria-hidden="true"><strong data-mrs-avg>4.8</strong>/5</span>
      </p>
    </div>`;
  const mrsInfo = await meta.getMeta({
    link: "https://ilikecomix.com/western-eroticism/mrs/",
    providerContext: createMockContext(() => mrsHtml).providerContext,
  });
  assert.equal(mrsInfo.rating, "4.8");

  await expectReject(
    () =>
      meta.getMeta({
        link: "https://ilikecomix.com/x/",
        providerContext: createMockContext(
          () => '<html><body><div class="entry-content">text</div></body></html>',
        ).providerContext,
      }),
    /did not contain a title/i,
  );
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://ilikecomix.com/x/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /ILikeComix getMeta failed/i,
  );
  const controller = new AbortController();
  controller.abort();
  const abortCtx = createMockContext(() => {
    throw new Error("must not fetch after abort");
  });
  await expectReject(
    () =>
      meta.getMeta({
        link: "https://ilikecomix.com/x/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);

  const streamHtml = `
    <div class="pswp-gallery">
      <div class="pswp-gallery__item"><a href="https://ilikecomix.com/comic/2026/08/Mania-1.webp"><img src="https://ilikecomix.com/thumb-1.webp"></a></div>
      <div class="pswp-gallery__item"><a href="/comic/2026/08/Mania-2.jpg">Two</a></div>
      <div class="pswp-gallery__item"><a href="https://ilikecomix.com/comic/2026/08/Mania-1.webp">Dup</a></div>
      <div class="pswp-gallery__item"><a href="https://ilikecomix.com/comic/avatar-1.webp">Avatar</a></div>
      <div class="pswp-gallery__item"><a href="https://ilikecomix.com/wp-content/logo.png">Logo</a></div>
      <div class="pswp-gallery__item"><a href="https://ilikecomix.com/read-more/">Not image</a></div>
    </div>`;
  const streamCtx = createMockContext(({ url }) => {
    assert.equal(url, "https://ilikecomix.com/western-eroticism/mania/");
    return streamHtml;
  });
  const pages = await stream.getStream({
    link: "https://ilikecomix.com/western-eroticism/mania/",
    signal,
    providerContext: streamCtx.providerContext,
  });
  assert.deepEqual(
    pages.map((p) => p.imageUrl),
    [
      "https://ilikecomix.com/comic/2026/08/Mania-1.webp",
      "https://ilikecomix.com/comic/2026/08/Mania-2.jpg",
    ],
  );
  assertRequests(streamCtx, signal);

  const readingHtml = `
    <div class="reading-content">
      <img data-src="https://ilikecomix.com/comic/2026/08/Page-1.webp">
      <img src="https://ilikecomix.com/comic/icon.png">
      <img data-src="https://ilikecomix.com/comic/2026/08/Page-2.webp">
    </div>`;
  const readingPages = await stream.getStream({
    link: "https://ilikecomix.com/x/",
    providerContext: createMockContext(() => readingHtml).providerContext,
  });
  assert.deepEqual(
    readingPages.map((p) => p.imageUrl),
    [
      "https://ilikecomix.com/comic/2026/08/Page-1.webp",
      "https://ilikecomix.com/comic/2026/08/Page-2.webp",
    ],
  );

  await expectReject(
    () =>
      stream.getStream({
        link: "https://ilikecomix.com/x/",
        providerContext: createMockContext(() => '<div class="pswp-gallery"></div>')
          .providerContext,
      }),
    /No reader pages found/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://ilikecomix.com/x/",
        providerContext: createMockContext(() => {
          throw httpError(404, "missing");
        }).providerContext,
      }),
    /ILikeComix getStream failed/i,
  );
  await expectReject(
    () =>
      stream.getStream({
        link: "https://ilikecomix.com/x/",
        signal: controller.signal,
        providerContext: abortCtx.providerContext,
      }),
    /aborted/i,
  );
  assert.equal(abortCtx.calls.length, 0);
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
