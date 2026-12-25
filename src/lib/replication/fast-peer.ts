import "server-only";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { read, write } from "@/lib/db";
import { parseMutation } from "@/lib/mutations/protocol";
import { operationFromChange } from "./row-store";
import { directReplicationFetch } from "../../../scripts/replication-bus/http.mjs";
import { publishDirect } from "../../../scripts/replication-bus/delivery.mjs";
import { makeBusFrame, BUS_BATCH } from "../../../scripts/replication-bus/format.mjs";
import { retainedObservations, type DeviceHistory } from "./retained-observations";

type FastPeer = {
  self: string;
  installationId: string;
  url?: string;
  ip?: string;
  incomingSecret?: string;
  outgoingSecret?: string;
  start?: { native: number; rows: number };
};

export async function readFastPeerConfig(): Promise<{ peers: FastPeer[]; registryMode: boolean }> {
  const file = process.env.TM_REPLICATION_CONFIG;
  if (!file) return { peers: [], registryMode: false };
  const config = JSON.parse(await readFile(file, "utf8"));
  // An explicit empty list revokes all old direct routes.
  const peers = config.fastPeers ?? (config.fastPeer ? [config.fastPeer] : []);
  return { registryMode: Array.isArray(config.fastPeers), peers: peers.map((peer: Omit<FastPeer, "self">) => ({ ...peer, self: config.installationId })) };
}

let publishing: Promise<unknown> | undefined;
export function publishFastPeer() {
  if (!publishing) {
    publishing = publish().finally(() => { publishing = undefined; });
  }
  return publishing;
}

let offset = 0;
async function publish() {
  const peers = (await readFastPeerConfig()).peers.filter(peer => peer.url && peer.ip && peer.outgoingSecret && peer.start);
  if (!peers.length) return { enabled: false };
  const count = Math.min(3, peers.length);
  const batch = Array.from({length:count}, (_, index) => peers[(offset+index)%peers.length]);
  offset = (offset+count)%peers.length;
  for (const peer of batch) scheduleTelemetry(peer);
  const results = await Promise.allSettled(batch.map(sendToPeer));
  return { enabled: true, attempted: count, delivered: results.filter(result => result.status === "fulfilled" && result.value.delivered).length };
}

// Telemetry has its own delivery progress. The cloud outbox may already have
// been acknowledged, and the message pump must not wait for a history replay.
const telemetryJobs = new Map<string, { running: boolean; after: string; next: number }>();
function scheduleTelemetry(peer: FastPeer) {
  const job = telemetryJobs.get(peer.installationId) ?? { running: false, after: "", next: 0 };
  if (job.running || Date.now() < job.next) return;
  telemetryJobs.set(peer.installationId, job);
  job.running = true;
  void reconcileTelemetry(peer, job).catch(() => {
    job.next = Date.now() + 15000;
    console.warn(JSON.stringify({ event: "peer-telemetry", status: "retry" }));
  }).finally(() => { job.running = false; });
}

async function reconcileTelemetry(peer: FastPeer, job: { after: string; next: number }) {
  if (!peer.url || !peer.ip || !peer.outgoingSecret) return;
  const prefix = "device-telemetry:";
  const records = await read(db => db.replicationState.findMany({
    where: { key: { startsWith: prefix, gt: job.after } }, orderBy: { key: "asc" }, take: 10,
  }));
  const progressKey = (key: string) => "peer-telemetry:" + peer.installationId + ":" + key.slice(prefix.length);
  const progress = await read(db => db.replicationState.findMany({
    where: { key: { in: records.map(row => progressKey(row.key)) } },
  }));
  const saved = new Map(progress.map(row => [row.key, row.body]));
  let budget = 5;
  for (const record of records) {
    job.after = record.key;
    const key = progressKey(record.key);
    const previous = saved.get(key);
    const acknowledged = new Set<string>(previous ? JSON.parse(previous) : []);
    const events = retainedObservations(JSON.parse(record.body) as DeviceHistory, peer.installationId);
    const pending = events.filter(item => !acknowledged.has(item.signature));
    if (!pending.length) continue;
    for (let index = 0; index < pending.length && budget; index += BUS_BATCH) {
      const batch = pending.slice(index, index + BUS_BATCH);
      const frame = makeBusFrame(peer.self, peer.installationId, "events", randomUUID(), {
        events: batch.map(({ observation }) => ({ type: "telemetry", observation })),
      });
      await publishDirect({ url: peer.url, secret: peer.outgoingSecret, timeoutMs: 5000 }, [frame], directReplicationFetch(peer.ip));
      for (const item of batch) acknowledged.add(item.signature);
      const body = JSON.stringify(events.map(item => item.signature).filter(id => acknowledged.has(id)));
      await write(tx => tx.replicationState.upsert({ where: { key }, create: { key, body }, update: { body } }));
      budget--;
    }
    if (!budget) return;
  }
  if (records.length < 10) {
    job.after = "";
    job.next = Date.now() + 10000;
  }
}

async function sendToPeer(peer: FastPeer) {
  if (!peer.url || !peer.ip || !peer.outgoingSecret || !peer.start) return { delivered: false };
  const key = "fast-peer:outgoing:" + peer.installationId;
  const previous = await read(db => db.replicationState.findUnique({ where: { key } }));
  const cursor = previous ? JSON.parse(previous.body) : peer.start;
  if (cursor.retryAt > Date.now()) return { enabled: true, retrying: true };
  const [native, rows] = await Promise.all([
    read(db => db.mutationOperation.findMany({ where: { seq: { gt: cursor.native }, originId: peer.self }, orderBy: { seq: "asc" }, take: 10 })),
    read(db => db.replicaChange.findMany({ where: { seq: { gt: cursor.rows } }, orderBy: { seq: "asc" }, take: 10 })),
  ]);
  const events = [
    ...native.map(item => ({ type: "mutation", operation: parseMutation(JSON.parse(item.body)) })),
    ...rows.map(item => ({ type: "row", operation: operationFromChange(item, peer.self) })),
  ];
  if (!events.length) return { enabled: true, idle: true };
  const frames = [];
  for (let i = 0; i < events.length; i += BUS_BATCH) {
    frames.push(makeBusFrame(peer.self, peer.installationId, "events", randomUUID(), { events: events.slice(i, i + BUS_BATCH) }));
  }
  const save = (value: object) => {
    const body = JSON.stringify(value);
    return write(tx => tx.replicationState.upsert({ where: { key }, create: { key, body }, update: { body } }));
  };
  try {
    await publishDirect({ url: peer.url, secret: peer.outgoingSecret, timeoutMs: 3000 }, frames, directReplicationFetch(peer.ip));
  } catch {
    const failures = (cursor.failures || 0) + 1;
    await save({ ...cursor, failures, retryAt: Date.now() + Math.min(30000, 2000 * 2 ** Math.min(failures - 1, 4)) });
    return { enabled: true, delivered: false };
  }
  await save({ native: native.at(-1)?.seq ?? cursor.native, rows: rows.at(-1)?.seq ?? cursor.rows, lastSuccess: new Date().toISOString() });
  return { enabled: true, delivered: true, operations: events.length };
}
