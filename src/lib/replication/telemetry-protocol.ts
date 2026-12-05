export type CheckReason="startup"|"periodic"|"resume"|"settings"|"manual"|"failover";
export interface ChannelCheck {channel:string;ok:boolean;latencyMs:number|null;status:number|null;error:"network"|"timeout"|"http"|"invalid-response"|null;route:"primary"|"gateway";at:string}
export interface ChannelChecks {at:string;reason:CheckReason;results:ChannelCheck[]}
export interface StoredChannelChecks {observation:ChannelObservation;checks:ChannelChecks}
export const isPhysicalChannel = (value:unknown):value is string => typeof value === "string" && value !== "auto" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
export const TELEMETRY_REASONS=["startup","manual","latency","unavailable","primary","primary-restored","primary-fallback","heartbeat","resume"];
export interface ChannelObservation {id:string;userId:string;deviceId:string;sessionId:string;sequence:number;at:string;mode:string;channel:string;reason:string;latencyMs:number|null;browser:string;platform:string;pwa:boolean;appVersion:string;origin:string;receivedAt:string;installationId:string;checks?:ChannelChecks}
const uuid=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const utc=(v:unknown)=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v));
export function parseObservation(input:any):ChannelObservation{
 if(!input||![input.id,input.userId,input.deviceId,input.sessionId].every(uuid)||!Number.isSafeInteger(input.sequence)||input.sequence<1||!utc(input.at)||!utc(input.receivedAt)||(input.mode!=="auto"&&!isPhysicalChannel(input.mode))||!isPhysicalChannel(input.channel)||!TELEMETRY_REASONS.includes(input.reason)||typeof input.pwa!=="boolean"||!(input.latencyMs===null||Number.isInteger(input.latencyMs)&&input.latencyMs>=0&&input.latencyMs<=120000))throw Error("Invalid channel observation");
 for(const key of ["browser","platform","appVersion","installationId"])if(typeof input[key]!=="string"||input[key].length>64)throw Error("Invalid device metadata");
 let url:URL;try{url=new URL(input.origin);}catch{throw Error("Invalid device origin");}if(input.origin.length>200||url.origin!==input.origin||url.protocol!=="https:"&&!(url.protocol==="http:"&&["localhost","127.0.0.1"].includes(url.hostname)))throw Error("Invalid device origin");
 return Object.fromEntries(["id","userId","deviceId","sessionId","sequence","at","mode","channel","reason","latencyMs","browser","platform","pwa","appVersion","origin","receivedAt","installationId"].map(k=>[k,input[k]])) as unknown as ChannelObservation;
}
export function parseChannelChecks(input:any):ChannelChecks {
 if(!input||!utc(input.at)||!["startup","periodic","resume","settings","manual","failover"].includes(input.reason)||!Array.isArray(input.results)||input.results.length<1||input.results.length>32)throw Error("Invalid channel checks");
 const seen=new Set<string>();const results=input.results.map((item:any)=>{
  if(!item||!isPhysicalChannel(item.channel)||seen.has(item.channel)||typeof item.ok!=="boolean"||!utc(item.at)||!(item.latencyMs===null||Number.isInteger(item.latencyMs)&&item.latencyMs>=0&&item.latencyMs<=120000)||!(item.status===null||Number.isInteger(item.status)&&item.status>=100&&item.status<=599)||![null,"network","timeout","http","invalid-response"].includes(item.error)||!["primary","gateway"].includes(item.route)||item.ok&&(item.error!==null||item.latencyMs===null))throw Error("Invalid channel check");
  seen.add(item.channel);return Object.fromEntries(["channel","ok","latencyMs","status","error","route","at"].map(k=>[k,item[k]])) as unknown as ChannelCheck;
 });
 return {at:input.at,reason:input.reason,results};
}
// The original 17 fields remain the canonical receipt, including on old peers.
export function observationEnvelope(input:any):ChannelObservation {const event=parseObservation(input);return input.checks===undefined?event:{...event,checks:parseChannelChecks(input.checks)};}
export function mergeChannelChecks(previous:any,input:any,event:ChannelObservation){
 if(input.checks===undefined)return {changed:false,history:previous?.checkHistory as StoredChannelChecks[]|undefined};
 const checks=parseChannelChecks(input.checks),history:StoredChannelChecks[]=[...(previous?.checkHistory||[])],index=history.findIndex(row=>row.observation.id===event.id),old=index>=0?history[index]:undefined;
 if(old&&JSON.stringify(old.checks)!==JSON.stringify(checks))throw Error("Channel checks ID conflict");
 if(old&&old.observation.receivedAt+"|"+old.observation.installationId<=event.receivedAt+"|"+event.installationId)return {changed:false,history};
 const value={observation:event,checks};if(index>=0)history[index]=value;else history.push(value);
 history.sort((a,b)=>(a.checks.at+"|"+a.observation.id).localeCompare(b.checks.at+"|"+b.observation.id));
 return {changed:true,history:history.slice(-64)};
}

