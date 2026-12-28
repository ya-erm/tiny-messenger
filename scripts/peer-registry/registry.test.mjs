import test from 'node:test';
import assert from 'node:assert/strict';
import { planRegistry, publicChannels, renderNode, validateRegistry } from './registry.mjs';

const vps = (id, status='active') => ({id,kind:'vps',status,apiOrigin:`https://${id}.example`,privateIP:`100.100.100.${id.at(-1)}`});
const hub = {id:'cloud', kind:'cloud', status:'active', apiOrigin:'https://cloud.example',exchangeUrl:'https://exchange.example/api/internal/replication/exchange',brokerRef:'broker'};
const exchange = from => ({from,to:'cloud',transport:'exchange',keyRef:`exchange.${from}`});
const channel = node => ({id:node, node, origin:`https://${node}.example`, alias:node, name:node, enabled:true});
const direct = (from,to)=>({from,to,transport:'direct',keyRef:`push.${from}.${to}`,...(from==='cloud'?{bootstrapCursor:'17'}:{start:{native:3,rows:4}})});
const fixture = {version:1,nodes:[vps('vps-1'),vps('vps-2'),hub],links:[exchange('vps-1'),exchange('vps-2'),direct('vps-1','vps-2'),direct('vps-2','vps-1'),direct('cloud','vps-1'),direct('cloud','vps-2')],channels:[{id:'default',origin:'https://default.example',name:'Default',alias:'default',enabled:true},channel('vps-1'),channel('vps-2')]};
const secrets = registry => Object.fromEntries([...registry.links.map((link,index)=>[link.keyRef,String(index+1).repeat(40)]),['broker',{provider:'ymq',endpoint:'https://broker.example',region:'test',credentials:{accessKeyId:'test',secretAccessKey:'test'}}]]);

test('a joining replacement has distinct keys and cursors; archiving removes its predecessor’s access', () => {
  const joining = structuredClone(fixture);
  joining.nodes.push(vps('vps-3','joining'));
  joining.links.push(exchange('vps-3'),direct('cloud','vps-3'),direct('vps-3','vps-1'),direct('vps-1','vps-3'));
  joining.channels.push(channel('vps-3'));
  assert.ok(planRegistry(fixture,joining).events.some(event=>event.action==='join'&&event.node==='vps-3'));
  assert.ok(!publicChannels(joining).some(channel=>channel.id==='vps-3'));
  const primary = renderNode(joining,secrets(joining),'vps-1');
  assert.deepEqual(primary.fastPeers.map(peer=>peer.installationId),['vps-2','cloud','vps-3']);
  assert.notEqual(primary.fastPeers[0].incomingSecret,primary.fastPeers[2].incomingSecret);
  const replacement = structuredClone(joining);
  replacement.nodes.find(node=>node.id==='vps-2').status='draining';
  replacement.nodes.find(node=>node.id==='vps-3').status='active';
  assert.deepEqual(planRegistry(joining,replacement).channels,{added:['vps-3'],removed:['vps-2'],updated:[]});
  assert.ok(JSON.parse(renderNode(replacement,secrets(replacement),'cloud').TM_REPLICATION_PEERS)['vps-2']);
  const retired = structuredClone(replacement);
  Object.assign(retired.nodes.find(node=>node.id==='vps-2'),{status:'retired',retirement:'unreachable'});
  retired.links=retired.links.filter(link=>link.from!=='vps-2'&&link.to!=='vps-2');
  assert.ok(planRegistry(replacement,retired).events.some(event=>event.action==='retired'&&event.outcome==='unreachable'));
  const cloud=renderNode(retired,secrets(retired),'cloud');
  assert.deepEqual(Object.keys(JSON.parse(cloud.TM_REPLICATION_PEERS)),['vps-1','vps-3']);
  assert.deepEqual(JSON.parse(cloud.TM_BUS_CONFIG).targets.map(target=>[target.installationId,target.bootstrapCursor]),[['vps-1','17'],['vps-3','17']]);
  assert.throws(()=>renderNode(retired,secrets(retired),'vps-2'));
  assert.throws(()=>planRegistry(retired,replacement),/cannot be reused/);
});

