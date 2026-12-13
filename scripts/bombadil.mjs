// Always start a disposable loopback app. Random exploration can delete memories,
// submit forms and change settings, so never point it at a user's server.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { catalogId, updateSurface } from '../src/a2ui.mjs';
import { WebTools } from '../src/web.mjs';
import { createApp } from '../src/server.mjs';

const scenarios = {
  desktop: ['chat', 1440, 900],
  phone: ['chat', 390, 844],
  work: ['tasks', 1024, 768],
  memory: ['memory', 700, 900],
  history: ['history', 1121, 768],
  empty: ['chat', 360, 800]
};
const { values } = parseArgs({ options: {
  scenario: { type:'string' }, duration: { type:'string', default:'15s' },
  replay: { type:'string' }, 'no-sandbox': { type:'boolean' }
}});
const cli = resolve('node_modules/@antithesishq/bombadil/bin/bombadil.js');
const env = { ...process.env };
for (const key of Object.keys(process.env)) {
  if (key.startsWith('TONK_') && key !== 'TONK_CHROMIUM_PATH') delete process.env[key];
  if (/^(TONK_|ANTITHESIS_)|TOKEN|SECRET|API_KEY/.test(key)) delete env[key];
}
if (process.env.TONK_CHROMIUM_PATH) env.CHROME = process.env.TONK_CHROMIUM_PATH;

function seed(engine) {
  const {store} = engine;
  const prior = engine.createConversation();
  const {conversation,project} = engine.saveProject({name:'Weekend trips',instructions:'Use public transit.'});
  const conversationId = conversation.id;
  store.patch('conversations',conversationId,{title:'Travel plans'});
  store.message(conversationId,'assistant','## Previous trips\n\n- Train options\n- Seaside walks');
  // Keep the populated chat as the default, with an earlier project chat for switching.
  store.patch('conversations',prior.id,{title:'Train research',projectId:project.id});
  store.message(prior.id,'assistant','Research notes from the previous trip.');
  store.saveSettings({ provider:'compatible',model:'offline-fixture',apiKey:'tonk-test-secret-do-not-display' });
  store.saveMemory({title:'Window seat',content:'Prefer the quiet carriage.',tags:['travel']});
  store.saveMemory({title:'日本語 ☕',content:'Tea & coffee <draft>',tags:['drinks']});
  for (const [content, status, extra] of [
    ['Pack a bag','completed',{result:'Packed.'}],
    ['Pick a day','waiting',{question:'Which day?',waitReason:'question'}],
    ['Travel plans','failed',{error:'Fixture service unavailable'}],
    ['Draft notes','interrupted',{error:'Interrupted before verification'}],
    ['Reminder','queued',{scheduledAt:'2099-01-01T00:00:00.000Z'}]
  ]) {
    const task = engine.createTask({conversationId,content});
    store.patch('tasks',task.id,{status,...extra});
  }
  const surfaceId = 'travel';
  const surface = updateSurface(null,JSON.stringify([
    {version:'v0.9',createSurface:{surfaceId,catalogId}},
    {version:'v0.9',updateComponents:{surfaceId,components:[
      {id:'root',component:'Column',children:['views','train','action']},
      {id:'views',component:'Tabs',tabs:[{title:'Day trip',child:'day'},{title:'Weekend',child:'weekend'}]},
      {id:'day',component:'Text',text:'Return on Saturday'},
      {id:'weekend',component:'Text',text:'Stay overnight'},
      {id:'train',component:'CheckBox',label:'Travel by train',value:{path:'/train'}},
      {id:'action',component:'Button',child:'text',action:{event:{name:'preview',context:{train:{path:'/train'}}}}},
      {id:'text',component:'Text',text:'Preview itinerary'}
    ]}}
  ]));
  const trip = engine.createTask({conversationId,content:'Plan my trip'});
  store.patch('tasks',trip.id,{status:'waiting',question:'Plan my trip',waitReason:'a2ui',surface});
  store.message(conversationId,'assistant','Plan my trip',trip.id,surface.revision);
}

// A successful CLI exit alone cannot distinguish an exercised UI from a blank page.
async function summarize(trace) {
  const child = spawn(process.execPath,[cli,'trace',trace,'--json'],{env,stdio:['ignore','pipe','inherit']});
  const exit = once(child,'close');
  let states = 0, observed = 0, violations = 0;
  const views = new Set(), actions = {};
  for await (const line of createInterface({input:child.stdout})) {
    const {metadata:m, error} = JSON.parse(line);
    // A time limit during an action emits a terminal record without a state.
    if (!m && error?.kind === 'time_limit') continue;
    if (!m) throw new Error('Unexpected Bombadil trace record: ' + line.slice(0,300));
    states++;
    violations += m.violations.length;
    if (m.snapshots.some(s => s.name === 'ui' && s.value !== null)) {
      observed++;
      views.add(new URL(m.state.url).hash || '#chat');
    }
    if (m.action) {
      const key = typeof m.action === 'string' ? m.action : Object.keys(m.action)[0];
      actions[key] = (actions[key] || 0) + 1;
    }
  }
  if ((await exit)[0] !== 0) throw new Error('Bombadil could not decode the trace');
  return {states,observed,views:[...views],actions,violations};
}

async function run(scenario) {
  if (!Object.hasOwn(scenarios,scenario)) throw new Error('Choose ' + Object.keys(scenarios).join(', '));
  const [view,width,height] = scenarios[scenario];
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-bombadil-'));
  let app;
  try {
    // Random settings clicks must never open a desktop window.
    const web = new WebTools({dataDir, setupLauncher: null});
    app = await createApp({dataDir, web, port:0, model:async()=>({text:'Local fixture reply',toolCalls:[]})});
    app.engine.integrations.request = async () => { throw new Error('Offline exploration'); };
    if (scenario !== 'empty') seed(app.engine);
    await mkdir('test-results',{recursive:true});
    const output = await mkdtemp('test-results/bombadil-' + scenario + '-');
    const trace = join(output,'run.bin');
    const args = [cli,'browser','test',app.url + '/#' + view,'test/bombadil/tonk.ts','--headless',
      '--width',String(width),'--height',String(height),'--output-path',trace];
    if (values['no-sandbox']) args.push('--no-sandbox');
    if (values.replay) args.push('--reproduce',values.replay);
    else args.push('--exit-on-violation','--time-limit',values.duration);
    await writeFile(join(output,'scenario.json'),JSON.stringify({scenario}));
    const child = spawn(process.execPath,args,{env,stdio:'inherit'});
    const [code] = await once(child,'exit');
    if (code !== 0 && code !== 2) throw new Error('Bombadil runner failed for ' + scenario);
    const summary = await summarize(trace);
    console.log(JSON.stringify({scenario,trace,...summary}));
    await writeFile(join(output,'summary.json'),JSON.stringify(summary,null,2));
    if (code || summary.violations) return 2;
    if (summary.observed < 2 || !summary.actions.Click) throw new Error('Insufficient UI activity. Increase --duration.');
    return 0;
  } finally {
    await app?.close();
    await rm(dataDir,{recursive:true,force:true});
  }
}
const selected = values.replay ? JSON.parse(await readFile(join(dirname(values.replay),'scenario.json'),'utf8')).scenario : values.scenario;
for (const name of selected ? [selected] : Object.keys(scenarios)) {
  process.exitCode = await run(name);
  if (process.exitCode) break;
}