function order(event:ChannelObservation){return String(event.sequence).padStart(16,"0")+"|"+event.at+"|"+event.id;}
export async function storeObservation(tx:any,input:unknown,enforceDeviceLimit=false){
 const event=parseObservation(input),key=event.userId+":"+event.deviceId;
 if(!await tx.get("users",event.userId))throw Error("Telemetry user missing");
 const previous=await tx.get("device-telemetry",key);
 if(!previous){const devices=await tx.scanPrefix("device-telemetry",event.userId+":",257);if(enforceDeviceLimit&&devices.length>=64)throw Error("Device limit reached");if(devices.length>=256)return false;}
 const fingerprint=(value:ChannelObservation)=>JSON.stringify({...value,receivedAt:"",installationId:""});
 const receipt=previous?.receipts?.find((item:any)=>item.id===event.id);
 const older:ChannelObservation|undefined=receipt?.observation||previous?.history?.find((item:ChannelObservation)=>item.id===event.id)||(previous?.current?.id===event.id?previous.current:undefined);
 if(older&&fingerprint(older)!==fingerprint(event))throw Error("Telemetry event ID conflict");
 const checks=mergeChannelChecks(previous,input,event);
 if(older&&older.receivedAt+"|"+older.installationId<=event.receivedAt+"|"+event.installationId){if(checks.changed)await tx.put("device-telemetry",key,{...previous,checkHistory:checks.history});return checks.changed;}
 const latest=previous?.current?.id===event.id?event:!previous?.current||order(event)>order(previous.current)?event:previous.current;
 const sessions=new Map<string,ChannelObservation>((previous?.sessions||[]).map((item:ChannelObservation)=>[item.sessionId,item]));const session=sessions.get(event.sessionId);if(!session||session.id===event.id||order(event)>order(session))sessions.set(event.sessionId,event);
 const history=new Map<string,ChannelObservation>((previous?.history||[]).map((item:ChannelObservation)=>[item.id,item]));if(event.reason!=="heartbeat")history.set(event.id,event);
 const receipts=new Map<string,ChannelObservation>((previous?.receipts||[]).map((item:any)=>[item.id,item.observation]));receipts.set(event.id,event);
 await tx.put("device-telemetry",key,{userId:event.userId,deviceId:event.deviceId,firstSeenAt:previous?.firstSeenAt&&previous.firstSeenAt<event.receivedAt?previous.firstSeenAt:event.receivedAt,lastSeenAt:latest.receivedAt,current:latest,sessions:[...sessions.values()].sort((a,b)=>order(b).localeCompare(order(a))).slice(0,8),history:[...history.values()].sort((a,b)=>order(a).localeCompare(order(b))).slice(-128),...(checks.history?{checkHistory:checks.history}:{}),receipts:[...receipts.values()].sort((a,b)=>order(a).localeCompare(order(b))).slice(-32).map(observation=>({id:observation.id,observation}))});
 return true;
}
export async function queueObservation(tx:any,input:unknown){const observation=observationEnvelope(input),key=observation.userId+":"+observation.deviceId,old=await tx.get("telemetry-outbox",key);await tx.put("telemetry-outbox",key,{items:[...(old?.items||[]).filter((e:ChannelObservation)=>e.id!==observation.id),observation].slice(-32)});}
export async function acknowledgeObservations(tx:any,observations:ChannelObservation[]){
 const ids=new Set(observations.map(e=>e.id)),keys=new Set(observations.map(e=>e.userId+":"+e.deviceId));
 for(const key of keys){const old=await tx.get("telemetry-outbox",key);if(!old)continue;const items=old.items.filter((e:ChannelObservation)=>!ids.has(e.id));if(items.length)await tx.put("telemetry-outbox",key,{items});else await tx.delete("telemetry-outbox",key);}
}
