import { readFile, stat, writeFile } from 'node:fs/promises';
import { planRegistry, publicChannels, renderNode, validateRegistry } from './peer-registry/registry.mjs';

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (output, value) => writeFile(output, JSON.stringify(value, null, 2)+'\n', {mode:0o600,flag:'wx'});
const [command, file, ...args] = process.argv.slice(2);
try {
  const registry = await readJson(file);
  const {nodes,links} = validateRegistry(registry);
  if (command === 'check' && !args.length) {
    console.log(JSON.stringify({version:registry.version,nodes:nodes.size,links:links.size,publishedChannels:publicChannels(registry).length}));
  } else if (command === 'plan' && args.length === 1) {
    const next = await readJson(args[0]);
    console.log(JSON.stringify(planRegistry(registry, next), null, 2));
  } else if (command === 'map' && !args.length) {
    console.log(JSON.stringify({nodes:registry.nodes.map(({id,kind,status,retirement})=>({id,kind,status,retirement})), links:registry.links.map(({from,to,transport})=>({from,to,transport})),channels:publicChannels(registry).map(({id,alias})=>({id,alias}))},null,2));
  } else if (command === 'channels' && !args.length) {
    console.log(JSON.stringify(publicChannels(registry)));
  } else if (command === 'state' && args.length === 1) {
    const node=nodes.get(args[0]);
    if (!node) throw Error('Unknown installation');
    console.log(`TM_INSTALLATION_STATE=${node.status}`);
  } else if (command === 'render' && args.length === 3) {
    const [id,secretFile,output] = args;
    if ((await stat(secretFile)).mode & 0o077) throw Error('Secret file must not be accessible to group or other users');
    await writeJson(output, renderNode(registry, await readJson(secretFile), id));
    console.log(`Rendered ${id} to a new private file`);
  } else {
    throw Error('Usage: peer-registry.mjs check|map|channels REGISTRY | state REGISTRY NODE | plan CURRENT NEXT | render REGISTRY NODE SECRETS OUTPUT');
  }
} catch (error) {
  // JSON parser diagnostics can contain the malformed file's contents.
  console.error(error instanceof SyntaxError ? 'Invalid JSON in registry or secrets' : error.message);
  process.exitCode = 1;
}
