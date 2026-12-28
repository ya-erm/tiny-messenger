// Point TEST_BASE_URL at a local instance with a disposable migrated database.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const origin = new URL(process.env.TEST_BASE_URL).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");

async function api(path, body, token, method = "POST") {
  const response = await fetch(origin + "/api/" + path, {
    method, body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(token && { authorization: "Bearer " + token }) },
  });
  assert.ok(response.ok, path + " " + response.status);
  return (await response.json()).data;
}

const me = await api("auth/register", { name: "Аня" });
const friend = await api("auth/register", { name: "Борис" });
await api("contacts", { userId: friend.user.id }, me.token);
const text = "Привет 😂 ❤️ 👍🏽 🧑🏽‍💻 1️⃣ 🫪";
const { message } = await api("messages", { toUserId: me.user.id, text }, friend.token);
await api("messages/" + message.id + "/reaction", { emoji: "❤️" }, me.token, "PUT");
const mobile = process.env.TEST_BROWSER === "webkit";
const browser = await (mobile ? webkit : chromium).launch();
try {
  const page = await browser.newPage({ serviceWorkers: "block", isMobile: mobile, hasTouch: mobile,
    viewport: mobile ? { width: 375, height: 780 } : { width: 1150, height: 840 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
  page.on("response", res => {
    if (res.status() >= 400) console.error(res.status(), new URL(res.url()).pathname);
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(token => {
    localStorage.setItem("tiny-messenger:v1:token", token);
    localStorage.setItem("tiny-messenger:v2:channel", "vps-1");
  }, me.token);
  await page.goto(origin);
  const contact = page.locator(".contact-row").first();
  const settings = page.getByRole("button", { name: "Настройки", exact: true });
  const body = page.locator(".message-text").first();
  const styles = [["Apple", "apple"], ["Twemoji", "twemoji"], ["Fluent 3D", "fluent"], ["Системные", "system"]];
  for (const [label, pack] of styles) {
    if (mobile && !await settings.isVisible() && await page.locator(".mobile-back").isVisible()) await page.locator(".mobile-back").click();
    await settings.click();
    const option = page.getByRole("radio", { name: label, exact: true });
    if (pack === "apple") assert.ok(await option.isChecked());
    else await option.check();
    const section = page.locator(".theme-section");
    assert.ok(await section.evaluate(el => el.scrollWidth <= el.clientWidth));
    if (pack === "apple" && process.env.SCREENSHOT_DIR) {
      await section.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
      await section.screenshot({ path: process.env.SCREENSHOT_DIR + "/emoji-" + process.env.TEST_BROWSER + ".png" });
    }
    await page.locator(".settings-card .modal-close").click();
    if (pack === "fluent") await page.reload();
    await contact.waitFor({ state: "attached" });
    if (await contact.isVisible()) await contact.click();
    await body.waitFor();
    assert.equal(await body.textContent(), text);
    assert.equal(await body.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.toString();
    }), text);
    const imgs = page.locator(".message-text img, .message-reactions .emoji-art img");
    if (pack === "system") assert.equal(await imgs.count(), 0);
    else {
      const paths = await imgs.evaluateAll(images => Promise.all(images.map(async img => {
        await img.decode();
        return img.getAttribute("src");
      })));
      assert.equal(paths.length, 7);
      paths.forEach((path, i) => assert.ok(path.startsWith("/emoji/" + (i === 5 ? "twemoji" : pack) + "-"), path));
    }
    await page.getByRole("button", { name: "Смайлики", exact: true }).click();
    const quick = page.locator(".composer-emoji .reaction-quick");
    await quick.waitFor();
    if (pack === "system") assert.equal(await quick.locator("img").count(), 0);
    else assert.ok((await quick.locator("img").first().getAttribute("src")).startsWith("/emoji/" + pack + "-"));
    if (pack === "apple" && process.env.SCREENSHOT_DIR) {
      await quick.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
      await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/chat-" + process.env.TEST_BROWSER + ".png" });
    }
    await quick.getByRole("button").first().click();
    const input = page.getByRole("textbox", { name: "Сообщение", exact: true });
    assert.equal(await input.textContent(), "❤️");
    await input.fill("");
  }
  assert.deepEqual(errors, []);
  console.log("Emoji defaults, preferences, text, reactions, fallback and reload passed");
} finally { await browser.close(); }
