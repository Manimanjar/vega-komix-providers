const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");
const { minify } = require("terser");
const { createProviderHeader } = require("./provider-build-metadata");

const SKIP_MINIFY = process.env.SKIP_MINIFY === "true";

// Find all provider directories
const providersDir = path.join(__dirname, "providers");
const providerDirs = fs
  .readdirSync(providersDir, { withFileTypes: true })
  .filter(
    (dirent) =>
      dirent.isDirectory() &&
      !dirent.name.startsWith(".") &&
      dirent.name !== "extractors",
  )
  .map((dirent) => dirent.name);

// Validate all stamps before building; never publish files with guessed versions.
const manifest = JSON.parse(
  fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"),
);
if (!Array.isArray(manifest)) {
  throw new Error("manifest.json must be an array of provider entries");
}
const providerHeaders = new Map(
  providerDirs.map((name) => [
    name,
    createProviderHeader(manifest.find((entry) => entry.value === name)),
  ]),
);

const MODULE_NAMES = [
  "catalog",
  "posts",
  "meta",
  "stream",
  "episodes",
  "chapters",
  "pages",
  "settings",
];
const UTILITY_FILES = ["headers", "providerContext"];

console.log(`Found ${providerDirs.length} providers to build`);

function stripNodeRequires(code) {
  return code.replace(/require\(['"]node:.*?['"]\)/g, "{}");
}

function exposeCommonJsExports(code) {
  // esbuild emits CommonJS exports through `__export` / `__toCommonJS`.
  // Providers run under a simple `exports` object in the sandbox, so turn the
  // generated export helpers into direct `exports.<name> = <local>` lines.
  const exportMatch = code.match(/__export\((\w+),\s*\{([^}]+)\}\);/);
  if (exportMatch) {
    const exportsContent = exportMatch[2];
    const exportEntries = exportsContent
      .split(",")
      .map((entry) => {
        const match = entry.trim().match(/(\w+):\s*\(\)\s*=>\s*(\w+)/);
        return match ? { exportName: match[1], localName: match[2] } : null;
      })
      .filter(Boolean);

    code = code.replace(
      /module\.exports\s*=\s*__toCommonJS\((\w+)\);/g,
      "",
    );

    const directExports = exportEntries
      .map(
        ({ exportName, localName }) =>
          `exports.${exportName} = ${localName};`,
      )
      .join("\n");

    if (directExports) {
      code = code.replace(
        /\/\/ Annotate the CommonJS export names for ESM import in node:/,
        `${directExports}\n// Annotate the CommonJS export names for ESM import in node:`,
      );
      // Never leave a placeholder comment as the only export statement.
      if (!code.includes("exports.")) {
        code += `\n${directExports}\n`;
      }
    }
  }

  // Also handle the "0 && (module.exports = {...})" pattern at the end
  code = code.replace(
    /0\s*&&\s*\(module\.exports\s*=\s*\{[^}]*\}\);?/g,
    "",
  );
  return code;
}

async function minifyCode(code) {
  if (SKIP_MINIFY) return code;
  const minified = await minify(code, {
    compress: {
      drop_console: false,
      passes: 2,
      unsafe: false,
      unsafe_arrows: false,
      unsafe_comps: false,
      unsafe_Function: false,
      unsafe_math: false,
      unsafe_symbols: false,
      unsafe_methods: false,
      unsafe_proto: false,
      unsafe_regexp: false,
      unsafe_undefined: false,
    },
    mangle: false, // Disable mangling completely for React Native compatibility
    format: {
      comments: false,
    },
  });
  if (!minified.code) {
    throw new Error("Terser returned no output");
  }
  return minified.code;
}

async function buildProvider(providerName, distRoot) {
  const providerPath = path.join(providersDir, providerName);
  const distPath = path.join(distRoot, providerName);
  fs.mkdirSync(distPath, { recursive: true });

  const results = [];

  for (const moduleName of MODULE_NAMES) {
    const modulePath = path.join(providerPath, `${moduleName}.ts`);
    if (!fs.existsSync(modulePath)) continue;

    const result = await esbuild.build({
      entryPoints: [modulePath],
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "es2015",
      write: false,
      external: [],
      minify: false,
      keepNames: true,
      treeShaking: true,
      outfile: `${moduleName}.js`,
    });

    let code = stripNodeRequires(result.outputFiles[0].text);
    code = exposeCommonJsExports(code);
    code = await minifyCode(code);

    // Stamp after minification so the compatibility comment is always retained.
    code = providerHeaders.get(providerName) + code;

    const outputPath = path.join(distPath, `${moduleName}.js`);
    fs.writeFileSync(outputPath, code);
    results.push({ moduleName, size: code.length });

    console.log(
      `✓ ${providerName}/${moduleName}.js (${(code.length / 1024).toFixed(1)}kb)`,
    );
  }

  if (results.length === 0) {
    throw new Error(`Provider ${providerName} does not contain any buildable module`);
  }
  return { providerName, modules: results };
}

async function buildUtilityFiles(distRoot) {
  for (const utilityName of UTILITY_FILES) {
    const utilityPath = path.join(providersDir, `${utilityName}.ts`);
    if (!fs.existsSync(utilityPath)) {
      throw new Error(`Missing required utility module: providers/${utilityName}.ts`);
    }

    const result = await esbuild.build({
      entryPoints: [utilityPath],
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "es2015",
      write: false,
      external: [],
      minify: false,
      keepNames: true,
      treeShaking: true,
      outfile: `${utilityName}.js`,
    });

    // Keep Node builtin requires intact for the local utility bundle so it
    // can also be required directly by tooling; sandboxed provider modules
    // never import these utilities (the app injects its own context).
    let code = exposeCommonJsExports(result.outputFiles[0].text);

    const outputPath = path.join(distRoot, `${utilityName}.js`);
    fs.writeFileSync(outputPath, code);
    console.log(`✓ ${utilityName}.js (${(code.length / 1024).toFixed(1)}kb)`);
  }
}

async function buildAll() {
  const startTime = Date.now();
  console.log(
    `Building providers${SKIP_MINIFY ? " (without minification)" : ""}...\n`,
  );

  const finalDistDir = path.join(__dirname, "dist");
  const stagingDistDir = path.join(
    __dirname,
    `.dist-staging-${process.pid}-${Date.now()}`,
  );
  const backupDistDir = path.join(
    __dirname,
    `.dist-backup-${process.pid}-${Date.now()}`,
  );

  let backupCreated = false;
  try {
    fs.rmSync(stagingDistDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDistDir, { recursive: true });

    // Utilities are required at runtime; a failure must fail the whole build.
    await buildUtilityFiles(stagingDistDir);

    const results = await Promise.all(
      providerDirs.map((name) => buildProvider(name, stagingDistDir)),
    );

    // Copy manifest and domains into the staged output.
    fs.copyFileSync(
      path.join(__dirname, "manifest.json"),
      path.join(stagingDistDir, "manifest.json"),
    );
    const domainsSrc = path.join(__dirname, "domains.json");
    if (fs.existsSync(domainsSrc)) {
      fs.copyFileSync(domainsSrc, path.join(stagingDistDir, "domains.json"));
    }

    const totalModules = results.reduce((sum, r) => sum + r.modules.length, 0);
    const totalSize = results.reduce(
      (sum, r) => sum + r.modules.reduce((s, m) => s + m.size, 0),
      0,
    );

    // Swap the completed staging directory into place atomically. The old
    // dist stays intact if anything above failed.
    if (fs.existsSync(finalDistDir)) {
      fs.rmSync(backupDistDir, { recursive: true, force: true });
      fs.renameSync(finalDistDir, backupDistDir);
      backupCreated = true;
    }
    try {
      fs.renameSync(stagingDistDir, finalDistDir);
    } catch (swapError) {
      if (backupCreated && !fs.existsSync(finalDistDir)) {
        fs.renameSync(backupDistDir, finalDistDir);
        backupCreated = false;
      }
      throw swapError;
    }
    if (backupCreated) {
      fs.rmSync(backupDistDir, { recursive: true, force: true });
      backupCreated = false;
    }

    const endTime = Date.now();
    console.log(
      `\n✓ Built ${totalModules} modules from ${providerDirs.length} providers in ${((endTime - startTime) / 1000).toFixed(2)}s`,
    );
    console.log(`  Total size: ${(totalSize / 1024).toFixed(1)}kb`);
  } catch (error) {
    try {
      fs.rmSync(stagingDistDir, { recursive: true, force: true });
    } catch {}
    if (backupCreated && !fs.existsSync(finalDistDir)) {
      try {
        fs.renameSync(backupDistDir, finalDistDir);
      } catch {}
    }
    throw error;
  }
}

buildAll().catch((error) => {
  console.error("Build failed:", error);
  process.exit(1);
});
