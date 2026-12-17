#!/usr/bin/env node
/**
 * DEPRECATED: the old scripts/build-komix-providers.mjs generator used to
 * delete provider folders, overwrite source files with stale 1.1.0 providers,
 * and rewrite manifest.json/domains.json. It is intentionally disabled.
 *
 * Providers are edited directly under providers/ and bundled with:
 *   npm run build
 */
console.error(
  [
    "scripts/build-komix-providers.mjs is deprecated and disabled.",
    "It would overwrite provider sources, manifest.json and domains.json.",
    "Edit providers/* directly and run `npm run build` instead.",
  ].join("\n"),
);
process.exit(1);
