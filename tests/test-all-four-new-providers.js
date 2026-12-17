/**
 * Legacy entry point kept only for backwards compatibility.
 *
 * The old test referenced removed providers (novelcrow, comicsvalley) and
 * performed live network requests. All providers (including eightMuses and
 * allporncomic) are now covered by the deterministic, offline mocked suite in
 * tests/test-providers.js.
 */
console.warn(
  "tests/test-all-four-new-providers.js is deprecated; running tests/test-providers.js instead.",
);
require("./test-providers.js");
