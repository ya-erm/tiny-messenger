// Build with TASKS_ORIGIN=https://tasks.example.test pnpm build before running.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const host = "https://tasks.example.test";
const tm = "https://tm.example.test";
const directory = mkdtempSync(path.join(tmpdir(), "tm-embed-test-"));
process.env.TASKS_ORIGIN = host;
process.env.TASKS_INTEGRATION_SECRET_FILE = path.join(directory, "key");
process.env.DATABASE_URL = "file:" + path.join(directory, "test.db");
writeFileSync(process.env.TASKS_INTEGRATION_SECRET_FILE, randomBytes(48).toString("hex"), { mode: 0o600 });
const app = require("next")({ dev: false, hostname: "127.0.0.1" });
const server = createServer(app.getRequestHandler());
let browser;
try {
  await app.prepare();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const local = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch();
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultTimeout(10000);
  const tokenKey = "tiny-messenger:v1:token";
  const standalone = { id: randomUUID(), name: "Основной профиль", createdAt: new Date().toISOString() };
  const embedded = { ...standalone, id: randomUUID(), name: "Профиль задач" };
  const errors = [];
  const checked = new Set();
  let logins = 0;
  await context.routeWebSocket("**/*", () => {});
  await context.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === host) return route.fulfill({ contentType: "text/html", body: `
      <script>
        window.addEventListener("message", event => {
          if (event.origin === "${tm}" && event.data.type === "tm:ready")
            event.source.postMessage({ type: "tasks:login", assertion: "test", visible: true }, "${tm}");
        });
      </script>
      <iframe width="950" height="720" src="${tm}/tasks-embed"></iframe>` });
    if (url.origin === tm && !url.pathname.startsWith("/api/")) {
      const response = await route.fetch({ url: local + url.pathname + url.search });
      return route.fulfill({ response });
    }
    if (!url.pathname.startsWith("/api/")) return route.abort();
    const frame = !!req.frame().parentFrame();
    if (url.pathname === "/api/integrations/tasks/session") {
      logins++;
      return route.fulfill({ json: { ok: true, data: { token: "tms_frame", user: embedded } } });
    }
    const auth = req.headers().authorization;
    if (frame && auth && auth !== "Bearer tms_frame") errors.push("frame used standalone credentials");
    if (!frame && auth === "Bearer tms_frame") errors.push("standalone used frame credentials");
    if (frame && url.pathname === "/api/push") errors.push("frame accessed push subscription");
    if (frame && auth === "Bearer tms_frame") checked.add(url.pathname);
    const user = frame ? embedded : standalone;
    const data = { user, contacts: [], messages: [], groups: [], groupMessages: [],
      hiddenPeerIds: [], readStates: [], syncedAt: new Date().toISOString() };
    return route.fulfill({ json: { ok: true, data } });
  });
  const main = await context.newPage(), tasks = await context.newPage();
  for (const page of [main, tasks]) page.on("pageerror", e => errors.push(e.message));
  await main.goto(tm);
  await main.evaluate(key => localStorage.setItem(key, "msg_standalone"), tokenKey);
  await main.reload();
  const profile = main.locator(".profile-strip").getByText(standalone.name);
  await profile.waitFor();
  await tasks.goto(host);
  const frame = tasks.frameLocator("iframe");
  const taskProfile = frame.locator(".profile-strip").getByText(embedded.name);
  await taskProfile.waitFor();
  await frame.getByRole("button", { name: "Настройки", exact: true }).click();
  await frame.locator(".api-channel-measurements").getByText(/мс/).first().waitFor();
  const getToken = () => main.evaluate(key => localStorage.getItem(key), tokenKey);
  assert.equal(await getToken(), "msg_standalone");
  await frame.getByRole("button", { name: "Выйти из этого окна" }).click();
  await frame.getByRole("button", { name: "Повторить" }).click();
  await taskProfile.waitFor();
  await profile.waitFor();
  assert.equal(await getToken(), "msg_standalone");
  await main.getByRole("button", { name: "Настройки", exact: true }).click();
  await main.locator(".logout-link").click();
  await main.getByRole("button", { name: "Выйти", exact: true }).click();
  await main.locator(".welcome-card").waitFor();
  await taskProfile.waitFor();
  assert.equal(await getToken(), null);
  assert.equal(logins, 2);
  assert.ok(checked.has("/api/me") && checked.has("/api/sync"));
  assert.deepEqual(errors, []);
  console.log("PASS: independent profiles, channel checks, sync, frame re-login and standalone logout");
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await app.close();
  rmSync(directory, { recursive: true, force: true });
}
