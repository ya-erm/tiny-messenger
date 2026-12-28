// Only load the web client. Keep the conversation, attachment requests and uploads local to the test.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const origin = new URL(process.env.TEST_BASE_URL || "http://127.0.0.1:3189").origin;
const picture = await readFile(new URL("../public/delete-dialog.png", import.meta.url));
const small = await readFile(new URL("../public/icon-192.png", import.meta.url));
const full = await readFile(new URL("../public/icon-512.png", import.meta.url));
const now = new Date().toISOString();
const user = { id: crypto.randomUUID(), name: "Анна", createdAt: now, updatedAt: now };
const peer = { ...user, id: crypto.randomUUID(), name: "Борис" };
const file = { id: crypto.randomUUID(), originalName: "photo.png", size: full.length, contentType: "image/png", preview: "image", hasThumbnail: true };
const second = { ...file, id: crypto.randomUUID(), originalName: "next.png", size: picture.length };
const third = { ...file, id: crypto.randomUUID(), originalName: "last.png", size: small.length, hasThumbnail: false };
const doc = { id: crypto.randomUUID(), originalName: "note.txt", contentType: "text/plain", size: 4, preview: null };
const reply = { id: crypto.randomUUID(), available: true, senderName: peer.name,
  text: "Можешь показать общий вид детали и отдельно сфотографировать крепления крупным планом?" };
const snapshot = {
  user, contacts: [{ userId: peer.id, user: peer, createdAt: now, updatedAt: now }],
  messages: [{ id: crypto.randomUUID(), fromUserId: user.id, toUserId: peer.id, senderName: user.name,
    kind: "text", sentAt: now, text: "", replyToId: reply.id, reply, status: "read", reactions: [], attachments: [file, doc, second, third] }],
  groups: [], groupMessages: [], readStates: [], deletedMessageIds: [], hiddenPeerIds: [], syncedAt: now,
};

