import { createHmac, timingSafeEqual } from "node:crypto";

// The endpoint can only start a receive on the configured queue. It cannot
// inject an event, select an address or confirm a pending delivery.
let current;
export function handleInboxSignal(req, res) {
  if (req.url !== "/api/internal/replication/wake") return false;
  req.resume();
  res.setHeader("Cache-Control", "no-store");
  const ok = req.method === "POST" && current?.accept(req.headers);
  if (ok) res.setHeader("X-TM-Awake", "1");
  res.writeHead(ok ? 204 : 401).end();
  return true;
}

export function inboxGate(config, signal) {
  const enabled = process.env.TM_EVENT_INBOX === "1" && config.installationId === "vps-1"
    && config.peerId === "yandex-1" && config.secret?.length >= 32;
  const local = config.fastPeers?.find(p => p.installationId === "yandex-1")?.incomingSecret;
  const seen = new Map();
  let lastWake = 0, online = 0, busyUntil = 0, resume;
  const activate = (ms = 30000) => {
    busyUntil = Math.max(busyUntil, Date.now() + ms);
    resume?.();
  };
  function accept(headers) {
    const now = Date.now();
    const token = headers["x-tm-wake"];
    if (typeof token !== "string") return false;
    const match = /^(\d{10})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
    if (!match || Math.abs(now - Number(match[1])*1000) > 30000) return false;
    const state = headers["x-tm-receiver"];
    if (state !== undefined && (!["online","offline","wake"].includes(state) || !local || local.length < 32)) return false;
    const prefix = state ? "tm/receiver/v1/"+state+"/" : "tm/ymq/v1/vps-1/";
    const signature = createHmac("sha256",state ? local : config.secret).update(prefix+match[1]+"."+match[2]).digest();
    if (!timingSafeEqual(signature,Buffer.from(match[3],"hex"))) return false;
    for (const [id,expiry] of seen) if (expiry < now) seen.delete(id);
    if (seen.has(token)) return true;
    seen.set(token,now+61000);
    if (state === "online") { online = now; return true; }
    if (state === "offline") online = 0;
    if (!state) lastWake = now;
    console.info(JSON.stringify({event:"inbox-signal",source:state || "https"}));
    activate();
    return true;
  }
  function canSleep(health) {
    const now = Date.now();
    return enabled && online > 0 && lastWake > 0 && online > now-15000 && lastWake > now-1860000
      && lastWake >= health.probeAt && health.confirmedAt > health.failedAt && health.confirmedAt >= health.probeAt
      && !(health.activityAt > now-30000)
      && health.confirmedAt > now-1860000 && now >= busyUntil;
  }
  function wait(health) {
    if (!canSleep(health) || signal.aborted) return;
    console.info(JSON.stringify({event:"inbox-standby"}));
    return new Promise(resolve => {
      const tick = setInterval(() => {
        if (!canSleep(health)) resume();
        else health.listenerAt = Date.now();
      },2000);
      resume = () => { clearInterval(tick); resume = undefined; resolve(); };
    });
  }
  const gate = { accept, activate, canSleep, wait };
  if (enabled) current = gate;
  signal.addEventListener("abort", () => {
    if (current === gate) current = undefined;
    resume?.();
  },{once:true});
  return gate;
}
