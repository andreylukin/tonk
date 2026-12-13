import {createServer} from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createApp} from '../src/server.mjs';
import {acceptAction,updateSurface,catalogId} from '../src/a2ui.mjs';

const surfaceId = 'trip';
const msg = (type,body={}) => ({version:'v0.9',[type]:{surfaceId,...body}});
const components = [
  {id:'root',component:'Card',child:'layout'},
  {id:'layout',component:'Column',children:['title','views','days','actions']},
  {id:'title',component:'Text',variant:'h3',text:'Choose your itinerary'},
  {id:'views',component:'Tabs',tabs:[{title:'Coast',child:'coast'},{title:'Forest',child:'forest'}]},
  {id:'coast',component:'Text',text:'Walk along the ocean.'},
  {id:'forest',component:'Text',text:'Explore the redwoods.'},
  {id:'days',component:'Slider',label:'Days',value:{path:'/days'},min:1,max:10},
  {id:'actions',component:'Row',children:['go','no']},
  {id:'go',component:'Button',child:'label',variant:'primary',action:{event:{name:'preview',context:{days:{path:'/days'}}}}},
  {id:'label',component:'Text',text:'Preview plan'},
  {id:'no',component:'Button',child:'skip',action:{event:{name:'skip'}}},
  {id:'skip',component:'Text',text:'Skip'}
];
const initial = (list=components) => JSON.stringify([msg('createSurface',{catalogId}),msg('updateDataModel',{value:{days:3}}),msg('updateComponents',{components:list})]);
const update = JSON.stringify(msg('updateComponents',{components:[{id:'label',component:'Text',text:'Use this plan'}]}));
const action = {version:'v0.9',action:{surfaceId,sourceComponentId:'go',name:'preview',context:{days:4},timestamp:new Date().toISOString()}};

test('A2UI v0.9 applies partial changes, bindings and deletion atomically',()=>{
  const first = updateSurface(null,initial());
  const next = updateSurface(first,update);
  assert.notEqual(next.revision,first.revision);
  assert.equal(acceptAction(first,action).summary,'Preview plan');
  assert.equal(acceptAction(next,action).summary,'Use this plan');
  assert.equal(updateSurface(next,JSON.stringify(msg('updateDataModel',{path:'/days',value:5}))).data.days,5);
  assert.equal(updateSurface(next,JSON.stringify(msg('deleteSurface'))),null);
  assert.equal(first.data.days,3);
});
test('rejects unsafe components, cycles, bad bindings and fabricated action context',()=>{
  for (const node of [
    {component:'Image',url:'https://example.org'},{component:'Card',child:'root'},
    {component:'Text',text:{path:'/__proto__'}},{component:'Text',text:'ok',onclick:'bad'},
    {component:'TextField',label:'Password',value:{path:'/p'}},
    {component:'Button',child:'go',action:{functionCall:{call:'openUrl'}}}
  ]) assert.throws(()=>updateSurface(null,initial([{id:'root',...node}])));
  const surface = updateSurface(null,initial());
  for (const changes of [{name:'admin'},{surfaceId:'wrong'},{sourceComponentId:'days'},{context:{days:11}},
    {context:{days:'5'}},{context:{days:4,extra:true}},{context:{}}])
    assert.throws(()=>acceptAction(surface,{...action,action:{...action.action,...changes}}));
});
test('Chrome → guest MCPFS → interactive A2UI → two action turns',async t=>{
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-a2ui-'));
  const seen=[];
  const model = async ({messages})=>{
    const last = messages.at(-1);
    if (last.role === 'tool') return {text:last.content,toolCalls:[]};
    if (messages.length > 1) seen.push(JSON.parse(last.content).action);
    if (seen.length===2) return {text:'Itinerary ready.',toolCalls:[]};
    return {toolCalls:[{id:'turn'+seen.length,name:'bash',arguments:{command:"tonk a2ui '"+(seen.length?update:initial())+"'"}}]};
  };
  const app = await createApp({port:0,dataDir,model});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  if (!app.engine.web.available() || !app.engine.runtime.mcpfs) return t.skip('Requires Chromium and MCPFS');
  app.engine.store.saveSettings({provider:'compatible',model:'fixture'});
  const browser = await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH || undefined});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:360,height:800}});
  page.setDefaultTimeout(20000);
  await page.goto(app.url);
  await page.fill('#message-input','Plan a trip');
  await page.click('#send-button');
  const ui = page.locator('.a2ui');
  await ui.waitFor();
  const task = app.engine.state().tasks[0];
  assert.throws(()=>app.engine.reply(task.id,'bypass'));
  await page.reload();
  await ui.getByText('Forest',{exact:true}).click();
  await ui.getByText('Explore the redwoods.').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await ui.getByRole('slider').press('ArrowRight');
  await ui.locator('output').getByText('4').waitFor();
  // The draft is scoped to the live revision and never written to the server.
  assert.equal(app.engine.state().tasks[0].surface.data.days,3);
  await page.click('#quick-chat');
  await page.waitForSelector('.welcome');
  await page.click('#mobile-menu');
  await page.locator('#conversation-list').getByText('Plan a trip').click();
  await ui.getByText('Explore the redwoods.').waitFor();
  await page.reload();
  await ui.getByText('Explore the redwoods.').waitFor();
  assert.equal(await ui.getByRole('slider').inputValue(),'4');
  await page.route('**/a2ui',route=>route.fulfill({status:503,json:{error:'Try again.'}}),{times:1});
  await ui.getByText('Preview plan').click();
  await ui.getByRole('alert').getByText('Try again.').waitFor();
  assert.equal(await ui.getByRole('slider').inputValue(),'4');
  if(process.env.TONK_UI_SCREENSHOT) await page.screenshot({path:process.env.TONK_UI_SCREENSHOT});
  await ui.getByText('Preview plan').click();
  await ui.getByText('Use this plan').waitFor();
  assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('tonk.a2ui.'))),false);
  await ui.getByText('Walk along the ocean.').waitFor();
  assert.equal(await ui.getByRole('slider').inputValue(),'4');
  assert.throws(()=>app.engine.reply(task.id,null,{revision:task.surface.revision,message:action}),/no longer active/);
  await page.setViewportSize({width:1280,height:850});
  await ui.getByText('Use this plan').click();
  await page.locator('#chat-messages').getByText('Itinerary ready.',{exact:true}).waitFor();
  assert.deepEqual(seen.map(a=>a.context),[{days:4},{days:4}]);
  assert.equal(await ui.count(),0);
});

