import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "@playwright/test";

// Checks the production build on disk (dist/, which the web server step has just built): every page is minified,
// everything a page loads from this site is a minified, content-hashed file under /assets/, the service worker
// precaches only files that exist, and no source maps ship. The C/C++ pack (clang/) is data, not page code.
const DIST = "dist";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "clang" && dir === DIST ? [] : files(path);
    return [path];
  });
}

const all = () => files(DIST).map((f) => relative(DIST, f).split("\\").join("/"));
const read = (path: string) => readFileSync(join(DIST, path), "utf8");
const pages = () => all().filter((f) => f.endsWith(".html"));

/** Minified code has almost no indented lines and no whole-line comments. */
function looksMinified(code: string) {
  const lines = code.split("\n").filter((l) => l.trim());
  const indented = lines.filter((l) => /^\s{2,}\S/.test(l)).length;
  const comments = lines.filter((l) => /^\s*(\/\/|\/\*)/.test(l)).length;
  return indented / lines.length < 0.1 && comments === 0;
}

/** Same-origin scripts and stylesheets a page loads. */
function pageAssets(html: string) {
  const urls = [
    ...[...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/<link\b[^>]*\srel="(?:stylesheet|modulepreload)"[^>]*>/g)].map((m) => /\shref="([^"]+)"/.exec(m[0])![1]),
  ];
  return urls.filter((u) => u.startsWith("/") && !u.startsWith("//"));
}

test.describe("production build", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "checks files on disk; one engine is enough");

  test("covers every page", () => {
    expect(pages().sort()).toEqual(["404.html", "about/index.html", "index.html"]);
  });

  for (const page of ["index.html", "about/index.html", "404.html"]) {
    test(`${page} is minified, with no inline scripts (the CSP forbids them)`, () => {
      const html = read(page);
      // Whitespace inside <pre> and <textarea> (and script/style bodies) is content, so it is left as written.
      const markup = html.replace(/(<(pre|textarea|script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/g, "$1$3");
      expect(html, "HTML comments").not.toContain("<!--");
      expect(markup.match(/\n[ \t]+</g), "indented markup").toBeNull();
      expect(markup.match(/>[ \t\n\r\f]+</g), "whitespace between tags").toBeNull();
      expect(markup.match(/[ \t\n\r\f]{2,}/g), "whitespace runs").toBeNull();
      expect(html.match(/<script\b(?![^>]*\ssrc=)[^>]*>/g), "inline scripts").toBeNull();
    });

    test(`${page} loads only minified, content-hashed files from this site`, () => {
      const assets = pageAssets(read(page));
      expect(assets.length).toBeGreaterThan(0);
      for (const url of assets) {
        expect(url, "hash-only name under /assets/").toMatch(/^\/assets\/[\w-]{8}\.(js|css)$/);
        const file = url.slice(1);
        expect(existsSync(join(DIST, file)), `${url} exists`).toBe(true);
        expect(looksMinified(read(file)), `${url} is minified`).toBe(true);
      }
    });
  }

  test("the start-up theme script still runs first and blocks rendering", () => {
    for (const page of pages()) {
      const html = read(page);
      const first = /<script\b[^>]*>/.exec(html)![0];
      expect(first, page).toMatch(/^<script src="\/assets\/[\w-]{8}\.js">$/);
      expect(first, `${page}: classic, render-blocking`).not.toMatch(/\s(type="module"|defer|async)\b/);
      expect(html.indexOf(first), `${page}: in <head>`).toBeLessThan(html.indexOf("</head>"));
    }
    expect(existsSync(join(DIST, "theme-boot.js")), "the readable copy is gone").toBe(false);
  });

  test("the service worker precaches every page asset and nothing that is missing", () => {
    const sw = read("sw.js");
    const precached = [...sw.matchAll(/url:"([^"]+)"/g)].map((m) => m[1]);
    expect(precached.length).toBeGreaterThan(0);
    for (const url of precached) expect(existsSync(join(DIST, url)), `precached ${url} exists`).toBe(true);
    for (const page of pages()) {
      for (const url of pageAssets(read(page))) expect(precached, `${page}: ${url}`).toContain(url.slice(1));
    }
  });

  test("ships no source maps", () => {
    expect(all().filter((f) => f.endsWith(".map"))).toEqual([]);
    const text = all().filter((f) => /\.(m?js|css|html)$/.test(f));
    expect(text.filter((f) => read(f).includes("sourceMappingURL"))).toEqual([]);
  });
});
