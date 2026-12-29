import {acknowledgeObservations} from "./telemetry-protocol";
import {identityStore} from "./identity";
import "server-only";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { read, write } from "@/lib/db";
import { parseMutation } from "@/lib/mutations/protocol";
import { operationFromChange, ingestLocalRows } from "./row-store";
import { applyPeerEvents } from "./apply";
import { publishFromReplica } from "../../../scripts/replication-bus/delivery.mjs";
import { replicationFetch } from "../../../scripts/replication-bus/http.mjs";
import { createBusTransport } from "../../../scripts/replication-bus/transport.mjs";
import { makeBusFrame, parseBusFrame, BUS_BATCH, busHealth } from "../../../scripts/replication-bus/format.mjs";
let sending: Promise<unknown> | undefined;
async function settings() {
  if (!process.env.TM_REPLICATION_CONFIG) return undefined;
  const config = JSON.parse(await readFile(process.env.TM_REPLICATION_CONFIG,"utf8"));
  return config.bus?.enabled ? config : undefined;
}
async function trustedCloudPeer() {
  const file = process.env.TM_REPLICATION_CONFIG;
  if (!file) return;
  const config = JSON.parse(await readFile(file, "utf8"));
  return config.relay === true ? config.peerId : undefined;
}
export async function receiveBusFrame(input: unknown, directPeer?: string) {
  const config = directPeer ? undefined : await settings();
  const installationId = config?.installationId || process.env.TM_INSTALLATION_ID;
  if (!installationId || (!directPeer && !config)) throw Error("Replication receiver disabled");
  const peers = directPeer ? [directPeer] : config.bus.targets.map((target: {installationId:string}) => target.installationId);
  const frame = parseBusFrame(input, installationId, peers);
  if (directPeer && frame.kind !== "events") throw Error("Direct receiver accepts event frames only");
  const health = busHealth();
  if (frame.kind === "pong") {
    if (!frame.pending && Date.now()-Date.parse(frame.at)<120000) health.confirmedAt=Date.now();
    return { accepted: true };
  }
  if (frame.kind !== "events") throw Error("Unexpected bus frame");
  const cloudPeer = directPeer ? await trustedCloudPeer() : config?.relay === true ? config.peerId : undefined;
  await write((tx)=>ingestLocalRows(tx,installationId));
  await write((tx)=>applyPeerEvents(tx,frame.from,frame.events,[],installationId, frame.from === cloudPeer),{timeout:15000});
  if (!directPeer) {
    health.receivedAt = Date.now();
    health.activityAt = health.receivedAt;
  }
  return { accepted: true, operations: frame.events.length };
}
export function publishLocalBus() {
  if (sending) return sending;
  sending=publish().finally(()=>{sending=undefined;});return sending;
}
async function publish() {
  const config=await settings();if(!config)return {enabled:false};
  const stateKey="bus:outgoing", health=busHealth();
  const before=await read(db=>db.replicationState.findUnique({where:{key:stateKey}}));
  let state: {native:number;rows:number;retryAt?:number;failures?:number};
  if(before)state=JSON.parse(before.body);
  else {
    const peer=await read(db=>db.replicationState.findUnique({where:{key:"peer:"+config.peerId}}));
    const snapshot=peer?JSON.parse(peer.body):{};
    state={native:snapshot.sentSeq||0,rows:snapshot.rowSeq||0};
  }
  if((state.retryAt||0)>Date.now())return {enabled:true,retrying:true};
  const [native,rows,identity,telemetry,external]=await Promise.all([
    read(db=>db.mutationOperation.findMany({where:{seq:{gt:state.native}},orderBy:{seq:"asc"},take:25})),
    read(db=>db.replicaChange.findMany({where:{seq:{gt:state.rows}},orderBy:{seq:"asc"},take:25})),
    read(db=>db.replicationState.findMany({where:{key:{startsWith:"identity-pending:"}},orderBy:{key:"asc"},take:25})),
    read(db=>db.replicationState.findMany({where:{key:{startsWith:"telemetry-outbox:"}},orderBy:{key:"asc"},take:25})),
    read(db=>db.replicationState.findMany({where:{key:{startsWith:"external-pending:"}},orderBy:{key:"asc"},take:25})),
  ]);
  if(!native.length&&!rows.length&&!identity.length&&!telemetry.length&&!external.length)return{enabled:true,idle:true};
  const observations=telemetry.flatMap(item=>JSON.parse(item.body).items).slice(0,25);
  const events=[...external.map(item=>({type:"external",operation:JSON.parse(item.body)})),...observations.map(observation=>({type:"telemetry",observation})),...identity.map(item=>({type:"identity",operation:JSON.parse(item.body)})),...native.filter(item=>!item.originId||item.originId===config.installationId).map(item=>({type:"mutation",operation:parseMutation(JSON.parse(item.body))})),
    ...rows.map(item=>({type:"row",operation:operationFromChange(item,config.installationId)}))];
  if(events.length) health.activityAt=Date.now();
  try{
    const transport=createBusTransport(config.bus,replicationFetch(config.httpsProxy));
    for(const target of config.bus.targets){
      const frames=[];
      for(let index=0;index<events.length;index+=BUS_BATCH)frames.push(makeBusFrame(config.installationId,target.installationId,"events",randomUUID(),{events:events.slice(index,index+BUS_BATCH)}));
      for(let index=0;index<frames.length;index+=10){
        const delivery=await publishFromReplica(config,transport,target,frames.slice(index,index+10));
        if(delivery.route==="direct")health.confirmedAt=Date.now();
      }
    }
    await write(async tx=>{await tx.replicationState.deleteMany({where:{key:{in:[...identity,...external].map(item=>item.key)}}});await acknowledgeObservations(identityStore(tx),observations);});
    state={native:native.at(-1)?.seq||state.native,rows:rows.at(-1)?.seq||state.rows,failures:0};
    await write(tx=>tx.replicationState.upsert({where:{key:stateKey},create:{key:stateKey,body:JSON.stringify(state)},update:{body:JSON.stringify(state)}}));
    return{enabled:true,published:events.length};
  }catch{
    health.failedAt=Date.now();
    const failed={...(before?JSON.parse(before.body):state),failures:(state.failures||0)+1,retryAt:Date.now()+Math.min(60000,2000*2**Math.min(state.failures||0,5))};
    await write(tx=>tx.replicationState.upsert({where:{key:stateKey},create:{key:stateKey,body:JSON.stringify(failed)},update:{body:JSON.stringify(failed)}}));
    console.warn(JSON.stringify({event:"replication-bus",status:"publish_failed"}));
    return{enabled:true,error:"publish_failed"};
  }
}
