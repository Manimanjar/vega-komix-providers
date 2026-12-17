const axios = require("axios");
const cheerio = require("cheerio");

function createKvStore(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get: async (key) => store.get(key),
    set: async (key, value) => {
      store.set(key, value);
    },
    delete: async (key) => store.delete(key),
    keys: async () => Array.from(store.keys()),
    clear: async () => {
      store.clear();
    },
    _dump: () => Object.fromEntries(store.entries()),
  };
}

function createProviderContext(overrides = {}) {
  return {
    axios,
    cheerio,
    commonHeaders: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    },
    openWebView: async (url) => {
      throw new Error(`WebView is not available in the test context (${url})`);
    },
    kvStore: createKvStore(),
    ...overrides,
  };
}

const providerContext = createProviderContext();

module.exports = { providerContext, createProviderContext, createKvStore };
