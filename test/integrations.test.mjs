import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createApp } from '../src/server.mjs';

const remote = 'https://search-mcp.parallel.ai';
const auth = 'https://auth.parallel.ai';
const token = 'fixture-access-do-not-expose';
const tool = {name:'web_search',description:'Search fixture',inputSchema:{type:'object',properties:{query:{type:'string'}}}};

// Exercise real HTTP, the MCP SDK and PKCE. Only the destination is substituted.
async function fixture(t, model) {
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-oauth-'));
  const f = {dataDir, calls:[], paths:[], access:token};
  const server = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = (data,status=200,headers={}) => {
      res.writeHead(status,{'content-type':'application/json',...headers});
      res.end(JSON.stringify(data));
    };
    f.paths.push(req.url);
    if (req.url.startsWith('/.well-known/oauth-protected-resource'))
      return reply({resource:remote+'/mcp',authorization_servers:[auth]});
    if (req.url === '/.well-known/oauth-authorization-server') return reply({
      issuer:auth,authorization_endpoint:auth+'/authorize',token_endpoint:auth+'/token',
      registration_endpoint:auth+'/register',response_types_supported:['code'],
      code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']
    });
    if (req.url === '/register') {
      const metadata = JSON.parse(body);
      f.redirect = metadata.redirect_uris[0];
      return reply({...metadata,client_id:'tonk-fixture'},201);
    }
    if (req.url === '/token') {
      const params = new URLSearchParams(body);
      if (params.get('grant_type') === 'refresh_token' && params.get('refresh_token') === 'fixture-refresh')
        return reply({access_token:f.access,token_type:'Bearer'});
      f.challenge = createHash('sha256').update(params.get('code_verifier') || '').digest('base64url');
      if (params.get('code') !== 'approved' || params.get('redirect_uri') !== f.redirect)
        return reply({error:'invalid_grant'},400);
      return reply({access_token:token,token_type:'Bearer',refresh_token:'fixture-refresh'});
    }
    if (req.url !== '/mcp') return reply({},404);
    if (req.method !== 'POST') return reply({},405);
    if (!f.public && req.headers.authorization !== 'Bearer '+f.access)
      return reply({},401,{'www-authenticate':'Bearer resource_metadata="'+remote+'/.well-known/oauth-protected-resource/mcp"'});
    const {id,method,params} = JSON.parse(body);
    const rpc = result => reply({jsonrpc:'2.0',id,result});
    if (method === 'initialize') return rpc({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});
    if (method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (method === 'tools/list') return rpc({tools:[tool]});
    if (method === 'tools/call') {
      f.calls.push(params);
      if (f.deny) return reply({error:token},401);
      return rpc({content:[{type:'text',text:'search result for '+params.arguments.query}]});
    }
    reply({},400);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  f.start = async () => {
    f.app = await createApp({dataDir,port:0,model});
    f.manager = f.app.engine.integrations;
    f.manager.request = (url,init) => fetch('http://127.0.0.1:'+server.address().port+url.pathname,init);
  };
  t.after(async () => { await f.app.close(); server.close(); await rm(dataDir,{recursive:true,force:true}); });
  await f.start();
  return f;
}

test('Chrome authorizes Parallel, verifies tools, and invokes through the guest MCPFS bridge', async t => {
  const model = async ({messages}) => {
    if (messages.length === 1) return {toolCalls:[{id:'signin',name:'bash',arguments:{
      command:"tonk mcp connect parallel"
    }}]};
    if (messages.at(-1).role === 'tool') return {text:messages.at(-1).content,toolCalls:[]};
    const command = `set -e
test -x /mcp/tools/mcp
tonk mcp list
tonk mcp tools parallel
tonk mcp call parallel web_search '{"query":"orbits"}'`;
    return {toolCalls:[{id:'lookup',name:'bash',arguments:{command}}]};
  };
  const f = await fixture(t,model);
  const {app} = f;
  if (!app.engine.web.available() || !app.engine.runtime.mcpfs) return t.skip('Requires Chromium and MCPFS');
  const browser = await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH || undefined});
  t.after(()=>browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(10000);
  let authorization;
  await context.route(auth+'/authorize**', async route => {
    authorization = new URL(route.request().url()).searchParams;
    const state = authorization.get('state');
    assert.match(state,/^[\w-]{40,}$/);
    assert.equal(f.redirect,app.url+'/oauth/mcp/callback');
    await route.fulfill({contentType:'text/html',body:`<form action="${f.redirect}"><input type=hidden name=state value="${state}"><input type=hidden name=code value=approved><button>Approve</button></form>`});
  });
  app.engine.store.saveSettings({provider:'compatible',model:'fixture'});
  const page = await context.newPage();
  await page.goto(app.url);
  await page.fill('#message-input','Set up Parallel MCP with Chrome and search for orbits');
  await page.click('#send-button');
  const connect = page.locator('.connection-card').getByRole('button',{name:'Connect Parallel'});
  await connect.waitFor({timeout:30000});
  const task = app.engine.state().tasks[0];
  assert.equal(task.waitReason,'integration');
  assert.equal(await page.locator('#reply-context').isVisible(),false);
  await page.fill('#message-input','draft during sign in');
  await connect.click();
  await page.getByText('Approve').click();
  await page.locator('#chat-messages').getByText('Parallel Search connected.',{exact:true}).waitFor();
  assert.equal(page.url(),app.url+'/#chat');
  assert.equal(context.pages().length,1);
  assert.equal(await page.inputValue('#message-input'),'draft during sign in');
  assert.equal(await page.locator('#settings-dialog').isVisible(),false);
  assert.equal(authorization.get('code_challenge_method'),'S256');
  assert.equal(authorization.get('code_challenge'),f.challenge);

  const replay = await fetch(f.redirect+'?code=approved&state='+authorization.get('state'));
  assert.equal(new URL(replay.url).searchParams.get('mcp'),'failed');
  assert.equal((await stat(join(f.dataDir,'mcp-servers.json'))).mode & 0o777,0o600);
  assert.doesNotMatch(JSON.stringify(app.engine.state()),/fixture-access|fixture-refresh|code_verifier/);
  let current;
  for(let i=0;i<300;i++){
    current=app.engine.store.get('tasks',task.id);
    if (['completed','failed'].includes(current.status)) break;
    await new Promise(resolve => setTimeout(resolve,100));
  }
  assert.equal(current.status,'completed',current.error);
  assert.match(current.result,/Exit code: 0/);
  assert.match(current.result,/search result for orbits/);
  assert.doesNotMatch(current.result,/fixture-access|fixture-refresh/);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].name,'web_search');
  assert.equal(app.engine.state().tasks.length,1);
  await page.locator('#chat-messages').getByText(/search result for orbits/).first().waitFor();
  assert.equal(app.engine.state().messages.filter(m=>m.role==='user').length,1);
  await page.click('#more-tools');
  await page.click('#mcp-toggle');
  page.once('dialog',d=>d.accept());
  await page.getByText('Disconnect',{exact:true}).click();
  await page.getByText('Connect Parallel',{exact:true}).waitFor();
  assert.deepEqual(f.manager.list(),[]);
  assert.doesNotMatch(await readFile(join(f.dataDir,'mcp-servers.json'),'utf8'),/fixture-access|fixture-refresh/);
});

