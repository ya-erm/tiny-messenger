import type {FaultKind} from "./client-faults";
export function reportFault(kind:FaultKind) {
  if (typeof window !== "undefined" && typeof CustomEvent !== "undefined")
    window.dispatchEvent(new CustomEvent("tm-client-fault",{detail:kind}));
}
import type {ChannelChecks,CheckReason} from "./replication/telemetry-protocol";
export const STATIC_CLIENT = process.env.NEXT_PUBLIC_STATIC_CLIENT === "1";
export const CHANNEL_KEY = "tiny-messenger:v2:channel";
export const CHANNEL_EVENT = "tiny-messenger:channel";
export const CHANNEL_CHECK_EVENT="tiny-messenger:channel-checks";
export const CHANNEL_CHECK_INTERVAL=10*60_000;
export const ROUTE_EVENT = "tiny-messenger:route";
export type PhysicalChannel = string;
export type ApiChannel = {id:string; name:string; alias:string; origin:string; voice?:boolean; gateway?:string};
export type ChannelId = PhysicalChannel | "auto";
const baseChannels = [
  { id: "default", name: "По умолчанию", alias: "default", origin: "https://api.tm.ya-erm.ru" },
  { id: "vps-1", name: "Канал 1", alias: "pro-vm", voice: true, origin: "https://ch-1.api.tm.ya-erm.ru" },
  { id: "yandex-1", name: "Канал 2", alias: "ya", origin: "https://ch-2.api.tm.ya-erm.ru" },
  { id: "vps-direct", name: "Канал 3", alias: "vm", voice: true, origin: "https://ch-3.api.tm.ya-erm.ru" },
] as const;
const vm2Channel = { id: "vps-2", name: "Канал 4", alias: "vm-2", origin: "https://ch-4.api.tm.ya-erm.ru" } as const;
function configuredChannels(raw: string | undefined): ApiChannel[] | undefined {
 if (!raw) return;
 try {
  const channels = JSON.parse(raw) as ApiChannel[];
  if (!Array.isArray(channels) || channels.length > 32 || !channels.some(channel => channel?.id === "default") || new Set(channels.map(channel => channel?.id)).size !== channels.length) return;
  const origin = (value:string) => typeof value === "string" && new URL(value).origin === value && value.startsWith("https://");
  if (channels.every(channel => channel && /^[a-z0-9][a-z0-9-]{0,62}$/.test(channel.id) && channel.id !== "auto" && typeof channel.name === "string" && typeof channel.alias === "string" && origin(channel.origin) && (channel.gateway === undefined || origin(channel.gateway)))) return channels;
 } catch {}
}
export const API_CHANNELS: readonly ApiChannel[] = configuredChannels(process.env.NEXT_PUBLIC_API_CHANNELS) ?? (process.env.NEXT_PUBLIC_VM2_CHANNEL === "1" ? [...baseChannels, vm2Channel] : [...baseChannels]);
export function apiChannelLabel(id:string) {
 if (id === "auto") return "Авто";
 if (id === "default") return "Канал по умолчанию";
 const channel = [...API_CHANNELS,...baseChannels,vm2Channel].find(item => item.id === id);
 return channel ? `${channel.name} · ${channel.alias}` : id;
}
export const CHANNEL_OPTIONS = [{id:"auto",name:"Авто"},...API_CHANNELS] as const;
export const YANDEX_GATEWAY_ORIGIN = process.env.NEXT_PUBLIC_CLOUD_API_ORIGIN || baseChannels[2].origin;
export const TOKEN_KEY="tiny-messenger:v1:token";
const CACHE_KEY="tiny-messenger:v1:route";
const targets=API_CHANNELS.filter(c=>c.id!=="default");
export type Measurement={channel:PhysicalChannel;ok:boolean;latencyMs:number;installationId?:string;status?:number;invalidToken?:boolean;error:"network"|"timeout"|"http"|"invalid-response"|null;route:"primary"|"gateway";at:string};
const probeRequests=new Map<string,Promise<Measurement>>(),measurementCredentials=new Map<PhysicalChannel,string>();
let lastChecks:ChannelChecks|undefined,lastChecksCredential="";
const allChecks=new Map<string,{promise:Promise<Measurement[]>;listeners:Set<(item:Measurement)=>void>;partial:Measurement[]}>();
export function channelChecks(token=currentCredential()){return lastChecksCredential===token?lastChecks:undefined;}
let active:PhysicalChannel|undefined,activeMode:ChannelId|undefined,activeInstallation:string|undefined,checkedAt=0,checkedCredential="",lastChanged=0,reason="startup",revision=0;
const gatewayUntil=new Map<PhysicalChannel,number>();
let selecting:Promise<void>|undefined;
const measurements=new Map<PhysicalChannel,Measurement>();
export function selectedMode():ChannelId{
 if(typeof window==="undefined")return "auto";
 try{const saved=localStorage.getItem(CHANNEL_KEY);if(CHANNEL_OPTIONS.some(c=>c.id===saved))return saved as ChannelId;}catch{}
 return "auto";
}
function preferred():PhysicalChannel{
 const direct=typeof window!=="undefined"&&process.env.NEXT_PUBLIC_VPS_MIRROR_HOST&&window.location.hostname===process.env.NEXT_PUBLIC_VPS_MIRROR_HOST;
 const preferredId=direct?"vps-direct":STATIC_CLIENT?"yandex-1":"vps-1";
 return API_CHANNELS.find(channel=>channel.id===preferredId)?.id || targets[0]?.id || "default";
}
export function selectedChannel():PhysicalChannel{
 const mode=selectedMode();if(mode!=="auto"&&mode!=="default")return mode;
 if(!active){try{const cached=JSON.parse(localStorage.getItem(CACHE_KEY)||"null");if(cached?.mode===mode&&Date.now()-cached.at<86400000&&API_CHANNELS.some(c=>c.id===cached.channel)){active=cached.channel;activeMode=mode;}}catch{}}
 return activeMode===mode&&active?active:mode==="default"?"default":preferred();
}
export function transportStatus(credential=currentCredential()){const channel=selectedChannel(),m=measurementCredentials.get(channel)===credential?measurements.get(channel):undefined;return {mode:selectedMode(),channel,alias:API_CHANNELS.find(c=>c.id===channel)!.alias,installationId:m?.installationId,latencyMs:m?.ok?m.latencyMs:undefined,measuredAt:m?.at,measurement:m,reason,revision};}
function select(channel:PhysicalChannel,why:string){
 const before=selectedChannel(),mode=selectedMode(),installation=measurements.get(channel)?.installationId;const changed=before!==channel||!!activeInstallation&&!!installation&&activeInstallation!==installation;active=channel;activeMode=mode;activeInstallation=installation;reason=why;
 if(changed){lastChanged=Date.now();revision++;}
 try{localStorage.setItem(CACHE_KEY,JSON.stringify({mode,channel,at:Date.now()}));window.dispatchEvent(new Event(ROUTE_EVENT));if(changed)window.dispatchEvent(new Event(CHANNEL_EVENT));}catch{}
}
export function chooseChannel(id:ChannelId){
 localStorage.setItem(CHANNEL_KEY,id);active=undefined;activeMode=undefined;checkedAt=0;reason="manual";revision++;
 window.dispatchEvent(new Event(CHANNEL_EVENT));window.dispatchEvent(new Event(ROUTE_EVENT));
}
export function channelUrl(path:string,channel:ChannelId=selectedChannel()):string{
 if(!path.startsWith("/api/"))throw Error("Ожидался путь API Messenger");
 if(/^\/api\/(?:rtc|realtime|integrations|push)(?:\/|$)/.test(path))channel=voiceChannel();
 const physical=channel==="auto"?selectedChannel():channel;
 const target=API_CHANNELS.find(c=>c.id===physical) ?? API_CHANNELS[0];
 if(typeof window!=="undefined"&&["localhost","127.0.0.1"].includes(window.location.hostname)&&target.id!=="yandex-1")return path;
 return target.origin+path;
}
function signal(init:RequestInit,ms:number){return init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms);}
async function raw(path:string,init:RequestInit,channel:PhysicalChannel,timeout=8000,onRoute?:(route:"primary"|"gateway")=>void){
 const bounded={...init,signal:signal(init,timeout)},url=channelUrl(path,channel);
 const gateway=API_CHANNELS.find(item=>item.id===channel)?.gateway || (channel==="yandex-1"?YANDEX_GATEWAY_ORIGIN:undefined);
 if(!gateway || gateway+path===url){onRoute?.("primary");return fetch(url,bounded);}
 if((gatewayUntil.get(channel)||0)>Date.now()){onRoute?.("gateway");return fetch(gateway+path,bounded);}
 try{onRoute?.("primary");return await fetch(url,{...bounded,signal:AbortSignal.any([bounded.signal,AbortSignal.timeout(Math.min(1000,timeout))])});}
 catch(error){if(init.signal?.aborted||bounded.signal.aborted)throw error;if(!retrySafe(path,init)){gatewayUntil.set(channel,Date.now()+300000);throw error;}onRoute?.("gateway");const response=await fetch(gateway+path,bounded);gatewayUntil.set(channel,Date.now()+300000);return response;}
}
// Older Tasks frames used to save their credential in the site's storage.
// Only the current frame may supply it explicitly, never through a site lookup.
export function currentCredential(){
 try {
  const token=localStorage.getItem(TOKEN_KEY)?.trim() || "";
  return token.startsWith("tms_") ? "" : token;
 } catch {return "";}
}
export function probeChannel(channel:PhysicalChannel,token=currentCredential(),reuseFreshMs=0):Promise<Measurement>{
 const old=measurements.get(channel);if(old&&measurementCredentials.get(channel)===token&&reuseFreshMs>0&&Date.now()-Date.parse(old.at)<reuseFreshMs)return Promise.resolve(old);
 const key=channel+":"+token,pending=probeRequests.get(key);if(pending)return pending;
 const request=measureChannel(channel,token).finally(()=>{if(probeRequests.get(key)===request)probeRequests.delete(key);});probeRequests.set(key,request);return request;
}
async function measureChannel(channel:PhysicalChannel,token:string):Promise<Measurement>{
 const start=performance.now();let route:"primary"|"gateway"="primary",status:number|undefined;
 const save=(result:Measurement)=>{measurements.set(channel,result);measurementCredentials.set(channel,token);return result;};
 try{
  const check=async(credential:string)=>raw(credential?"/api/me":"/api/transport",{cache:"no-store",headers:credential?{Authorization:"Bearer "+credential}:{}},channel,6000,value=>{route=value;});
  let response=await check(token);
  if(response.status===401&&token&&!token.startsWith("tms_")&&token===currentCredential()){
   let replacement;
   try{replacement=JSON.parse(localStorage.getItem("tiny-messenger:v1:pending-token-change")||"null")?.replacementToken;}catch{}
   if(replacement)response=await check(replacement);
  }
  status=response.status;let body:any;try{body=await response.json();}catch{return save({channel,ok:false,latencyMs:Math.round(performance.now()-start),status,error:"invalid-response",route,at:new Date().toISOString()});}
  const ok=response.ok&&body?.ok===true;
  const invalidToken=status===401&&body?.error?.code==="invalid_token";
  return save({channel,ok,latencyMs:Math.round(performance.now()-start),installationId:response.headers.get("X-TM-Installation-Id")||body?.data?.installationId,status,invalidToken,error:ok?null:response.ok?"invalid-response":"http",route,at:new Date().toISOString()});
 }catch(error){const duration=Math.round(performance.now()-start),name=(error as Error)?.name;return save({channel,ok:false,latencyMs:duration,status,error:name==="TimeoutError"||name==="AbortError"||duration>=5900?"timeout":"network",route,at:new Date().toISOString()});}
}

