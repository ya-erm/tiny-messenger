"use client";
import { ArrowLeft } from "lucide-react";
import {useEffect, useMemo, useState} from "react";
import dynamic from "next/dynamic";
const AdminCommunicationGraph=dynamic(()=>import("@/components/admin-communication-graph").then(module=>module.AdminCommunicationGraph));
import {fetchChannel,apiChannelLabel,currentCredential} from "@/lib/client-transport";
import {AdminTokenRecovery} from "@/components/admin-token-recovery";
import {AdminDateRange} from "@/components/admin-date-range";
import {AdminActivityChart,type ChartView} from "@/components/admin-activity-chart";
import {AdminChannelChecks} from "@/components/admin-channel-checks";
import {PushBadge,SubscriptionList,useSubscriptions} from "@/components/admin-push";
import {AdminChannelTimeline} from "@/components/admin-channel-timeline";
import {dayAt,daysBetween,presetRange,rangeValid,shiftDay,type AdminRange,type ZoneChoice} from "@/lib/admin/time";
import {timelineDevice,type TimelineData,type TimelineEvent} from "@/lib/admin/timeline";
import {russianForm} from "@/lib/russian-count";
import {formatFileSize} from "@/lib/attachment-types";
import type {AdminUser} from "@/lib/admin/data";
import type {StoredChannelChecks,ChannelObservation} from "@/lib/replication/telemetry-protocol";
type Device = {deviceId:string;firstSeenAt:string;lastSeenAt:string;current:ChannelObservation;sessions:ChannelObservation[];history:ChannelObservation[];events?:TimelineEvent[];eventsTruncated?:boolean;checkHistory?:StoredChannelChecks[]};
type Overview = {users:AdminUser[];windowStart:string;today:string;generatedAt:string;truncated:boolean;timeZone:string;range?:AdminRange|null};
async function request<T>(path:string,signal?:AbortSignal):Promise<T> {
 const token=currentCredential();
 if(!token)throw Error("Войдите в Messenger под аккаунтом администратора.");
 const response=await fetchChannel("/api/admin/"+path,{cache:"no-store",headers:{Authorization:"Bearer "+token},signal});
 const value=await response.json();if(!response.ok||!value.ok)throw Error(value.error?.message||"Не удалось загрузить данные");return value.data;
}
const channel=apiChannelLabel;
const reasons:Record<string,string>={startup:"Запуск",manual:"Выбор вручную",latency:"Меньше задержка",unavailable:"Резервный канал",primary:"Основной канал", "primary-restored":"Основной восстановлен","primary-fallback":"Резерв основного",resume:"Возврат в приложение",heartbeat:"Отчёт"};
function ago(value:string) {
 const seconds=Math.max(0,(Date.now()-Date.parse(value))/1000),relative=new Intl.RelativeTimeFormat("ru-RU",{numeric:"always"});
 for(const [unit,length] of [["year",31536000],["month",2592000],["day",86400],["hour",3600],["minute",60]] as const)if(seconds>=length)return relative.format(-Math.floor(seconds/length),unit);
 return "только что";
}
function UserAvatar({user,large=false}:{user:AdminUser;large?:boolean}) {
 return <span className={`admin-avatar${large?" large":""}`} style={user.avatarBackground?{backgroundColor:user.avatarBackground}:undefined} aria-hidden="true"><span>{user.name.slice(0,1).toUpperCase()}</span>{user.avatarUrl?<img src={user.avatarUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event=>{event.currentTarget.hidden=true;}}/>:null}</span>;
}
function Stat({label,value,note}:{label:string;value:string|number;note?:string}) {
 return <div className="admin-stat"><span>{label}</span><strong>{typeof value==="number"?value.toLocaleString("ru-RU"):value}</strong>{note?<small>{note}</small>:null}</div>;
}
export function AdminPanel() {
 const [overview,setOverview]=useState<Overview>(),[selected,setSelected]=useState("");
 const [devices,setDevices]=useState<Device[]>([]),[error,setError]=useState("");
 const [query,setQuery]=useState(""),[revision,setRevision]=useState(0),[busy,setBusy]=useState(true),[deviceBusy,setDeviceBusy]=useState(false);
 const [tab,setTab]=useState<"activity"|"devices">("activity");
 const [ready,setReady]=useState(false),[zone,setZone]=useState<ZoneChoice>("local"),[localZone,setLocalZone]=useState("UTC"),[chartView,setChartView]=useState<ChartView>("bars");
 const [userRange,setUserRange]=useState<AdminRange>(()=>presetRange("30d","UTC")),[timelineRange,setTimelineRange]=useState<AdminRange>(()=>presetRange("24h","UTC"));
 const [view,setView]=useState<"users"|"channels"|"graph">("users"),[timelineSearch,setTimelineSearch]=useState(""),[stableTimelineSearch,setStableTimelineSearch]=useState(""),[timelineLimit,setTimelineLimit]=useState(10),[timeline,setTimeline]=useState<TimelineData>(),[timelineBusy,setTimelineBusy]=useState(false),[timelineError,setTimelineError]=useState("");
 const timeZone=zone==="msk"?"Europe/Moscow":zone==="utc"?"UTC":localZone,today=dayAt(Date.now(),timeZone),minimum=overview?.timeZone===timeZone?overview.windowStart:shiftDay(today,-365);
 const fullFormatter=useMemo(()=>new Intl.DateTimeFormat("ru-RU",{timeZone,day:"numeric",month:"long",year:"numeric",hour:"2-digit",minute:"2-digit"}),[timeZone]),shortFormatter=useMemo(()=>new Intl.DateTimeFormat("ru-RU",{timeZone,day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}),[timeZone]);
 const date=(value:string)=>fullFormatter.format(new Date(value)),compact=(value:string|null)=>value?shortFormatter.format(new Date(value)):"Нет данных";
 useEffect(()=>{
  const local=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";let chosen:ZoneChoice="local",chart:ChartView="bars";
  try{const saved=localStorage.getItem("tiny-messenger:v1:admin-zone"),savedChart=localStorage.getItem("tiny-messenger:v1:admin-chart");if(saved==="msk"||saved==="utc")chosen=saved;if(savedChart==="line")chart="line";}catch{}
  const resolved=chosen==="local"?local:chosen==="msk"?"Europe/Moscow":"UTC";setLocalZone(local);setZone(chosen);setChartView(chart);setUserRange(presetRange("30d",resolved));setTimelineRange(presetRange("24h",resolved));setReady(true);
 },[]);
 function chooseZone(next:ZoneChoice){const resolved=next==="local"?localZone:next==="msk"?"Europe/Moscow":"UTC";setZone(next);if(userRange.preset)setUserRange(presetRange(userRange.preset,resolved));if(timelineRange.preset)setTimelineRange(presetRange(timelineRange.preset,resolved));try{localStorage.setItem("tiny-messenger:v1:admin-zone",next);}catch{}}
 function chooseChart(next:ChartView){setChartView(next);try{localStorage.setItem("tiny-messenger:v1:admin-chart",next);}catch{}}
 useEffect(()=>{
  if(!ready)return;const controller=new AbortController();setBusy(true);setError("");
  const params=new URLSearchParams({timeZone,from:userRange.from,to:userRange.to});
  void request<Overview>("users?"+params,controller.signal).then(data=>{if(!controller.signal.aborted){setOverview(data);}}).catch(reason=>{if(!controller.signal.aborted)setError((reason as Error).message);}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  return()=>controller.abort();
 },[revision,ready,timeZone,userRange.from,userRange.to]);
 useEffect(()=>{
  if(!selected)return;const controller=new AbortController();setDeviceBusy(true);setDevices([]);
  void request<{devices:Device[]}>("devices?userId="+encodeURIComponent(selected),controller.signal).then(data=>{if(!controller.signal.aborted)setDevices(data.devices);}).catch(reason=>{if(!controller.signal.aborted)setError((reason as Error).message);}).finally(()=>{if(!controller.signal.aborted)setDeviceBusy(false);});
  return()=>controller.abort();
 },[selected,revision]);
 const push=useSubscriptions(!!overview,revision),[onlyPush,setOnlyPush]=useState(false);
 const subscriptions=useMemo(()=>{
  const rows=push?.data?.subscriptions||[],map=new Map<string,typeof rows>();
  for(const row of rows)map.set(row.userId,[...(map.get(row.userId)||[]),row]);
  return map;
 },[push]);
 const users=overview?.users||[],current=users.find(user=>user.id===selected),visible=users.filter(user=>(!onlyPush||!push?.data||subscriptions.has(user.id))&&(user.name+" "+(user.nickname||"")+" "+user.id).toLowerCase().includes(query.toLowerCase()));
 const hourly=Date.parse(userRange.to)-Date.parse(userRange.from)<=172800000;
 const rangeDays=daysBetween(dayAt(userRange.from,timeZone),dayAt(userRange.to,timeZone)),periodDays=rangeDays.length,validPeriod=rangeValid(userRange)&&periodDays>0;
 const points=useMemo(()=>{if(!current||!validPeriod)return[];if(hourly)return(current.hourly||[]).map(item=>({day:item.at,count:item.count}));const counts=new Map(current.daily.map(item=>[item.day,item.count]));return daysBetween(dayAt(userRange.from,timeZone),dayAt(userRange.to,timeZone)).map(day=>({day,count:counts.get(day)||0}));},[current,validPeriod,hourly,userRange.from,userRange.to,timeZone]);
 useEffect(()=>{const timer=setTimeout(()=>setStableTimelineSearch(timelineSearch),300);return()=>clearTimeout(timer);},[timelineSearch]);
 const timelineIds=users.filter(user=>(user.name+" "+(user.nickname||"")+" "+user.id).toLowerCase().includes(stableTimelineSearch.toLowerCase())).slice(0,timelineLimit).map(user=>user.id).join(",");
 useEffect(()=>{
  if(view!=="channels")return;if(!timelineIds){setTimeline(undefined);setTimelineBusy(false);return;}const controller=new AbortController();setTimelineBusy(true);setTimelineError("");
  const params=new URLSearchParams({users:timelineIds,timeZone,from:timelineRange.from,to:timelineRange.to});
  void request<TimelineData>("timeline?"+params,controller.signal).then(data=>{if(!controller.signal.aborted)setTimeline(data);}).catch(reason=>{if(!controller.signal.aborted)setTimelineError((reason as Error).message);}).finally(()=>{if(!controller.signal.aborted)setTimelineBusy(false);});return()=>controller.abort();
 },[view,timelineIds,revision,timeZone,timelineRange.from,timelineRange.to]);
 const chartReady=!!overview&&overview.timeZone===timeZone&&overview.range?.from===userRange.from&&overview.range?.to===userRange.to;
 const periodTotal=points.reduce((sum,point)=>sum+point.count,0),activeDays=points.filter(point=>point.count>0).length;
 const totalMessages=users.reduce((sum,user)=>sum+user.counters.messages,0),totalFiles=users.reduce((sum,user)=>sum+user.counters.attachments,0);
 return <main className="admin-shell" aria-busy={busy}>
  <header className="admin-header"><div className="admin-title-group"><a className="admin-back" href="/"><ArrowLeft size={14} aria-hidden="true" /> Tiny Messenger</a><h1>Обзор активности</h1></div><div className="admin-header-actions"><label className="admin-zone-control"><span className="admin-timezone-label">Часовой пояс</span><select aria-label="Часовой пояс" value={zone} onChange={event=>chooseZone(event.target.value as ZoneChoice)}><option value="local">Локальный ({localZone})</option><option value="msk">МСК (UTC+3)</option><option value="utc">UTC</option></select></label><button className="secondary-button" disabled={busy||deviceBusy} onClick={()=>{setError("");setRevision(value=>value+1);if(timelineRange.preset)setTimelineRange(presetRange(timelineRange.preset,timeZone,Date.now(),minimum));}}>{busy?"Загружаем…":"Обновить"}</button></div></header>
  {error?<p className="inline-error" role="alert">{error}</p>:null}
  {overview?.truncated?<p className="inline-error">Достигнут предел выборки. Часть статистики может быть неполной.</p>:null}
  <section className="admin-overview" aria-label="Общая статистика"><Stat label="Аккаунты" value={users.length}/><Stat label="Активны за 7 дней" value={users.filter(user=>!user.deactivatedAt&&user.lastSeenAt&&Date.parse(user.lastSeenAt)>Date.now()-7*86400000).length}/><Stat label="Отправлено сообщений" value={totalMessages}/><Stat label="Вложения в сообщениях" value={totalFiles}/></section>
  <div className="admin-main-tabs" role="group" aria-label="Раздел админки"><button type="button" aria-pressed={view==="users"} onClick={()=>setView("users")}>Пользователи</button><button type="button" aria-pressed={view==="channels"} onClick={()=>setView("channels")}>Каналы и активность</button><button type="button" aria-pressed={view==="graph"} onClick={()=>setView("graph")}>Связи и чаты</button></div>
  {view==="graph"?<AdminCommunicationGraph revision={revision} onUser={id=>{setSelected(id);setView("users");setTab("activity");}}/>:view==="channels"?<section className="admin-global-timeline"><div className="admin-chart-heading"><div><h2>Каналы пользователей</h2><p>Сохранённые наблюдения, устройства и вкладки</p></div></div><div className="admin-global-filters"><AdminDateRange value={timelineRange} onChange={setTimelineRange} timeZone={timeZone} min={minimum} max={today}/><label className="admin-zone-control">Пользователи<input value={timelineSearch} onChange={event=>setTimelineSearch(event.target.value)} placeholder="Имя, ник или UUID"/></label><label className="admin-zone-control">По активности<select aria-label="Количество пользователей на таймлайне" value={timelineLimit} onChange={event=>setTimelineLimit(Number(event.target.value))}><option value={10}>Последние 10</option><option value={20}>Последние 20</option></select></label></div>{timelineBusy?<p className="admin-empty" role="status">Загружаем историю каналов…</p>:null}{timelineError?<p className="inline-error" role="alert">{timelineError}</p>:null}{timeline&&timelineIds&&!timelineBusy&&!timelineError?<AdminChannelTimeline revision={revision} data={timeline} profiles={users} range={timelineRange} timeZone={timeZone} onUser={id=>{setSelected(id);setView("users");setTab("devices");}}/>:null}{!timelineIds?<p className="admin-empty">Пользователи не найдены.</p>:null}</section>:<div className="admin-columns"><section className="admin-users"><div className="admin-users-heading"><h2>Пользователи</h2><span>{users.length}</span></div><label className="admin-search"><span className="sr-only">Поиск пользователя</span><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Имя, ник или UUID"/></label>
   {push?.error?<p className="inline-error">{push.error}</p>:push?.data?<label className="admin-push-filter"><input type="checkbox" checked={onlyPush} onChange={event=>setOnlyPush(event.target.checked)}/>Только с пушами · {users.filter(user=>subscriptions.has(user.id)).length}</label>:null}
   <div className="admin-user-list">{busy&&!overview?<p className="admin-empty">Загружаем пользователей…</p>:!visible.length?<p className="admin-empty">Пользователи не найдены</p>:visible.map(user=><button key={user.id} className={`admin-user ${selected===user.id?"active":""}`} onClick={()=>{setError("");setSelected(user.id);setTab("activity");}}><UserAvatar user={user}/><span className="admin-user-copy"><strong>{user.name}</strong><PushBadge subscriptions={subscriptions.get(user.id)||[]}/>{user.deactivatedAt?<small className="admin-deactivated">Деактивирован</small>:null}<span>{user.nickname?"@"+user.nickname:user.id.slice(0,8)}</span><time dateTime={user.lastSeenAt||undefined} data-tooltip={user.lastSeenAt?date(user.lastSeenAt):"Активность ещё не зафиксирована"}>{compact(user.lastSeenAt)}</time></span><span className="admin-user-count" data-tooltip="Отправлено сообщений">{user.counters.messages}</span></button>)}</div>
  </section><section className="admin-detail">
   {current?<><div className="admin-profile"><UserAvatar user={current} large/><div><h2>{current.name}</h2>{current.nickname?<p className="admin-nickname">@{current.nickname}</p>:null}<code>{current.id}</code></div></div><div className="admin-profile-dates">{current.deactivatedAt?<p className="admin-deactivated">Деактивирован <strong>{date(current.deactivatedAt)}</strong></p>:null}<p>Создан <strong>{date(current.createdAt)}</strong> <span>({ago(current.createdAt)})</span></p><p>Последняя активность <strong>{compact(current.lastSeenAt)}</strong>{current.lastSeenAt?<span> · {ago(current.lastSeenAt)}</span>:null}</p></div>
    {push?.data?<SubscriptionList subscriptions={subscriptions.get(current.id)||[]} date={date}/>:null}
    {!current.deactivatedAt ? <AdminTokenRecovery key={current.id} userId={current.id} /> : null}
    <div className="admin-user-stats"><Stat label="Чаты" value={current.counters.chats}/><Stat label="Отправлено" value={current.counters.messages} note={russianForm(current.counters.messages,["сообщение","сообщения","сообщений"])}/><Stat label="Вложения" value={current.counters.attachments} note={formatFileSize(current.counters.attachmentBytes)}/></div>
    <div className="admin-tabs" role="tablist" aria-label="Данные пользователя"><button type="button" role="tab" aria-selected={tab==="activity"} aria-controls="admin-activity" id="admin-activity-tab" onClick={()=>setTab("activity")}>Активность</button><button type="button" role="tab" aria-selected={tab==="devices"} aria-controls="admin-devices" id="admin-devices-tab" onClick={()=>setTab("devices")}>Устройства {deviceBusy?"…":devices.length}</button></div>
    {tab==="activity"?<div id="admin-activity" role="tabpanel" aria-labelledby="admin-activity-tab" className="admin-activity-panel"><div className="admin-chart-heading"><div><h3>{hourly?"Сообщения по часам":"Сообщения по дням"}</h3><p>{hourly?"Почасовая":"Дневная"} активность за выбранный период</p></div><div className="admin-presets" role="group" aria-label="Вид графика"><button type="button" aria-pressed={chartView==="bars"} className={chartView==="bars"?"active":""} onClick={()=>chooseChart("bars")}>Столбики</button><button type="button" aria-pressed={chartView==="line"} className={chartView==="line"?"active":""} onClick={()=>chooseChart("line")}>Линия</button></div></div><div className="admin-period"><AdminDateRange value={userRange} onChange={setUserRange} timeZone={timeZone} min={minimum} max={today}/></div>
     {!chartReady?<p className="admin-empty" role="status">Загружаем данные за выбранный интервал…</p>:validPeriod?<><AdminActivityChart points={points} view={chartView} hourly={hourly} timeZone={timeZone}/><div className="admin-period-stats"><span><strong>{periodTotal}</strong> {russianForm(periodTotal,["сообщение","сообщения","сообщений"])}</span><span><strong>{activeDays}</strong> {russianForm(activeDays,hourly?["активный час","активных часа","активных часов"]:["активный день","активных дня","активных дней"])}</span><span><strong>{(periodTotal/(hourly?Math.max(1,points.length):periodDays)).toLocaleString("ru-RU",{maximumFractionDigits:1})}</strong> в среднем за {hourly?"час":"день"}</span></div>{!periodTotal?<p className="admin-empty">За этот период отправленных сообщений нет.</p>:null}</>:<p className="inline-error">Выберите корректный период в пределах последнего года.</p>}
     <section className="admin-user-presence"><h3>Каналы и наблюдения активности</h3>{deviceBusy?<p className="admin-empty">Загружаем отчёты устройств…</p>:<AdminChannelTimeline revision={revision} compact data={{users:[{id:current.id,devices:devices.map(device=>{return timelineDevice({...device,history:[...device.history,...(device.events||[])]},userRange);})}],truncated:devices.some(device=>device.eventsTruncated),generatedAt:overview?.generatedAt||new Date().toISOString()}} profiles={[current]} range={userRange} timeZone={timeZone}/>}</section>
     <p className="admin-data-note">Счётчики учитывают сохранённую историю, включая доступные записи об удалённых сообщениях. Вложения — файлы, связанные с сообщениями. Последняя активность определяется по отчётам устройств и отправке сообщений; отчёты могут запаздывать примерно на 15 минут.</p>
    </div>:<div id="admin-devices" role="tabpanel" aria-labelledby="admin-devices-tab"><p className="admin-data-note">Один браузер на разных зеркалах учитывается отдельно.</p>{!deviceBusy&&!devices.length?<p className="admin-empty">Устройства ещё не присылали сведения.</p>:null}{devices.map(device=><article className="admin-device" key={device.deviceId}><div className="admin-device-heading"><div><h3>{device.current.platform} · {device.current.browser}</h3><span>{device.current.pwa?"Установленное приложение":"Веб-клиент"} · v{device.current.appVersion}</span></div><span className="admin-device-latency">{device.current.latencyMs===null?"—":device.current.latencyMs+" мс"}</span></div><p className="admin-device-channel">{channel(device.current.channel)} <span>· {channel(device.current.mode)}</span></p><AdminChannelChecks checks={device.checkHistory?.at(-1)?.checks} timeZone={timeZone} selectedChannel={device.current.channel}/>{!device.checkHistory?.length?<p className="admin-data-note">Полных замеров пока нет. Они появятся после обновления клиента.</p>:null}<p className="admin-device-meta">{device.current.origin}<br/>Последний отчёт: {compact(device.lastSeenAt)} · {ago(device.lastSeenAt)}</p><code>{device.deviceId}</code><details><summary>История связи <span>{device.history.length}</span></summary><div className="admin-table-scroll"><table><thead><tr><th>Время</th><th>Канал</th><th>Причина</th><th>Задержка</th></tr></thead><tbody>{[...device.history].reverse().map(event=><tr key={event.id}><td>{compact(event.at)}</td><td>{channel(event.channel)}</td><td>{reasons[event.reason]||event.reason}</td><td>{event.latencyMs===null?"—":event.latencyMs+" мс"}</td></tr>)}</tbody></table></div></details><details><summary>Последние вкладки <span>{device.sessions.length}</span></summary>{device.sessions.map(session=><p key={session.sessionId} className="admin-device-meta"><code>{session.sessionId.slice(0,8)}</code> · {channel(session.channel)} · {compact(session.at)}</p>)}</details></article>)}</div>}
   </>:<div className="admin-empty-selection"><span aria-hidden="true">tm</span><h2>Статистика пользователя</h2><p>Выберите аккаунт слева, чтобы посмотреть активность, устройства и историю каналов.</p></div>}
  </section></div>}<footer className="admin-footer">{overview?`Данные обновлены ${compact(overview.generatedAt)}`:"Загружаем данные…"}</footer>
 </main>;
}