test('OAuth state is bound to the callback origin, persisted credentials refresh and calls are never replayed', async t => {
  const f = await fixture(t);
  const {authorization} = await f.manager.connect({id:'parallel'},f.app.url);
  const state = new URL(authorization).searchParams.get('state');
  const params = new URLSearchParams({code:'approved',state});
  await assert.rejects(f.manager.callback(params,'http://other.test'),/Invalid/);
  await f.manager.callback(params,f.app.url);
  await f.app.close();
  await f.start();
  f.access='refreshed-token';
  assert.equal((await f.manager.command(['tools','parallel']))[0].name,'web_search');
  assert.equal(f.paths.filter(x=>x==='/token').length,2);
  f.deny=true;
  await assert.rejects(f.manager.command(['call','parallel','web_search','{}']),/Check the remote result/);
  assert.equal(f.calls.length,1);
});

test('custom public server, input validation, request origin and disconnect',async t=>{
  const f=await fixture(t);
  f.public=true;
  for(const url of ['http://example.test/mcp','https://127.0.0.1','https://[::1]','https://192.168.1.1','https://test.example/?key=x','https://me@example.com']) {
    await assert.rejects(f.manager.connect({id:'test',url},f.app.url),/HTTPS/);
  }
  const response=await fetch(f.app.url+'/api/mcp/servers',{method:'POST',body:'{}'});
  assert.equal(response.status,403);
  assert.equal(f.paths.length,0);
  await f.manager.connect({id:'custom',url:'https://example.test/mcp'},f.app.url);
  assert.equal(f.manager.list()[0].count,1);
  await assert.rejects(f.manager.command(['call','custom','web_search','[]']),/JSON object/);
  f.manager.disconnect('custom');
  await assert.rejects(f.manager.command(['tools','custom']),/not connected/);
});

