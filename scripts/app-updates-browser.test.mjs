// Run against an isolated local production build with a migrated test DB.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const { version } = require("../package.json");
const origin = new URL(process.env.TEST_BASE_URL).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
const response = await fetch(origin + "/api/auth/register", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Тест обновления" }),
});
assert.ok(response.ok);
const { token } = (await response.json()).data;
const browser = await chromium.launch();
try {
  for (const standalone of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 780 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    if (standalone) {
      // Headless Chromium does not emulate display-mode through CDP.
      await page.addInitScript(() => {
        const match = window.matchMedia.bind(window);
        window.matchMedia = query => match(query === "(display-mode: standalone)" ? "all" : query);
      });
    }
    await page.addInitScript(({ token, version }) => {
      localStorage.setItem("tiny-messenger:v1:token", token);
      localStorage.setItem("tiny-messenger:v2:channel", "vps-1");
      // Simulate the automatic reload cooldown after receiving a stale page.
      sessionStorage.setItem("tiny-messenger:v1:update-reload", JSON.stringify({ version, at: Date.now() }));
    }, { token, version });
    // Only the initial page reports an old version. Subsequent navigations
    // use the real service worker and the unmodified production assets.
    const chunks = "**/_next/static/chunks/*.js";
    await page.route(chunks, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replaceAll(version, "0.0.1") });
    });
    const url = origin + "/?keep=1#top";
    await page.goto(url);
    await page.unroute(chunks);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    assert.equal(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches), standalone);
    assert.equal(await page.locator(".brand-version").textContent(), "v0.0.1");
    for (const className of ["brand-mark", "brand-title"]) {
      const button = page.locator(".brand-reload." + className);
      await button.hover();
      await page.waitForFunction(el => getComputedStyle(el, "::after").opacity === "1", await button.elementHandle());
      assert.ok(await button.evaluate(el => {
        const tip = getComputedStyle(el, "::after");
        const bounds = el.closest(".messenger").getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        const left = rect.left + parseFloat(tip.left) + new DOMMatrix(tip.transform).m41;
        return parseFloat(tip.top) >= rect.height && left >= bounds.left && left + parseFloat(tip.width) < bounds.right;
      }));
      if (process.env.SCREENSHOT_DIR && className === "brand-mark") {
        await page.screenshot({ path: process.env.SCREENSHOT_DIR + (standalone ? "/pwa-tip.png" : "/desktop-tip.png"),
          clip: { x: 0, y: 0, width: 380, height: 145 } });
      }
    }
    const logo = page.locator(".brand-mark.brand-reload");
    await context.setOffline(true);
    await logo.click();
    await page.getByText("Не удалось проверить обновления", { exact: false }).waitFor();
    assert.equal(page.url(), url);
    await context.setOffline(false);
    const navigation = page.waitForRequest(req => req.isNavigationRequest() && req.url().includes("_tm_refresh="));
    await page.locator(standalone ? ".brand-mark.brand-reload" : ".brand-title.brand-reload").click();
    await navigation;
    await page.locator(".brand-version").filter({ hasText: "v" + version }).waitFor();
    await page.waitForURL(url);
    await page.getByText("Tiny Messenger обновлён", { exact: false }).waitFor();
    await page.waitForFunction(async () => {
      const keys = await caches.keys();
      const routes = (await Promise.all(keys.map(async key => (await caches.open(key)).keys()))).flat();
      return routes.some(r => new URL(r.url).search === "?keep=1") && !routes.some(r => r.url.includes("_tm_refresh="));
    });
    if (process.env.SCREENSHOT_DIR) {
      await logo.hover();
      await page.waitForFunction(el => getComputedStyle(el, "::after").opacity === "1", await logo.elementHandle());
      await page.screenshot({ path: process.env.SCREENSHOT_DIR + (standalone ? "/pwa-updated.png" : "/desktop-updated.png"),
        clip: { x: 0, y: 0, width: 380, height: 145 } });
    }
    await context.close();
    console.log(standalone ? "Simulated standalone" : "Desktop", "tooltip, offline failure, forced reload, current version and offline cache passed");
  }
} finally {
  await browser.close();
}
