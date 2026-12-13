import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../src/engine.mjs';

// Generate repeatable user histories against real SQLite without invoking a model.
// Each seed has its own workspace. Only external execution is held back.
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-workflow-'));
  const open = () => {
    const engine = new Engine({dataDir, runtime:{capabilities:()=>({}),close:async()=>{}}});
    engine.drain = () => {};
    return engine;
  };
  let engine = open();
  t.after(async () => {
    await engine.close();
    await rm(dataDir,{recursive:true,force:true});
  });
  return { get engine() { return engine; }, async restart() { await engine.close(); engine = open(); } };
}

for (let seed=1; seed<=16; seed++) {
  test('conversation and queue consistency across restart, seed ' + seed, async t => {
    const f = await fixture(t);
    let n = seed;
    function choose(list) {
      n = (Math.imul(n,1664525) + 1013904223) >>> 0;
      return list[Math.floor(n / 2**32 * list.length)];
    }
    const threads = [f.engine.state().conversationId, f.engine.createConversation().id, f.engine.createConversation().id];
    const tasks = new Map();
    const messages = new Map(threads.map(id => [id,[]]));
    for (let i=0; i<30; i++) {
      const conversationId = choose(threads);
      const target = choose([...tasks.values()]);
      const content = choose(['Draft 📝','مرحبا','行程','<note>','first\nsecond']) + ' ' + i;
      const op = choose(['add','add','schedule','cancel','reply','pause','resume','invalid']);
      if (i === 15) {
        await f.restart();
      } else if (!target || op === 'add' || op === 'schedule') {
        const scheduledAt = op === 'schedule' ? '2099-02-10T05:30:00.000Z' : null;
        const task = f.engine.createTask({conversationId,content,scheduledAt});
        tasks.set(task.id,{id:task.id,conversationId,status:'queued',scheduledAt});
        messages.get(conversationId).push(content);
      } else if (op === 'cancel') {
        f.engine.cancel(target.id);
        target.status = 'cancelled';
      } else if (op === 'pause' && target.status === 'queued') {
        f.engine.store.patch('tasks',target.id,{status:'running',scheduledAt:null});
        await f.engine.pause(target.id,{type:'question',question:content});
        target.status = 'waiting';
        target.scheduledAt = null;
        messages.get(target.conversationId).push(content);
      } else if (op === 'reply' && target.status === 'waiting') {
        f.engine.reply(target.id,content);
        target.status = 'queued';
        messages.get(target.conversationId).push(content);
        assert.throws(()=>f.engine.reply(target.id,content),/not waiting/);
      } else if (op === 'resume') {
        assert.throws(()=>f.engine.resume(target.id),/interrupted or failed/);
      } else {
        assert.throws(()=>f.engine.createTask({conversationId,content:'  \n '}),/Enter a message/);
      }
      const state = f.engine.state(conversationId);
      assert.equal(state.tasks.length,tasks.size);
      for (const task of state.tasks) {
        const expected = tasks.get(task.id);
        assert.equal(task.status,expected.status);
        assert.equal(task.scheduledAt,expected.scheduledAt);
        assert.equal(task.conversationId,expected.conversationId);
        assert.equal(task.rootId,task.id);
        assert.equal('transcript' in task,false);
        assert.equal(Boolean(task.question),task.status === 'waiting');
      }
      assert.equal(state.stats.waiting,[...tasks.values()].filter(t=>t.status==='waiting').length);
      assert.deepEqual(state.messages.map(m=>m.content),messages.get(conversationId));
    }
    await f.restart();
    for (const id of threads) assert.deepEqual(f.engine.state(id).messages.map(m=>m.content),messages.get(id));
  });
}

// Exhaust every subset of acknowledged calls in a batch of three. A resumed
// transcript must contain exactly one result per call and keep known outcomes.
for (let mask=0; mask<8; mask++) {
  test('interrupted tool batch preserves completed calls, mask ' + mask, async t => {
    const f = await fixture(t);
    const conversationId = f.engine.state().conversationId;
    const {id} = f.engine.createTask({conversationId,content:'Prepare a report'});
    const toolCalls = ['read','draft','check'].map(id=>({id,name:'bash',arguments:{command:id}}));
    const known = toolCalls.filter((_,i)=>mask & (1<<i));
    const transcript = [
      {role:'user',content:'Prepare a report'},
      {role:'assistant',content:'',toolCalls},
      ...known.map(c=>({role:'tool',toolCallId:c.id,content:'saved '+c.id}))
    ];
    f.engine.store.patch('tasks',id,{status:'running',transcript});
    await f.restart();
    assert.equal(f.engine.store.get('tasks',id).status,'interrupted');
    f.engine.resume(id);
    const recovered = f.engine.store.get('tasks',id);
    assert.equal(recovered.status,'queued');
    const results = recovered.transcript.filter(m=>m.role==='tool');
    assert.equal(results.length,3);
    for (const call of toolCalls) {
      const result = results.find(m=>m.toolCallId===call.id);
      if (known.includes(call)) assert.equal(result.content,'saved '+call.id);
      else assert.match(result.content,/unknown/);
    }
    assert.throws(()=>f.engine.resume(id),/interrupted or failed/);
    assert.deepEqual(f.engine.store.list('commands'),[]);
  });
}
