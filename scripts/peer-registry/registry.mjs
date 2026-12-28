import {isIP} from 'node:net';

const idPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const refPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const stages = ['joining', 'active', 'draining', 'retired'];
const transports = ['exchange', 'direct', 'ymq'];

function requireValue(valid, message) {
  if (!valid) throw Error(message);
}
function https(value, origin = false) {
  try {
    const url = new URL(value);
    return typeof value === 'string' && url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && (!origin || value === url.origin);
  } catch { return false; }
}
const safeSequence = value => Number.isSafeInteger(value) && value >= 0;
const checkpoint = value => typeof value === 'string' && /^\d{1,20}$/.test(value) && BigInt(value) <= 18446744073709551615n;
const hasRef = value => typeof value === 'string' && refPattern.test(value);
const linkId = link => `${link.from}:${link.to}:${link.transport}`;
const operational = node => node.status !== 'retired';

export function validateRegistry(registry) {
  requireValue(registry?.version === 1 && Array.isArray(registry.nodes) && Array.isArray(registry.links) && Array.isArray(registry.channels), 'Expected peer registry version 1');
  const nodes = new Map();
  for (const node of registry.nodes) {
    requireValue(node && idPattern.test(node.id || '') && !nodes.has(node.id), 'Invalid or duplicate installation ID');
    requireValue(['vps','cloud'].includes(node.kind) && stages.includes(node.status), `Invalid kind or lifecycle for ${node.id}`);
    requireValue(https(node.apiOrigin, true), `Invalid API origin for ${node.id}`);
    if (node.privateIP !== undefined) requireValue(isIP(node.privateIP), `Invalid private address for ${node.id}`);
    if (node.kind === 'cloud') requireValue(https(node.exchangeUrl), `Missing HTTPS exchange endpoint for ${node.id}`);
    if (node.idlePollMs !== undefined) requireValue(Number.isSafeInteger(node.idlePollMs) && node.idlePollMs > 0, `Invalid polling interval for ${node.id}`);
    if (node.status === 'retired') requireValue(['drained','unreachable'].includes(node.retirement), `Retirement of ${node.id} needs a delivery outcome`);
    for (const field of ['inboxRef','inboxArnRef','brokerRef','proxyRef']) {
      if (node[field] !== undefined) requireValue(hasRef(node[field]), `Invalid ${field} for ${node.id}`);
    }
    nodes.set(node.id, node);
  }
  const hubs = [...nodes.values()].filter(node=>node.kind === 'cloud' && operational(node));
  requireValue(hubs.length === 1, 'Expected exactly one operational cloud journal');
  const links = new Map();
  for (const link of registry.links) {
    const from = nodes.get(link.from), to = nodes.get(link.to);
    const id = linkId(link);
    requireValue(from && to && from !== to && operational(from) && operational(to), `Link ${id} references a missing, retired or identical node`);
    requireValue(transports.includes(link.transport) && !links.has(id), `Invalid or duplicate link ${id}`);
    if (link.mqttRef !== undefined) {
      const supported = (link.transport === 'ymq' && to.id === 'vps-1') || (link.transport === 'direct' && to.id === 'vps-2');
      requireValue(supported && from.kind === 'cloud' && from.id === 'yandex-1' && hasRef(link.mqttRef), 'Invalid MQTT route');
    }
    if (link.transport === 'exchange') {
      requireValue(from.kind === 'vps' && to.kind === 'cloud' && hasRef(link.keyRef), `Invalid cloud exchange ${id}`);
    } else if (link.transport === 'direct') {
      requireValue(to.kind === 'vps' && hasRef(link.keyRef), `Invalid direct push ${id}`);
      if (from.kind === 'vps') requireValue(to.privateIP && safeSequence(link.start?.native) && safeSequence(link.start?.rows), `Private direct link ${id} needs an IP and both local checkpoints`);
      else requireValue(checkpoint(link.bootstrapCursor), `Cloud target ${id} needs its own journal cursor`);
    } else {
      requireValue(hasRef(from.brokerRef) && hasRef(to.inboxRef) && from.kind !== to.kind, `Missing broker or inbox for ${id}`);
      if (from.kind === 'cloud' && link.bootstrapCursor !== undefined) requireValue(checkpoint(link.bootstrapCursor), `Invalid cloud target cursor for ${id}`);
      if (link.direct !== undefined) requireValue(from.kind === 'vps' && https(link.direct.url) && hasRef(link.direct.keyRef), `Invalid HTTPS accelerator for ${id}`);
    }
    links.set(id, link);
  }
  for (const node of nodes.values()) {
    if (!operational(node) || node.kind !== 'vps') continue;
    requireValue(links.has(`${node.id}:${hubs[0].id}:exchange`), `Missing durable exchange for ${node.id}`);
    const inbox = [...links.values()].some(link => link.to === node.id && link.transport === 'ymq');
    const outbox = [...links.values()].some(link => link.from === node.id && link.transport === 'ymq');
    requireValue(inbox === outbox && (!inbox || hasRef(node.inboxRef)), `Queue listener and producer must be paired for ${node.id}`);
  }
  for (const link of links.values()) {
    if (link.transport === 'ymq' && nodes.get(link.to).kind === 'cloud') {
      requireValue(hasRef(nodes.get(link.to).inboxArnRef), `Cloud queue receiver ${link.to} needs an inbox ARN reference`);
    }
    if (link.transport === 'direct') requireValue(!links.has(`${link.from}:${link.to}:ymq`), `Duplicate direct and queue delivery for ${link.from}:${link.to}`);
  }
  const ids = new Set();
  for (const channel of registry.channels) {
    requireValue(channel && idPattern.test(channel.id || '') && channel.id !== 'auto' && !ids.has(channel.id), 'Invalid or duplicate channel ID');
    requireValue(https(channel.origin, true) && typeof channel.name === 'string' && channel.name.length <= 64 && channel.name.length > 0 && idPattern.test(channel.alias || ''), `Invalid public channel ${channel.id}`);
    requireValue(typeof channel.enabled === 'boolean' && (channel.id === 'default' || nodes.has(channel.node)), `Invalid channel target for ${channel.id}`);
    if (channel.gateway !== undefined) requireValue(https(channel.gateway, true), `Invalid public gateway for ${channel.id}`);
    ids.add(channel.id);
  }
  requireValue(registry.channels.some(channel=>channel.id==='default' && channel.enabled), 'Missing default DNS channel');
  requireValue(registry.channels.filter(channel=>channel.enabled && (channel.id==='default'||nodes.get(channel.node).status==='active')).length <= 32, 'At most 32 public channels may be active at once');
  if (registry.telemetryAckPeer !== undefined) requireValue(nodes.get(registry.telemetryAckPeer)?.kind === 'vps', 'Unknown telemetry acknowledgement peer');
  return {nodes, links};
}

