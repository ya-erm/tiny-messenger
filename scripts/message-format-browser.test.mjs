// Run against a disposable local Next server with an empty, migrated SQLite DB.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const origin = new URL(process.env.TEST_BASE_URL).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");

async function api(path, token, body, method = "POST") {
  const response = await fetch(origin + "/api/" + path, { method, headers: {
    "Content-Type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}),
  }, body: JSON.stringify(body) });
  const result = await response.json();
  assert.ok(response.ok, path + " " + JSON.stringify(result.error));
  return result.data;
}
const alice = await api("auth/register", null, { name: "Алиса" });
const bob = await api("auth/register", null, { name: "Борис" });
await api("contacts", alice.token, { userId: bob.user.id });
const fence = code => "```\n" + code + "\n```";
const codeLines = ["const sum = (a, b) => {", "  return a + b;", "}"];
const quoteLines = ["Первая строка цитаты", "Вторая строка с **выделением**"];
const legacy = (await api("messages", alice.token, { toUserId: bob.user.id,
  text: [...quoteLines.map(line => "> " + line), "", ...codeLines.map(fence)].join("\n"),
})).message;
const phrase = "важно 👋 сейчас";
const source = "Сначала " + phrase + ", потом **важно** 👋 _сейчас_.";
const { message } = await api("messages", bob.token, { toUserId: alice.user.id, text: source });
const browser = await (process.env.TEST_BROWSER === "webkit" ? webkit : chromium).launch({ headless: true });
const errors = [];
try {
  for (const mobile of [false, true]) {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: mobile ? { width: 375, height: 750 } : { width: 1080, height: 740 }, deviceScaleFactor: 2, hasTouch: mobile, isMobile: mobile });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(token => {
      localStorage.setItem("tiny-messenger:v1:token", token);
      localStorage.setItem("tiny-messenger:v2:channel", "vps-1");
    }, alice.token);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    const open = async () => {
      const chat = page.locator(".contact-row").first();
      await chat.waitFor({ state: "attached" });
      if (await chat.isVisible()) await chat.click();
    };
    await open();
    const oldRow = page.locator('[data-message-id="' + legacy.id + '"]');
    const oldCode = oldRow.locator(".message-code-block");
    const oldQuote = oldRow.locator(".message-blockquote");
    await oldCode.first().waitFor();
    assert.equal(await oldCode.count(), 1);
    assert.equal(await oldCode.textContent(), codeLines.join("\n"));
    assert.equal(await oldQuote.count(), 1);
    assert.equal(await oldQuote.textContent(), "Первая строка цитаты\nВторая строка с выделением");
    assert.equal(await oldQuote.locator("strong").textContent(), "выделением");
    if (process.env.SCREENSHOT_DIR) {
      await page.mouse.move(0, 0);
      await oldRow.locator(".message-bubble").screenshot({
        path: process.env.SCREENSHOT_DIR + (mobile ? "/blocks-mobile.png" : "/blocks-desktop.png"),
      });
    }
    const original = page.locator('[data-message-id="' + message.id + '"] .message-text');
    await original.locator("strong").waitFor();
    assert.notEqual(await original.evaluate(el => getComputedStyle(el).userSelect), "none");
    const select = () => original.evaluate(el => {
      const range = document.createRange();
      range.setStart(el.querySelector("strong").firstChild, 0);
      range.setEnd(el.querySelector("em").firstChild, 6);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await select();
    const action = page.getByRole("button", { name: "Цитировать", exact: true });
    await action.waitFor();
    if (!mobile && process.env.SCREENSHOT_DIR) {
      await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/select.png" });
      const rect = await original.boundingBox();
      await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/quote-action.png",
        clip: { x: rect.x - 32, y: rect.y - 65, width: rect.width + 104, height: rect.height + 95 } });
    }
    if (mobile) await action.tap(); else await action.click();
    assert.equal(await page.locator(".reply-banner small").textContent(), phrase);
    const input = page.getByRole("textbox", { name: "Сообщение", exact: true });
    await input.fill(mobile ? "Согласна" : "Согласна, давай обсудим завтра.");
    const format = page.getByRole("button", { name: "Форматировать", exact: true });
    const toolbar = page.getByRole("button", { name: "Форматирование", exact: true });
    if (mobile) {
      assert.ok(!await toolbar.isVisible() && !await format.isVisible());
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/mobile-compose.png" });
    }
    const selectWord = word => input.evaluate((el, word) => {
      el.focus();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.data.indexOf(word);
        if (start < 0) continue;
        getSelection().setBaseAndExtent(node, start, node, start + word.length);
        return;
      }
      throw Error("Not found: " + word);
    }, word);
    if (mobile) await input.selectText();
    else await selectWord("давай обсудим");
    const bold = page.getByRole("button", { name: "Жирный", exact: true });
    if (mobile) {
      await format.tap();
      await bold.waitFor();
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/mobile.png" });
      await bold.tap();
      await format.waitFor({ state: "hidden" });
      assert.equal(await input.locator("strong").textContent(), "Согласна");
      assert.ok(!await page.locator(".format-preview").isVisible());
    } else {
      const composer = page.locator(".composer");
      const before = await composer.boundingBox();
      await toolbar.click();
      await bold.waitFor();
      assert.deepEqual(await composer.boundingBox(), before, "opening formatting keeps composer in place");
      await bold.click();
      assert.equal(await input.locator("strong").textContent(), "давай обсудим");
      await page.mouse.move(10, 10);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/desktop-selected.png",
        clip: { x: before.x, y: before.y - 72, width: before.width, height: before.height + 72 } });
      await selectWord("давай ");
      await bold.click();
      assert.equal(await input.locator("strong").textContent(), "обсудим");
      assert.equal(await bold.getAttribute("aria-pressed"), "false");
      await selectWord("завтра");
      const italic = page.getByRole("button", { name: "Курсив", exact: true });
      await italic.click();
      assert.equal(await input.locator("em").textContent(), "завтра");
      await selectWord("обсудим");
      await page.locator('.format-buttons [aria-label="Жирный"][aria-pressed="true"]').waitFor();
      assert.equal(await italic.getAttribute("aria-pressed"), "false");
      assert.equal(await input.textContent(), "Согласна, давай обсудим завтра.");
      await page.mouse.move(10, 10);
      if (process.env.SCREENSHOT_DIR) {
        await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/desktop.png" });
        await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/desktop-format.png",
          clip: { x: before.x, y: before.y - 72, width: before.width, height: before.height + 72 } });
      }
      await toolbar.click();
      await page.mouse.move(10, 10);
      await input.press("ArrowRight");
      await input.press("End");
      await bold.waitFor({ state: "hidden" });
      assert.equal(await page.locator(".format-preview").count(), 0);
      assert.deepEqual(await composer.boundingBox(), before);
      if (process.env.SCREENSHOT_DIR) await composer.screenshot({ path: process.env.SCREENSHOT_DIR + "/desktop-compose.png" });
      await selectWord("давай");
      await page.waitForFunction(() => getSelection().toString() === "давай");
      await page.getByRole("button", { name: "Смайлики", exact: true }).click();
      await page.locator(".composer-emoji .reaction-quick").getByRole("button").first().click();
      assert.equal(await input.textContent(), "Согласна, ❤️ обсудим завтра.");
      await input.press("ControlOrMeta+z");
      assert.equal(await input.textContent(), "Согласна, давай обсудим завтра.");
    }
    assert.ok(await page.locator(".composer").evaluate(el => el.scrollWidth <= el.clientWidth));
    if (mobile) {
      await input.selectText();
      await format.tap();
      await page.getByRole("button", { name: "Обычный", exact: true }).tap();
      assert.equal(await input.textContent(), "Согласна");
      assert.equal(await input.locator("strong").count(), 0);
      await page.getByRole("button", { name: "Отменить ответ" }).tap();
      await input.fill("Документация");
      await input.selectText();
      await format.tap();
      await page.getByRole("button", { name: "Добавить ссылку", exact: true }).tap();
      const address = page.getByLabel("Адрес ссылки");
      await address.fill("javascript:alert(1)");
      const insert = page.getByRole("button", { name: "Вставить", exact: true });
      assert.ok(await insert.isDisabled());
      await address.fill("https://example.org");
      await insert.tap();
      assert.equal(await input.locator("a").textContent(), "Документация");
      assert.equal(await input.locator("a").getAttribute("data-tooltip"), "https://example.org/");
      assert.equal(await input.locator("a").getAttribute("title"), null);
      await input.fill("");
      await api("messages/" + message.id, bob.token, { text: "Начало строки\n".repeat(45) + "Теперь **важно** 👋 сейчас!\n" + "Продолжение\n".repeat(45) }, "PATCH");
      await page.reload();
      await open();
      const quote = page.locator(".saved-quote");
      await page.getByText(/Теперь/).first().waitFor();
      await quote.tap();
      await page.waitForFunction(() => CSS.highlights.has("reply-fragment"));
      assert.equal(await page.evaluate(() => [...CSS.highlights.get("reply-fragment")][0].toString()), phrase);
      assert.ok(await page.evaluate(() => {
        const bounds = document.querySelector(".message-stream").getBoundingClientRect();
        const rect = [...CSS.highlights.get("reply-fragment")][0].getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
      }), "scrolled to the phrase in a long message");
      await api("messages/" + message.id, bob.token, { text: "Полностью изменено" }, "PATCH");
      await page.reload();
      await open();
      await page.getByText(/Полностью изменено/).first().waitFor();
      await quote.tap();
      assert.equal(await page.evaluate(() => CSS.highlights.has("reply-fragment")), false);
      assert.equal(await quote.locator(":scope > span").textContent(), phrase);
      await context.close();
      continue;
    }
    const sent = page.waitForResponse(r => r.url().endsWith("/api/messages") && r.request().method() === "POST");
    await input.press("Enter");
    const response = await sent;
    assert.equal(response.status(), 201);
    const { reply, text } = (await response.json()).data.message;
    assert.equal(text, "Согласна, давай **обсудим** _завтра_.");
    assert.equal(reply.text, phrase);
    assert.equal(reply.quoteStart, ("Сначала " + phrase + ", потом ").length);
    await page.reload();
    await open();
    const quote = page.locator(".saved-quote");
    assert.equal(await quote.locator(":scope > span").textContent(), phrase);
    const row = page.locator("[data-message-id]").filter({ has: quote });
    await input.fill("Мой черновик");
    await row.hover();
    await row.getByRole("button", { name: "Реакции и действия" }).click();
    await page.getByRole("menuitem", { name: "Изменить", exact: true }).click();
    assert.equal(await input.locator("strong").textContent(), "обсудим");
    assert.equal(await input.locator("em").textContent(), "завтра");
    await selectWord("обсудим");
    await input.press("ControlOrMeta+b");
    assert.equal(await input.locator("strong").count(), 0);
    await input.press("ControlOrMeta+z");
    assert.equal(await input.locator("strong").textContent(), "обсудим");
    await input.press("Escape");
    await page.waitForFunction(() => document.querySelector(".ProseMirror").textContent === "Мой черновик");
    await input.fill("");
    await input.pressSequentially("**hello**");
    assert.equal(await input.locator("strong").textContent(), "hello");
    await input.press("Shift+Enter");
    await page.keyboard.insertText("вторая строка");
    await selectWord("вторая");
    await toolbar.click();
    const blockquote = page.getByRole("button", { name: "Цитата", exact: true });
    await blockquote.click();
    assert.equal(await input.locator("blockquote").textContent(), "вторая строка");
    await blockquote.click();
    assert.equal(await input.locator("blockquote").count(), 0);
    await input.fill("");
    await quote.click();
    await page.waitForFunction(() => CSS.highlights.has("reply-fragment"));
    const highlighted = await page.evaluate(() => {
      const [range] = CSS.highlights.get("reply-fragment");
      return [range.toString(), range.startContainer.parentElement.tagName];
    });
    assert.deepEqual(highlighted, [phrase, "STRONG"]);
    await input.fill("обычный\n**жирный**\n_курсив_\n++подчёркнутый++\n~~зачёркнутый~~\n`моноширинный`\n> цитата\n[ссылка](https://example.org)\n```\n**код**\n```");
    await input.press("Enter");
    const rich = page.locator(".message-text").filter({ hasText: "подчёркнутый" });
    await rich.locator(".message-code-block").waitFor();
    assert.equal(await rich.locator("strong, em, u, s, code, .message-blockquote, a").count(), 8);
    assert.equal(await rich.locator("a").getAttribute("href"), "https://example.org/");
    assert.equal(await rich.locator(".message-code-block").textContent(), "**код**");
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/sent.png" });
    await input.fill("abc");
    await input.press("Shift+Enter");
    await page.keyboard.insertText("  def");
    await input.selectText();
    await toolbar.click();
    await page.getByRole("button", { name: "Блок кода", exact: true }).click();
    await input.press("ArrowRight");
    await input.press("Shift+Enter");
    await page.keyboard.insertText("ghi");
    const code = input.locator("pre");
    assert.deepEqual(await code.allTextContents(), ["abc", "  def", "ghi"]);
    assert.equal(await code.first().evaluate(el => getComputedStyle(el).borderBottomLeftRadius), "0px");
    async function sendBlock(expected) {
      const posted = page.waitForResponse(r => r.url().endsWith("/api/mutations")
        && r.request().method() === "POST" && r.request().postDataJSON().type === "message.create");
      await input.press("Enter");
      const response = await posted;
      assert.ok(response.ok());
      const saved = response.request().postDataJSON().message;
      assert.equal(saved.text, expected);
      return saved.id;
    }
    const codeId = await sendBlock(fence("abc\n  def\nghi"));
    await input.fill("Цитата");
    await toolbar.click();
    await blockquote.click();
    await input.press("Shift+Enter");
    await page.keyboard.insertText("многострочная");
    assert.deepEqual(await input.locator("blockquote").allTextContents(), ["Цитата", "многострочная"]);
    const quoteId = await sendBlock("> Цитата\n> многострочная");
    await page.reload();
    await open();
    assert.equal(await page.locator('[data-message-id="' + codeId + '"] .message-code-block').textContent(), "abc\n  def\nghi");
    assert.equal(await page.locator('[data-message-id="' + quoteId + '"] .message-blockquote').textContent(), "Цитата\nмногострочная");
    await oldRow.hover();
    await oldRow.getByRole("button", { name: "Реакции и действия" }).click();
    await page.getByRole("menuitem", { name: "Изменить", exact: true }).click();
    await input.locator("pre").first().waitFor();
    assert.deepEqual(await input.locator("pre").allTextContents(), codeLines);
    assert.equal(await input.locator("blockquote").count(), 2);
    assert.equal(await input.locator("blockquote strong").textContent(), "выделением");
    await input.press("Escape");
    await page.waitForFunction(() => document.querySelector(".message-editor").dataset.empty === "true");
    const pasted = ["> первая", "> ", "> третья", "", "> отдельно", fence("a\n\n  b"), "", fence("c")].join("\n");
    await input.evaluate((el, text) => {
      el.focus();
      const data = new DataTransfer();
      data.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    }, pasted.replaceAll("\n", "\r\n"));
    assert.deepEqual(await input.locator("blockquote").allTextContents(), ["первая", "", "третья", "отдельно"]);
    assert.deepEqual(await input.locator("pre").allTextContents(), ["a", "", "  b", "c"]);
    const pastedId = await sendBlock(pasted);
    const pastedRow = page.locator('[data-message-id="' + pastedId + '"]');
    assert.deepEqual(await pastedRow.locator(".message-blockquote").allTextContents(), ["первая\n\nтретья", "отдельно"]);
    assert.deepEqual(await pastedRow.locator(".message-code-block").allTextContents(), ["a\n\n  b", "c"]);
    await context.close();
  }
  const getQuote = async () => (await api("messages", alice.token, undefined, "GET")).messages.find(m => m.replyToId === message.id).reply;
  assert.equal((await getQuote()).text, phrase);
  await api("messages/" + message.id, bob.token, { scope: "everyone" }, "DELETE");
  const saved = await getQuote();
  assert.equal(saved.text, phrase);
  assert.equal(saved.available, false);
  assert.deepEqual(errors, []);
  console.log("Quote selection, mobile layout, Markdown, multiline blocks, persistence, highlight, edits and deletion passed");
} finally { await browser.close(); }
