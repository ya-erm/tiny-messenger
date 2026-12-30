import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import webpush from "web-push";
import { prisma, write } from "../src/lib/db";
import { queueMessagePush } from "../src/lib/push-queue";
import { dispatchMessagePushes } from "../src/lib/message-push";
import { dispatchProbe } from "../src/lib/push-probe";
import { endpointId } from "../src/lib/push-delivery";
import {safeFaults} from "../src/lib/client-faults";
import { POST } from "../src/app/api/push/receipt/route";
import { hashToken } from "../src/lib/auth";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
Object.assign(process.env, { WEB_PUSH_VAPID_PRIVATE_KEY: privateKey, WEB_PUSH_VAPID_PUBLIC_KEY: publicKey,
  WEB_PUSH_VAPID_SUBJECT: "mailto:test@example.org", MESSENGER_INTERNAL_TOKEN: randomUUID() });
const userId = randomUUID(), fromUserId = randomUUID(), sentAt = new Date().toISOString();
const endpoint = "https://web.push.apple.com/" + randomUUID();
const events = [];
const print = console.info;
console.info = line => events.push(JSON.parse(line));
let payload;
webpush.sendNotification = async (subscription, body) => {
  assert.equal(subscription.endpoint, endpoint);
  payload = JSON.parse(body);
  return { statusCode: 201 };
};
async function dispatch() {
  await write(tx => tx.pushNotificationState.update({ where: { userId }, data: { dueAt: sentAt } }));
  await dispatchMessagePushes();
}
function report(body) {
  return POST(new Request("https://example.org/api/push/receipt", { method: "POST", body }));
}
try {
  assert.deepEqual(safeFaults([{at:sentAt,kind:"api",url:"private"}, {at:sentAt,kind:"invalid"}]),[{at:sentAt,kind:"api"}]);
  assert.equal(safeFaults(Array(100).fill({at:sentAt,kind:"runtime"})).length,25);
  await write(async tx => {
    for (const id of [userId, fromUserId]) await tx.user.create({ data: {
      id, name: "Private name", tokenHash: hashToken(id), createdAt: sentAt, updatedAt: sentAt,
    } });
    await tx.message.create({ data: { id: randomUUID(), toUserId: userId, fromUserId, senderName: "Private name",
      sentAt, kind: "text", text: "Private text" } });
    await queueMessagePush(tx, userId, sentAt);
  });
  await dispatch();
  assert.ok(events.some(e => e.reason === "no_subscription"));
  await write(async tx => {
    await tx.pushSubscription.create({ data: { endpoint, userId, p256dh: publicKey, auth: randomUUID(), createdAt: sentAt, updatedAt: sentAt } });
    await queueMessagePush(tx, userId, sentAt);
  });
  await dispatch();
  const accepted = events.find(e => e.stage === "accepted");
  assert.equal(accepted.status, 201);
  assert.equal(accepted.provider, "apple");
  const listeners = {}, requests = [];
  const self = { location: new URL("https://tm.ya-erm.ru"), addEventListener: (name, fn) => listeners[name] = fn,
    registration: { getNotifications: async () => [], showNotification: async () => {} } };
  const context = vm.createContext({ self, AbortSignal, importScripts() {}, fetch: async (url, { body }) => {
    assert.equal(new URL(url).pathname, "/api/push/receipt");
    requests.push(body);
    assert.equal((await report(body)).status, 200);
  } });
  for (const file of ["notification-state.js", "sw.js"]) vm.runInContext(readFileSync("public/" + file, "utf8"), context);
  async function push(data) {
    const work = [];
    listeners.push({ data: { json: () => data }, waitUntil: p => work.push(p) });
    await Promise.all(work);
  }
  await push(payload);
  const first = await prisma.pushAttempt.findUniqueOrThrow({where: {attempt: accepted.attempt}});
  assert.equal(first.provider, "Apple");
  assert.equal(first.userId, userId);
  assert.equal(first.status, 201);
  assert.equal(first.display, "shown");
  assert.ok(first.receivedAt && first.displayAt);
  assert.ok(!JSON.stringify(first).includes(payload.receipt));
  for (const stage of ["sending", "received", "shown"]) assert.ok(events.some(e => e.stage === stage && e.attempt === accepted.attempt));
  await push({ ...payload, silent: true });
  assert.ok(events.some(e => e.stage === "shown_silent"));
  self.registration.showNotification = async () => { throw Error("denied"); };
  await assert.rejects(push(payload), /denied/);
  assert.ok(events.some(e => e.stage === "show_failed"));
  assert.equal((await prisma.pushAttempt.findUnique({where:{attempt:accepted.attempt}})).display, "shown");
  assert.equal((await report(requests[0].replace("received", "accepted"))).status, 400);
  process.env.MESSENGER_INTERNAL_TOKEN = randomUUID();
  assert.equal((await report(requests[0])).status, 400);
  const warn = console.error;
  try {
    console.error = console.info;
    for (const statusCode of [503, 410]) {
      webpush.sendNotification = async () => { throw { statusCode }; };
      await write(tx => queueMessagePush(tx, userId, sentAt));
      await dispatch();
      assert.ok(events.some(e => e.status === statusCode && e.stage === (statusCode === 410 ? "expired" : "failed")));
    }
  } finally { console.error = warn; }
  assert.equal(await prisma.pushSubscription.count({ where: { userId } }), 0);
  const attempts = await prisma.pushAttempt.findMany({where: {userId}});
  assert.deepEqual(attempts.map(a => a.status).sort(), [201,410,503]);
  assert.equal(await prisma.pushAttempt.count({where: {userId: fromUserId}}), 0);
  await write(async tx => {
    await tx.message.updateMany({ where: { toUserId: userId }, data: { receiptStatus: "read" } });
    await queueMessagePush(tx, userId, sentAt);
  });
  await dispatch();
  assert.ok(events.some(e => e.reason === "no_unread_alerts"));
  for (const secret of [userId, endpoint, payload.receipt, "Private text", "Private name"]) {
    assert.ok(!JSON.stringify(events).includes(secret));
  }
  const probe = async (expiresAt:number) => {
    const body = JSON.stringify({userId,device:endpointId(endpoint).slice(0,16),expiresAt});
    await prisma.replicationState.create({data:{key:"push-probe:pending",body}});
  };
  await prisma.pushSubscription.create({data:{endpoint,userId,p256dh:publicKey,auth:randomUUID(),createdAt:sentAt,updatedAt:sentAt}});
  let probes=0;
  webpush.sendNotification = async (sub,body) => {
    assert.equal(sub.endpoint,endpoint);
    assert.equal(JSON.parse(body).kind,"test");
    probes++;
    return {statusCode:201};
  };
  await probe(Date.now()-1);
  await dispatchProbe();
  assert.equal(probes,0);
  await probe(Date.now()+60000);
  await Promise.all([dispatchProbe(),dispatchProbe()]);
  assert.equal(probes,1);
  print("Push dispatch, worker display, diagnostic probes and signed receipts passed");
} finally {
  console.info = print;
  await prisma.$disconnect();
}
