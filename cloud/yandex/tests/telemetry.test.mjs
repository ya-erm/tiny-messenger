import test from'node:test';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{memoryStore}from'./memory-store.mjs';import{createService}from'../src/service.mjs';import{storeObservation}from'../shared/telemetry-protocol.mjs';
const observation=(userId,deviceId=randomUUID(),sequence=1)=>({id:randomUUID(),userId,deviceId,sessionId:randomUUID(),sequence,at:new Date().toISOString(),mode:'auto',channel:'vps-direct',reason:'latency',latencyMs:22,browser:'Test',platform:'Test',pwa:true,appVersion:'test',origin:'https://client.example',receivedAt:new Date().toISOString(),installationId:'test'});
test('device telemetry is user scoped, merges retries, sessions and out of order observations',async()=>{
 const db=memoryStore(),service=createService(db),created=await service.registration.register({name:'Telemetry'}),actor=await service.authenticate(created.token),device=randomUUID(),a=observation(actor.id,device),b=observation(actor.id,device,2);b.channel='yandex-1';
 await service.telemetry(actor,{...a,userId:randomUUID(),receivedAt:'untrusted',installationId:'untrusted'});await service.telemetry(actor,b);await service.telemetry(actor,b);
 const key=actor.id+':'+device;let current=await db.transaction(tx=>tx.get('device-telemetry',key));assert.equal(current.current.channel,'yandex-1');assert.equal(current.history.length,2);assert.equal(current.sessions.length,2);assert.ok(current.history.every(e=>e.userId===actor.id&&e.installationId===service.installationId));
 await db.transaction(tx=>storeObservation(tx,{...observation(actor.id,device,1),channel:'vps-1'}));current=await db.transaction(tx=>tx.get('device-telemetry',key));assert.equal(current.current.channel,'yandex-1');await service.telemetry(actor,observation(actor.id));assert.equal((await db.transaction(tx=>tx.scan('device-telemetry',100))).length,2);
 await assert.rejects(service.telemetry(actor,{...a,deviceId:'bad'}),e=>e.status===422);
});
test('history and session counts are bounded; heartbeats do not displace switch history',async()=>{
 const db=memoryStore(),service=createService(db),created=await service.registration.register({name:'Telemetry'}),actor=await service.authenticate(created.token),device=randomUUID();
 for(let i=1;i<=135;i++)await service.telemetry(actor,observation(actor.id,device,i));for(let i=136;i<=145;i++)await service.telemetry(actor,{...observation(actor.id,device,i),reason:'heartbeat'});
 const state=await db.transaction(tx=>tx.get('device-telemetry',actor.id+':'+device));assert.equal(state.history.length,128);assert.equal(state.sessions.length,8);assert.equal(state.current.sequence,145);assert.equal(state.history.at(-1).sequence,135);assert.equal(state.receipts.length,32);
 const queued=await db.transaction(tx=>tx.get('telemetry-outbox',actor.id+':'+device));assert.equal(queued.items.length,32);assert.equal((await db.transaction(tx=>tx.feed('@tm-replication-v1','0',1000))).length,1,'Telemetry must not grow the permanent message feed');
});

test('the same report retried at another contour converges to the first acknowledgement',async()=>{
 const left=memoryStore(),right=memoryStore(),a=createService(left,'left'),b=createService(right,'right'),registered=await a.registration.register({name:'Test'}),actor=await a.authenticate(registered.token);await b.importDirectory({users:[actor],contacts:[],receipts:[]});const report=observation(actor.id);await a.telemetry(actor,report);await new Promise(r=>setTimeout(r,4));await b.telemetry(actor,report);const key=actor.id+':'+report.deviceId,one=await left.transaction(tx=>tx.get('device-telemetry',key)),two=await right.transaction(tx=>tx.get('device-telemetry',key));await a.importTelemetry(two.current);await b.importTelemetry(one.current);assert.deepEqual(await left.transaction(tx=>tx.get('device-telemetry',key)),await right.transaction(tx=>tx.get('device-telemetry',key)));
});

test('all-channel checks survive replication, legacy reports and late extras without changing canonical receipts',async()=>{
 const left=memoryStore(),right=memoryStore(),a=createService(left,'left'),b=createService(right,'right'),registered=await a.registration.register({name:'Test'}),actor=await a.authenticate(registered.token);await b.importDirectory({users:[actor],contacts:[],receipts:[]});
 const report=observation(actor.id),checks={at:report.at,reason:'periodic',results:[{channel:'vps-direct',ok:false,latencyMs:8,status:null,error:'network',route:'primary',at:report.at},{channel:'yandex-1',ok:true,latencyMs:180,status:200,error:null,route:'gateway',at:report.at}]};
 await a.telemetry(actor,{...report,checks});
 const key=actor.id+':'+report.deviceId,queued=await left.transaction(tx=>tx.get('telemetry-outbox',key));assert.deepEqual(queued.items[0].checks,checks);
 await b.importTelemetry({...queued.items[0],checks:undefined});await b.importTelemetry(queued.items[0]);await b.importTelemetry(queued.items[0]);
 const state=await right.transaction(tx=>tx.get('device-telemetry',key));assert.equal(state.checkHistory.length,1);assert.deepEqual(state.checkHistory[0].checks,checks);assert.equal(Object.keys(state.current).length,17);assert.equal(state.receipts[0].observation.checks,undefined);
 await b.telemetry(actor,{...observation(actor.id,report.deviceId,2),reason:'heartbeat'});const newer=await right.transaction(tx=>tx.get('device-telemetry',key));assert.deepEqual(newer.checkHistory,state.checkHistory);
 const {adminDevices}=await import('../shared/admin-protocol.mjs');const devices=await right.transaction(tx=>adminDevices(tx,actor.id));assert.deepEqual(devices.devices[0].checkHistory,state.checkHistory);assert.ok(devices.devices[0].events.some(e=>e.id===report.id&&e.checks?.results[0].error==='network'));
 await assert.rejects(b.importTelemetry({...queued.items[0],checks:{...checks,results:[{...checks.results[0],latencyMs:9}]}}),/checks ID conflict/);
});

test('channel check validation and bounded history keep failures and discard extra fields',async()=>{
 const {parseChannelChecks}=await import('../shared/telemetry-protocol.mjs'),db=memoryStore(),service=createService(db),registered=await service.registration.register({name:'Test'}),actor=await service.authenticate(registered.token),device=randomUUID(),at=new Date().toISOString(),item={channel:'vps-direct',ok:false,latencyMs:6000,status:null,error:'timeout',route:'primary',at},checks={at,reason:'periodic',results:[item]};
 assert.equal(parseChannelChecks({...checks,secret:'ignored'}).secret,undefined);
 for(const invalid of [{...checks,results:[item,item]},{...checks,results:[{...item,status:undefined}]},{...checks,results:[{...item,error:undefined}]},{...checks,results:[{...item,latencyMs:undefined}]},{...checks,results:[{...item,ok:true}]}])assert.throws(()=>parseChannelChecks(invalid));
 for(let i=1;i<=68;i++)await service.telemetry(actor,{...observation(actor.id,device,i),reason:'heartbeat',checks:{...checks,at:new Date(Date.parse(at)+i).toISOString()}});
 const state=await db.transaction(tx=>tx.get('device-telemetry',actor.id+':'+device));assert.equal(state.checkHistory.length,64);assert.equal(state.history.length,0);assert.equal(state.checkHistory.at(-1).checks.results[0].error,'timeout');
});