class RouteUnavailable extends TypeError {
 constructor(readonly allRejected: boolean) {
  super("Нет доступного канала для этой учётной записи");
 }
}

async function ensureRoute(force=false,excluded?:PhysicalChannel,credential=currentCredential()){
 // A concurrent check may be for a different token (including anonymous login).
 while(selecting)await selecting.catch(()=>{});
 const mode=selectedMode();if(mode!=="auto"&&mode!=="default")return;
 if(!force&&Date.now()-checkedAt<CHANNEL_CHECK_INTERVAL&&activeMode===mode&&checkedCredential===credential)return;
 const run=(async()=>{
  const results:Measurement[]=[];
  if(mode==="default"&&excluded!=="default"){
   const main=await probeChannel("default",credential,force?0:30000);if(selectedMode()!==mode)return;
   if(main.ok){checkedAt=Date.now();checkedCredential=credential;select("default",active&&active!=="default"?"primary-restored":"primary");return;}
   results.push(main);
  }
  let found!:()=>void;const firstGood=new Promise<void>(resolve=>{found=resolve;});
  const candidates=mode==="auto"&&!targets.length?API_CHANNELS:targets;
  const probes=candidates.filter(t=>t.id!==excluded).map(t=>probeChannel(t.id,credential,force?0:30000).then(result=>{results.push(result);if(result.ok)found();}));
  await Promise.race([Promise.all(probes),firstGood.then(()=>new Promise(resolve=>setTimeout(resolve,250)))]);
  if(selectedMode()!==mode)return;
  const good=results.filter(m=>m.ok).sort((a,b)=>a.latencyMs!-b.latencyMs!);
  if(!good.length){
   checkedAt=0;
   // A timeout or invalid_token_in_channel is insufficient to invalidate a session.
   throw new RouteUnavailable(!!credential && (!!excluded || results.length>0) && results.every(m=>m.invalidToken));
  }
  const best=good[0],current=good.find(m=>m.channel===selectedChannel());checkedAt=Date.now();checkedCredential=credential;
  const substantial=!current||best.latencyMs!<current.latencyMs!*.75&&current.latencyMs!-best.latencyMs!>80&&Date.now()-lastChanged>60000;
  if(force||!active||activeMode!==mode||substantial)select(best.channel,force?"unavailable":mode==="default"?"primary-fallback":"latency");
 })();selecting=run;try{await run;}finally{selecting=undefined;}
}
export async function checkChannels(onResult?:(result:Measurement)=>void,options:{updateRoute?:boolean;reason?:CheckReason;reuseFreshMs?:number;credential?:string}={}){
 const credential=options.credential??currentCredential(),existing=allChecks.get(credential);
 if(existing){if(onResult){existing.listeners.add(onResult);for(const item of existing.partial)onResult(item);}try{return await existing.promise;}finally{if(onResult)existing.listeners.delete(onResult);}}
 const listeners=new Set<(item:Measurement)=>void>();if(onResult)listeners.add(onResult);const partial:Measurement[]=[];
 const run=(async()=>{
  const result=await Promise.all(API_CHANNELS.map(c=>probeChannel(c.id,credential,options.reuseFreshMs||0).then(item=>{partial.push(item);for(const listener of listeners)listener(item);return item;})));
  if(options.updateRoute!==false){checkedAt=0;await ensureRoute(false,undefined,credential).catch(()=>{});}
  if(options.credential!==undefined||currentCredential()===credential){lastChecks={at:new Date().toISOString(),reason:options.reason||"manual",results:result.map(item=>({channel:item.channel,ok:item.ok,latencyMs:item.latencyMs,status:item.status??null,error:item.error,route:item.route,at:item.at}))};lastChecksCredential=credential;
   if(typeof window!=="undefined")window.dispatchEvent(new Event(CHANNEL_CHECK_EVENT));}
  return result;
 })();const entry={promise:run,listeners,partial};allChecks.set(credential,entry);try{return await run;}finally{if(allChecks.get(credential)===entry)allChecks.delete(credential);}

}