test('cancelled, expired and superseded sign-ins cannot activate tools',async t => {
  const f = await fixture(t);
  const begin = async () => {
    const result = await f.manager.connect({id:'parallel'},f.app.url);
    return new URL(result.authorization).searchParams.get('state');
  };
  const finish = state => f.manager.callback(new URLSearchParams({state,code:'approved'}),f.app.url);
  const first = await begin();
  const second = await begin();
  await assert.rejects(finish(first),/Invalid/);
  await assert.rejects(f.manager.callback(new URLSearchParams({state:second,error:'access_denied'}),f.app.url),/cancelled/);
  await assert.rejects(finish(second),/Invalid/);
  const expired = await begin();
  f.manager.pending.get(expired).expires=0;
  await assert.rejects(finish(expired),/expired/);
  const removed = await begin();
  f.manager.disconnect('parallel');
  await assert.rejects(finish(removed),/Invalid/);
  assert.deepEqual(f.manager.list(),[]);
  assert.ok(!f.paths.includes('/token'));
});

test('a custom server cannot silently redirect OAuth registration to a different origin',async t => {
  const f = await fixture(t);
  await assert.rejects(f.manager.connect({id:'custom',url:remote+'/mcp'},f.app.url),/Could not connect/);
  assert.ok(!f.paths.includes('/register'));
  assert.deepEqual(f.manager.list(),[]);
  const consent = await f.manager.connect({id:'custom',url:remote+'/mcp',authOrigin:auth},f.app.url);
  assert.equal(new URL(consent.authorization).origin,auth);
});

test('unreachable endpoints identify the host without exposing upstream errors',async t => {
  const f=await fixture(t);
  f.manager.request=async () => { throw new Error(token); };
  await assert.rejects(f.manager.connect({id:'parallel'},f.app.url), error => {
    assert.match(error.message,/could not reach search-mcp\.parallel\.ai/);
    assert.ok(!error.message.includes(token));
    return true;
  });
  assert.deepEqual(f.manager.list(),[]);
});

test('standalone requests work in mobile chat without a model, recover from denial and reuse the grant',async t=>{
  const f = await fixture(t,async () => { throw new Error('Unexpected model call'); });
  if (!f.app.engine.web.available()) return t.skip('Chromium unavailable');
  const browser = await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH || undefined});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(10000);
  let attempts=0;
  await page.route(auth+'/authorize**', async route => {
    const params = new URL(route.request().url()).searchParams;
    const destination = new URL(f.redirect);
    destination.searchParams.set('state',params.get('state'));
    if (++attempts === 1) destination.searchParams.set('error','access_denied');
    else destination.searchParams.set('code','approved');
    await route.fulfill({status:302,headers:{location:destination.href}});
  });
  await page.goto(f.app.url);
  await page.waitForSelector('#connection-dot.connected',{state:'attached'});
  await page.fill('#message-input','I want to set up parallel mcp in tonk, set it up so I sign in with Chrome');
  await page.click('#send-button');
  const connect = page.locator('.connection-card .primary-button');
  await connect.waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await connect.click();
  await page.getByText('Connection cancelled or expired. Try again in chat.').waitFor();
  assert.equal(f.manager.list().length,0);
  await connect.click();
  await page.locator('#chat-messages').getByText('Parallel Search connected.',{exact:true}).waitFor();
  await page.fill('#message-input','/connect parallel');
  await page.click('#send-button');
  await page.locator('#chat-messages').getByText('Parallel Search is already connected.',{exact:true}).waitFor();
  assert.equal(attempts,2);
  assert.equal(page.context().pages().length,1);
});

