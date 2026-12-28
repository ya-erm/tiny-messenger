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
const snapshot = {
  user, contacts: [{ userId: peer.id, user: peer, createdAt: now, updatedAt: now }],
  messages: [{ id: crypto.randomUUID(), fromUserId: peer.id, toUserId: user.id, senderName: peer.name,
    kind: "text", sentAt: now, text: "", status: "read", reactions: [], attachments: [file, doc, second, third] }],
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
    let sent = 0;
    let downloads = 0;
    await page.routeWebSocket(/\/ws$/, () => {});
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      const ok = data => route.fulfill({ headers: { "Access-Control-Allow-Origin": origin }, json: { ok: true, data } });
      if (path === "/api/auth/session" || path === "/api/me") return ok({ user });
      if (path === "/api/sync") return ok(snapshot);
      if (path === "/api/push") return ok({ configured: false, subscriptionCount: 0 });
      if (path === "/api/rtc/config") return ok({ iceServers: [] });
      if (path === "/api/attachments/config") return ok({ limits: { enabled: true, maxFilesPerMessage: 4, maxFileBytes: 52428800 } });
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
        return ok({ attachment: { id: crypto.randomUUID() }, upload: null });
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
    const initial = await dialog.boundingBox();
    assert(initial.width >= viewport.width * .9 && initial.height >= viewport.height * .9);
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth), 192);
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/loading-" + viewport.width + ".png" });
    await page.keyboard.press("ArrowRight");
    await checkSlide("next.png", "2 из 3");
    preview.resolve();
    await page.keyboard.press("ArrowLeft");
    await checkSlide("photo.png", "1 из 3");
    assert.deepEqual(await dialog.boundingBox(), initial);
    assert.equal(await dialog.locator("img").evaluate(img => img.naturalWidth), 512);
    assert.equal(await dialog.getByRole("status").count(), 0);
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/loaded-" + viewport.width + ".png" });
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
    assert.equal(sent, 0);
    assert.deepEqual(errors, []);
    await context.close();
    console.log("Attachment previews passed", viewport);
  }
} finally {
  await browser.close();
}
