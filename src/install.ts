// A one-time note above Run that offers to install Pocket Run, so it opens from the home screen like an app, offline.
// - Chromium browsers (Chrome, Edge, Samsung Internet) fire beforeinstallprompt: the note's Install button shows the
//   browser's own prompt. Not a standard (MDN: "Limited availability"), so nothing shows unless the event arrives.
// - iPhones and iPads have no prompt API: the note says where Apple's own option is (Share, then Add to Home Screen).
// - It waits for a successful run, never shows inside the installed app, and "Not now" hides it for good.

export type InstallOffer = "prompt" | "apple" | null;

/** Whether to show the note, and which kind. */
export function installOffer(o: { installed: boolean; dismissed: boolean; canPrompt: boolean; apple: boolean; ranOk: boolean }): InstallOffer {
  if (o.installed || o.dismissed || !o.ranOk) return null;
  if (o.canPrompt) return "prompt";
  return o.apple ? "apple" : null;
}

/** iPhones, and iPads (which present themselves as a Mac but have a touch screen). */
export function isAppleTouch(userAgent: string, maxTouchPoints: number): boolean {
  return /\b(iPhone|iPad|iPod)\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1);
}

/** Running as the installed app rather than in a browser tab. */
function runningInstalled(): boolean {
  return ["standalone", "fullscreen", "minimal-ui"].some((mode) => matchMedia(`(display-mode: ${mode})`).matches)
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

type PromptEvent = Event & { prompt(): Promise<{ outcome: "accepted" | "dismissed" }> };

const DISMISSED_KEY = "pocket-run:install-note";

export function setupInstallNote(note: HTMLElement) {
  const text = note.querySelector<HTMLElement>(".install-text")!;
  const install = note.querySelector<HTMLButtonElement>(".install-go")!;
  const later = note.querySelector<HTMLButtonElement>(".install-later")!;
  let deferred: PromptEvent | null = null;
  let installed = runningInstalled();
  let dismissed = false;
  try { dismissed = localStorage.getItem(DISMISSED_KEY) === "dismissed"; } catch { /* storage blocked: may show again */ }
  let ranOk = false;

  const render = () => {
    const offer = installOffer({ installed, dismissed, canPrompt: deferred !== null, apple: isAppleTouch(navigator.userAgent, navigator.maxTouchPoints), ranOk });
    note.hidden = offer === null;
    note.dataset.offer = offer ?? "";
    install.hidden = offer !== "prompt";
    later.textContent = offer === "apple" ? "Got it" : "Not now";
    text.textContent = offer === "apple"
      ? "To keep Pocket Run on your home screen, tap Share, then Add to Home Screen. It opens like an app, even offline."
      : "Install Pocket Run to open it like an app, even offline.";
  };
  const dismiss = () => {
    dismissed = true;
    try { localStorage.setItem(DISMISSED_KEY, "dismissed"); } catch { /* private mode: it may show once more */ }
    render();
  };

  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // our note offers it after a run instead of the browser's own banner
    deferred = e as PromptEvent;
    render();
  });
  addEventListener("appinstalled", () => { installed = true; deferred = null; render(); });
  install.addEventListener("click", async () => {
    const event = deferred;
    if (!event) return;
    deferred = null; // the event can be used once
    const { outcome } = await event.prompt();
    if (outcome === "accepted") installed = true;
    else dismiss();
    render();
  });
  later.addEventListener("click", dismiss);
  render();

  return {
    /** Called after each run; the note waits for one that worked. */
    afterRun(ok: boolean) {
      if (!ok || ranOk) return;
      ranOk = true;
      render();
    },
  };
}
