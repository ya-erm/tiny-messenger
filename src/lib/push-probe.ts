import "server-only";
import {read,write} from "@/lib/db";
import {endpointId} from "@/lib/push-delivery";
import {sendPushToUser} from "@/lib/push";

// One local diagnostic job, never replicated. Claim before sending so a retry
// or a concurrent dispatcher cannot produce a second notification.
export async function dispatchProbe() {
  const key = "push-probe:pending";
  const job = await read(db => db.replicationState.findUnique({where:{key}}));
  if (!job) return;
  const claim = await write(tx => tx.replicationState.deleteMany({where:{key,body:job.body}}));
  if (!claim.count) return;
  const {userId,device,expiresAt} = JSON.parse(job.body);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < Date.now() ||
      typeof userId !== "string" || typeof device !== "string" || !/^[a-f0-9]{16}$/.test(device)) return;
  const rows = await read(db => db.pushSubscription.findMany({
    where:{userId,user:{deactivatedAt:null}},select:{endpoint:true}
  }));
  const matches = rows.filter(r => endpointId(r.endpoint).slice(0,16) === device);
  if (matches.length !== 1) return;
  const {endpoint} = matches[0];
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
    !["web.push.apple.com","fcm.googleapis.com","updates.push.services.mozilla.com"].includes(url.hostname)
    && !url.hostname.endsWith(".notify.windows.com")) return;
  await sendPushToUser(userId,{
    kind:"test",title:"Тестовое уведомление",body:"Tiny Messenger проверяет доставку на это устройство.",
    tag:"tiny-messenger-test",url:"/"
  },{endpoint});
}
