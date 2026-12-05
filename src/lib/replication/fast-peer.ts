import "server-only";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { read, write } from "@/lib/db";
import { parseMutation } from "@/lib/mutations/protocol";
import { operationFromChange } from "./row-store";
import { directReplicationFetch } from "../../../scripts/replication-bus/http.mjs";
import { publishToTarget } from "../../../scripts/replication-bus/delivery.mjs";
import { makeBusFrame, BUS_BATCH } from "../../../scripts/replication-bus/format.mjs";

type FastPeer = {
  self: string;
  installationId: string;
  url: string;
  ip: string;
  incomingSecret: string;
  outgoingSecret: string;
  start: { native: number; rows: number };
};

export async function readFastPeer(): Promise<FastPeer | undefined> {
  const file = process.env.TM_REPLICATION_CONFIG;
  if (!file) return;
  const config = JSON.parse(await readFile(file, "utf8"));
  if (config.fastPeer) return { ...config.fastPeer, self: config.installationId };
}

let publishing: Promise<unknown> | undefined;
export function publishFastPeer() {
  if (!publishing) {
    publishing = publish().finally(() => { publishing = undefined; });
  }
  return publishing;
}

async function publish() {
  const peer = await readFastPeer();
  if (!peer) return { enabled: false };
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
    await publishToTarget(null, { direct: { url: peer.url, secret: peer.outgoingSecret, timeoutMs: 3000 } }, frames, directReplicationFetch(peer.ip));
  } catch {
    const failures = (cursor.failures || 0) + 1;
    await save({ ...cursor, failures, retryAt: Date.now() + Math.min(30000, 2000 * 2 ** Math.min(failures - 1, 4)) });
    return { enabled: true, delivered: false };
  }
  await save({ native: native.at(-1)?.seq ?? cursor.native, rows: rows.at(-1)?.seq ?? cursor.rows, lastSuccess: new Date().toISOString() });
  return { enabled: true, delivered: true, operations: events.length };
}
