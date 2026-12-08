// Deterministic browser integration fixture. This is not a fake model in the app.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../src/server.mjs';

const dataDir = await mkdtemp(join(tmpdir(), 'tonk-browser-test-'));
const output = new URL('../test-results/', import.meta.url);
await mkdir(output, { recursive: true });
const model = async ({ messages }) => {
  const prompt = messages.findLast(m => m.role === 'user')?.content || '';
  const latest = messages.at(-1);
  if (latest.role === 'tool') return { text: 'Created plan.md and checked that it exists.', toolCalls: [] };
  if (prompt === 'Saturday') return { text: 'Saturday works. Your answer resumed the original task.', toolCalls: [] };
  if (prompt.includes('Ask me')) return { text: '', toolCalls: [{ id: 'question-fixture', name: 'bash', arguments: { command: "tonk ask 'Which day works?'" } }] };
  return { text: '', toolCalls: [{ id: 'work-fixture', name: 'bash', arguments: { command: "printf '# A small plan\\nPack light.\\n' > plan.md\ntonk memory write --title 'Packing preference' --content 'Travel light' --tags travel\ntonk verify 'test -s plan.md'" } }] };
};
const app = await createApp({ dataDir, port: 0, model });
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
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(app.url);
  await page.locator('#connect-model').waitFor({ state: 'visible' });
  await page.screenshot({ path: new URL('desktop.png', output).pathname, fullPage: true });
  await page.click('#connect-model');
  await page.selectOption('#provider-input', 'compatible');
  await page.fill('#model-input', 'integration-fixture');
  await page.fill('#base-url-input', 'http://localhost:9999/v1');
  await page.click('#save-settings');
  await page.locator('#settings-dialog').waitFor({ state: 'hidden' });
  await page.fill('#message-input', 'Make a tiny packing plan');
  await page.click('#send-button');
  await page.locator('#chat-messages').getByText('Created plan.md and checked that it exists.', { exact: true }).waitFor();
  assert.equal(app.engine.store.list('tasks').length, 1);
  assert.equal(app.engine.store.list('tasks')[0].verification, 'check_passed');
  await page.click('[data-view="memory"]');
  await page.getByText('Packing preference', { exact: true }).waitFor();
  await page.click('#add-memory');
  await page.fill('#memory-title', 'Testing preference');
  await page.fill('#memory-content', 'Prefer a small, clear first version.');
  await page.locator('#memory-form button[type="submit"]').click();
  await page.getByText('Testing preference', { exact: true }).waitFor();
  await page.fill('#memory-search', 'travel');
  assert.equal(await page.getByText('Testing preference', { exact: true }).count(), 0);
  await page.click('[data-view="history"]');
  await page.locator('#snapshot-list .snapshot-card, #snapshot-list .snapshot-item').first().waitFor();
  await page.click('[data-view="chat"]');

  // Drafts and schedules must stay attached to their conversation.
  await page.fill('#message-input', 'Unsent packing note');
  await page.click('#schedule-button');
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const scheduled = new Date(+tomorrow - tomorrow.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await page.fill('#schedule-input', scheduled);
  await page.click('#new-chat');
  await page.locator('#conversation-list .conversation-item.active').filter({ hasText: 'New conversation' }).waitFor();
  assert.equal(await page.inputValue('#message-input'), '', 'A new conversation must start with its own empty draft');
  assert.equal(await page.inputValue('#schedule-input'), '', 'A new conversation must not inherit another conversation’s schedule');
  await page.fill('#message-input', 'Unsent second draft');
  const firstConversation = page.locator('#conversation-list .conversation-item').filter({ hasText: 'Make a tiny packing plan' });
  const secondConversation = page.locator('#conversation-list .conversation-item').filter({ hasText: 'New conversation' });
  await firstConversation.click();
  assert.equal(await page.inputValue('#message-input'), 'Unsent packing note');
  assert.equal(await page.inputValue('#schedule-input'), scheduled);
  await secondConversation.click();
  assert.equal(await page.inputValue('#message-input'), 'Unsent second draft');
  assert.equal(await page.inputValue('#schedule-input'), '');
  await firstConversation.click();
  await page.fill('#message-input', '');
  await page.click('#clear-schedule');

  await page.fill('#message-input', 'Ask me which day works');
  await page.click('#send-button');
  await page.locator('#reply-context').waitFor({ state: 'visible' });
  const questionTask = app.engine.store.list('tasks').find(task => task.prompt === 'Ask me which day works');

  // Choosing New task must not submit the new request as an answer.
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
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: new URL('mobile.png', output).pathname, fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Mobile viewport should not overflow');
  await page.click('#mobile-menu');
  await page.click('[data-view="tasks"]');
  await page.getByRole('heading', { name: 'Work', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: desktop/mobile chat, settings, real Bash + Git + verification, memory search/create, history, isolated drafts and schedules, new-task reply escape, question reply, no JS errors.');
} finally { await browser?.close(); await app.close(); await rm(dataDir, { recursive: true, force: true }); }
