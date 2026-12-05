import { readFile } from "node:fs/promises";

// A separate local pump keeps VM-to-VM delivery independent of the cloud path.
export function startFastPeer(upstream, server) {
  const file = process.env.TM_REPLICATION_CONFIG;
  if (!file) return () => {};
  const controller = new AbortController();
  let timer, running = false, pending = false;
  const tick = async () => {
    if (controller.signal.aborted) return;
    if (running) { pending = true; return; }
    running = true;
    try {
      const response = await fetch(upstream + "/api/internal/replication/fast", {
        method: "POST",
        headers: { "x-messenger-internal-token": process.env.MESSENGER_INTERNAL_TOKEN || "" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      });
      await response.body?.cancel();
    } catch {
      // A regular tick retries from the persisted cursor.
    } finally {
      running = false;
      if (pending) { pending = false; void tick(); }
    }
  };
  const afterMessageWrite = (request, response) => {
    if (!["POST", "PATCH", "PUT", "DELETE"].includes(request.method)) return;
    if (!/^\/api\/(?:mutations|messages|groups|group-messages)(?:[/?]|$)/.test(request.url)) return;
    response.once("finish", () => {
      if (response.statusCode >= 200 && response.statusCode < 300) void tick();
    });
  };
  void readFile(file, "utf8").then(raw => {
    const config = JSON.parse(raw);
    const peers = config.fastPeers ?? (config.fastPeer ? [config.fastPeer] : []);
    if (controller.signal.aborted || !peers.some(peer => peer.outgoingSecret)) return;
    server.on("request", afterMessageWrite);
    timer = setInterval(() => void tick(), 2000);
    timer.unref();
    void tick();
  }).catch(() => console.warn(JSON.stringify({ event: "replication-fast-peer", status: "configuration_failed" })));
  return () => {
    controller.abort();
    clearInterval(timer);
    server.off("request", afterMessageWrite);
  };
}