export function publicChannels(registry) {
  const {nodes} = validateRegistry(registry);
  return registry.channels.filter(channel => channel.enabled && (channel.id === 'default' || nodes.get(channel.node).status === 'active'))
    .map(({id, name, alias, origin, gateway, voice}) => ({id, name, alias, origin, ...(gateway ? {gateway} : {}), ...(voice === true ? {voice:true} : {})}));
}

function requireSecret(secrets, ref) {
  requireValue(Object.hasOwn(secrets, ref), `Missing secret reference ${ref}`);
  return secrets[ref];
}
function key(secrets, ref) {
  const value = requireSecret(secrets, ref);
  requireValue(typeof value === 'string' && value.length >= 32 && value.length <= 256, `Invalid peer key at ${ref}`);
  return value;
}
function assembleBroker(secrets, node) {
  const value = requireSecret(secrets, node.brokerRef);
  requireValue(value?.provider === 'ymq' && https(value.endpoint, true) && typeof value.region === 'string' && typeof value.credentials?.accessKeyId === 'string' && typeof value.credentials?.secretAccessKey === 'string', `Invalid broker config for ${node.id}`);
  return {enabled:true, provider:value.provider, endpoint:value.endpoint, region:value.region, credentials:value.credentials, ...(value.bootstrapCursor !== undefined ? {bootstrapCursor:value.bootstrapCursor} : {})};
}
function inbox(secrets, node) {
  const value = requireSecret(secrets, node.inboxRef);
  requireValue(https(value), `Invalid queue URL for ${node.id}`);
  return value;
}

