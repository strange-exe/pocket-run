import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, minify, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const pyodideVersion: string = JSON.parse(readFileSync("node_modules/pyodide/package.json", "utf8")).version;
/** Pyodide's folder under /pyodide/: version plus Python's memory cap (scripts/copy-pyodide.mjs builds it). */
const pyodideDir = `${pyodideVersion}-heap${JSON.parse(readFileSync("scripts/python-heap.json", "utf8")).mb}`;

/**
 * The C/C++ pack manifest, written by scripts/fetch-clang.mjs (npm's predev/prebuild run it).
 * Unit tests (Vitest, mode "test") never touch the pack, so they get a placeholder instead of
 * requiring a 20 MB download first. Dev and build fail with a clear message if it's missing.
 */
function clangPack(mode: string) {
  const dir = existsSync("public/clang") ? readdirSync("public/clang")[0] : undefined;
  if (dir) return JSON.parse(readFileSync(`public/clang/${dir}/manifest.json`, "utf8"));
  if (mode === "test") return { version: "test", source: "none", totalBytes: 0, files: {} };
  throw new Error("The C/C++ pack is missing: run `node scripts/fetch-clang.mjs` (npm run dev/build do this).");
}

/**
 * Inlines Phosphor icons into index.html at build time: `<i data-icon="play:fill"></i>` becomes that SVG.
 * No icon font or runtime script, so icons cost a few hundred bytes and work offline.
 */
function inlineIcons(): Plugin {
  const dir = "node_modules/@phosphor-icons/core/assets";
  return {
    name: "pocket-run:inline-icons",
    transformIndexHtml: (html) =>
      html.replace(/<i data-icon="([a-z-]+)(?::([a-z]+))?"><\/i>/g, (_, name: string, weight = "regular") => {
        const file = weight === "regular" ? `${dir}/regular/${name}.svg` : `${dir}/${weight}/${name}-${weight}.svg`;
        return readFileSync(file, "utf8")
          .trim()
          .replace("<svg ", `<svg class="icon icon-${name}" aria-hidden="true" focusable="false" `);
      }),
  };
}

/**
 * The theme start-up script (public/theme-boot.js) must stay a classic, render-blocking file in <head>: it paints the
 * saved theme before the first frame, and the CSP forbids inline scripts. Vite only bundles module scripts, so in the
 * production build this ships it as a minified, content-hashed file in assets/ (cached for a year like every other
 * asset), points each page at it, and removes the readable copy Vite copies from public/. That runs in writeBundle,
 * before vite-plugin-pwa builds the precache list in closeBundle. The dev server keeps serving public/theme-boot.js.
 */
function hashedThemeBoot(): Plugin {
  const source = "public/theme-boot.js";
  let outDir = "dist";
  let ref = "";
  return {
    name: "pocket-run:hashed-theme-boot",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    async buildStart() {
      // Oxc's minifier, the one Rolldown minifies the bundle with (Vite re-exports rolldown/utils' minify).
      const { code, errors } = await minify("theme-boot.js", readFileSync(source, "utf8"), { compress: true, mangle: true });
      if (errors.length) this.error(`Could not minify ${source}: ${errors.map((e) => e.message).join("; ")}`);
      ref = this.emitFile({ type: "asset", name: "theme-boot.js", source: code });
    },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const tag = '<script src="/theme-boot.js"></script>';
        for (const file of Object.values(bundle)) {
          if (file.type !== "asset" || !file.fileName.endsWith(".html")) continue;
          const html = String(file.source);
          if (!html.includes(tag)) this.error(`${file.fileName}: expected ${tag} in <head>`);
          file.source = html.replace(tag, `<script src="/${this.getFileName(ref)}"></script>`);
        }
      },
    },
    writeBundle() {
      rmSync(join(outDir, "theme-boot.js"), { force: true });
    },
  };
}

/** HTML's whitespace characters (not \s, which would also eat no-break spaces). */
const WS = "[ \\t\\n\\r\\f]";
const RAW_TEXT = /(<(script|style|pre|textarea)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi;

/**
 * Minifies a page: removes comments, drops whitespace between tags and collapses any other whitespace run to one
 * space. The bodies of <script>, <style>, <pre> and <textarea> are kept byte for byte (their whitespace is content).
 */
function minifyHtml(html: string): string {
  const kept: string[] = [];
  const marked = html.replace(RAW_TEXT, (_, open: string, __, body: string, close: string) => {
    kept.push(body);
    return `${open}\u0000${kept.length - 1}\u0000${close}`;
  });
  return marked
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(new RegExp(`>${WS}+<`, "g"), "><")
    .replace(new RegExp(`${WS}+`, "g"), " ")
    .trim()
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]);
}

/**
 * Minifies every built page with minifyHtml. Runs on the final HTML in the bundle, so it covers tags Vite and
 * vite-plugin-pwa inject, and the service worker's precache revisions are computed from these bytes. There are no
 * inline scripts or styles (the CSP allows none), so no CSP hash depends on these bytes. Production build only.
 */
function minifyPages(): Plugin {
  return {
    name: "pocket-run:minify-html",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        for (const file of Object.values(bundle)) {
          if (file.type === "asset" && file.fileName.endsWith(".html")) file.source = minifyHtml(String(file.source));
        }
      },
    },
  };
}

