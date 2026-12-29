import { replicationFetch } from "./http.mjs";

// HTTP acknowledgements are issued only after the receiving replica commits.
export async function publishDirect(target, frames, fetcher = fetch) {
  const url = new URL(target.url);
  if (url.protocol !== "https:" || url.username || url.password || typeof target.secret !== "string" || target.secret.length < 32) {
    throw Error("Invalid direct replication target");
  }
  const batchSignal = target.timeoutMs ? AbortSignal.timeout(target.timeoutMs) : undefined;
  for (const frame of frames) {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tm-replication-key": target.secret },
      body: JSON.stringify(frame),
      signal: batchSignal || AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("Direct replication unavailable");
    }
    const result = await response.json();
    if (result.ok !== true || result.data?.processed !== 1) throw Error("Invalid direct replication acknowledgement");
  }
}

// Both the listener and the journal must use the same route while the
// destination queue has no consumer. Never acknowledge a parked queue write.
export function publishFromReplica(config, transport, target, frames) {
  if (process.env.TM_JOURNAL_ONLY_PEER !== target.installationId) {
    return publishToTarget(transport, target, frames);
  }
  return publishWithJournal(target, frames, fetch, config.httpsProxy ? replicationFetch(config.httpsProxy) : undefined);
}

export async function publishWithJournal(target, frames, primary, alternate) {
  if (!target.direct) throw Error("Journal delivery requires a direct endpoint");
  for (const frame of frames) {
    try {
      await publishDirect(target.direct, [frame], primary);
    } catch (error) {
      if (!alternate) throw error;
      // Retry only the unconfirmed frame. A second failure must reach
      // publishLocalBus so its persisted checkpoint stays unchanged.
      await publishDirect(target.direct, [frame], alternate);
    }
  }
  return { route: frames.length ? "direct" : "none" };
}

// A lost HTTP response may replay the same frame through the broker.
export async function publishToTarget(transport, target, frames, fetcher = fetch) {
  if (!frames.length) return { route: "none" };
  if (target.direct) {
    // Reject malformed settings without silently switching transports.
    const url = new URL(target.direct.url);
    if (url.protocol !== "https:" || url.username || url.password || typeof target.direct.secret !== "string" || target.direct.secret.length < 32) {
      throw Error("Invalid direct replication target");
    }
    try {
      await publishDirect(target.direct, frames, fetcher);
      return { route: "direct" };
    } catch {
      // Preserve the original IDs if the receiver committed before disconnecting.
    }
  }
  await transport.publish(target.address, frames);
  return { route: "broker" };
}
