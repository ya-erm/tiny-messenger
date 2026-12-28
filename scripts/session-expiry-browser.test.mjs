// Run after building .pages-build. All browser requests are served locally.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const browser = await chromium.launch();
const origin = "https://client.example";
const key = "tiny-messenger:v1:token";
const user = { id: crypto.randomUUID(), name: "Тестовый профиль" };
const peer = { id: crypto.randomUUID(), name: "Анна" };
const now = new Date().toISOString();
const message = {
  id: crypto.randomUUID(), fromUserId: user.id, toUserId: peer.id, senderName: user.name,
  kind: "text", text: "Сообщение из истории", sentAt: now, reactions: [], status: "read",
};
const snapshot = {
  user, contacts: [{ userId: peer.id, user: peer, createdAt: now, updatedAt: now }],
  messages: [message], groups: [], groupMessages: [], hiddenPeerIds: [], readStates: [], syncedAt: now,
};
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let state = "valid";
  await page.routeWebSocket("**/*", () => {});
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      const name = url.pathname === "/" ? "/index.html" : url.pathname;
      return route.fulfill({ path: fileURLToPath(new URL("../.pages-build/out" + name, import.meta.url)) });
    }
    if (!url.pathname.startsWith("/api/")) return route.abort();
    if (route.request().headers().authorization) {
      if (state === "offline") return route.abort();
      if (state === "expired") return route.fulfill({ status: 401, json: { ok: false, error: { code: "invalid_token" } } });
    }
    const data = url.pathname === "/api/sync" ? snapshot : { user, enabled: true, configured: false };
    return route.fulfill({ json: { ok: true, data } });
  });
  await page.goto(origin);
  const setToken = token => page.evaluate(([key, token]) => localStorage.setItem(key, token), [key, token]);
  const getToken = () => page.evaluate(key => localStorage.getItem(key), key);
  const settings = page.getByRole("button", { name: "Настройки", exact: true });
  const history = page.locator(".contact-preview").filter({ hasText: message.text });
  const expired = page.getByRole("alert").filter({ hasText: "Временная сессия завершена" });
  await setToken("tms_example");
  await page.reload();
  await history.waitFor();
  await settings.click();
  await page.getByText("Временная сессия", { exact: true }).waitFor();
  assert.equal(await page.locator(".token-reset-link, .copy-field").count(), 0);

  state = "offline";
  await page.reload();
  await history.waitFor();
  await settings.click();
  await page.locator(".api-channel-measurements").getByText("Ошибка сети").first().waitFor();
  assert.equal(await getToken(), "tms_example");

  state = "expired";
  await page.reload();
  await expired.waitFor();
  await page.locator(".yandex-login-button").waitFor();
  assert.equal(await getToken(), null);
  assert.equal(await history.count(), 0);
  assert.equal(await page.locator(".mode-tabs .active").textContent(), "Вход");
  await page.getByText("Нет доступного канала", { exact: false }).waitFor({ state: "detached" });

  state = "valid";
  await setToken("tms_fresh");
  await page.reload();
  await settings.click();
  await page.getByText("Временная сессия", { exact: true }).waitFor();
  state = "expired";
  await expired.waitFor();
  assert.equal(await getToken(), null);
  assert.deepEqual(errors, []);
  console.log("PASS: Tasks settings, offline profile, startup and live session expiry");
} finally {
  await browser.close();
}
