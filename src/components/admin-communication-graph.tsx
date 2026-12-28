"use client";
import { Minus, MousePointerClick, Plus, X } from "lucide-react";
import {useEffect,useId,useMemo,useState} from "react";
import {createPortal} from "react-dom";
import {fetchChannel} from "@/lib/client-transport";
import {russianForm} from "@/lib/russian-count";
import type {GraphData,GraphNode} from "@/lib/admin/graph";
const graphFilterOptions = {
  status: { all: "Все аккаунты", enabled: "Действующие", deactivated: "Деактивированные" },
  connections: { all: "С любым числом связей", connected: "Со связями", isolated: "Без связей" },
  kind: { all: "Личные и групповые", direct: "Личные чаты", group: "Групповые чаты" },
};
const defaultFilters = { status: "all", connections: "all", kind: "all", query: "" };

const messageCount=(count:number)=>`${count.toLocaleString("ru-RU")} ${russianForm(count,["сообщение","сообщения","сообщений"])}`;
function Avatar({node}:{node:GraphNode}){return <span className={`admin-graph-avatar ${node.kind}`} style={node.avatarBackground?{backgroundColor:node.avatarBackground}:undefined}><span aria-hidden="true">{node.kind==="group"?"#":node.name.slice(0,1).toUpperCase()}</span>{node.avatarUrl?<img src={node.avatarUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event=>{event.currentTarget.hidden=true;}}/>:null}</span>;}
export function AdminCommunicationGraph({revision,onUser}:{revision:number;onUser:(id:string)=>void}){
 const [data,setData]=useState<GraphData>(),[busy,setBusy]=useState(true),[error,setError]=useState("");
 const [selected,setSelected]=useState<string|null>(null),[hovered,setHovered]=useState<string|null>(null),[pointer,setPointer]=useState({x:0,y:0}),[zoom,setZoom]=useState(1);
 const [filters,setFilters]=useState(defaultFilters);
 const graphId=useId();
 useEffect(()=>{const controller=new AbortController();setBusy(true);setError("");void(async()=>{
  const token=localStorage.getItem("tiny-messenger:v1:token");if(!token)throw Error("Войдите под аккаунтом администратора.");
  const response=await fetchChannel("/api/admin/graph",{cache:"no-store",headers:{Authorization:"Bearer "+token},signal:controller.signal}),value=await response.json();
  if(!response.ok||!value.ok)throw Error(value.error?.message||"Не удалось загрузить граф");if(!controller.signal.aborted)setData(value.data);
 })().catch(reason=>{if(!controller.signal.aborted)setError((reason as Error).message);}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});return()=>controller.abort();},[revision]);
 const layout=useMemo(()=>{
  const candidates = (data?.nodes ?? []).filter(node =>
    node.kind === "group" ? filters.kind !== "direct" :
    filters.status === "all" || Boolean(node.deactivatedAt) === (filters.status === "deactivated"));
  const candidateIds = new Set(candidates.map(node => node.id));
  const links = (data?.links ?? []).filter(link => candidateIds.has(link.source) && candidateIds.has(link.target)
    && (filters.kind === "all" || link.kind === filters.kind));
  const connected = new Set(links.flatMap(link => [link.source, link.target]));
  let nodes = candidates.filter(node => {
    if (node.kind === "group") return filters.connections !== "isolated"
      && (connected.has(node.id) || filters.status === "all" && filters.connections === "all" && filters.kind === "all");
    if (filters.connections !== "all") return connected.has(node.id) === (filters.connections === "connected");
    return filters.kind === "all" || connected.has(node.id);
  });
  const query = filters.query.trim().toLocaleLowerCase("ru");
  let visibleLinks = links;
  if (query) {
    const matches = new Set(nodes.filter(node => node.name.toLocaleLowerCase("ru").includes(query)).map(node => node.id));
    visibleLinks = links.filter(link => matches.has(link.source) || matches.has(link.target));
    const neighbors = new Set(visibleLinks.flatMap(link => [link.source, link.target]));
    nodes = nodes.filter(node => matches.has(node.id) || neighbors.has(node.id));
  }
  const byName = (a:GraphNode, b:GraphNode) => a.name.localeCompare(b.name, "ru") || a.id.localeCompare(b.id);
  const users = nodes.filter(node => node.kind === "user").sort(byName);
  const groups = nodes.filter(node => node.kind === "group").sort(byName);
  const radius=Math.max(300,users.length*54/(2*Math.PI)),size=radius*2+160,center=size/2,positions=new Map<string,{x:number;y:number}>();
  users.forEach((node,index)=>{const angle=index*2*Math.PI/Math.max(1,users.length)-Math.PI/2;positions.set(node.id,{x:center+Math.cos(angle)*radius,y:center+Math.sin(angle)*radius});});
  groups.forEach((node,index)=>{const angle=index*2.39996323-Math.PI/2,r=groups.length===1?0:radius*.5*Math.sqrt((index+.5)/groups.length);positions.set(node.id,{x:center+Math.cos(angle)*r,y:center+Math.sin(angle)*r});});
  return{nodes,links:visibleLinks.filter(link=>positions.has(link.source)&&positions.has(link.target)),users,groups,positions,radius,size,center};
 },[data,filters]);
 const nodeMap=useMemo(()=>new Map(layout.nodes.map(node=>[node.id,node])),[layout.nodes]);
 const chosen=selected?nodeMap.get(selected):undefined,hoverNode=hovered?nodeMap.get(hovered):undefined,active=hoverNode?.id||chosen?.id;
 const activeLinks=useMemo(()=>active?layout.links.filter(link=>link.source===active||link.target===active):[],[active,layout.links]),neighbors=new Set(activeLinks.flatMap(link=>[link.source,link.target]));
 const chosenLinks=useMemo(()=>chosen?layout.links.filter(link=>link.source===chosen.id||link.target===chosen.id):[],[chosen,layout.links]);
 const clear=()=>{setSelected(null);setHovered(null);};
 const changeFilter=(key:keyof typeof defaultFilters,value:string)=>{
   clear();
   setFilters(previous=>({...previous,[key]:value}));
 };
 const filtered=Object.keys(defaultFilters).some(key=>filters[key as keyof typeof filters]!==defaultFilters[key as keyof typeof filters]);
 const enter=(node:GraphNode,x:number,y:number)=>{setHovered(node.id);setPointer({x:Math.max(8,Math.min(x+14,window.innerWidth-268)),y:Math.max(8,Math.min(y+16,window.innerHeight-110))});};
 return <section className="admin-graph-section" aria-labelledby={`${graphId}-heading`} onKeyDown={event=>{if(event.key==="Escape"){event.stopPropagation();clear();}}} aria-busy={busy}>
  <div className="admin-chart-heading"><div><h2 id={`${graphId}-heading`}>Кто с кем общается</h2><p>Пользователи по внешнему кругу, групповые чаты — внутри</p></div><div className="admin-graph-totals"><span>{layout.users.length} {russianForm(layout.users.length,["пользователь","пользователя","пользователей"])}</span><span>{layout.groups.length} {russianForm(layout.groups.length,["группа","группы","групп"])}</span><span>{layout.links.length} {russianForm(layout.links.length,["связь","связи","связей"])}</span></div></div>
  <div className="admin-graph-toolbar">
   <div className="admin-graph-filters" role="group" aria-label="Фильтры графа">
    <label htmlFor={`${graphId}-query`}>Поиск
     <input id={`${graphId}-query`} type="search" value={filters.query} placeholder="Имя или группа" onChange={event=>changeFilter("query",event.target.value)}/>
    </label>
    {([
      ["status","Статус"],
      ["connections","Связи"],
      ["kind","Тип чатов"],
    ] as const).map(([field,label])=><label key={field} htmlFor={`${graphId}-${field}`}>{label}
     <select id={`${graphId}-${field}`} value={filters[field]} onChange={event=>changeFilter(field,event.target.value)}>
      {Object.entries(graphFilterOptions[field]).map(([value,label])=><option key={value} value={value}>{label}</option>)}
     </select>
    </label>)}
    <button type="button" className="notification-help-link admin-graph-reset" disabled={!filtered} onClick={()=>{clear();setFilters(defaultFilters);}}>Сбросить</button>
   </div>
   <div className="admin-graph-legend"><span><i className="user"/>Пользователь</span><span><i className="group"/>Группа</span><span><i className="membership"/>Участие без сообщений</span></div>
   <div className="admin-graph-zoom" role="group" aria-label="Масштаб графа"><button type="button" aria-label="Уменьшить граф" data-tooltip="Уменьшить граф" data-tooltip-align="right" disabled={zoom<=.75} onClick={()=>setZoom(value=>Math.max(.75,value-.25))}><Minus size={16} aria-hidden="true" /></button><button type="button" aria-label="Сбросить масштаб графа" data-tooltip="Сбросить масштаб" data-tooltip-align="right" onClick={()=>setZoom(1)}>{Math.round(zoom*100)}%</button><button type="button" aria-label="Увеличить граф" data-tooltip="Увеличить граф" data-tooltip-align="right" disabled={zoom>=2} onClick={()=>setZoom(value=>Math.min(2,value+.25))}><Plus size={16} aria-hidden="true" /></button></div></div>
  {busy?<p className="admin-empty" role="status">Загружаем связи…</p>:error?<p className="inline-error" role="alert">{error}</p>:data?<>
   {data.truncated?<p className="inline-error">Показана часть графа: достигнут предел выборки.</p>:null}
   {!layout.nodes.length?<p className="admin-empty">По выбранным фильтрам ничего не найдено.</p>:<div className="admin-graph-content"><div className="admin-graph-scroll" onScroll={()=>setHovered(null)}>
    <div className={`admin-graph-canvas${active?" has-active":""}`} style={{width:`min(${zoom*100}%, ${zoom*70}dvh)`,minWidth:Math.max(620,layout.users.length*19)*zoom,aspectRatio:"1"}} onClick={clear}>
     <svg viewBox={`0 0 ${layout.size} ${layout.size}`} aria-hidden="true" className="admin-graph-lines"><circle className="admin-graph-ring outer" cx={layout.center} cy={layout.center} r={layout.radius}/><circle className="admin-graph-ring inner" cx={layout.center} cy={layout.center} r={layout.radius*.5}/>{layout.links.map(link=>{const from=layout.positions.get(link.source)!,to=layout.positions.get(link.target)!,highlight=!!active&&(link.source===active||link.target===active);return <line key={link.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} className={`admin-graph-edge ${link.kind}${!link.messages?" membership":""}${highlight?" highlighted":""}`} style={{strokeWidth:Math.min(5,1+Math.log2(link.messages+1)*.45)}} data-source={link.source} data-target={link.target}/>;})}</svg>
     {layout.nodes.map(node=>{const point=layout.positions.get(node.id)!,related=!active||node.id===active||neighbors.has(node.id);return <button key={node.id} type="button" className={`admin-graph-node ${node.kind}${node.deactivatedAt?" deactivated":""}${node.id===chosen?.id?" selected":""}${node.id===active?" highlighted":""}${related?" related":""}`} style={{left:`${point.x/layout.size*100}%`,top:`${point.y/layout.size*100}%`}} aria-label={`${node.kind==="group"?"Группа":"Пользователь"}: ${node.name}${node.deactivatedAt?" · деактивирован":""}`} aria-pressed={node.id===chosen?.id} aria-describedby={node.id===hovered?`${graphId}-tooltip`:undefined} onClick={event=>{event.stopPropagation();setSelected(before=>before===node.id?null:node.id);}} onPointerEnter={event=>{if(event.pointerType==="mouse")enter(node,event.clientX,event.clientY);}} onPointerLeave={()=>setHovered(null)} onFocus={event=>{const box=event.currentTarget.getBoundingClientRect();enter(node,box.right,box.bottom);}} onBlur={()=>setHovered(null)}><Avatar node={node}/><span className="admin-graph-node-name">{node.name}</span></button>;})}
    </div>
   </div><aside className="admin-graph-detail" aria-label="Выбранный узел графа" aria-live="polite">{chosen?<><div className="admin-graph-selected-heading"><Avatar node={chosen}/><div><small>{chosen.kind==="group"?"Групповой чат":"Пользователь"}{chosen.archived?" · удалён":chosen.deactivatedAt?" · деактивирован":""}</small><h3>{chosen.name}</h3></div><button type="button" className="admin-graph-clear" aria-label="Снять выделение" data-tooltip="Снять выделение" data-tooltip-align="right" onClick={clear}><X aria-hidden="true" /></button></div><div className="admin-graph-selected-stats"><strong>{messageCount(chosen.messages)}</strong><span>{chosen.kind==="user"?"отправлено пользователем":"в сохранённой истории группы"}</span></div>{chosen.kind==="user"?<button type="button" className="admin-graph-profile-link" onClick={()=>onUser(chosen.id.slice(5))}>Открыть профиль →</button>:null}<h4>{chosen.kind==="group"?"Участники и авторы сообщений":"Собеседники и группы"}</h4>{chosenLinks.length?<ul className="admin-graph-neighbors">{chosenLinks.map(link=>{const peer=nodeMap.get(link.source===chosen.id?link.target:link.source)!;return <li key={link.id}><button type="button" onClick={()=>{setHovered(null);setSelected(peer.id);}}><Avatar node={peer}/><span><strong>{peer.name}</strong><small>{link.messages?messageCount(link.messages):"Участник без сообщений"}{link.kind==="group"&&link.messages&&!link.member?" · нет в текущем составе":""}</small></span></button></li>;})}</ul>:<p className="admin-empty">Переписок пока нет.</p>}</>:<div className="admin-graph-hint"><span aria-hidden="true"><MousePointerClick size={28} /></span><h3>Выберите пользователя или чат</h3><p>Наведите на аватарку, чтобы подсветить связи. Нажмите, чтобы закрепить выбор и посмотреть подробности.</p></div>}</aside></div>}
   <p className="admin-data-note">Связи построены по всей сохранённой истории, включая доступные сведения об удалённых сообщениях. Толщина линии отражает число сообщений; пунктир — текущее участие в группе без сообщений. В личной связи учитываются оба направления.</p>
  </>:null}
  {hoverNode&&!busy&&!error?createPortal(<div id={`${graphId}-tooltip`} role="tooltip" className="admin-graph-tooltip" style={{left:pointer.x,top:pointer.y}}><strong>{hoverNode.name}</strong><span>{hoverNode.kind==="group"?"Групповой чат":"Пользователь"} · {messageCount(hoverNode.messages)}</span><small>{activeLinks.length} {russianForm(activeLinks.length,["связь","связи","связей"])} · нажмите для выбора</small></div>,document.body):null}
 </section>;
}
