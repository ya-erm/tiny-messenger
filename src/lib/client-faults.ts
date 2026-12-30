// Only fixed categories and timestamps are allowed. Do not serialize URLs,
// exception messages, request payloads or stack traces.
export const faultKinds = ["runtime","promise","websocket","api","attachment","network","worker"] as const;
export type FaultKind = typeof faultKinds[number];
export function collectFaults() {
  const queue: {kind:FaultKind; at:string}[] = [];
  function add(kind:FaultKind) {
    if (queue.length < 25) queue.push({kind,at:new Date().toISOString()});
  }
  const error = () => add("runtime");
  const rejected = () => add("promise");
  const fault = (event:Event) => {
    const kind = (event as CustomEvent).detail;
    if (faultKinds.includes(kind)) add(kind);
  };
  window.addEventListener("error",error);
  window.addEventListener("unhandledrejection",rejected);
  window.addEventListener("tm-client-fault",fault);
  return {take:()=>queue.splice(0),stop(){
    window.removeEventListener("error",error);
    window.removeEventListener("unhandledrejection",rejected);
    window.removeEventListener("tm-client-fault",fault);
  }};
}

export function safeFaults(value:unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0,25).flatMap(item=>{
    if (!item || !faultKinds.includes(item.kind) || typeof item.at !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(item.at) ||
        !(Math.abs(Date.now()-Date.parse(item.at))<86400000)) return [];
    return [{kind:item.kind as FaultKind,at:item.at as string}];
  });
}
