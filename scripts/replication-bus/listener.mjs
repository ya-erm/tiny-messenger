import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { replicationFetch } from "./http.mjs";
import { createBusTransport } from "./transport.mjs";
import { publishFromReplica } from "./delivery.mjs";
import { inboxGate } from "./wake.mjs";
import { makeBusFrame, busHealth, busProbeInterval } from "./format.mjs";
export function startBusListener(upstream) {
  if(!process.env.TM_REPLICATION_CONFIG)return()=>{};
  const controller=new AbortController();let timer,stopped=false;
  void(async()=>{
    const config=JSON.parse(await readFile(process.env.TM_REPLICATION_CONFIG,"utf8"));
    if(!config.bus?.enabled)return;
    if(stopped)return;
    const gate=inboxGate(config,controller.signal);
    const transport=createBusTransport(config.bus,replicationFetch(config.httpsProxy)),health=busHealth();
    let probing=false;
    const ping=async(force=false)=>{
      if(stopped||probing)return;
      const now=Date.now();
      if(health.probeAt>health.confirmedAt&&now-health.probeAt>30000)health.failedAt=Math.max(health.failedAt,health.probeAt);
      if(!force&&now-Math.max(health.probeAt,health.confirmedAt)<busProbeInterval(now))return;
      probing=true;health.probeAt=now;
      gate.activate();
      try{for(const target of config.bus.targets)await publishFromReplica(config,transport,target,[makeBusFrame(config.installationId,target.installationId,"ping",randomUUID())]);}
      catch{health.failedAt=Date.now();}
      finally{probing=false;}
    };
    // Only the local timer ticks frequently. Idle probes invoke the peer once
    // per thirty minutes; real data restores the active one-minute deadline.
    timer=setInterval(()=>void ping(),2000);timer.unref();void ping(true);
    let reconnect=false;
    while(!stopped){
      try{
        await gate.wait(health);
        if(stopped)break;
        const messages=await transport.receive(config.bus.inbox,controller.signal);health.listenerAt=Date.now();
        if(messages.length)gate.activate();
        if(process.env.TM_EVENT_INBOX==="1" && messages.length)console.info(JSON.stringify({event:"inbox-received",count:messages.length}));
        if(reconnect){reconnect=false;void ping(true);}
        const accepted=[];
        for(const message of messages){
          const response=await fetch(upstream+"/api/internal/replication/events",{method:"POST",headers:{"content-type":"application/json","x-messenger-internal-token":process.env.MESSENGER_INTERNAL_TOKEN||""},body:message.body,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(25000)])});
          await response.body?.cancel();
          if(response.ok)accepted.push(message);else {
            gate.activate(90000);
            console.warn(JSON.stringify({event:"bus-delivery",status:response.status}));
          }
        }
        await transport.acknowledge(config.bus.inbox,accepted);
      }catch{
        if(stopped)break;reconnect=true;health.failedAt=Date.now();gate.activate(90000);
        await new Promise(resolve=>{const abort=()=>{clearTimeout(id);resolve();};const id=setTimeout(()=>{controller.signal.removeEventListener("abort",abort);resolve();},5000);controller.signal.addEventListener("abort",abort,{once:true});});
      }
    }
  })().catch(()=>console.warn(JSON.stringify({event:"bus-listener",status:"configuration_failed"})));
  return()=>{stopped=true;clearInterval(timer);controller.abort();};
}