const browser = await (process.env.TEST_BROWSER === "webkit" ? webkit : chromium).launch();
try {
  for (const viewport of [{ width: 1120, height: 760 }, { width: 375, height: 740 }]) {
    const mobile = viewport.width < 700;
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("tiny-messenger:v1:token", "test-only");
      localStorage.setItem("tiny-messenger:v2:channel", "vps-1");
    });
    const preview = Promise.withResolvers();
    const upload = Promise.withResolvers();
    const uploads = [];
    const canceled = [];
    const patches = [];
    let rejectUpload = false;
    let message = snapshot.messages[0];
    const replacementUpload = Promise.withResolvers();
    let sent = 0;
    let downloads = 0;
    await page.routeWebSocket(/\/ws$/, () => {});
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      const ok = data => route.fulfill({ headers: { "Access-Control-Allow-Origin": origin }, json: { ok: true, data } });
      if (path === "/api/auth/session" || path === "/api/me") return ok({ user });
      if (path === "/api/sync") return ok({ ...snapshot, messages: [message] });
      if (path === "/api/push") return ok({ configured: false, subscriptionCount: 0 });
      if (path === "/api/rtc/config") return ok({ iceServers: [] });
      if (path === "/api/attachments/config") return ok({ limits: { enabled: true, maxFilesPerMessage: 10, maxFileBytes: 52428800 } });
      if (uploads.some(item => path === "/api/attachments/" + item.clientRequestId + "/url")) return ok({ url: origin + "/fixture/thumbnail" });
      if (path === "/api/attachments/" + file.id + "/url") return ok({ url: origin + "/fixture/" + url.searchParams.get("mode") });
      if (path === "/api/attachments/" + second.id + "/url") return ok({ url: origin + (url.searchParams.get("mode") === "thumbnail" ? "/fixture/thumbnail" : "/fixture/second") });
      if (path === "/api/attachments/" + third.id + "/url") return ok({ url: origin + "/fixture/thumbnail" });
      if (path === "/fixture/second") return route.fulfill({ contentType: "image/png", body: picture });
      if (path === "/fixture/thumbnail") return route.fulfill({ contentType: "image/png", body: small });
      if (path === "/fixture/preview") {
        downloads++;
        await preview.promise;
        return route.fulfill({ contentType: "image/png", body: full });
      }
      if (path === "/api/attachments/uploads") {
        uploads.push(request.postDataJSON());
        await upload.promise;
        if (request.postDataJSON().name === "correct.png") await replacementUpload.promise;
        return ok({ attachment: { id: request.postDataJSON().clientRequestId }, upload: null });
      }
      if (path.startsWith("/api/attachments/uploads/") && request.method() === "DELETE") {
        canceled.push(path.split("/").at(-1));
        return ok({});
      }
      if (path.endsWith("/complete") && rejectUpload) {
        rejectUpload = false;
        return route.fulfill({ status: 409, headers: { "Access-Control-Allow-Origin": origin },
          json: { ok: false, error: { code: "upload_missing", message: "Ошибка загрузки" } } });
      }
      if (path === "/api/messages/" + message.id && request.method() === "PATCH") {
        const patch = request.postDataJSON();
        patches.push(patch);
        if (patches.length === 1) return route.fulfill({ status: 409, headers: { "Access-Control-Allow-Origin": origin }, json: { ok: false, error: { code: "attachment_changed", message: "Ошибка сохранения" } } });
        const uploaded = id => {
          const { name, size, contentType } = uploads.find(item => item.clientRequestId === id);
          return { id, originalName: name, size, contentType, preview: contentType === "image/png" ? "image" : null };
        };
        const kept = message.attachments.flatMap(original => {
          const id = patch.attachmentReplacements[original.id];
          return id === null ? [] : [id ? uploaded(id) : original];
        });
        message = { ...message, text: patch.text, editedAt: new Date().toISOString(), attachments: [...kept, ...patch.addedAttachmentIds.map(uploaded)] };
        return ok({ message });
      }
      if (["/api/messages", "/api/mutations"].includes(path) && request.method() === "POST") sent++;
      if (path.startsWith("/api/")) return ok({});
      if (url.origin === origin && request.method() === "GET" && !request.headers().authorization) return route.continue();
      return route.abort();
    });
    await page.goto(origin);
    // The development badge covers the lower-left thumbnail on narrow screens.
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    const contact = page.locator(".contact-row").first();
    await contact.waitFor({ state: "attached" });
    if (await contact.isVisible()) await contact.click();
    const dialog = page.locator(".attachment-viewer[open]");
    const viewerReady = page.locator('.attachment-viewer[open][aria-busy="false"]');
    const close = async () => {
      await dialog.getByRole("button", { name: "Закрыть предпросмотр" }).click();
      await dialog.waitFor({ state: "detached" });
    };
    const sentPhotos = page.locator(".attachment-card .attachment-thumbnail");
    const checkPhotoWidth = async count => {
      await sentPhotos.nth(count - 1).waitFor({ state: "attached" });
      const bubble = await page.locator(".message-bubble").boundingBox();
      const tiles = await sentPhotos.evaluateAll(photos => photos.map(photo => photo.getBoundingClientRect().toJSON()));
      assert.equal(tiles.length, count);
      if (!mobile) {
        const row = await page.locator(".message-row").boundingBox();
        assert.ok(Math.abs(bubble.width - Math.min(count === 1 ? 390 : 520, row.width * .76)) < 1);
      }
      assert.ok(bubble.x >= 0 && bubble.x + bubble.width <= viewport.width);
      for (const tile of tiles) {
        const row = tiles.filter(other => other.top <= tile.top && other.bottom > tile.top);
        assert.ok(Math.abs(row[0].left - bubble.x - 15) < 1);
        assert.ok(Math.abs(row.at(-1).right - bubble.x - bubble.width + 15) < 1);
        assert.ok(tile.height > 60);
        for (let i = 1; i < row.length; i++) assert.ok(Math.abs(row[i].left - row[i - 1].right - 3) < 1);
      }
    };
    await checkPhotoWidth(3);
    const prev = dialog.getByRole("button", { name: "Предыдущее фото" });
    const next = dialog.getByRole("button", { name: "Следующее фото" });
    const checkSlide = async (name, position) => {
      await dialog.getByText(name, { exact: true }).waitFor();
      await viewerReady.waitFor();
      assert.equal(await dialog.locator(".gallery-count").textContent(), position);
    };
    const touch = mobile && browser.browserType() === chromium ? await context.newCDPSession(page) : null;
    const swipe = async (dx, dy = 0) => {
      if (touch) {
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 320 }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180 + dx, y: 320 + dy }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        return;
      }
      await dialog.locator(".image-viewer-stage").evaluate((element, [dx, dy]) => {
        const start = { identifier: 1, clientX: 180, clientY: 320 };
        const end = { ...start, clientX: start.clientX + dx, clientY: start.clientY + dy };
        for (const type of ["touchstart", "touchend"]) {
          element.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), {
            touches: type === "touchstart" ? [start] : [], changedTouches: [end],
          }));
        }
      }, [dx, dy]);
    };
    await sentPhotos.first().scrollIntoViewIfNeeded();
    await sentPhotos.first().locator("img").click();
    await dialog.locator(".image-viewer-placeholder").waitFor();
    await dialog.getByRole("status").waitFor();
    assert.equal(await dialog.evaluate(el => el === document.activeElement), true, "Opening the viewer should focus the dialog");
    const actions = dialog.locator(".attachment-viewer-bar button");
    assert.equal(await actions.count(), 2);
    for (const action of await actions.all()) {
      const button = await action.boundingBox();
      const icon = await action.locator("svg").boundingBox();
      assert.ok(Math.abs(button.x + button.width / 2 - icon.x - icon.width / 2) < 1);
      assert.ok(Math.abs(button.y + button.height / 2 - icon.y - icon.height / 2) < 1);
    }
    const initial = await dialog.boundingBox();
    assert(initial.width >= viewport.width * .9 && initial.height >= viewport.height * .9);
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth), 192);
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/loading-" + viewport.width + ".png" });
    await page.keyboard.press("ArrowRight");
    await checkSlide("next.png", "2 из 3");
    await dialog.getByRole("button", { name: "Скачать next.png" }).waitFor();
    preview.resolve();
    await page.keyboard.press("ArrowLeft");
    await checkSlide("photo.png", "1 из 3");
    assert.deepEqual(await dialog.boundingBox(), initial);
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth), 512);
    assert.equal(await dialog.getByRole("status").count(), 0);
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/loaded-" + viewport.width + ".png" });
    if (!mobile && browser.browserType() === chromium) {
      for (const action of await actions.all()) {
        await page.keyboard.press("Tab");
        assert.ok(await action.evaluate(button => button.matches(":focus-visible")));
      }
    }
    await close();
    await sentPhotos.nth(1).click();
    await checkSlide("next.png", "2 из 3");
    if (!mobile) {
      await next.hover();
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".gallery-next svg")).opacity === "1");
      assert.equal(await prev.locator("svg").evaluate(el => getComputedStyle(el).opacity), "0");
    }
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/gallery-" + viewport.width + ".png" });
    await next.click();
    await checkSlide("last.png", "3 из 3");
    await swipe(4, 150);
    await checkSlide("last.png", "3 из 3");
    await swipe(110);
    await checkSlide("next.png", "2 из 3");
    await prev.click();
    await checkSlide("photo.png", "1 из 3");
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth), 512);
    assert.equal(downloads, 1, "Reopening should use the cached full image");
    await page.keyboard.press("ArrowLeft");
    await checkSlide("last.png", "3 из 3");
    await swipe(-110);
    await checkSlide("photo.png", "1 из 3");
    await close();

    const editor = page.getByRole("textbox", { name: "Сообщение", exact: true });
    await editor.fill("Черновик");
    await page.locator(".message-stream").drop({ files: [
      { name: "drop.png", mimeType: "image/png", buffer: picture },
      { name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("test") },
    ] });
    const previews = page.locator(".attachment-draft .attachment-thumbnail");
    await previews.first().click();
    await viewerReady.waitFor();
    await page.locator(".attachment-draft").filter({ hasText: "drop.webp" }).waitFor();
    await viewerReady.waitFor();
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth > 512), true);
    assert.equal(await previews.count(), 1);
    assert.equal(await dialog.locator(".gallery-count, .gallery-arrow").count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    upload.resolve();
    await page.locator(".attachment-draft").filter({ hasText: "Готов к отправке" }).nth(1).waitFor();
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/draft-" + viewport.width + ".png" });
    await editor.evaluate((el, bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], "paste.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    }, [...small]);
    await page.locator(".attachment-draft").filter({ hasText: "Готов к отправке" }).nth(2).waitFor();
    const pastedName = await previews.nth(1).locator("..").locator("strong").textContent();
    await previews.nth(1).click();
    await checkSlide(pastedName, "2 из 2");
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth), 192);
    await swipe(120);
    await checkSlide("drop.webp", "1 из 2");
    await next.click();
    await checkSlide(pastedName, "2 из 2");
    await close();
    const thumb = await previews.first().boundingBox();
    assert.equal(thumb.width, thumb.height);
    await page.getByRole("button", { name: "Убрать drop.webp" }).click();
    assert.equal(await previews.count(), 1);
    assert.equal(await editor.innerText(), "Черновик");
    assert.equal(uploads.length, 3);
    const edit = async () => {
      const trigger = page.locator(".message-reaction-trigger");
      await trigger.scrollIntoViewIfNeeded();
      await trigger.hover();
      await trigger.click();
      await page.getByRole("menuitem", { name: "Изменить" }).click();
      await page.getByRole("button", { name: "Сохранить изменение" }).waitFor();
    };
    const replace = async (name, next) => {
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Заменить " + name }).click();
      await (await chooser).setFiles(next);
    };
    const save = page.getByRole("button", { name: "Сохранить изменение" });
    const ready = page.locator('.attachment-draft[data-state="ready"]');
    const positions = () => page.locator(".composer-line, .send-button, .attachment-draft, .attachment-replace, .attachment-remove, .attachment-undo").evaluateAll(elements =>
      elements.map(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height];
      }));
    const documentFile = { name: "correct.txt", mimeType: "text/plain", buffer: Buffer.from("updated") };
    const discarded = [uploads.find(item => item.name === "drop.webp").clientRequestId];
    await edit();
    const fileRow = page.locator(".attachment-draft").filter({ hasText: "note.txt" });
    const previewIcon = fileRow.locator(".attachment-file-preview");
    assert.ok(await previewIcon.locator("svg").isVisible());
    assert.equal((await previewIcon.boundingBox()).width, (await previews.first().boundingBox()).width);
    const tooltip = page.locator(".app-tooltip");
    if (!mobile) {
      const replaceButton = fileRow.locator(".attachment-replace");
      assert.equal(await replaceButton.getAttribute("title"), null);
      await replaceButton.hover();
      assert.ok(await tooltip.isVisible());
      assert.equal(await tooltip.textContent(), "Заменить");
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/replace-tip.png" });
      await fileRow.locator("strong").hover();
      assert.ok(await tooltip.isHidden(), "short file name needs no tooltip");
    }
    const longName = "k-0.5-H-Gear-20-h4-" + "prototype-".repeat(12) + "3.3mf";
    await replace("note.txt", { ...documentFile, name: longName });
    await ready.waitFor();
    if (!mobile) {
      await ready.locator("strong").hover();
      assert.ok(await tooltip.isVisible());
      assert.equal(await tooltip.textContent(), longName);
      const bounds = await tooltip.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= viewport.height);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/filename-tip.png" });
    }
    discarded.push(uploads.at(-1).clientRequestId);
    const undo = page.getByRole("button", { name: "Отменить замену note.txt" });
    assert.ok(await undo.locator("svg[aria-hidden=true]").isVisible());
    await undo.click();
    await ready.waitFor({ state: "detached" });
    await replace("note.txt", documentFile);
    await ready.waitFor();
    discarded.push(uploads.at(-1).clientRequestId);
    await page.getByRole("button", { name: "Отменить изменение" }).click();
    await page.locator(".attachment-draft").filter({ hasText: "Готов к отправке" }).nth(1).waitFor();
    assert.equal(await editor.innerText(), "Черновик");
    assert.equal(patches.length, 0);
    await edit();
    const toolSize = async button => {
      const { width, height } = await button.boundingBox();
      return [width, height];
    };
    const attachSize = await toolSize(page.getByRole("button", { name: "Прикрепить", exact: true }));
    for (const name of ["Заменить photo.png", "Убрать photo.png"]) {
      const button = page.getByRole("button", { name });
      assert.deepEqual(await toolSize(button), attachSize, name);
      assert.ok(await button.locator("svg").isVisible(), name);
    }
    const beforeUpload = await positions();
    await replace("photo.png", { name: "correct.png", mimeType: "image/png", buffer: small });
    await page.getByRole("progressbar", { name: "Загрузка correct.png" }).waitFor();
    assert.deepEqual(await positions(), beforeUpload, "upload moved the composer");
    assert.equal(await save.isDisabled(), true);
    replacementUpload.resolve();
    await ready.waitFor();
    assert.deepEqual(await positions(), beforeUpload, "completion moved the composer");
    assert.deepEqual(await ready.locator(".attachment-copy > *").allTextContents(), ["correct.png", `${(small.length / 1024).toFixed(1)} Кб`]);
    const newPicture = uploads.at(-1).clientRequestId;
    rejectUpload = true;
    await replace("note.txt", documentFile);
    const retry = page.getByRole("button", { name: "Повторить" });
    await retry.waitFor();
    assert.equal(await save.isDisabled(), true);
    await retry.click();
    await ready.nth(1).waitFor();
    const newDocument = uploads.at(-1).clientRequestId;
    assert.deepEqual(await ready.nth(1).locator(".attachment-copy > *").allTextContents(), ["correct.txt", "7 Б"]);
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/replace-" + viewport.width + ".png" });
    await save.click();
    await page.getByText("Ошибка сохранения").waitFor();
    assert.equal(await ready.count(), 2);
    await save.click();
    await page.locator(".message-row").getByText("correct.txt").waitFor();
    await page.getByRole("button", { name: "Открыть correct.png" }).waitFor();
    assert.equal(await page.locator(".message-row").count(), 1);
    assert.equal(await editor.innerText(), "Черновик");
    assert.deepEqual(patches[0], { text: "", attachmentReplacements: { [file.id]: newPicture, [doc.id]: newDocument }, addedAttachmentIds: [] });
    assert.deepEqual(patches[0], patches[1]);
    assert.deepEqual(new Set(canceled), new Set(discarded));
    await edit();
    const attach = page.getByRole("button", { name: "Прикрепить", exact: true });
    await attach.click();
    assert.equal(await page.getByRole("menuitem", { name: /Фото или видео/ }).isDisabled(), false);
    assert.equal(await page.getByRole("menuitem", { name: /Опрос/ }).count(), 0);
    await attach.click();
    const remove = name => page.getByRole("button", { name: "Убрать " + name, exact: true }).click();
    for (const name of ["correct.png", "correct.txt", "next.png", "last.png"]) await remove(name);
    assert.equal(await save.isDisabled(), true);
    await page.getByRole("button", { name: "Вернуть вложение" }).click();
    assert.equal(await save.isEnabled(), true);
    await remove("last.png");
    await editor.fill("Только текст");
    await save.click();
    await page.locator(".message-row").getByText("Только текст").waitFor();
    assert.equal(message.attachments.length, 0);
    await edit();
    await editor.fill("");
    assert.equal(await save.isDisabled(), true);
    await attach.click();
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: /Файл/ }).click();
    await (await picker).setFiles([{ name: "new.png", mimeType: "image/png", buffer: small }, documentFile]);
    await ready.nth(1).waitFor();
    await save.click();
    await page.locator(".message-row").getByText("new.png").waitFor();
    await checkPhotoWidth(1);
    assert.equal(message.text, "");
    assert.deepEqual(message.attachments.map(item => item.originalName), ["new.png", "correct.txt"]);
    await edit();
    await editor.fill("На первом фото показан общий вид детали, а на втором можно рассмотреть крепления крупным планом.");
    await attach.click();
    const photoPicker = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: /Файл/ }).click();
    await (await photoPicker).setFiles({ name: "detail.png", mimeType: "image/png", buffer: small });
    await ready.waitFor();
    await save.click();
    await checkPhotoWidth(2);
    await edit();
    for (const name of ["new.png", "detail.png", "correct.txt"]) await remove(name);
    await attach.click();
    const albumPicker = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: /Файл/ }).click();
    await (await albumPicker).setFiles(Array.from({ length: 10 }, (_, i) => ({
      name: `album-${i + 1}.png`, mimeType: "image/png", buffer: small,
    })));
    await ready.nth(9).waitFor();
    await attach.click();
    assert.equal(await page.getByRole("menuitem", { name: /Фото или видео/ }).isDisabled(), true);
    await attach.click();
    await save.click();
    await checkPhotoWidth(10);
    await sentPhotos.last().click();
    await checkSlide("album-10.png", "10 из 10");
    await close();
    assert.equal(await page.locator(".message-row").count(), 1);
    assert.equal(sent, 0);
    assert.deepEqual(errors, []);
    await context.close();
    console.log("Attachment previews passed", viewport);
  }
} finally {
  await browser.close();
}
