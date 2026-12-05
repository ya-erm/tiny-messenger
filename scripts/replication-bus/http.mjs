import {Agent, request} from "node:https";
import {isIP} from "node:net";
import {Readable} from "node:stream";

// Only replication requests opt into this CONNECT proxy. TLS is still
// negotiated with the original Yandex host and verified by Node.
const agents = new Map();
export function replicationFetch(proxy) {
  if (!proxy) return fetch;
  const address = new URL(proxy);
  if (address.protocol !== "http:" || address.username || address.password || address.pathname !== "/" || address.search || address.hash) {
    throw Error("Invalid replication proxy address");
  }
  let agent = agents.get(address.href);
  if (!agent) {
    agent = new Agent({keepAlive:true,maxSockets:4,proxyEnv:{HTTPS_PROXY:address.href,NO_PROXY:""}});
    agents.set(address.href, agent);
  }
  return httpsFetch(agent);
}

export function directReplicationFetch(ip) {
  const family = isIP(ip);
  if (!family) throw Error("Invalid direct replication address");
  const key = "direct:" + ip;
  let agent = agents.get(key);
  if (!agent) {
    agent = new Agent({
      keepAlive:true,
      maxSockets:2,
      lookup(_hostname, options, done) {
        if (options.all) done(null, [{address:ip,family}]);
        else done(null, ip, family);
      },
    });
    agents.set(key, agent);
  }
  return httpsFetch(agent);
}

function httpsFetch(agent) {
  return async (input, options={}) => {
    const target = new URL(input);
    if (target.protocol !== "https:" || target.username || target.password) throw Error("Replication requires HTTPS");
    const headers = new Headers(options.headers);
    if (options.body && !headers.has("content-length")) headers.set("content-length", String(Buffer.byteLength(options.body)));
    return new Promise((resolve,reject) => {
      const outgoing = request(target, {method:options.method, headers:Object.fromEntries(headers), signal:options.signal, agent}, incoming => {
        const status = incoming.statusCode;
        if (status>=300 && status<400 && options.redirect==="error") {
          incoming.destroy(); reject(Error("Unexpected replication redirect")); return;
        }
        const responseHeaders = new Headers();
        for (let i=0;i<incoming.rawHeaders.length;i+=2) responseHeaders.append(incoming.rawHeaders[i],incoming.rawHeaders[i+1]);
        const noBody = options.method==="HEAD" || [204,205,304].includes(status);
        if(noBody) incoming.resume();
        resolve(new Response(noBody ? null : Readable.toWeb(incoming), {status,headers:responseHeaders}));
      });
      outgoing.on("error", reject);
      outgoing.end(options.body);
    });
  };
}