function retrySafe(path:string,init:RequestInit){
 if(!init.method||["GET","HEAD","OPTIONS"].includes(init.method))return true;
 if(init.method!=="POST")return false;
 if(["/api/auth/session","/api/auth/recovery","/api/sync","/api/changes","/api/messages/poll"].includes(path))return true;
 let body:any;try{body=JSON.parse(String(init.body));}catch{return false;}
 return path==="/api/auth/yandex/finish"&&typeof body.proof==="string"&&typeof body.verifier==="string"||path==="/api/mutations"&&typeof body.operationId==="string"||path==="/api/auth/register"&&typeof body.clientRequestId==="string"&&typeof body.registrationToken==="string"||path==="/api/me/token"&&typeof body.operationId==="string"&&typeof body.replacementToken==="string"||path==="/api/client/telemetry"&&typeof body.id==="string";
}
function voiceChannel():PhysicalChannel{
 const selected=selectedChannel();
 const candidates=API_CHANNELS.filter(channel=>channel.voice).map(channel=>channel.id);
 if(candidates.includes(selected))return selected;
 return candidates.filter(c=>measurements.get(c)?.ok).sort((a,b)=>(measurements.get(a)?.latencyMs??Infinity)-(measurements.get(b)?.latencyMs??Infinity))[0]||candidates[0]||"default";
}
export async function fetchChannel(path:string,init:RequestInit={},explicit?:ChannelId):Promise<Response>{
 const pinned=/^\/api\/(?:rtc|realtime|integrations|push)(?:\/|$)/.test(path);
 const automatic=explicit===undefined&&["auto","default"].includes(selectedMode())&&!pinned;
 let credential=new Headers(init.headers).get("Authorization")?.replace(/^Bearer\s+/i,"")||currentCredential();
 if(path.startsWith("/api/auth/yandex/")&&!new Headers(init.headers).has("Authorization"))credential="";
 if(path==="/api/auth/session")try{credential=JSON.parse(String(init.body)).token||credential;}catch{}
 if(automatic){
  try{await ensureRoute(false,undefined,credential);}
  catch(error){
   if(error instanceof RouteUnavailable && error.allRejected){
    return Response.json({ok:false,error:{code:"invalid_token",message:"Токен недействителен. Войдите снова."}},{status:401});
   }
   throw error;
  }
 }
 const channel=pinned?voiceChannel():explicit&&explicit!=="auto"?explicit:selectedChannel();
 const safe=retrySafe(path,init);
 let response:Response|undefined,failure:unknown;
 try{
  response=await raw(path,init,channel,safe?8000:25000);
  if(response.status>=500)reportFault(path.startsWith("/api/attachments")?"attachment":"api");
  if(response.status===401){
   // The request is not a probe. Recheck /api/me before reusing this route.
   if(measurementCredentials.get(channel)===credential)measurements.delete(channel);
   if(!automatic)return response;
  }else if(response.status<500)return response;
 }catch(error){if(init.signal?.aborted)throw error;reportFault(path.startsWith("/api/attachments")?"attachment":"network");failure=error;}
 if(!automatic){if(response)return response;throw failure;}
 checkedAt=0;try{await ensureRoute(true,channel,credential);}catch(error){if(response?.status===401&&error instanceof RouteUnavailable&&error.allRejected)return response;throw error;}
 await response?.body?.cancel();
 if(safe&&selectedChannel()!==channel){
  const fallback=selectedChannel(),retry=await raw(path,init,fallback,8000);
  if(retry.status===401){
   checkedAt=0;
   if(measurementCredentials.get(fallback)===credential)measurements.delete(fallback);
   throw new RouteUnavailable(false);
  }
  return retry;
 }
 throw new TypeError("Канал изменён. Ответ на запрос не получен; проверьте результат перед повтором.");
}
export function realtimeSocketUrl(){
 if(typeof window!=="undefined"&&["localhost","127.0.0.1"].includes(window.location.hostname))return `${window.location.protocol==="https:"?"wss:":"ws:"}//${window.location.host}/ws`;
 return API_CHANNELS.find(c=>c.id===voiceChannel())!.origin.replace(/^http/,"ws")+"/ws";
}