export function renderNode(registry, secrets, id) {
  const {nodes, links} = validateRegistry(registry);
  const node = nodes.get(id);
  requireValue(node && operational(node), 'Only operational installations can be rendered');
  const incoming = [...links.values()].filter(link => link.to === id);
  const outgoing = [...links.values()].filter(link => link.from === id);
  const target = link => nodes.get(link.to);
  function mqttSettings(link) {
    let mqtt;
    if (link.mqttRef) {
      const value = requireSecret(secrets, link.mqttRef);
      requireValue(/^[a-z0-9.-]+\.emqxsl\.com$/.test(value.host) && value.port === 8883 &&
        typeof value.username === 'string' && value.username && typeof value.password === 'string' && value.password.length >= 16 &&
        /^[a-f0-9]{64}$/.test(value.key), 'Invalid EMQX configuration');
      const {host, port, username, password, key: encryptionKey} = value;
      mqtt = {host, port, username, password, key: encryptionKey};
    }
    return mqtt ? {mqtt} : {};
  }
  function queueTarget(link) {
    return {installationId:link.to, address:inbox(secrets,target(link)), ...(link.bootstrapCursor !== undefined ? {bootstrapCursor:link.bootstrapCursor} : {}),
      ...mqttSettings(link),
      ...(link.direct ? {direct:{url:link.direct.url,secret:key(secrets,link.direct.keyRef)}} : {})};
  }
  if (node.kind === 'cloud') {
    const targets = outgoing.filter(link=>link.transport !== 'exchange').map(link=>link.transport === 'ymq' ? queueTarget(link) : {
      installationId:link.to, bootstrapCursor:link.bootstrapCursor,
      ...mqttSettings(link),
      direct:{url:target(link).apiOrigin+'/api/internal/replication/push',secret:key(secrets,link.keyRef)},
    });
    const peers = Object.fromEntries(incoming.filter(link=>link.transport === 'exchange').map(link=>[link.from,key(secrets,link.keyRef)]));
    requireValue(new Set(Object.values(peers)).size === Object.keys(peers).length, 'Cloud exchange keys must be distinct');
    const receivesQueue = incoming.some(link=>link.transport === 'ymq');
    const inboxArn = receivesQueue ? requireSecret(secrets,node.inboxArnRef) : undefined;
    requireValue(!receivesQueue || typeof inboxArn === 'string' && /^yrn:yc:ymq:[a-z0-9-]+:[a-z0-9]+:[a-zA-Z0-9_-]+(?:\.fifo)?$/.test(inboxArn), `Invalid queue ARN for ${id}`);
    const recoveryPeers = Object.fromEntries(Object.keys(peers).map(peer => [
      peer, [...new Set([nodes.get(peer).apiOrigin, ...registry.channels.filter(channel => channel.enabled && channel.node === peer).map(channel => channel.origin)])],
    ]));
    return { TM_INSTALLATION_ID:id, TM_INSTALLATION_STATE:node.status, TM_REPLICATION_PEERS:JSON.stringify(peers), TM_RECOVERY_PEERS:JSON.stringify(recoveryPeers), TM_TELEMETRY_ACK_PEER:nodes.get(registry.telemetryAckPeer)?.status === 'retired' ? '' : registry.telemetryAckPeer || '',
      TM_BUS_CONFIG:JSON.stringify({...assembleBroker(secrets,node),...(inboxArn ? {inboxArn} : {}),targets}) };
  }
  const exchange = outgoing.find(link=>link.transport === 'exchange');
  const peers = new Map();
  for (const link of incoming.filter(link => link.mqttRef && link.transport === 'ymq')) {
    const {localToken} = requireSecret(secrets, link.mqttRef);
    requireValue(/^[a-f0-9]{64}$/.test(localToken), 'Missing local MQTT receiver credential');
    peers.set(link.from, {installationId:link.from, incomingSecret:localToken});
  }
  for (const link of incoming.filter(link=>link.transport === 'direct')) peers.set(link.from,{installationId:link.from,incomingSecret:key(secrets,link.keyRef)});
  for (const link of outgoing.filter(link=>link.transport === 'direct')) peers.set(link.to,{
    ...peers.get(link.to), installationId:link.to, ip:target(link).privateIP, url:target(link).apiOrigin+'/api/internal/replication/push',
    outgoingSecret:key(secrets,link.keyRef),start:link.start,
  });
  const incomingSecrets = [...peers.values()].flatMap(peer=>peer.incomingSecret ? [peer.incomingSecret] : []);
  requireValue(new Set(incomingSecrets).size === incomingSecrets.length, 'Direct receiver keys must be distinct');
  const queueLinks=outgoing.filter(link=>link.transport === 'ymq');
  return {installationId:id,peerId:exchange.to,url:target(exchange).exchangeUrl,secret:key(secrets,exchange.keyRef),relay:true,
    ...(node.bootstrapFile ? {bootstrapFile:node.bootstrapFile} : {}), ...(node.idlePollMs ? {idlePollMs:node.idlePollMs} : {}),
    ...(node.proxyRef ? {httpsProxy:requireSecret(secrets,node.proxyRef)} : {}),
    ...(queueLinks.length ? {bus:{...assembleBroker(secrets,node),inbox:inbox(secrets,node),targets:queueLinks.map(queueTarget)}} : {}),
    fastPeers:[...peers.values()]};
}

