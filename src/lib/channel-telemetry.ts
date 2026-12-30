import {collectFaults} from "./client-faults";
import {channelChecks,checkChannels,CHANNEL_CHECK_EVENT,CHANNEL_CHECK_INTERVAL,fetchChannel,ROUTE_EVENT,selectedMode,transportStatus} from "./client-transport";
const DEVICE="tiny-messenger:v2:device",SESSION="tiny-messenger:v1:telemetry-session";
function identifier(storage:Storage,key:string){let id=storage.getItem(key);if(!id||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)){id=crypto.randomUUID();storage.setItem(key,id);}return id;}
export function startChannelTelemetry(userId:string,token:string){
 let stopped=false,sending=false,probing=false,lastReport=0,lastSignature="",lastChecksAt="";
 const key="tiny-messenger:v1:telemetry-queue:"+userId,deviceId=identifier(localStorage,DEVICE),sessionId=identifier(sessionStorage,SESSION),probeKey=key+":probe-schedule",leaseKey=key+":probe-lease";
 const browser=/Edg\//.test(navigator.userAgent)?"Edge":/Firefox\//.test(navigator.userAgent)?"Firefox":/Chrome\//.test(navigator.userAgent)?"Chrome":/Safari\//.test(navigator.userAgent)?"Safari":"Other";
 const platform=/Android/.test(navigator.userAgent)?"Android":/iPhone|iPad|iPod/.test(navigator.userAgent)?"iOS":/Windows/.test(navigator.userAgent)?"Windows":/Mac/.test(navigator.userAgent)?"macOS":/Linux/.test(navigator.userAgent)?"Linux":"Other";
 const queue=()=>{const items:any[]=[];try{for(let i=0;i<localStorage.length;i++){const name=localStorage.key(i);if(name?.startsWith(key+":")){const item=JSON.parse(localStorage.getItem(name)||"null");if(item?.id)items.push(item);}}}catch{}return items.sort((a,b)=>a.sequence-b.sequence||a.id.localeCompare(b.id));};
 async function flush(){
  if(stopped||sending||!navigator.onLine)return;sending=true;
  try{for(let i=0;i<8&&!stopped;i++){const item=queue()[0];if(!item)break;const response=await fetchChannel("/api/client/telemetry",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(item),signal:AbortSignal.timeout(15000)});if(!response.ok)break;const result=await response.json();if(!result.ok||result.data?.id!==item.id)break;localStorage.removeItem(key+":"+item.id);}}catch{}finally{sending=false;}
 }
 function report(why:string){
  if(stopped||document.visibilityState!=="visible")return;const route=transportStatus(token),latest=channelChecks(token),checks=latest&&latest.at!==lastChecksAt?latest:undefined,signature=JSON.stringify([route.mode,route.channel,route.revision,latest?.at]);
  if(why!=="heartbeat"&&lastSignature===signature&&Date.now()-lastReport<CHANNEL_CHECK_INTERVAL)return;
  const counterKey=DEVICE+":sequence",previousSequence=Number(localStorage.getItem(counterKey)||"0"),sequence=Number.isSafeInteger(previousSequence)&&previousSequence>=0?previousSequence+1:1;localStorage.setItem(counterKey,String(sequence));
  const fresh=route.measuredAt&&Date.now()-Date.parse(route.measuredAt)<CHANNEL_CHECK_INTERVAL;
 const issues=faults.take();
 const observation={id:crypto.randomUUID(),deviceId,sessionId,sequence,at:new Date().toISOString(),mode:route.mode,channel:route.channel,reason:why,latencyMs:fresh?route.latencyMs??null:null,browser,platform,pwa:window.matchMedia("(display-mode: standalone)").matches,appVersion:process.env.NEXT_PUBLIC_APP_VERSION||"",origin:location.origin,...(checks?{checks}:{}),...(issues.length?{issues}:{})};
  localStorage.setItem(key+":"+observation.id,JSON.stringify(observation));for(const old of queue().slice(0,-32))localStorage.removeItem(key+":"+old.id);lastReport=Date.now();lastSignature=signature;if(checks)lastChecksAt=checks.at;void flush();
 }
 function due(){return Date.now()-Number(localStorage.getItem(probeKey)||"0")>=CHANNEL_CHECK_INTERVAL;}
 async function probe(why:"startup"|"periodic"|"resume"|"failover",force=false){
  if(stopped||probing||document.visibilityState!=="visible"||!navigator.onLine||!["auto","default"].includes(selectedMode())||!force&&!due())return;
  const now=Date.now();let lease:any;try{lease=JSON.parse(localStorage.getItem(leaseKey)||"null");}catch{}
  if(lease?.until>now&&lease.owner!==sessionId)return;
  localStorage.setItem(leaseKey,JSON.stringify({owner:sessionId,until:now+20000}));probing=true;
  try{await checkChannels(undefined,{credential:token,reason:why,reuseFreshMs:force?0:30000,updateRoute:true});}
  catch{}finally{probing=false;if(!stopped)localStorage.setItem(probeKey,String(Date.now()));try{if(JSON.parse(localStorage.getItem(leaseKey)||"null")?.owner===sessionId)localStorage.removeItem(leaseKey);}catch{}}
 }
 const routeChanged=()=>{const why=transportStatus(token).reason;report(why);if(why==="unavailable")void probe("failover",true);},measured=()=>{if(channelChecks(token)){localStorage.setItem(probeKey,String(Date.now()));report("heartbeat");}},visible=()=>{if(document.visibilityState==="visible"){if(channelChecks(token)?.at!==lastChecksAt||Date.now()-lastReport>=CHANNEL_CHECK_INTERVAL)report("resume");else void flush();void probe("resume");}},online=()=>{void flush();void probe("resume",true);};
 window.addEventListener(ROUTE_EVENT,routeChanged);window.addEventListener(CHANNEL_CHECK_EVENT,measured);window.addEventListener("online",online);document.addEventListener("visibilitychange",visible);
 const faults=collectFaults();
 report("startup");void probe("startup");const timer=window.setInterval(()=>{if(document.visibilityState!=="visible")return;void probe("periodic");if(!probing&&Date.now()-lastReport>=CHANNEL_CHECK_INTERVAL)report("heartbeat");else void flush();},60000);
 return()=>{stopped=true;faults.stop();clearInterval(timer);window.removeEventListener(ROUTE_EVENT,routeChanged);window.removeEventListener(CHANNEL_CHECK_EVENT,measured);window.removeEventListener("online",online);document.removeEventListener("visibilitychange",visible);};
}
