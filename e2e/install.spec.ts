import { AxeBuilder } from "@axe-core/playwright";
import { expect, openApp, run, test } from "./helpers";

// The install note (src/install.ts): after a run that worked, it offers the browser's own install prompt, or on
// iPhones and iPads explains Share, then Add to Home Screen. No browser fires beforeinstallprompt in a test, so
// these tests send one, with a prompt() that records the call and answers as the student would.
test.use({ serviceWorkers: "block" });

const note = (page: import("@playwright/test").Page) => page.locator("#install-note");
const HELLO = 'print("hello")';

async function offerInstall(page: import("@playwright/test").Page, outcome: "accepted" | "dismissed" = "accepted") {
  await page.evaluate((outcome) => {
    const w = window as unknown as { prompted: number };
    w.prompted = 0;
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: async () => { w.prompted++; return { outcome }; },
    });
    dispatchEvent(event);
  }, outcome);
}
const prompted = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { prompted: number }).prompted);

test("waits for a run that worked, then Install shows the browser's prompt", async ({ page }) => {
  await openApp(page);
  await offerInstall(page);
  await expect(note(page)).toBeHidden();
  await run(page, "broken.py", "print(");
  await expect(note(page)).toBeHidden(); // an error isn't the moment
  await run(page, "main.py", HELLO);
  await expect(note(page)).toBeVisible();
  await expect(note(page)).toContainText("Install Pocket Run to open it like an app, even offline.");
  await note(page).getByRole("button", { name: "Install" }).click();
  expect(await prompted(page)).toBe(1);
  await expect(note(page)).toBeHidden();
});

test("Not now hides it for good", async ({ page }) => {
  await openApp(page);
  await offerInstall(page);
  await run(page, "main.py", HELLO);
  await note(page).getByRole("button", { name: "Not now" }).click();
  await expect(note(page)).toBeHidden();
  await page.reload();
  await expect(page.locator("#status-dot")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await offerInstall(page);
  await run(page, "main.py", HELLO);
  await expect(note(page)).toBeHidden();
});

test("declining the browser's prompt counts as Not now", async ({ page }) => {
  await openApp(page);
  await offerInstall(page, "dismissed");
  await run(page, "main.py", HELLO);
  await note(page).getByRole("button", { name: "Install" }).click();
  await expect(note(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("pocket-run:install-note"))).toBe("dismissed");
});

test("where the browser can't install it, nothing is offered", async ({ page }) => {
  await openApp(page);
  await run(page, "main.py", HELLO);
  await expect(page.locator("#receipt")).toHaveAttribute("data-status", "ok");
  await expect(note(page)).toBeHidden();
});

test("inside the installed app it never shows", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q === "(display-mode: standalone)" ? { ...real(q), matches: true, media: q } as MediaQueryList : real(q));
  });
  await openApp(page);
  await offerInstall(page);
  await run(page, "main.py", HELLO);
  await expect(page.locator("#receipt")).toHaveAttribute("data-status", "ok");
  await expect(note(page)).toBeHidden();
});

test.describe("on an iPhone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });

  test("it explains Share, then Add to Home Screen, above Run, and passes axe", async ({ page }) => {
    await openApp(page);
    await run(page, "main.py", HELLO);
    await expect(note(page)).toBeVisible();
    await expect(note(page)).toContainText("tap Share, then Add to Home Screen");
    await expect(note(page).getByRole("button", { name: "Install" })).toBeHidden();
    // In the Run bar, above the Run button, and the page still doesn't scroll sideways.
    const [n, r] = [await note(page).boundingBox(), await page.locator("#run-btn").boundingBox()];
    expect(n!.y + n!.height).toBeLessThanOrEqual(r!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const axe = await new AxeBuilder({ page }).include("#install-note").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(" ")).join(", ")}`)).toEqual([]);
    await note(page).getByRole("button", { name: "Got it" }).click();
    await expect(note(page)).toBeHidden();
  });
});
