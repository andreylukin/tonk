// Deterministic browser integration fixture. This is not a fake model in the app.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { WebTools } from '../src/web.mjs';
import { chromium } from 'playwright';
import { createApp } from '../src/server.mjs';

const dataDir = await mkdtemp(join(tmpdir(), 'tonk-browser-test-'));
const output = new URL('../test-results/', import.meta.url);
await mkdir(output, { recursive: true });
const completedReply = 'Created plan.md and checked that it exists.\n\n**Packing note**\n```text\nPack light.\n```';
const model = async ({ messages }) => {
  const prompt = messages.findLast(m => m.role === 'user')?.content || '';
  const latest = messages.at(-1);
  if (latest.role === 'tool') return { text: completedReply, toolCalls: [] };
  if (prompt === 'Saturday') return { text: 'Saturday works. Your answer resumed the original task.', toolCalls: [] };
  if (prompt.includes('Ask me')) return { text: '', toolCalls: [{ id: 'question-fixture', name: 'bash', arguments: { command: "tonk ask 'Which day works?'" } }] };
  return { text: '', toolCalls: [{ id: 'work-fixture', name: 'bash', arguments: { command: "printf '# A small plan\\nPack light.\\n' > plan.md\ntonk memory write --title 'Packing preference' --content 'Travel light' --tags travel\ntonk verify 'test -s plan.md'" } }] };
};
const setupWindow = new EventEmitter();
setupWindow.kill = () => setupWindow.emit('exit', 0);
const web = new WebTools({dataDir, setupLauncher: async () => setupWindow});
const app = await createApp({ dataDir, port: 0, model, web });
function waitForTask(predicate) {
  return new Promise((resolve, reject) => {
    const inspect = () => {
      const task = app.engine.store.list('tasks').find(predicate);
      if (!task) return;
      clearTimeout(timer);
      app.engine.off('change', inspect);
      resolve(task);
    };
    const timer = setTimeout(() => {
      app.engine.off('change', inspect);
      reject(new Error('Timed out waiting for the expected task state'));
    }, 15000);
    app.engine.on('change', inspect);
    inspect();
  });
}
const errors = [];
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.TONK_CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url });
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const clipboardText = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(app.url);
  await page.locator('#connect-model').waitFor({ state: 'visible' });
  async function checkTheme(expected) {
    const result = await page.evaluate(() => {
      function luminance(color) {
        const [r,g,b] = color.match(/\d+/g).map(n => Number(n)/255)
          .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
        return .2126*r + .7152*g + .0722*b;
      }
      const contrast = (selector, background, pseudo) => {
        const a = luminance(getComputedStyle(document.querySelector(selector),pseudo).color);
        const b = luminance(getComputedStyle(document.querySelector(background)).backgroundColor);
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      };
      return {
        scheme:getComputedStyle(document.documentElement).colorScheme,
        ratios:[contrast('.welcome h1','html'), contrast('#more-tools','#chat-form'),
          contrast('#message-input','#chat-form','::placeholder'),contrast('#connect-model','#connect-model')]
      };
    });
    assert.equal(result.scheme, expected);
    for (const ratio of result.ratios) assert.ok(ratio >= 4.5, expected + ' contrast ' + ratio);
  }
  await checkTheme('dark');
  await page.click('#connect-model');
  await page.click('#theme-toggle');
  await page.reload();
  await page.locator('#connect-model').waitFor();
  await checkTheme('light');
  await page.click('#connect-model');
  await page.click('#theme-toggle');
  await page.keyboard.press('Escape');
  await checkTheme('dark');
  await page.screenshot({ path: new URL('desktop.png', output).pathname, fullPage: true });
  assert.equal(await page.locator('#send-button, #model-label, #chat-starters').evaluateAll(
    elements => elements.some(el => el.checkVisibility())), false);
  for (const width of [320, 360, 390, 700]) {
    await page.setViewportSize({width, height: 760});
    const button = await page.locator('#connect-model').boundingBox();
    assert.ok(button.height >= 44 && button.x >= 0 && button.x + button.width <= width);
    if (width === 390) await page.screenshot({ path: new URL('mobile-setup.png', output).pathname, animations: 'disabled' });
  }
  await page.setViewportSize({width: 1440, height: 960});
  await page.fill('#message-input', 'Keep this draft through setup');
  await page.click('#connect-model');
  await page.click('#browser-accounts summary');
  await page.click('#browser-setup');
  await page.locator('#browser-setup-status').filter({hasText:'lock your password manager'}).waitFor();
  assert.equal(await page.isDisabled('#browser-setup'), true);
  setupWindow.kill();
  await page.locator('#browser-setup:enabled').waitFor();
  assert.equal(await page.inputValue('#message-input'), 'Keep this draft through setup');
  assert.equal(await page.locator('#workers-input').isVisible(), false);
  await page.getByText('Advanced settings', { exact: true }).click();
  assert.equal(await page.locator('#workers-input').isVisible(), true);
  assert.equal(await page.getByLabel('Execution backend').inputValue(), 'Unkernel · WebAssembly');
  await page.selectOption('#provider-input', 'compatible');
  await page.fill('#model-input', 'integration-fixture');
  await page.fill('#base-url-input', 'http://localhost:9999/v1');
  await page.click('#save-settings');
  await page.locator('#settings-dialog').waitFor({ state: 'hidden' });

  await page.locator('#send-button').waitFor();
  assert.equal(await page.inputValue('#message-input'), 'Keep this draft through setup');
  assert.equal(await page.locator('.starter-card').first().isVisible(), false);
  await page.click('#more-tools');
  assert.equal(await page.locator('.starter-card').first().isVisible(), false, 'Starters must not overwrite a draft');
  await page.keyboard.press('Escape');
  await page.locator('#chat-tools').waitFor({ state:'hidden' });
  assert.equal(await page.inputValue('#message-input'), 'Keep this draft through setup');
  await page.fill('#message-input', '');
  await page.click('#more-tools');
  await page.locator('.starter-card').first().click();
  assert.ok(await page.inputValue('#message-input'));
  assert.equal(await page.locator('.starter-card').first().isVisible(), false);
  await page.fill('#message-input', '');

  // Use the real clipboard and native editing shortcuts, not a mocked paste handler.
  const pastedDraft = 'A copied line\n**Keep markdown**\nSecond line — café';
  await page.evaluate(value => navigator.clipboard.writeText(value), pastedDraft);
  await page.click('#message-input');
  await page.keyboard.press(`${modifier}+V`);
  assert.equal(await page.inputValue('#message-input'), pastedDraft);
  await page.keyboard.press(`${modifier}+A`);
  await page.keyboard.press(`${modifier}+C`);
  assert.equal(await clipboardText(), pastedDraft);
  await page.keyboard.press(`${modifier}+X`);
  assert.equal(await page.inputValue('#message-input'), '');
  await page.keyboard.press(`${modifier}+V`);
  assert.equal(await page.inputValue('#message-input'), pastedDraft);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Meta+Backspace');
  assert.equal(await page.inputValue('#message-input'), '', 'Command+Backspace clears the entire multiline draft');
  await page.keyboard.press(`${modifier}+Z`);
  assert.equal(await page.inputValue('#message-input'), pastedDraft, 'Clear draft must retain native Undo');

  await page.fill('#message-input', 'Make a tiny packing plan');
  await page.click('#send-button');
  await page.locator('#chat-messages').getByText('Created plan.md and checked that it exists.', { exact: true }).waitFor();
  assert.equal(app.engine.store.list('tasks').length, 1);
  assert.equal(app.engine.store.list('tasks')[0].verification, 'check_passed');

  const assistantMessage = page.locator('#chat-messages .message.assistant').first();
  await assistantMessage.getByRole('button', { name: 'Copy message', exact: true }).click();
  await page.getByText('Message copied.', { exact: true }).waitFor();
  assert.equal(await clipboardText(), completedReply, 'Copy keeps the original Markdown and line breaks');
  const selectedMessage = await assistantMessage.elementHandle();
  await assistantMessage.locator('.message-body p').first().click();
  const selectedText = await selectedMessage.evaluate(element => {
    const paragraph = element.querySelector('.message-body p');
    const range = document.createRange(); range.selectNodeContents(paragraph);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    return selection.toString();
  });
  // Deliberate server fixture changes exercise actual SSE/rendering while text is selected.
  const initialTask = app.engine.store.list('tasks')[0];
  app.engine.store.patch('tasks', initialTask.id, { status: 'running' }); app.engine.emit('change');
  await page.locator('#chat-messages .working-line').waitFor();
  assert.equal(await selectedMessage.evaluate(element => element.isConnected), true, 'Task updates must keep the selected message node');
  assert.equal(await page.evaluate(() => getSelection().toString()), selectedText);
  app.engine.store.message(initialTask.conversationId, 'assistant', 'QA fixture: an additional message arrived.'); app.engine.emit('change');
  await page.getByText('QA fixture: an additional message arrived.', { exact: true }).waitFor();
  assert.equal(await selectedMessage.evaluate(element => element.isConnected), true, 'Appending messages must preserve earlier nodes');
  assert.equal(await page.evaluate(() => getSelection().toString()), selectedText);
  await page.keyboard.press(`${modifier}+C`);
  assert.equal(await clipboardText(), selectedText, 'Selected text remains copyable after live updates');
  app.engine.store.patch('tasks', initialTask.id, { status: 'completed' }); app.engine.emit('change');
  await page.locator('#chat-messages .working-line').waitFor({ state: 'hidden' });

  await page.click('#mobile-menu');
  await page.click('[data-view="memory"]');
  await page.locator('#memory-list').getByText('Packing preference', { exact: true }).waitFor();
  await page.click('#add-memory');
  await page.fill('#memory-title', 'Testing preference');
  await page.fill('#memory-content', 'Prefer a small, clear first version.');
  await page.locator('#memory-form button[type="submit"]').click();
  await page.locator('#memory-list').getByText('Testing preference', { exact: true }).waitFor();
  await page.fill('#memory-search', 'travel');
  assert.equal(await page.locator('#memory-list').getByText('Testing preference', { exact: true }).count(), 0);
  await page.click('#mobile-menu');
  await page.click('[data-view="history"]');
  await page.locator('#snapshot-list .snapshot-card, #snapshot-list .snapshot-item').first().waitFor();
  await page.click('#mobile-menu');
  await page.click('[data-view="chat"]');

  // Drafts and schedules must stay attached to their conversation.
  await page.setViewportSize({width:740,height:364});
  await page.fill('#message-input', 'Unsent packing note');
  await page.click('#more-tools');
  await page.click('#mcp-toggle');
  await page.click('#mcp-custom summary');
  await page.locator('#mcp-add').scrollIntoViewIfNeeded();
  await page.locator('#send-button').click({trial:true});
  await page.keyboard.press('Escape');
  await page.locator('#chat-tools').waitFor({ state:'hidden' });
  await page.setViewportSize({width:1440,height:960});
  await page.click('#more-tools');
  await page.click('#schedule-button');
  await page.click('#send-button');
  assert.equal(await page.inputValue('#message-input'),'Unsent packing note');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'schedule-input');
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const scheduled = new Date(+tomorrow - tomorrow.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await page.fill('#schedule-input', scheduled);
  await page.click('#more-tools');
  await page.click('#schedule-button');
  assert.equal(await page.locator('#schedule-input').isVisible(),true,'A scheduled time must stay visible');
  assert.equal(await page.inputValue('#schedule-input'),scheduled);
  // Hold back state refreshes so a fast SSE response cannot hide the selection race.
  const gate = Promise.withResolvers();
  const delayRefresh = async route => { await gate.promise; await route.continue(); };
  await page.route('**/api/state*', delayRefresh);
  try {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/conversations') && r.request().method() === 'POST'),
      page.click('#quick-chat')
    ]);
    const created = await response.json();
    await page.waitForFunction(id => localStorage.getItem('tonk.conversation') === id, created.id);
    assert.equal(await page.locator('#conversation-list .conversation-item.active')
      .getAttribute('data-conversation', {timeout: 1500}), created.id);
  } finally {
    gate.resolve();
    await page.unrouteAll({behavior: 'wait'});
  }
  await page.locator('#conversation-list .conversation-item.active').filter({ hasText: 'New conversation' }).waitFor({state:'attached'});
  assert.equal(await page.inputValue('#message-input'), '', 'A new conversation must start with its own empty draft');
  assert.equal(await page.inputValue('#schedule-input'), '', 'A new conversation must not inherit another conversation’s schedule');
  await page.fill('#message-input', 'Unsent second draft');
  const firstConversation = page.locator('#conversation-list .conversation-item').filter({ hasText: 'Make a tiny packing plan' });
  const secondId = await page.locator('.conversation-item.active').getAttribute('data-conversation');
  const secondConversation = page.locator('#conversation-list [data-conversation="'+secondId+'"]');
  await page.click('#mobile-menu');
  await firstConversation.click();
  assert.equal(await page.inputValue('#message-input'), 'Unsent packing note');
  assert.equal(await page.inputValue('#schedule-input'), scheduled);
  await page.click('#mobile-menu');
  assert.equal(await secondConversation.textContent(),'Draft · Unsent second draft');
  await secondConversation.click();
  assert.equal(await page.inputValue('#message-input'), 'Unsent second draft');
  assert.equal(await page.inputValue('#schedule-input'), '');
  await page.click('#message-input');
  await page.keyboard.press('Meta+Backspace');
  await page.click('#mobile-menu');
  await firstConversation.click();
  assert.equal(await page.inputValue('#message-input'), 'Unsent packing note');
  await page.click('#mobile-menu');
  assert.equal(await secondConversation.textContent(),'New conversation');
  await secondConversation.click();
  assert.equal(await page.inputValue('#message-input'), '', 'A cleared draft must stay empty after changing conversations');
  await page.click('#mobile-menu');
  await firstConversation.click();
  await page.fill('#message-input', '');
  await page.click('#clear-schedule');

  await page.fill('#message-input', 'Ask me which day works');
  await page.click('#send-button');
  await page.locator('#reply-context').waitFor({ state: 'visible' });
  const questionTask = app.engine.store.list('tasks').find(task => task.prompt === 'Ask me which day works');

  // Choosing New task must not submit the new request as an answer.
  await page.click('#mobile-menu');
  await page.click('[data-view="tasks"]');
  await page.click('#new-task');
  await page.locator('#reply-context').waitFor({ state: 'hidden' });
  await page.fill('#message-input', 'Make a separate packing checklist');
  await page.click('#send-button');
  await waitForTask(task => task.prompt === 'Make a separate packing checklist' && task.status === 'completed');
  assert.equal(app.engine.store.list('tasks').length, 3, 'New task must create another task even while a question is pending');
  assert.equal(app.engine.store.get('tasks', questionTask.id).status, 'waiting', 'New task must leave the earlier question unanswered');
  await page.locator('#chat-messages .message-reply').click();
  await page.locator('#reply-context').waitFor({ state: 'visible' });
  await page.fill('#message-input', 'Saturday');
  await page.click('#send-button');
  await page.locator('#chat-messages').getByText('Saturday works. Your answer resumed the original task.', { exact: true }).waitFor();
  await page.locator('#send-button:not([disabled])').waitFor();
  assert.equal(await page.inputValue('#message-input'), '', 'A successful answer must clear its unchanged composer draft');
  assert.equal(app.engine.store.list('tasks').length, 3, 'A reply must resume the same task');
  assert.equal(app.engine.store.get('tasks', questionTask.id).status, 'completed');
  const atBottom = () => {
    const list = document.querySelector('#chat-scroll');
    return list.scrollHeight - list.scrollTop <= list.clientHeight + 2;
  };
  await page.waitForFunction(atBottom);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(atBottom);
  await page.screenshot({ path: new URL('mobile.png', output).pathname, fullPage: true, animations: 'disabled' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Mobile viewport should not overflow');
  await page.click('#mobile-menu');
  await page.click('[data-view="tasks"]');
  await page.getByRole('heading', { name: 'Work', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: desktop/mobile chat, native clipboard and Undo, Command+Backspace clear, message copying and selection through live updates, settings, real Bash + Git + verification, memory search/create, history, isolated drafts and schedules, new-task reply escape, question reply, no JS errors.');
} finally { await browser?.close(); await app.close(); await rm(dataDir, { recursive: true, force: true }); }