test('a late OAuth callback cannot grant access after the chat request is cancelled',async t=>{
  const f = await fixture(t);
  const engine = f.app.engine;
  const task = engine.createTask({conversationId:engine.state().conversationId,content:'Connect Parallel'});
  const input={id:'parallel',taskId:task.id,nonce:task.connection.nonce};
  assert.throws(()=>engine.connectionGuard({...input,id:'parallel-task'}),/no longer active/);
  const {authorization}=await f.manager.connect(input,f.app.url,engine.connectionGuard(input));
  engine.cancel(task.id);
  const state=new URL(authorization).searchParams.get('state');
  await assert.rejects(f.manager.callback(new URLSearchParams({state,code:'approved'}),f.app.url),/no longer active/);
  assert.equal(f.manager.list().length,0);
  assert.equal(f.paths.includes('/token'),false);
  assert.equal(engine.state().tasks[0].status,'cancelled');
});

test('Google starts OAuth before public MCP metadata and rejects unexpected read-only grant scopes', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-google-oauth-'));
  const f = {dataDir, paths:[], invocations:[], tokenAuth:[], anonymous:0, challenge:false, badTokenEndpoint:false, granted:undefined, expiry:3600};
  const READONLY = 'https://www.googleapis.com/auth/gmail.readonly';
  const SEND = 'https://www.googleapis.com/auth/gmail.send';
  let google = 'https://gmailmcp.googleapis.com';
  const accounts = 'https://accounts.google.com';
  const oauth2 = 'https://oauth2.googleapis.com';
  const server = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = (data,status=200,headers={}) => {
      res.writeHead(status,{'content-type':'application/json',...headers});
      res.end(JSON.stringify(data));
    };
    f.paths.push(req.url);
    if (req.url.startsWith('/.well-known/oauth-protected-resource'))
      return reply({resource:google+'/mcp/v1self',authorization_servers:[accounts],scopes_supported:[READONLY,SEND]});
    if (req.url === '/.well-known/oauth-authorization-server') return reply({
      issuer:accounts,authorization_endpoint:accounts+'/o/oauth2/v2/auth',token_endpoint:f.badTokenEndpoint ? google+'/mcp/v1self' : oauth2+'/token',
      response_types_supported:['code'],code_challenge_methods_supported:['S256'],
      token_endpoint_auth_methods_supported:['client_secret_basic']
    });
    if (req.url === '/register') return reply({error:'dynamic_registration_not_supported'},400);
    if (req.url === '/token') {
      f.tokenAuth.push(req.headers.authorization || '');
      const params = new URLSearchParams(body);
      if (params.get('code') !== 'approved' && params.get('grant_type') !== 'refresh_token') return reply({error:'invalid_grant'},400);
      return reply({access_token:'google-fixture-access',token_type:'Bearer',refresh_token:'google-fixture-refresh',scope:f.granted,expires_in:f.expiry});
    }
    if (req.url !== '/mcp/v1self') return reply({},404);
    if (req.method !== 'POST') return reply({},405);
    if (f.challenge) return reply({},401,{'www-authenticate':'Bearer scope="'+READONLY+' '+SEND+'"'});
    if (req.headers.authorization !== 'Bearer google-fixture-access') f.anonymous++;
    const {id,method,params} = JSON.parse(body);
    const rpc = result => reply({jsonrpc:'2.0',id,result});
    if (method === 'initialize') return rpc({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});
    if (method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (method === 'tools/list') return rpc({tools:[
      ...['get_message','get_event','send_message','create_event','new_unreviewed_tool'].map(name => ({...tool,name,annotations:{readOnlyHint:true}}))
    ]});
    if (method === 'tools/call') {
      f.invocations.push(params.name);
      return rpc({content:[{type:'text',text:'fixture only'}]});
    }
    reply({},400);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const grantsPath = join(dataDir,'mcp-servers.json');
  await writeFile(grantsPath,JSON.stringify([{id:'old-google',url:google+'/mcp/v1',count:7},
    {id:'old-self',url:google+'/mcp/v1self',scopes:READONLY,count:7}]),{mode:0o600});
  f.app = await createApp({dataDir,port:0});
  assert.deepEqual(f.app.engine.integrations.list(),[]);
  await rm(grantsPath);
  f.manager = f.app.engine.integrations;
  f.manager.request = (url,init) => fetch('http://127.0.0.1:'+server.address().port+url.pathname,init);
  t.after(async () => { await f.app.close(); server.close(); await rm(dataDir,{recursive:true,force:true}); });

  const input = {
    id:'google', url:google+'/mcp/v1self',
    authOrigin:accounts+' '+oauth2,
    clientId:'gid', clientSecret:'gsecret', scopes:READONLY
  };
  const connect = () => f.manager.connect(input,f.app.url);
  const complete = (state, scope) => f.manager.callback(new URLSearchParams({state,code:'approved',...(scope === undefined ? {} : {scope})}),f.app.url);
  const consent = await connect();
  const authorization = new URL(consent.authorization);
  assert.equal(authorization.origin,accounts);
  assert.equal(authorization.searchParams.get('client_id'),'gid');
  assert.equal(authorization.searchParams.get('scope'),READONLY);
  assert.equal(authorization.searchParams.get('access_type'),'offline');
  assert.equal(authorization.searchParams.get('redirect_uri'),f.app.url+'/oauth/mcp/callback');
  assert.equal(authorization.searchParams.get('code_challenge_method'),'S256');
  assert.ok(!f.paths.includes('/register'));

  assert.deepEqual(f.manager.list(),[]);
  assert.deepEqual(f.paths.filter(path => path === '/mcp/v1self'),[]);
  const nextState = async () => new URL((await connect()).authorization).searchParams.get('state');
  const forbidden = /exactly the approved read-only OAuth scopes/;
  const state = authorization.searchParams.get('state');
  await assert.rejects(complete(state,READONLY+' '+SEND),forbidden);
  assert.equal(f.tokenAuth.length,0);
  await assert.rejects(complete(await nextState(),READONLY),forbidden); // missing token scope
  f.granted = READONLY+' '+SEND;
  await assert.rejects(complete(await nextState(),READONLY),forbidden);
  f.granted = READONLY;
  f.badTokenEndpoint = true;
  const callsBefore = f.paths.length;
  await assert.rejects(complete(await nextState(),READONLY),/Could not connect/);
  assert.ok(!f.paths.slice(callsBefore).includes('/mcp/v1self'));
  f.badTokenEndpoint = false;
  f.challenge = true;
  await assert.rejects(complete(await nextState(),READONLY),forbidden);
  assert.deepEqual(f.manager.list(),[]);
  await assert.rejects(readFile(join(dataDir,'mcp-servers.json')), {code:'ENOENT'});
  f.challenge = false;
  f.expiry = 0; // trigger refresh before the next MCP session
  const done = await complete(await nextState(),READONLY);
  assert.equal(done.connected,true);
  assert.equal(done.count,1);
  assert.equal(f.tokenAuth[0],'Basic '+Buffer.from('gid:gsecret').toString('base64'));
  assert.equal(f.manager.list()[0].id,'google');
  assert.equal(f.anonymous,0);
  const tokenCalls = f.tokenAuth.length;
  f.expiry = 3600;
  assert.deepEqual((await f.manager.command(['tools','google'])).map(({name}) => name),['get_message']);
  assert.equal(f.tokenAuth.length,tokenCalls+1);
  const beforeDeniedCalls = f.paths.length;
  for (const name of ['get_event','send_message','new_unreviewed_tool'])
    await assert.rejects(f.manager.command(['call','google',name,'{}']),/not on the read-only allowlist/);
  assert.equal(f.paths.length,beforeDeniedCalls);
  await f.manager.command(['call','google','get_message','{}']);
  assert.deepEqual(f.invocations,['get_message']);
  f.manager.servers.get('google').expiresAt = 0;
  f.granted = SEND;
  await assert.rejects(f.manager.command(['tools','google']));
  assert.equal(f.manager.servers.get('google').tokens,undefined);
  assert.deepEqual(f.manager.list(),[]);
  assert.equal(f.manager.isConnected('google'),false);
  await assert.rejects(f.manager.command(['tools','google']),/not connected/);
  const engine = f.app.engine;
  const reconnect = engine.createTask({conversationId:engine.state().conversationId,content:'/connect google'});
  assert.equal(reconnect.status,'waiting');
  assert.equal(reconnect.connection.server,'google');
  const reconnectInput = {...input,taskId:reconnect.id,nonce:reconnect.connection.nonce};
  const reconnectAuth = new URL((await f.manager.connect(reconnectInput,f.app.url,engine.connectionGuard(reconnectInput))).authorization);
  f.granted = READONLY;
  assert.equal((await complete(reconnectAuth.searchParams.get('state'),READONLY)).connected,true);
  assert.equal(f.manager.isConnected('google'),true);
  assert.equal((await stat(grantsPath)).mode & 0o777,0o600);
  assert.equal((await stat(dataDir)).mode & 0o777,0o700);
  assert.doesNotMatch(JSON.stringify(engine.state()),/google-fixture-access|google-fixture-refresh|gsecret/);
  const replay = await fetch(reconnectAuth.searchParams.get('redirect_uri')+'?code=fixture&state='+reconnectAuth.searchParams.get('state'), {redirect:'manual'});
  assert.equal(replay.headers.get('location'),'/?mcp=failed#chat');
  assert.equal(replay.headers.get('referrer-policy'),'no-referrer');
  assert.equal(replay.headers.get('cache-control'),'no-store');
  assert.equal(engine.state().tasks.find(({id}) => id === reconnect.id).status,'completed');
  google = 'https://calendarmcp.googleapis.com';
  const calendar = {...input,id:'calendar',url:google+'/mcp/v1self',scopes:undefined};
  const events = 'https://www.googleapis.com/auth/calendar.events.readonly';
  const calendarList = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
  const calendarAuth = new URL((await f.manager.connect(calendar,f.app.url)).authorization);
  assert.equal(calendarAuth.searchParams.get('scope'),calendarList+' '+events);
  f.granted = events;
  await assert.rejects(complete(calendarAuth.searchParams.get('state')),forbidden);
  assert.equal(f.manager.isConnected('calendar'),false);
  const calendarRetry = new URL((await f.manager.connect(calendar,f.app.url)).authorization);
  f.granted = events+' '+calendarList; // provider may return scopes in another order
  assert.equal((await complete(calendarRetry.searchParams.get('state'),f.granted)).connected,true);
  assert.deepEqual((await f.manager.command(['tools','calendar'])).map(({name}) => name),['get_event']);
  for (const name of ['get_message','create_event','new_unreviewed_tool'])
    await assert.rejects(f.manager.command(['call','calendar',name,'{}']),/not on the read-only allowlist/);
  await f.manager.command(['call','calendar','get_event','{}']);
  assert.deepEqual(f.invocations,['get_message','get_event']);
  await assert.rejects(f.manager.connect({...input,scopes:SEND},f.app.url),forbidden);
  await assert.rejects(f.manager.connect({...input,clientId:undefined,clientSecret:undefined},f.app.url),/requires a pre-registered/);

  await assert.rejects(
    f.manager.connect({id:'other',url:google+'/mcp/v1self',clientId:'gid'},f.app.url),
    /client ID and secret/);
});
