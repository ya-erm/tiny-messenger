importScripts("/notification-state.js");
const CACHE_NAME = "tiny-messenger-shell-v10";
const APP_SHELL = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

async function cachedNavigation(request) {
  const current = await caches.open(CACHE_NAME);
  return await current.match(request) || await current.match("/")
    || await caches.match(request) || await caches.match("/");
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) => {
        // Preserve one old shell for already-open tabs and their lazy chunks.
        const previous = keys.filter((key) => key.startsWith("tiny-messenger-shell-") && key !== CACHE_NAME);
        return Promise.all(previous.slice(0, -1).map((key) => caches.delete(key)));
      }),
      self.clients.claim(),
    ]),
  );
});

// Lets the loading screen show which worker is actually in control: a stale
// worker keeps serving cached assets, so its version is the first thing worth
// checking when the app looks out of date.
self.addEventListener("message", (event) => {
  if (event.data?.type === "version") { event.ports[0]?.postMessage({ version: CACHE_NAME }); return; }
  if (!event.source?.url || new URL(event.source.url).origin !== self.location.origin) return;
  if (event.data?.type === "notification_state") event.waitUntil(self.TMNotificationState.sync(event.data.state));
  if (event.data?.type === "notification_logout") event.waitUntil(self.TMNotificationState.logout(event.data.userId));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) return;
  // Never fall back to a standalone account inside the Tasks frame.
  if (url.pathname === "/tasks-embed" || url.pathname === "/tasks-connect") return;

  if (request.mode === "navigate") {
    // Fetch the unique update URL, but refresh the offline copy of the real
    // route instead of accumulating one cache entry per click.
    const refresh = url.searchParams.has("_tm_refresh");
    url.searchParams.delete("_tm_refresh");
    const cacheKey = refresh ? url.href : request;
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)));
          }
          return response.ok ? response : cachedNavigation(cacheKey).then((cached) => cached || response);
        })
        .catch(() => cachedNavigation(cacheKey)),
    );
    return;
  }

  const isStaticAsset = url.pathname.startsWith("/_next/static/")
    || /\.(?:css|js|mjs|wasm|png|svg|webp|ico|woff2?)$/i.test(url.pathname);

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => cachedResponse || fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
        }
        return response;
      })),
    );
  }
});

async function reportPush(receipt, stage) {
  if (!receipt) return;
  try {
    // Static mirrors have no API. Push subscriptions live on VPS 1.
    const origin = ["tm.ya-erm.ru", "gh.tm.ya-erm.ru", "vm.tm.ya-erm.ru"].includes(self.location.hostname)
      ? "https://ch-1.api.tm.ya-erm.ru" : self.location.origin;
    await fetch(origin + "/api/push/receipt", {
      method: "POST", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ receipt, stage }),
    });
  } catch { /* Reporting must never delay or suppress a notification. */ }
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data?.text() };
  }

  const { receipt, ...notification } = payload;
  event.waitUntil(reportPush(receipt, "received"));
  event.waitUntil(displayPush(notification, receipt));
});

async function displayPush(payload, receipt) {
  try {
    if (payload.kind === "message_summary") {
      let quiet = true;
      const shown = await self.TMNotificationState.push(payload, (silent) => { if (!silent) quiet = false; });
      if (!shown) await self.registration.showNotification("Уведомления обновлены", { tag: "tm-account-state", silent: true, renotify: false });
      return reportPush(receipt, quiet ? "shown_silent" : "shown");
    }
    await showSinglePush(payload);
    return reportPush(receipt, "shown");
  } catch (error) {
    await reportPush(receipt, "show_failed");
    throw error;
  }
}

function showSinglePush(payload) {
  return self.registration.showNotification(payload.title || "Tiny Messenger", {
    body: payload.body || "У вас новое сообщение",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: payload.tag || "tiny-messenger",
    renotify: true,
    data: {
      url: payload.url || "/",
      kind: payload.kind,
      sessionId: payload.sessionId,
      fromUserId: payload.fromUserId,
    },
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requested = new URL(event.notification.data?.url || "/", self.location.origin);
  if (requested.origin === self.location.origin && event.notification.data?.kind === "message") {
    if (event.notification.data.messageId) requested.searchParams.set("message", event.notification.data.messageId);
    if (event.notification.data.userId) requested.searchParams.set("account", event.notification.data.userId);
  }
  const targetUrl = requested.origin === self.location.origin ? requested.href : self.location.origin + "/";

  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
    for (const client of clients) {
      if (new URL(client.url).origin === self.location.origin && client.frameType !== "nested") {
        const data = { type: "notification_open", ...event.notification.data };
        if (event.notification.data?.kind === "message") {
          const received = await new Promise((resolve) => {
            const channel = new MessageChannel();
            const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, 800);
            channel.port1.onmessage = (reply) => {
              clearTimeout(timer); channel.port1.close();
              resolve(reply.data?.notificationOpenReceived === true);
            };
            client.postMessage(data, [channel.port2]);
          });
          // An old loaded client may not implement notification navigation yet.
          // Reload it at the target instead of leaving the click unhandled.
          if (!received) {
            const navigated = await client.navigate(targetUrl);
            if (navigated) return navigated.focus();
            return self.clients.openWindow(targetUrl);
          }
        } else client.postMessage(data);
        return client.focus();
      }
    }
    return self.clients.openWindow(targetUrl);
  }));
});