export function planRegistry(previous, next) {
  const old = validateRegistry(previous), upcoming = validateRegistry(next);
  const events = [];
  for (const node of old.nodes.values()) {
    const future = upcoming.nodes.get(node.id);
    requireValue(future, `Keep ${node.id} in registry history as retired`);
    requireValue(node.kind === future.kind, `Installation kind is immutable for ${node.id}`);
    requireValue(node.status !== 'retired' || future.status === 'retired', `Retired ID ${node.id} cannot be reused`);
    if (node.apiOrigin !== future.apiOrigin || node.privateIP !== future.privateIP || node.exchangeUrl !== future.exchangeUrl || node.inboxRef !== future.inboxRef || node.inboxArnRef !== future.inboxArnRef || node.brokerRef !== future.brokerRef || node.proxyRef !== future.proxyRef || node.idlePollMs !== future.idlePollMs || node.bootstrapFile !== future.bootstrapFile) events.push({action:'update-node',node:node.id});
    if (node.status !== future.status) {
      const valid = node.status === 'joining' && ['active','draining','retired'].includes(future.status) || node.status === 'active' && future.status === 'draining' || node.status === 'draining' && future.status === 'retired';
      requireValue(valid, `Illegal lifecycle transition for ${node.id}: ${node.status} → ${future.status}`);
      events.push({action:future.status,node:node.id,...(future.status === 'retired' ? {outcome:future.retirement} : {})});
    }
  }
  for (const node of upcoming.nodes.values()) if (!old.nodes.has(node.id)) {
    requireValue(node.status === 'joining', `New node ${node.id} must enter as joining`);
    events.push({action:'join',node:node.id});
  }
  for (const [id, link] of upcoming.links) {
    if (!old.links.has(id)) {
      requireValue(upcoming.nodes.get(link.from).kind!=='cloud'||checkpoint(link.bootstrapCursor), `New cloud target ${id} needs the cursor from its snapshot`);
      events.push({action:'add-link',link:id});
    }
    else if (JSON.stringify(old.links.get(id)) !== JSON.stringify(link)) events.push({action:'update-link',link:id});
  }
  for (const id of old.links.keys()) if (!upcoming.links.has(id)) events.push({action:'remove-link',link:id});
  const before = new Map(publicChannels(previous).map(channel=>[channel.id,channel]));
  const after = new Map(publicChannels(next).map(channel=>[channel.id,channel]));
  return {events,channels:{
    added:[...after.keys()].filter(id=>!before.has(id)),
    removed:[...before.keys()].filter(id=>!after.has(id)),
    updated:[...after.keys()].filter(id=>before.has(id) && JSON.stringify(before.get(id))!==JSON.stringify(after.get(id))),
  }};
}
