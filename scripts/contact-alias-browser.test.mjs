// Run against a local production build with a disposable migrated database.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const origin = new URL(process.env.TEST_BASE_URL).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
async function api(path, body, token) {
  const response = await fetch(origin + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, path + " " + response.status);
  return (await response.json()).data;
}

const browser = await (process.env.TEST_BROWSER === "webkit" ? webkit : chromium).launch();
try {
  for (const width of [1120, 375]) {
    const me = await api("auth/register", { name: "Анна" });
    const peer = await api("auth/register", { name: "Борис" });
    await api("messages", { toUserId: me.user.id, text: "Привет!" }, peer.token);
    const page = await browser.newPage({ viewport: { width, height: 740 }, serviceWorkers: "block", hasTouch: width < 600 });
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.addInitScript(token => {
      localStorage.setItem("tiny-messenger:v1:token", token);
      localStorage.setItem("tiny-messenger:v2:channel", "vps-1");
    }, me.token);
    const open = async () => {
      await page.goto(origin);
      const row = page.locator(".contact-row").first();
      await row.waitFor({ state: "attached" });
      if (await row.isVisible()) await row.click();
    };
    const shot = async name => {
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ animations: "disabled", path: process.env.SCREENSHOT_DIR + "/" + name + "-" + width + ".png" });
    };
    const header = page.locator(".conversation-header");
    const actions = header.getByRole("button", { name: "Действия с диалогом" });
    const add = page.getByRole("menuitem", { name: "Добавить контакт", exact: true });
    const dialog = page.locator(".contact-name-card");
    const input = dialog.locator("input");
    const save = async (alias, expected) => {
      await input.fill(alias);
      await dialog.locator("button[type=submit]").click();
      await dialog.waitFor({ state: "detached" });
      await header.getByText(expected, { exact: true }).waitFor();
    };
    await open();
    await header.locator(".conversation-title").hover();
    assert.equal(await page.locator(".app-tooltip").isVisible(), false);
    assert.equal(await header.getByRole("button", { name: "Настройки звука" }).count(), 0);
    await header.getByRole("button", { name: "Добавить в контакты" }).click();
    assert.equal(await input.getAttribute("placeholder"), "Борис");
    await input.fill("Боря из мастерской");
    await shot("contact-add");
    await save("Боря из мастерской", "Боря из мастерской");
    const legacy = await api("contacts", { userId: peer.user.id }, me.token);
    assert.equal(legacy.contact.alias, "Боря из мастерской");
    assert.equal(legacy.contact.user.name, "Борис");
    assert.deepEqual((await api("contacts", undefined, peer.token)).contacts, []);
    await open();
    await header.getByText("Боря из мастерской", { exact: true }).waitFor();
    await page.locator(".message-sender").filter({ hasText: "Боря из мастерской" }).waitFor();
    assert.equal(await header.getByRole("button", { name: "Добавить в контакты" }).count(), 0);
    await actions.click();
    await shot("contact-menu");
    assert.equal(await add.count(), 0);
    const edit = page.getByRole("menuitem", { name: "Редактировать контакт" });
    await edit.click();
    assert.equal(await input.inputValue(), "Боря из мастерской");
    await save("Боря", "Боря");
    await actions.click();
    await edit.click();
    await save("", "Борис");
    assert.equal((await api("contacts", undefined, me.token)).contacts[0].alias, null);
    await actions.click();
    await page.getByRole("menuitem", { name: "Настройки звука" }).click();
    await page.locator(".voice-setup-card").waitFor();
    await page.locator(".voice-setup-card .primary-button").click();
    const another = await api("auth/register", { name: "Мария" });
    if (await header.locator(".mobile-back").isVisible()) await header.locator(".mobile-back").click();
    await page.getByRole("button", { name: "Добавить контакт", exact: true }).click();
    await page.locator(".contact-card input").fill(another.user.id);
    await page.locator(".contact-search-result").filter({ hasText: another.user.id }).click();
    assert.equal(await input.getAttribute("placeholder"), "Мария");
    await save("Маша", "Маша");
    const saved = (await api("contacts", undefined, me.token)).contacts.find(item => item.userId === another.user.id);
    assert.equal(saved.alias, "Маша");
    assert.equal(saved.user.name, "Мария");
    if (await header.locator(".mobile-back").isVisible()) await header.locator(".mobile-back").click();
    const rowMenu = name => page.getByRole("button", { name: "Действия с диалогом " + name, exact: true });
    await rowMenu("Борис").click();
    await shot("contact-row-menu");
    assert.equal(await add.count(), 0);
    await edit.click();
    assert.equal(await input.getAttribute("placeholder"), "Борис");
    await input.fill("Боря");
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached" });
    if (width > 800) await header.getByText("Маша", { exact: true }).waitFor();
    const remove = page.getByRole("menuitem", { name: "Удалить из контактов" });
    await rowMenu("Боря").click();
    assert.equal(await remove.count(), 0);
    await edit.click();
    await shot("contact-edit");
    await input.fill("Несохранённое имя");
    const deleteButton = dialog.getByRole("button", { name: "Удалить из контактов" });
    await deleteButton.click();
    await dialog.getByText(/Боря/).waitFor();
    await shot("contact-remove");
    await dialog.getByText("Отмена").click();
    assert.equal(await input.inputValue(), "Несохранённое имя");
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    await page.locator(".contact-row").filter({ hasText: "Боря" }).click();
    await actions.click();
    assert.equal(await remove.count(), 0);
    await edit.click();
    await deleteButton.click();
    await dialog.getByRole("heading", { name: "Удалить из контактов?" }).waitFor();
    await deleteButton.click();
    await header.getByText("Борис", { exact: true }).waitFor();
    await header.getByRole("button", { name: "Добавить в контакты" }).waitFor();
    await page.locator(".message-sender").filter({ hasText: "Борис" }).waitFor();
    await actions.click();
    assert.equal(await edit.count(), 0);
    assert.equal(await remove.count(), 0);
    assert.deepEqual((await api("contacts", undefined, me.token)).contacts.map(item => item.userId), [another.user.id]);
    await add.click();
    assert.equal(await input.getAttribute("placeholder"), "Борис");
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    if (await header.locator(".mobile-back").isVisible()) await header.locator(".mobile-back").click();
    await rowMenu("Борис").click();
    assert.equal(await edit.count(), 0);
    await shot("contact-row-add");
    await add.click();
    assert.equal(await input.getAttribute("placeholder"), "Борис");
    await save("Боря", "Боря");
    await actions.click();
    await edit.waitFor();
    assert.equal(await add.count(), 0);
    await page.close();
    console.log("Contact name, owner isolation, reset, sound, sidebar and removal passed", width);
  }
} finally {
  await browser.close();
}
