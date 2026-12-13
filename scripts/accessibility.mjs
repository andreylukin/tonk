// Exercise visible states of a disposable app with the same CSP as production.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import axe from 'axe-core';
import { updateSurface, catalogId } from '../src/a2ui.mjs';
import { createApp } from '../src/server.mjs';

const dataDir = await mkdtemp(join(tmpdir(),'tonk-accessibility-'));
const app = await createApp({dataDir,port:0,model:async()=>({text:'Done.',toolCalls:[]})});
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  const page = await browser.newPage({reducedMotion:'reduce'});
  const failures = [];
  page.setDefaultTimeout(8000);
  await page.addInitScript({content:axe.source});
  await page.goto(app.url);
  await page.waitForSelector('#connection-dot.connected',{state:'attached'});
  async function check(name) {
    const issues = await page.evaluate(async()=>{
      const result = await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});
      return result.violations.map(rule=>[rule.id,rule.nodes.map(n=>[n.target.join(' '),n.failureSummary])]);
    });
    const overflow = await page.evaluate(()=>['html','dialog[open]','.chat-column','.topbar','.composer','#task-filters','#chat-tools:popover-open','.mcp-panel','.schedule-field'].filter(s=>{
      const n = document.querySelector(s);
      return n && n.scrollWidth > n.clientWidth + 1;
    }));
    if (overflow.length) issues.push(['overflow',overflow]);
    if (issues.length) failures.push([name,issues]);
    console.log(name,issues.length ? JSON.stringify(issues) : 'passed');
    if (process.env.TONK_PROJECT_SHOTS) await page.screenshot({path:join(process.env.TONK_PROJECT_SHOTS,name+'.png')});
  }
  for (const [theme,width] of [['dark',1280],['light',320]]) {
    await page.setViewportSize({width,height:760});
    if(theme==='light'){
      await page.click('#connect-model');
      await page.click('#theme-toggle');
      await page.keyboard.press('Escape');
    }
    await check(theme+'-chat');
    await page.click('#more-tools');
    await check(theme+'-tools');
    await page.click('#mcp-toggle');
    await page.click('#mcp-custom summary');
    await check(theme+'-connections');
    await page.click('#mcp-custom summary');
    await page.keyboard.press('Escape');
    await page.click('#switch-project');
    await check(theme+'-projects');
    await page.click('#create-project');
    await page.click('#project-reference summary');
    await check(theme+'-editor');
    await page.keyboard.press('Escape');
    await page.click('#connect-model');
    await check(theme+'-setup');
    await page.keyboard.press('Escape');
    await page.click('#mobile-menu');
    await page.waitForSelector('#workspace-sidebar');
    await check(theme+'-navigation');
    await page.keyboard.press('Escape');
  }
  const e=app.engine;
  const {conversation}=e.saveProject({name:'Travel and holiday planning',instructions:'Plan for two people.'});
  const conversationId=conversation.id;
  const waiting=e.createTask({conversationId,content:'Plan a trip'});
  const surfaceId='route';
  const surface=updateSurface(null,JSON.stringify([
    {version:'v0.9',createSurface:{surfaceId,catalogId}},
    {version:'v0.9',updateComponents:{surfaceId,components:[
      {id:'root',component:'Card',child:'layout'},
      {id:'layout',component:'Column',children:['title','views','slider','go']},
      {id:'title',component:'Text',variant:'h2',text:'Where should we go?'},
      {id:'views',component:'Tabs',tabs:[{title:'Train',child:'one'},{title:'Bike',child:'two'}]},
      {id:'one',component:'Text',text:'Take the train'},
      {id:'two',component:'Text',text:'Cycle along the coast'},
      {id:'slider',component:'Slider',label:'Days',min:1,max:10,value:{path:'/days'}},
      {id:'go',component:'Button',child:'label',variant:'primary',action:{event:{name:'go',context:{days:{path:'/days'}}}}},
      {id:'label',component:'Text',text:'Show itinerary'}
    ]}}
  ]));
  e.store.patch('tasks',waiting.id,{status:'waiting',waitReason:'a2ui',surface,question:'Where should we go?'});
  e.store.message(conversationId,'assistant','Where should we go?',waiting.id,surface.revision);
  const failed=e.createTask({conversationId,content:'Check the weather'});
  e.store.patch('tasks',failed.id,{status:'failed',error:'The provider rejected your API key.'});
  e.store.message(conversationId,'assistant','## Routes\n\n| Train | Travel time | Fare | Stops |\n|---|---|---|---|\n| Coast | 2 hours | $52 | 4 |');
  e.store.saveMemory({title:'Equipment',content:'Bring a camera.'});
  e.store.saveSettings({provider:'compatible',model:'fixture',baseUrl:'http://localhost:11434/v1'});
  await page.addInitScript(id=>sessionStorage.setItem('tonk.conversation',id),conversationId);
  for (const [theme,width] of [['dark',320],['light',1280]]) {
    await page.evaluate(value=>localStorage.setItem('tonk.theme',value),theme);
    await page.setViewportSize({width,height:760});
    await page.goto(app.url+'/#chat');
    await page.reload();
    await page.waitForSelector('.a2ui');
    await check(theme+'-response');
    await page.click('#more-tools');
    await page.click('#schedule-button');
    await check(theme+'-schedule');
    await page.click('#clear-schedule');
    await page.setViewportSize({width:667,height:320});
    await page.click('#more-tools');
    await page.click('#mcp-toggle');
    await check(theme+'-landscape');
    await page.keyboard.press('Escape');
    await page.setViewportSize({width,height:760});
    await page.click('#switch-project');
    await check(theme+'-project-home');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Shift+F');
    await page.waitForSelector('.chat-result');
    await check(theme+'-search');
    await page.keyboard.press('Escape');
    for (const view of ['tasks','memory','history','chat']) {
      await page.click('#mobile-menu');
      await page.click('[data-view="'+view+'"]');
      if (view!=='chat') await check(theme+'-'+view);
    }
  }
  if(failures.length) throw new Error(failures.length+' states failed accessibility checks');
} finally {
  await browser?.close();
  await app.close();
  await rm(dataDir,{recursive:true,force:true});
}
