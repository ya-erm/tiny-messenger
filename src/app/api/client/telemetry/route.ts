import {authenticate} from "@/lib/auth";
import {ok,route,readJson,ApiError} from "@/lib/api";
import {write} from "@/lib/db";
import {identityStore} from "@/lib/replication/identity";
import {observationEnvelope,storeObservation,queueObservation} from "@/lib/replication/telemetry-protocol";
import {assertRateLimit} from "@/lib/rate-limit";
import {safeFaults} from "@/lib/client-faults";
export const POST=route(async request=>{
 assertRateLimit(request,true);const user=await authenticate(request),body=await readJson(request);let event;
 try{event=observationEnvelope({...body,userId:user.id,receivedAt:new Date().toISOString(),installationId:process.env.TM_INSTALLATION_ID||"vps-1"});}catch{throw new ApiError(422,"invalid_telemetry","Некорректные данные устройства");}
 const saved=await write(async tx=>{const store=identityStore(tx);if(!await storeObservation(store,event,true))return false;await queueObservation(store,event);return true;});
 const issues=safeFaults(body.issues);
 if(saved&&issues.length)console.info(JSON.stringify({event:"client-faults",id:event.id,
   version:/^\d+\.\d+\.\d+$/.test(event.appVersion)?event.appVersion:"unknown",issues}));
 return ok({accepted:true,id:event.id});
});
