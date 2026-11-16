import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "./helpers";

// Files that crawlers and AI agents fetch from the site root. Cloudflare Pages serves a site with no top-level
// 404.html as a single-page app: every missing path returns index.html with a 200, so robots.txt, llms.txt and
// /.well-known/ard.json all read as HTML and Lighthouse fails them
// (https://developers.cloudflare.com/pages/configuration/serving-pages/). These tests check the real files exist
// and that the 404 page, which switches that fallback off, is there and readable.
test.use({ serviceWorkers: "block" });

const SITE = "https://pocket-run.pages.dev";

async function text(request: import("@playwright/test").APIRequestContext, path: string, type: RegExp) {
  const res = await request.get(path);
  expect(res.status(), path).toBe(200);
  expect(res.headers()["content-type"], path).toMatch(type);
  const body = await res.text();
  expect(body, `${path} is not the app's HTML`).not.toMatch(/<!doctype html>/i);
  return body;
}

test("robots.txt is a real robots file that allows everything and names the sitemap", async ({ request }) => {
  const body = await text(request, "/robots.txt", /^text\/plain/);
  // Only blank lines, comments and "name: value" directives (Lighthouse's robots-txt audit).
  for (const line of body.split(/\r?\n/)) expect(line).toMatch(/^(|#.*|(user-agent|allow|disallow|sitemap):\s*\S.*)$/i);
  expect(body).toMatch(/^User-agent: \*$/m);
  expect(body).not.toMatch(/^Disallow: \/\s*$/m);
  expect(body).toContain(`Sitemap: ${SITE}/sitemap.xml`);
});

test("sitemap.xml lists the app and the about page", async ({ request }) => {
  const body = await text(request, "/sitemap.xml", /xml/);
  expect(body).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  expect([...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])).toEqual([`${SITE}/`, `${SITE}/about/`]);
});

test("llms.txt follows llmstxt.org: an H1, a summary, and Markdown links that exist", async ({ request }) => {
  const body = await text(request, "/llms.txt", /^text\/(plain|markdown)/);
  const lines = body.split(/\r?\n/);
  expect(lines[0]).toBe("# Pocket Run");
  expect(lines.find((l) => l.startsWith("> "))).toBeTruthy();
  const links = [...body.matchAll(/\[[^\]]+\]\((https:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
  expect(links).toEqual(expect.arrayContaining([`${SITE}/`, `${SITE}/about/`]));
  // Links on this site resolve to real pages here (the deployed origin stands in for the local one).
  for (const url of links.filter((u) => u.startsWith(SITE))) {
    const res = await request.get(url.slice(SITE.length));
    expect(res.status(), url).toBe(200);
  }
});

test("the 404 page says where to go and passes axe at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/404.html");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("There's no page here");
  await expect(page.getByRole("link", { name: "Open Pocket Run" })).toHaveAttribute("href", "/");
  await expect(page.getByRole("link", { name: "About Pocket Run" })).toHaveAttribute("href", "/about/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(" ")).join(", ")}`)).toEqual([]);
});