// Cross-origin isolation enables SharedArrayBuffer, which lets us interrupt a
// running Python program instead of killing (and re-booting) the whole runtime.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// Content-Security-Policy: a second line of defence behind the Python sandbox (src/workers/lockdown.ts).
// Everything comes from this site; WebAssembly may compile ('wasm-unsafe-eval') but eval() and
// new Function() may not; no plugins, framing or <base> tricks. Workers loaded from a URL take this
// policy from their own response, so the same header covers the page and every worker.
// 'unsafe-inline' for styles only: CodeMirror injects its stylesheet at run time.
// The one outside script is Cloudflare Web Analytics' beacon, which Pages injects into each page: only
// its versioned path under beacon.min.js/ is allowed, not the host. It sends
// Cross-Origin-Resource-Policy: cross-origin, so cross-origin isolation (require-corp) lets it load,
// and it reports to this site's own /cdn-cgi/rum, so connect-src stays 'self'.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com/beacon.min.js/",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Hash-only file names (assets/3fA9kQ2x.js): long-term caching still works, source names don't leak.
 * The about page's optional 3D backdrop (three.js) goes to assets/3d/, which the service worker skips:
 * students installing the app for offline Python shouldn't download a decoration.
 */
const isBackdrop = (ids: string[]) => ids.some((id) => /[\\/]node_modules[\\/]three[\\/]|[\\/]src[\\/]about-field\.ts$/.test(id));
const hashedNames = {
  entryFileNames: "assets/[hash].js",
  chunkFileNames: (chunk: { moduleIds: string[] }) => (isBackdrop(chunk.moduleIds) ? "assets/3d/[hash].js" : "assets/[hash].js"),
  assetFileNames: "assets/[hash][extname]",
  // Hex hashes: a base64 hash can be all letters ("DfYlStHl"), which reads like a word to build audits.
  hashCharacters: "hex" as const,
};

/**
 * Cache rules for Cloudflare Pages. Hashed and versioned files never change, so browsers may keep
 * them for a year. Everything else (index.html, sw.js) keeps Pages' default of
 * revalidating on every visit, so a new deploy is picked up at once.
 */
const IMMUTABLE = "public, max-age=31536000, immutable";
const cacheRules: Record<string, string> = {
  "/assets/*": IMMUTABLE,
  [`/pyodide/${pyodideDir}/*`]: IMMUTABLE,
  "/clang/*": IMMUTABLE, // the folder name is the pack's version
};

/** Every response's security headers. Also written to dist/_headers for Cloudflare Pages. */
const securityHeaders = {
  ...isolation,
  "Content-Security-Policy": csp,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** Writes Cloudflare Pages' _headers file from securityHeaders, so the two can't drift apart. */
function pagesHeaders(): Plugin {
  return {
    name: "pocket-run:pages-headers",
    apply: "build",
    generateBundle() {
      const lines = Object.entries(securityHeaders).map(([name, value]) => `  ${name}: ${value}`);
      const caching = Object.entries(cacheRules).map(([path, value]) => `${path}\n  Cache-Control: ${value}\n`);
      this.emitFile({ type: "asset", fileName: "_headers", source: [`/*\n${lines.join("\n")}\n`, ...caching].join("\n") });
    },
  };
}

export default defineConfig(({ mode }) => ({
  // The CSP is enforced on the production build: `vite preview` (which the end-to-end tests use)
  // sends exactly what Cloudflare sends. The dev server keeps only the isolation headers.
  server: { headers: isolation },
  preview: { headers: securityHeaders },
  worker: { format: "es", rolldownOptions: { output: hashedNames } },
  build: {
    // No source maps in production (Vite's default, stated so it stays that way): DevTools can't
    // rebuild the src/ tree. The code itself is still readable; nothing secret lives in the client.
    sourcemap: false,
    rolldownOptions: {
      // Three pages: the app, the static about page at /about/, and the 404 page. Cloudflare Pages serves
      // 404.html (with a 404) for paths with no file; without it, Pages answers them with the app and a 200.
      input: { app: "index.html", about: "about/index.html", notFound: "404.html" },
      output: {
        ...hashedNames,
        // Oxc minifier: drop leftover console.* calls (and debugger statements, its default).
        minify: { compress: { dropConsole: true, dropDebugger: true } },
      },
    },
  },
  define: {
    __PYODIDE_DIR__: JSON.stringify(pyodideDir),
    __CLANG_PACK__: JSON.stringify(clangPack(mode)),
  },
  plugins: [
    inlineIcons(),
    hashedThemeBoot(),
    minifyPages(),
    pagesHeaders(),
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Pocket Run",
        short_name: "Pocket Run",
        description: "Run Python, C and C++ files on your phone, even offline.",
        theme_color: "#16161E",
        background_color: "#16161E",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // The Python runtime is precached so the first visit makes the app work offline.
        globPatterns: ["**/*.{js,mjs,css,html,svg,png,woff2,wasm,zip,json}"],
        // The C/C++ pack (~20 MB) is opt-in: the compiler worker downloads it into its own cache.
        // So is the about page's 3D backdrop: offline, the page shows its static dotted backdrop instead.
        globIgnores: ["clang/**", "assets/3d/**"],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        // Versioned or hashed URLs need no ?__WB_REVISION__ cache-buster, so installing the
        // service worker can reuse what the page already downloaded (no second 6 MB download).
        dontCacheBustURLsMatching: /^(assets|pyodide\/\d+\.\d+\.\d+-heap\d+)\//,
        navigateFallback: "/index.html",
      },
    }),
  ],
}));
