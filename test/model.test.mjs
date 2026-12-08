import test from 'node:test';
import assert from 'node:assert/strict';
import { complete, compactContext, buildSystemPrompt, ModelError } from '../src/model.mjs';

const settings = { provider: 'openai', apiKey: 'secret-test-key', model: 'test-model' };
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const call = id => ({ id, name: 'bash', arguments: { command: `printf '${id}'` } });

test('OpenAI adapter submits sole Bash tool and preserves tool IDs', async () => {
  let request;
  const result = await complete({ settings, system: 'Be useful', messages: [
    { role: 'user', content: 'Inspect files' },
    { role: 'assistant', content: '', toolCalls: [call('a')] },
    { role: 'tool', content: 'a', toolCallId: 'a' },
  ], fetchImpl: async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return jsonResponse({ choices: [{ message: { content: 'Checking', tool_calls: [{ id: 'b', type: 'function', function: { name: 'bash', arguments: '{"command":"pwd"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 22, completion_tokens: 8 } });
  } });
  assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(request.init.headers.authorization, 'Bearer secret-test-key');
  assert.equal(request.init.redirect, 'error');
  assert.equal(request.body.tools.length, 1);
  assert.equal(request.body.tools[0].function.name, 'bash');
  assert.equal(request.body.messages[2].tool_calls[0].id, 'a');
  assert.equal(request.body.messages[3].tool_call_id, 'a');
  assert.deepEqual(result, { text: 'Checking', toolCalls: [{ id: 'b', name: 'bash', arguments: { command: 'pwd' } }], usage: { inputTokens: 22, outputTokens: 8 } });
});

test('Anthropic adapter groups multiple results in one user turn', async () => {
  let request;
  const result = await complete({ settings: { ...settings, provider: 'anthropic' }, system: 'hello', messages: [
    { role: 'user', content: 'Inspect' },
    { role: 'assistant', content: 'Checking', toolCalls: [call('a'), call('b')] },
    { role: 'tool', content: 'a result', toolCallId: 'a' },
    { role: 'tool', content: 'b result', toolCallId: 'b' },
  ], fetchImpl: async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return jsonResponse({ content: [{ type: 'text', text: 'Done' }], stop_reason: 'end_turn', usage: { input_tokens: 12, cache_read_input_tokens: 10, cache_creation_input_tokens: 2, output_tokens: 4 } });
  } });
  assert.equal(request.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(request.init.headers['x-api-key'], 'secret-test-key');
  assert.equal(request.body.system, 'hello');
  assert.equal(request.body.messages.length, 3);
  assert.equal(request.body.messages[2].role, 'user');
  assert.deepEqual(request.body.messages[2].content.map(block => block.tool_use_id), ['a', 'b']);
  assert.equal(result.text, 'Done');
  assert.equal(result.usage.inputTokens, 24);
});

test('compatible provider allows local keyless endpoint and max_tokens', async () => {
  await complete({ settings: { provider: 'compatible', model: 'local', baseUrl: 'http://localhost:11434/v1/' }, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async (url, init) => {
    assert.equal(url, 'http://localhost:11434/v1/chat/completions');
    assert.equal(init.headers.authorization, undefined);
    assert.equal(JSON.parse(init.body).max_tokens, 8192);
    return jsonResponse({ choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }] });
  } });
});

test('both providers receive actual screenshot data, not a filesystem path', async () => {
  const screenshot = { data: 'aGVsbG8=', mimeType: 'image/png' };
  const messages = [{ role: 'user', content: 'Inspect this screenshot', images: [screenshot] }];
  for (const provider of ['openai', 'anthropic']) {
    await complete({ settings: { ...settings, provider }, messages, fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const image = body.messages[0].content[1];
      if (provider === 'openai') {
        assert.equal(image.type, 'image_url');
        assert.equal(image.image_url.url, 'data:image/png;base64,aGVsbG8=');
        return jsonResponse({ choices: [{ message: { content: 'Observed' } }] });
      }
      assert.equal(image.type, 'image');
      assert.deepEqual(image.source, { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' });
      return jsonResponse({ content: [{ type: 'text', text: 'Observed' }] });
    } });
  }
});

test('provider errors do not leak API keys or provider body and do not retry', async () => {
  let requests = 0;
  await assert.rejects(() => complete({ settings, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async () => {
    requests++;
    return new Response('Bad key secret-test-key with private prompt', { status: 401 });
  } }), error => error instanceof ModelError && error.status === 401 && !error.message.includes('secret-test-key') && !error.message.includes('private prompt'));
  assert.equal(requests, 1);
});

test('invalid commands, duplicate calls, and truncated outputs cannot execute', async () => {
  for (const message of [
    { content: null, tool_calls: [{ id: 'a', function: { name: 'bash', arguments: 'broken' } }] },
    { content: null, tool_calls: [{ id: 'a', function: { name: 'send_email', arguments: '{}' } }] },
    { content: null, tool_calls: [{ id: 'a', function: { name: 'bash', arguments: '{"command":"pwd","extra":true}' } }] },
    { content: null, tool_calls: [{ id: 'a', function: { name: 'bash', arguments: '{"command":"pwd"}' } }, { id: 'a', function: { name: 'bash', arguments: '{"command":"ls"}' } }] },
  ]) {
    await assert.rejects(() => complete({ settings, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async () => jsonResponse({ choices: [{ message, finish_reason: 'tool_calls' }] }) }), error => error.code === 'INVALID_TOOL_CALL');
  }
  await assert.rejects(() => complete({ settings, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async () => jsonResponse({ choices: [{ message: { content: 'I have done' }, finish_reason: 'length' }] }) }), error => error.code === 'OUTPUT_LIMIT');
});

test('missing tool results rejected before network request', async () => {
  let requests = 0;
  await assert.rejects(() => complete({ settings, messages: [{ role: 'assistant', content: '', toolCalls: [call('a')] }], fetchImpl: async () => { requests++; } }), error => error.code === 'INVALID_TRANSCRIPT');
  assert.equal(requests, 0);
});

test('abort is propagated and network details sanitized', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => complete({ settings, signal: controller.signal, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async () => { throw new DOMException('cancelled', 'AbortError'); } }), error => error.name === 'AbortError');
  await assert.rejects(() => complete({ settings, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async () => { throw new Error('key=secret-test-key'); } }), error => error.code === 'NETWORK_ERROR' && !error.message.includes('secret-test-key'));
});

test('context compaction preserves complete recent tool transactions', () => {
  const messages = [{ role: 'user', content: 'Find the exact answer' }];
  for (let i = 0; i < 25; i++) messages.push(
    { role: 'assistant', content: '', toolCalls: [call(`a${i}`), call(`b${i}`)] },
    { role: 'tool', content: 'x'.repeat(300), toolCallId: `a${i}` },
    { role: 'tool', content: 'y'.repeat(300), toolCallId: `b${i}` },
  );
  const copy = JSON.stringify(messages);
  const compact = compactContext(messages, { maxChars: 6000, keepRecent: 4, historyPath: '/tasks/t/transcript.json' });
  assert.ok(JSON.stringify(compact).length <= 6000);
  assert.match(compact[0].content, /\/tasks\/t\/transcript.json/);
  assert.match(compact[1].content, /Find the exact answer/);
  assert.equal(compact.at(-1).toolCallId, 'b24');
  const pending = new Set();
  for (const message of compact) {
    if (message.toolCalls) for (const tool of message.toolCalls) pending.add(tool.id);
    if (message.role === 'tool') { assert.ok(pending.has(message.toolCallId)); pending.delete(message.toolCallId); }
  }
  assert.equal(pending.size, 0);
  assert.equal(JSON.stringify(messages), copy);
});

test('one oversized exchange becomes labeled bounded excerpt, never orphan tools', () => {
  const messages = [{ role: 'user', content: 'Check the file' }, { role: 'assistant', content: '', toolCalls: [call('a')] }, { role: 'tool', content: 'a\\\n'.repeat(20_000), toolCallId: 'a' }];
  const compact = compactContext(messages, { maxChars: 4096 });
  assert.ok(JSON.stringify(compact).length <= 4096);
  assert.ok(compact.every(message => message.role === 'user'));
  assert.match(compact.at(-1).content, /Latest archived exchange excerpt/);
});

test('context limits image count separately without dropping the latest screenshot bytes', () => {
  const messages = Array.from({ length: 5 }, (_, i) => ({ role: 'user', content: `Screen ${i}`, images: [{ data: Buffer.from(`${i}`.repeat(5000)).toString('base64'), mimeType: 'image/png' }] }));
  const result = compactContext(messages, { maxChars: 2048, maxImages: 2 });
  assert.equal(result.flatMap(message => message.images || []).length, 2);
  assert.equal(result.at(-1).images[0].data, messages.at(-1).images[0].data);
  assert.match(result[0].content, /Older screenshots are archived/);
  assert.equal(messages[0].images.length, 1);
});

test('untrimmed context unchanged and prompt explains durable waits and evidence', () => {
  const messages = [{ role: 'user', content: 'hello' }];
  assert.deepEqual(compactContext(messages), messages);
  const prompt = buildSystemPrompt({ task: { title: 'Trip', prompt: 'Find options' }, memoryDir: '/memory', workspaceDir: '/work', historyPath: '/history' });
  assert.match(prompt, /tonk wait CHILD_ID/);
  assert.match(prompt, /successful command is evidence/);
  assert.match(prompt, /Do not assume an email/);
  assert.match(prompt, /Find options/);
});

test('prompt reports actual browser mode without offering unavailable window controls', () => {
  const browserLine = browser => buildSystemPrompt({ task: { browser } }).split('\n').find(line => line.startsWith('Browser session:'));
  assert.equal(browserLine(undefined), 'Browser session: No active browser session.');
  assert.equal(browserLine({ active: false, mode: 'window', controls: true }), 'Browser session: No active browser session.');
  assert.equal(browserLine({ active: true, mode: 'headless', controls: false }), 'Browser session: Headless mode: there is no visible window for manual interaction.');
  assert.match(browserLine({ active: true, mode: 'window', controls: true }), /machine running tonk.*show or minimize/);
  const unavailable = browserLine({ active: true, mode: 'window', controls: false });
  assert.match(unavailable, /Window controls are unavailable/);
  assert.doesNotMatch(unavailable, /show or minimize/);
  assert.match(browserLine({ active: true }), /visibility is unknown/);
});

const responsesSettings = { provider: 'openai', apiKey: 'secret-test-key', model: 'test-responses-model' };

test('OpenAI adapter falls back to the Responses API when chat/completions rejects tools', async () => {
  const requests = [];
  const result = await complete({ settings: responsesSettings, system: 'Be useful', messages: [
    { role: 'user', content: 'Inspect files' },
    { role: 'assistant', content: '', toolCalls: [call('a')] },
    { role: 'tool', content: 'a', toolCallId: 'a' },
  ], fetchImpl: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    if (requests.length === 1) {
      return new Response(JSON.stringify({ error: { message: "Function tools with reasoning_effort are not supported for test-responses-model in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." } }), { status: 400 });
    }
    return jsonResponse({ status: 'completed', output: [
      { type: 'reasoning', summary: [] },
      { type: 'function_call', call_id: 'fc_1', name: 'bash', arguments: '{"command":"pwd"}' },
      { type: 'message', content: [{ type: 'output_text', text: 'Checking' }] },
    ], usage: { input_tokens: 30, output_tokens: 12 } });
  } });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(requests[1].url, 'https://api.openai.com/v1/responses');
  const body = requests[1].body;
  assert.equal(body.instructions, 'Be useful');
  assert.equal(body.max_output_tokens, 8192);
  assert.equal(body.tools.length, 1);
  assert.equal(body.tools[0].type, 'function');
  assert.equal(body.tools[0].name, 'bash');
  assert.equal(body.tools[0].strict, true);
  assert.equal(body.tools[0].function, undefined);
  assert.deepEqual(body.input, [
    { role: 'user', content: [{ type: 'input_text', text: 'Inspect files' }] },
    { type: 'function_call', call_id: 'a', name: 'bash', arguments: '{"command":"printf \'a\'"}' },
    { type: 'function_call_output', call_id: 'a', output: 'a' },
  ]);
  assert.deepEqual(result, { text: 'Checking', toolCalls: [{ id: 'fc_1', name: 'bash', arguments: { command: 'pwd' } }], usage: { inputTokens: 30, outputTokens: 12 } });

  // The model is remembered: the next call goes straight to /v1/responses.
  let directUrl;
  const again = await complete({ settings: responsesSettings, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async (url, init) => {
    directUrl = url;
    return jsonResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hi' }] }], usage: { input_tokens: 5, output_tokens: 2 } });
  } });
  assert.equal(directUrl, 'https://api.openai.com/v1/responses');
  assert.equal(again.text, 'Hi');
});

test('OpenAI adapter reports an ordinary 400 without switching APIs', async () => {
  let count = 0;
  await assert.rejects(complete({ settings: { ...settings, model: 'test-plain-400-model' }, messages: [{ role: 'user', content: 'hi' }], fetchImpl: async () => {
    count++;
    return new Response(JSON.stringify({ error: { message: 'The model `test-plain-400-model` does not exist' } }), { status: 400 });
  } }), error => error.code === 'PROVIDER_HTTP_ERROR' && error.status === 400);
  assert.equal(count, 1);
});
