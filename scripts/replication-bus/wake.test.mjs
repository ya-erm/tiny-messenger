import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { inboxGate } from "./wake.mjs";

test("inbox sleeps only with live subscription, signed cloud wake and confirmed round trip", async t => {
  t.mock.timers.enable({apis:["Date","setInterval"],now:1700000000000});
  const previous = process.env.TM_EVENT_INBOX;
  process.env.TM_EVENT_INBOX = "1";
  const controller = new AbortController();
  t.after(() => {
    controller.abort();
    if (previous === undefined) delete process.env.TM_EVENT_INBOX;
    else process.env.TM_EVENT_INBOX = previous;
  });
  const secret = "a".repeat(64), local = "b".repeat(64);
  const gate = inboxGate({installationId:"vps-1",peerId:"yandex-1",secret,
    fastPeers:[{installationId:"yandex-1",incomingSecret:local}]}, controller.signal);
  const health = {confirmedAt:Date.now(),probeAt:Date.now()-1,failedAt:0};
  function signed(state, at = Date.now()) {
    const token = Math.floor(at/1000)+"."+randomBytes(16).toString("hex");
    const prefix = state ? "tm/receiver/v1/"+state+"/" : "tm/ymq/v1/vps-1/";
    const mac = createHmac("sha256",state ? local : secret).update(prefix+token).digest("hex");
    return {"x-tm-wake":token+"."+mac,"x-tm-receiver":state};
  }
  assert.equal(gate.accept(signed("online")),true);
  assert.equal(gate.canSleep(health),false);
  assert.equal(gate.accept(signed(undefined,Date.now()-31000)),false);
  assert.equal(gate.accept({...signed("offline"),"x-tm-receiver":"online"}),false);
  const notification = signed();
  assert.equal(gate.accept(notification),true);
  assert.equal(gate.canSleep(health),false);
  function idle() {
    t.mock.timers.tick(31000);
    gate.accept(signed("online"));
    assert.equal(gate.canSleep(health),true);
    assert.equal(gate.canSleep({...health,failedAt:Date.now()}),false);
    assert.equal(gate.canSleep({...health,probeAt:Date.now()}),false);
    return gate.wait(health);
  }
  for (const source of [undefined,"wake","offline"]) {
    const pending = idle();
    gate.accept(signed(source));
    await pending;
    assert.equal(gate.canSleep(health),false);
  }
  const pending = idle();
  t.mock.timers.tick(16000);
  await pending;
  assert.equal(gate.canSleep(health),false);
  const final = idle();
  controller.abort();
  await final;
});
