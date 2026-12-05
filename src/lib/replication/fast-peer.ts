import "server-only";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { read, write } from "@/lib/db";
import { parseMutation } from "@/lib/mutations/protocol";
import { operationFromChange } from "./row-store";
import { directReplicationFetch } from "../../../scripts/replication-bus/http.mjs";
import { publishDirect } from "../../../scripts/replication-bus/delivery.mjs";
import { makeBusFrame, BUS_BATCH } from "../../../scripts/replication-bus/format.mjs";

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
  const results = await Promise.allSettled(batch.map(sendToPeer));
  return { enabled: true, attempted: count, delivered: results.filter(result => result.status === "fulfilled" && result.value.delivered).length };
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