test('typed action bindings constrain selections, dates and checkbox values',()=>{
  const inputs = [
    {id:'mode',component:'ChoicePicker',label:'Mode',options:[{label:'Train',value:'rail'},{label:'Plane',value:'air'}]},
    {id:'day',component:'DateTimeInput',label:'Departure',enableDate:true,enableTime:false},
    {id:'direct',component:'CheckBox',label:'Direct'},
    {id:'where',component:'TextField',label:'Destination'}
  ].map(c=>({...c,value:{path:'/'+c.id}}));
  const context = Object.fromEntries(inputs.map(c=>[c.id,c.value]));
  const surface = updateSurface(null,initial([
    {id:'root',component:'List',children:[...inputs.map(c=>c.id),'go']},...inputs,
    {id:'go',component:'Button',child:'label',action:{event:{name:'preview',context}}},
    {id:'label',component:'Text',text:'Find tickets'}
  ]));
  const values = {mode:['rail'],day:'2027-01-04',direct:false,where:'Berlin'};
  const send = overrides=>acceptAction(surface,{...action,action:{...action.action,context:{...values,...overrides}}});
  assert.equal(send({}).data.direct,false);
  for (const invalid of [{mode:['rail','air']},{mode:['bus']},{day:'2027-02-30'},{direct:'false'},{where:42}])
    assert.throws(()=>send(invalid));
});

test('local Chat Completions endpoint receives project context and an A2UI action after restart',async t=>{
  if (process.env.TONK_API_KEY || process.env.TONK_BASE_URL) return t.skip('Requires a clean environment for a local provider');
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-provider-'));
  const requests=[];
  const provider=createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks).toString());
    requests.push({path:req.url,payload});
    const message=requests.length===1
      ? {role:'assistant',content:null,tool_calls:[{id:'show_trip',type:'function',function:{
          name:'bash',arguments:JSON.stringify({command:"tonk a2ui '"+initial()+"'"})
        }}]}
      : {role:'assistant',content:'## Your 4-day itinerary\n\n- Monday in Kyoto\n- Tuesday in Nara'};
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}));
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  let app, browser;
  t.after(async()=>{
    await browser?.close();
    await app?.close();
    provider.close();
    await rm(dataDir,{recursive:true,force:true});
  });
  app=await createApp({port:0,dataDir});
  if (!app.engine.web.available() || !app.engine.runtime.mcpfs) return t.skip('Requires Chromium and MCPFS');
  browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(18000);
  await page.goto(app.url);
  await page.click('#connect-model');
  await page.selectOption('#provider-input','compatible');
  await page.fill('#base-url-input','http://127.0.0.1:'+provider.address().port+'/v1');
  await page.fill('#model-input','local-fixture');
  await page.click('#save-settings');
  await page.waitForSelector('#send-button');
  await page.click('#switch-project');
  await page.click('#create-project');
  await page.fill('#project-name','Travel');
  await page.fill('#project-instructions','Use yen for prices');
  await page.click('#save-project');
  await page.waitForSelector('#project-context');
  await page.fill('#message-input','Suggest a trip to Kyoto');
  await page.click('#send-button');
  await page.waitForSelector('.a2ui');
  assert.equal(requests[0].path,'/v1/chat/completions');
  assert.equal(requests[0].payload.tools[0].function.name,'bash');
  assert.match(requests[0].payload.messages[0].content,/a2ui/);
  assert.match(requests[0].payload.messages[1].content,/Use yen/);
  const taskId=app.engine.state().tasks[0].id;
  const url=new URL(app.url);
  await page.goto('about:blank');
  await app.close();
  app=await createApp({dataDir,port:Number(url.port)});
  await page.goto(app.url);
  await page.locator('.a2ui').getByRole('slider').press('ArrowRight');
  await page.locator('.a2ui').getByText('Preview plan').click();
  await page.getByRole('heading',{name:'Your 4-day itinerary'}).waitFor();
  assert.equal(app.engine.state().tasks[0].id,taskId);
  assert.equal(requests.length,2);
  const messages=requests[1].payload.messages;
  assert.equal(messages.filter(m=>m.content?.includes('Use yen')).length,1);
  assert.equal(messages.at(-2).tool_call_id,'show_trip');
  assert.equal(JSON.parse(messages.at(-1).content).action.context.days,4);
});
