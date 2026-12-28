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
  let rotations = 0;
  let linked = false;
  let oidcMode, challenge;
  const issuer = "https://login.example";
  const permanent = "msg_1234567890abcdef";
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.routeWebSocket("**/*", () => {});
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === issuer) {
      return route.fulfill({ contentType: "text/html", body: `<script>location.replace("${origin}/auth/oidc/callback/?code=test&state=example")</script>` });
    }
    if (url.origin === origin) {
      const name = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
      return route.fulfill({ path: fileURLToPath(new URL("../.pages-build/out" + name, import.meta.url)) });
    }
    if (!url.pathname.startsWith("/api/")) return route.abort();
    const auth = route.request().headers().authorization;
    if (auth?.includes("tms_") || route.request().postData()?.includes("tms_")) errors.push("Tasks token sent by standalone site");
    if (auth) {
      if (state === "offline") return route.abort();
      if (state === "expired") return route.fulfill({ status: 401, json: { ok: false, error: { code: "invalid_token" } } });
    }
    if (url.pathname === "/api/me/token") {
      rotations++;
      return route.fulfill({ json: { ok: true, data: { token: route.request().postDataJSON().replacementToken } } });
    }
    if (auth === "Bearer msg_wrong" && url.pathname === "/api/auth/session") {
      return route.fulfill({ json: { ok: true, data: { user: peer } } });
    }
    if (url.pathname.startsWith("/api/auth/oidc/")) {
      const success = data => route.fulfill({ json: { ok: true, data } });
      if (url.pathname.endsWith("/config")) return success({ enabled: true, issuer });
      if (url.pathname.endsWith("/link")) return success({ linked });
      const body = route.request().postDataJSON();
      if (url.pathname.endsWith("/start")) {
        oidcMode = body.mode;
        challenge = body.challenge;
        return success({ state: "example", url: issuer + "/authorize" });
      }
      assert.equal(body.mode, oidcMode);
      assert.equal(body.state, "example");
      assert.equal(body.code, "test");
      assert.equal(Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.verifier))).toString("base64url"), challenge);
      if (body.mode === "link") {
        assert.equal(auth, "Bearer " + permanent);
        linked = true;
        return success({ linked });
      }
      assert.equal(auth, undefined);
      return success({ user, token: "tmw_oidc" });
    }
    const data = url.pathname === "/api/sync" ? snapshot : { user, enabled: true, configured: false };
    return route.fulfill({ json: { ok: true, data } });
  });
  await page.goto(origin);
  await page.locator(".welcome-card").waitFor();
  const nameField = page.locator("#welcome-name");
  const avatar = page.locator(".welcome-name-field .avatar");
  await page.getByRole("button", { name: "Зарегистрироваться", exact: true }).waitFor();
  const label = page.locator('label[for="welcome-name"]');
  assert.equal((await label.boundingBox()).x, (await nameField.boundingBox()).x);
  assert.equal((await avatar.boundingBox()).width, 48);
  assert.equal(await page.locator(".yandex-login-section").count(), 0);
  const initialName = await nameField.getAttribute("placeholder");
  assert.match(await avatar.locator("img").getAttribute("src"), /\/avatars\/\d+-[\w-]+\.png$/);
  await page.getByRole("button", { name: "Другое имя" }).click();
  assert.notEqual(await nameField.inputValue(), initialName);
  const generated = await avatar.locator("img").getAttribute("src");
  await nameField.fill("Малая сова");
  assert.match(await avatar.locator("img").getAttribute("src"), /\/22-owl\.png$/);
  await nameField.fill("Аня");
  assert.equal(await avatar.locator("img").count(), 0);
  assert.equal(await avatar.textContent(), "А");
  const fullName = "Я".repeat(63) + "🦉";
  await nameField.fill(fullName + "X");
  assert.equal(await nameField.inputValue(), fullName);
  assert.equal(await page.locator(".character-count").textContent(), "64 / 64");
  await nameField.clear();
  assert.equal(await avatar.locator("img").getAttribute("src"), generated);
  await page.getByRole("button", { name: "Вход", exact: true }).click();
  assert.equal(await page.getByLabel("Секретный токен", { exact: true }).getAttribute("placeholder"), "***");
  await page.locator(".yandex-login-button").waitFor();
  await page.locator(".oidc-login-button").waitFor();
  assert.equal(await nameField.count(), 0);
  const setToken = token => page.evaluate(([key, token]) => localStorage.setItem(key, token), [key, token]);
  const getToken = () => page.evaluate(key => localStorage.getItem(key), key);
  const settings = page.getByRole("button", { name: "Настройки", exact: true });
  const history = page.locator(".contact-preview").filter({ hasText: message.text });
  const expired = page.getByRole("alert").filter({ hasText: "Сессия завершена" });
  await setToken("tms_example");
  await page.reload();
  await page.getByText(/Для сайта нужен отдельный вход/).waitFor();
  assert.equal(await getToken(), null);
  await page.locator(".welcome-card input").fill("tms_pasted");
  await page.locator(".login-button").click();
  await page.getByText(/Ключ из «Задач» не подходит/).waitFor();
  assert.equal(await getToken(), null);

  await setToken("tmw_example");
  await page.reload();
  await history.waitFor();
  await settings.click();
  await page.getByText(/новая сессия действует 365 дней/).waitFor();
  const input = page.getByLabel("Действующий токен");
  const save = page.getByRole("button", { name: "Сохранить токен" });
  await input.fill("msg_wrong");
  await save.click();
  await page.getByText("Этот токен принадлежит другому аккаунту.").waitFor();
  assert.equal(await getToken(), "tmw_example");
  await input.fill(permanent);
  await save.click();
  await page.getByRole("button", { name: "Показать токен" }).click();
  assert.equal(await page.locator(".copy-field code").textContent(), permanent);
  await page.getByRole("button", { name: "Скопировать токен" }).click();
  await page.getByText("Токен скопирован").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), permanent);
  assert.equal(await getToken(), permanent);
  assert.equal(rotations, 0);
  await Promise.all([
    page.waitForRequest(request => request.url().endsWith("/api/auth/oidc/finish")),
    page.getByRole("button", { name: "Привязать login.example" }).click(),
  ]);
  await page.getByText("Аккаунт привязан. Можно входить без токена.").waitFor();
  assert.equal(await getToken(), permanent);

  state = "offline";
  await page.reload();
  await history.waitFor();
  await settings.click();
  await page.locator(".api-channel-measurements").getByText("Ошибка сети").first().waitFor();
  assert.equal(await getToken(), permanent);

  state = "expired";
  await page.reload();
  await page.getByText(/Сохранённый токен больше не подходит/).waitFor();
  await page.locator(".yandex-login-button").waitFor();
  assert.equal(await getToken(), null);
  assert.equal(await history.count(), 0);
  assert.equal(await page.locator(".mode-tabs .active").textContent(), "Вход");
  await page.getByText("Нет доступного канала", { exact: false }).waitFor({ state: "detached" });

  state = "valid";
  await page.getByRole("button", { name: "Войти через login.example" }).click();
  await history.waitFor();
  assert.equal(await getToken(), "tmw_oidc");
  assert.equal(new URL(page.url()).search, "");
  await setToken("tmw_fresh");
  await page.reload();
  await settings.click();
  await page.getByRole("button", { name: "Заменить токен" }).click();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  assert.equal(rotations, 0);
  state = "expired";
  await expired.waitFor();
  assert.equal(await getToken(), null);
  state = "valid";
  await setToken("tmw_rotate");
  await page.reload();
  await settings.click();
  await page.getByRole("button", { name: "Заменить токен" }).click();
  await page.getByRole("button", { name: "Да, сбросить" }).click();
  await page.locator(".copy-field").waitFor();
  assert.equal(rotations, 1);
  assert.match(await getToken(), /^msg_[A-Za-z0-9_-]{32}$/);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole("button", { name: "Скрыть токен" }).waitFor();
  const code = page.locator(".copy-field code");
  assert.equal(await code.textContent(), await getToken());
  assert.ok(await code.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.getByRole("button", { name: "Скопировать токен" }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await getToken());
  assert.deepEqual(errors, []);
  console.log("PASS: Tasks isolation, verified permanent login, copy, explicit rotation, offline profile and expiry");
} finally {
  await browser.close();
}
