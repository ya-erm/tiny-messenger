import type {ChannelChecks} from "@/lib/replication/telemetry-protocol";
const labels:Record<string,string>={default:"По умолчанию","vps-1":"Канал 1 · pro-vm","yandex-1":"Канал 2 · ya","vps-direct":"Канал 3 · vm","vps-2":"Канал 4 · vm-2"};
const errors:Record<string,string>={network:"Сетевая ошибка",timeout:"Таймаут",http:"Ошибка API","invalid-response":"Неверный ответ API"};
const reasons:Record<string,string>={startup:"при запуске",periodic:"периодически",resume:"после возврата",settings:"в настройках",manual:"вручную",failover:"при переключении"};
export function AdminChannelChecks({checks,timeZone="UTC",selectedChannel}:{checks?:ChannelChecks;timeZone?:string;selectedChannel?:string}){
 if(!checks)return null;
 const time=new Intl.DateTimeFormat("ru-RU",{timeZone,day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(new Date(checks.at)),stale=Date.now()-Date.parse(checks.at)>20*60000;
 return <div className="admin-channel-checks" aria-label="Задержки всех каналов">
  <div className="admin-channel-checks-heading"><strong>Проверка каналов</strong><small>{time} · {reasons[checks.reason]||checks.reason}{stale?" · старый замер":""}</small></div>
  <div className="admin-channel-checks-grid">{checks.results.map(item=><div key={item.channel} className={`admin-channel-check ${item.ok?"ok":"failed"}${item.channel===selectedChannel?" selected":""}`}>
   <span>{labels[item.channel]||item.channel}{item.route==="gateway"?<small> · шлюз</small>:null}</span>
   <span>{item.ok?`${item.latencyMs} мс`:item.error==="http"&&item.status?`HTTP ${item.status}`:errors[item.error||""]||"Нет ответа"}</span>
  </div>)}</div>
 </div>;
}
