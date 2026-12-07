import { publicAvatarUrl } from "@/lib/names";
import {projectAdminRow,type AdminRow} from "./data";
export interface GraphNode {id:string;kind:"user"|"group";name:string;avatarUrl:string|null;avatarBackground:string|null;messages:number;archived?:boolean;deactivatedAt?:string|null}
export interface GraphLink {id:string;source:string;target:string;kind:"direct"|"group";messages:number;lastMessageAt:string|null;member?:boolean}
export interface GraphData {nodes:GraphNode[];links:GraphLink[];truncated:boolean;generatedAt:string}
const messageBuckets=new Set(["Message","GroupMessage","rows:Message","rows:GroupMessage","operations","states"]);
export function summarizeGraph(users:any[],records:AdminRow[],groups:any[]):GraphData {
 const nodes=new Map<string,GraphNode>(),links=new Map<string,GraphLink>(),messages=new Map<string,AdminRow>();
 for(const user of users)nodes.set("user:"+user.id,{id:"user:"+user.id,kind:"user",name:user.name,avatarUrl:user.avatarUrl?publicAvatarUrl(user.avatarUrl):null,avatarBackground:user.avatarBackground||null,messages:0,deactivatedAt:user.deactivatedAt||null});
 for(const value of groups){const group=value.data||value,archived=!!value.deletedVersion&&(!value.aliveVersion||value.deletedVersion>=value.aliveVersion);if(!group.id)continue;nodes.set("group:"+group.id,{id:"group:"+group.id,kind:"group",name:group.name||"Группа без профиля",avatarUrl:group.avatarUrl?publicAvatarUrl(group.avatarUrl):null,avatarBackground:group.avatarBackground||null,messages:0,...(archived?{archived:true}:{})});}
 function groupNode(id:string){const key="group:"+id;if(!nodes.has(key))nodes.set(key,{id:key,kind:"group",name:"Группа без профиля",avatarUrl:null,avatarBackground:null,messages:0});return key;}
 function link(source:string,target:string,kind:"direct"|"group"){if(source===target||!nodes.has(source)||!nodes.has(target))return;const pair=kind==="direct"?[source,target].sort():[source,target],id=pair.join("|");let edge=links.get(id);if(!edge){edge={id,source:pair[0],target:pair[1],kind,messages:0,lastMessageAt:null,...(kind==="group"?{member:false}:{})};links.set(id,edge);}return edge;}
 for(const row of records){
  if(messageBuckets.has(row.bucket)&&row.id&&row.fromUserId&&row.at&&Number.isFinite(Date.parse(row.at))&&(row.bucket!=="operations"||row.opType==="message.create"))messages.set((row.groupId?"g:":"m:")+row.id,row);
  if(["GroupMember","rows:GroupMember"].includes(row.bucket)&&row.groupId&&row.userId&&(!row.deletedVersion||!!row.aliveVersion&&row.deletedVersion<row.aliveVersion)){const edge=link("user:"+row.userId,groupNode(row.groupId),"group");if(edge&&!nodes.get(edge.target)?.archived)edge.member=true;}
 }
 for(const row of messages.values()){
  const sender="user:"+row.fromUserId;if(!nodes.has(sender))continue;
  const edge=row.groupId?link(sender,groupNode(row.groupId),"group"):row.toUserId?link(sender,"user:"+row.toUserId,"direct"):undefined;
  if(!edge)continue;edge.messages++;if(!edge.lastMessageAt||row.at!>edge.lastMessageAt)edge.lastMessageAt=row.at!;
  nodes.get(sender)!.messages++;if(row.groupId)nodes.get(edge.target)!.messages++;
 }
 const orderedNodes=[...nodes.values()].sort((a,b)=>a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id)),orderedLinks=[...links.values()].filter(edge=>edge.messages||edge.member).sort((a,b)=>b.messages-a.messages||a.id.localeCompare(b.id)),truncated=orderedNodes.length>1000||orderedLinks.length>5000;
 const visibleNodes=orderedNodes.slice(0,1000),ids=new Set(visibleNodes.map(node=>node.id));
 return{nodes:visibleNodes,links:orderedLinks.filter(edge=>ids.has(edge.source)&&ids.has(edge.target)).slice(0,5000),truncated,generatedAt:new Date().toISOString()};
}
export async function adminGraph(tx:any):Promise<GraphData>{
 const users=await tx.scan("users",501);let records:AdminRow[]=[],truncated=users.length>500;
 if(tx.adminRows){records=await tx.adminRows();truncated ||= records.length>=20001;}
 else for(const bucket of ["rows:Message","rows:GroupMessage","operations","states","rows:GroupMember"]){const entries=await tx.scanEntries(bucket,20001);truncated ||= entries.length>=20001;records.push(...entries.map((entry:any)=>projectAdminRow(bucket,entry.value,entry.key)));}
 const groups=tx.graphGroups?await tx.graphGroups():await tx.scan("rows:Group",501);truncated ||= groups.length>500;
 const result=summarizeGraph(users.slice(0,500),records,groups.slice(0,500));return{...result,truncated:result.truncated||truncated};
}
