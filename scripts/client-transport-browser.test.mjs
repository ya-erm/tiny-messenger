import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{createRequire}from'node:module';
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_PACKAGE||'playwright');
const ts=require('typescript');
const source=await readFile(new URL('../src/lib/client-transport.ts',import.meta.url),'utf8'),code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replaceAll('process.env.NEXT_PUBLIC_STATIC_CLIENT','false').replaceAll('process.env.NEXT_PUBLIC_CLOUD_API_ORIGIN','"https://fallback.example"').replaceAll('process.env.NEXT_PUBLIC_VPS_MIRROR_HOST','"mirror.example"').replaceAll('process.env.NEXT_PUBLIC_API_CHANNELS','""').replaceAll('process.env.NEXT_PUBLIC_VM2_CHANNEL','"0"');
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{const context=await browser.newContext({serviceWorkers:'block'});await context.route('https://client.example/**',route=>route.fulfill({contentType:new URL(route.request().url()).pathname.endsWith('.mjs')?'text/javascript':'text/html',body:new URL(route.request().url()).pathname.endsWith('.mjs')?code:'<title>Transport checks</title>'}));const page=await context.newPage();await page.goto('https://client.example/');const proof=await page.evaluate(async()=>{
 const t=await import('/transport.mjs'),bad=new Set(),unauthorized=new Set(),calls=[],delay={'default':45,'vps-1':35,'yandex-1':65,'vps-direct':6};let lost=false,customCloudUnavailable=false;
 const check=(v,m)=>{if(!v)throw Error(m)};localStorage.setItem('tiny-messenger:v1:token','synthetic-token');
 window.fetch=async(url,init={})=>{const u=new URL(String(url)),channel=t.API_CHANNELS.find(c=>c.origin===u.origin)?.id||'yandex-1';calls.push({channel,path:u.pathname,body:init.body});if(customCloudUnavailable&&u.origin===t.API_CHANNELS.find(c=>c.id==='yandex-1').origin)throw new TypeError('custom cloud domain unavailable');await new Promise(r=>setTimeout(r,delay[channel]));if(bad.has(channel))throw new TypeError('unreachable');if(unauthorized.has(channel))return new Response(JSON.stringify({ok:false,error:{code:'invalid_token'}}),{status:401});if(lost&&u.pathname==='/api/mutations'){lost=false;throw new TypeError('lost successful response')};return new Response(JSON.stringify({ok:true,data:{installationId:channel==='yandex-1'?'yandex-1':'vps-1'}}),{headers:{'X-TM-Installation-Id':channel==='yandex-1'?'yandex-1':'vps-1'}});};
 t.chooseChannel('auto');await t.fetchChannel('/api/sync',{method:'POST',body:'{}'});check(t.selectedChannel()==='vps-direct','auto chooses fastest');bad.add('vps-direct');await t.fetchChannel('/api/sync',{method:'POST',body:'{}'});check(t.selectedChannel()==='vps-1','read falls back');
 t.chooseChannel('vps-direct');let rejected=false;const count=calls.length;try{await t.fetchChannel('/api/sync',{method:'POST',body:'{}'})}catch{rejected=true}check(rejected&&calls.length===count+1&&t.selectedChannel()==='vps-direct','manual mode stays fixed');
 t.chooseChannel('default');bad.add('default');await t.fetchChannel('/api/sync',{method:'POST',body:'{}'});check(t.selectedChannel()==='vps-1','DNS default has automatic reserve');bad.delete('default');await t.checkChannels();check(t.selectedChannel()==='default','DNS default restores');
 bad.clear();unauthorized.add('vps-direct');t.chooseChannel('auto');await t.fetchChannel('/api/sync',{method:'POST',body:'{}'});check(t.selectedChannel()==='vps-1','account must be available');bad.add('vps-1');const writes=calls.filter(c=>c.path==='/api/groups').length;rejected=false;try{await t.fetchChannel('/api/groups',{method:'POST',body:'{}'})}catch{rejected=true}check(rejected&&calls.filter(c=>c.path==='/api/groups').length===writes+1,'unsafe mutation never silently repeats');check(t.selectedChannel()==='yandex-1','next requests use reserve');
 bad.clear();unauthorized.clear();t.chooseChannel('auto');await t.fetchChannel('/api/sync',{method:'POST',body:'{}'});lost=true;const body=JSON.stringify({operationId:crypto.randomUUID()});await t.fetchChannel('/api/mutations',{method:'POST',body});const sent=calls.filter(c=>c.path==='/api/mutations');check(sent.length===2&&sent.every(c=>c.body===body),'safe mutation keeps its ID and exact body');
 customCloudUnavailable=true;const oauthTransport=await import('/transport.mjs?fresh=oauth');oauthTransport.chooseChannel('yandex-1');const proofBody=JSON.stringify({proof:'same-provider-proof',verifier:'same-pkce-verifier'});await oauthTransport.fetchChannel('/api/auth/yandex/finish',{method:'POST',body:proofBody});const finishes=calls.filter(c=>c.path==='/api/auth/yandex/finish');check(finishes.length===2&&finishes.every(c=>c.body===proofBody),'OAuth finish uses gateway reserve with the identical proof');
 const auth=await import('/transport.mjs?fresh=auth');
 let mixed='';
 window.fetch=async(url,init)=>{
  const token=new Headers(init.headers).get('Authorization');
  if(!token||token==='Bearer valid')return Response.json({ok:true,data:{}});
  if(mixed==='offline'&&url.includes('ch-1.'))throw new TypeError('offline');
  if(mixed==='primary'&&url.startsWith(auth.API_CHANNELS[0].origin))throw new TypeError('offline');
  const code=mixed==='unknown'&&url.includes('ch-1.')?'invalid_token_in_channel':'invalid_token';
  return Response.json({ok:false,error:{code}},{status:401});
 };
 const session=token=>auth.fetchChannel('/api/auth/session',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({token})});
 for(const mode of ['auto','default']){
  auth.chooseChannel(mode);
  const [expired,valid]=await Promise.all([session('expired-'+mode),session('valid')]);
  check(expired.status===401&&(await expired.json()).error.code==='invalid_token','unanimous invalid_token reaches session restore');
  check(valid.ok,'a concurrent login has independent credentials');
 }
 for(const reason of ['offline','unknown','primary']){
  mixed=reason;
  auth.chooseChannel(reason==='primary'?'default':'auto');
  await session(reason).then(()=>{throw Error('ambiguous failure must not invalidate a session')},error=>check(error instanceof TypeError,'expected a transport error'));
 }
 return{sessionRejection:true,ambiguousFailures:true,concurrentLogin:true,yandexFinishGatewayFallback:true,fastestChannel:true,accountAware:true,defaultFallbackAndRecovery:true,manualFixed:true,unsafeWriteNotRetried:true,stableMutationRetry:true};
});assert.ok(proof.stableMutationRetry);console.log(JSON.stringify(proof));await context.close();}finally{await browser.close()}
