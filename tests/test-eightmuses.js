/**
 * Legacy live-network test replaced by the offline mocked suite in
 * tests/test-providers.js (which covers 8Muses posts/meta/stream).
 */
console.warn(
  "tests/test-eightmuses.js is deprecated; running tests/test-providers.js instead.",
);
require("./test-providers.js");