test('topology checks reject unsafe transitions and missing checkpoints', () => {
  const removed = structuredClone(fixture);
  removed.nodes=removed.nodes.filter(node=>node.id!=='vps-2');
  removed.links=removed.links.filter(link=>link.from!=='vps-2'&&link.to!=='vps-2');
  removed.channels=removed.channels.filter(channel=>channel.node!=='vps-2');
  assert.throws(()=>planRegistry(fixture,removed),/Keep vps-2 in registry history/);
  const duplicate = structuredClone(fixture);
  duplicate.links.push({...duplicate.links[0]});
  assert.throws(()=>validateRegistry(duplicate),/duplicate link/);
  const noCursor=structuredClone(fixture);
  delete noCursor.links.find(link=>link.from==='cloud').bootstrapCursor;
  assert.throws(()=>validateRegistry(noCursor),/own journal cursor/);
  const noExchange=structuredClone(fixture);
  noExchange.links=noExchange.links.filter(link=>!(link.from==='vps-2'&&link.to==='cloud'));
  assert.throws(()=>validateRegistry(noExchange),/durable exchange/);
});

test('the cloud queue receiver gets the source ARN from a private reference', () => {
  const withQueue = structuredClone(fixture);
  const cloud = withQueue.nodes.find(node => node.kind === 'cloud');
  cloud.inboxRef = 'cloud-inbox';
  const primary = withQueue.nodes.find(node => node.id === 'vps-1');
  primary.inboxRef = 'vps-inbox';
  primary.brokerRef = 'broker';
  withQueue.links = withQueue.links.filter(link => !(link.from === 'cloud' && link.to === 'vps-1'));
  withQueue.links.push({from:'vps-1', to:'cloud', transport:'ymq'}, {from:'cloud', to:'vps-1', transport:'ymq'});
  assert.throws(() => validateRegistry(withQueue), /needs an inbox ARN/);
  cloud.inboxArnRef = 'cloud-inbox-arn';
  const config = {...secrets(withQueue), 'cloud-inbox':'https://queue.example/cloud', 'vps-inbox':'https://queue.example/vps'};
  assert.throws(() => renderNode(withQueue, config, 'cloud'), /Missing secret reference/);
  config['cloud-inbox-arn'] = 'yrn:yc:ymq:test-1:account123:cloud-inbox';
  assert.equal(JSON.parse(renderNode(withQueue, config, 'cloud').TM_BUS_CONFIG).inboxArn, config['cloud-inbox-arn']);
  withQueue.links.at(-1).mqttRef = 'emqx';
  assert.throws(() => validateRegistry(withQueue), /Invalid MQTT/);
  cloud.id = 'yandex-1';
  for (const link of withQueue.links) {
    if (link.to === 'cloud') link.to = cloud.id;
    if (link.from === 'cloud') link.from = cloud.id;
  }
  config.emqx = {host:'test.emqxsl.com',port:8883,username:'mqtt',password:'x'.repeat(32),key:'a'.repeat(64),localToken:'b'.repeat(64)};
  const target = JSON.parse(renderNode(withQueue, config, cloud.id).TM_BUS_CONFIG).targets.find(t => t.installationId === primary.id);
  assert.equal(target.address, config['vps-inbox']);
  assert.equal(target.mqtt.key, config.emqx.key);
  assert.equal(target.mqtt.localToken, undefined);
  const receiver = renderNode(withQueue, config, primary.id);
  assert.equal(receiver.fastPeers.find(p => p.installationId === cloud.id).incomingSecret, config.emqx.localToken);
  assert.equal(JSON.stringify(receiver).includes(config.emqx.password), false);
  const backup = withQueue.links.find(l => l.from === cloud.id && l.to === 'vps-2');
  const before = renderNode(withQueue, config, 'vps-2');
  backup.mqttRef = 'emqx2';
  config.emqx2 = {...config.emqx, key:'c'.repeat(64)};
  delete config.emqx2.localToken;
  const other = JSON.parse(renderNode(withQueue, config, cloud.id).TM_BUS_CONFIG).targets.find(t => t.installationId === 'vps-2');
  assert.equal(other.direct.secret, config[backup.keyRef]);
  assert.equal(other.mqtt.key, config.emqx2.key);
  assert.equal(other.address, undefined);
  assert.deepEqual(renderNode(withQueue, config, 'vps-2'), before);
});
