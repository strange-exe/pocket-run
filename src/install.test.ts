import { describe, expect, it } from "vitest";
import { installOffer, isAppleTouch } from "./install";

const base = { installed: false, dismissed: false, canPrompt: false, apple: false, ranOk: true };

describe("installOffer", () => {
  it("offers the browser's own install prompt when the browser has one", () => {
    expect(installOffer({ ...base, canPrompt: true })).toBe("prompt");
  });

  it("explains Share, then Add to Home Screen on iPhones and iPads, which have no prompt", () => {
    expect(installOffer({ ...base, apple: true })).toBe("apple");
  });

  it("prefers the real prompt if an Apple device ever offers one", () => {
    expect(installOffer({ ...base, canPrompt: true, apple: true })).toBe("prompt");
  });

  it("says nothing where the browser can't install and isn't an Apple device", () => {
    expect(installOffer(base)).toBeNull();
  });

  it("waits for a successful run, so the student has seen the app work first", () => {
    expect(installOffer({ ...base, canPrompt: true, ranOk: false })).toBeNull();
  });

  it("never shows once the app is installed or the note was dismissed", () => {
    expect(installOffer({ ...base, canPrompt: true, installed: true })).toBeNull();
    expect(installOffer({ ...base, apple: true, dismissed: true })).toBeNull();
  });
});

describe("isAppleTouch", () => {
  const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const android = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";

  it("recognises iPhones", () => expect(isAppleTouch(iPhone, 5)).toBe(true));
  it("recognises iPads, which report themselves as a Mac but have a touch screen", () => expect(isAppleTouch(mac, 5)).toBe(true));
  it("leaves Macs and Android phones alone", () => {
    expect(isAppleTouch(mac, 0)).toBe(false);
    expect(isAppleTouch(android, 5)).toBe(false);
  });
});
