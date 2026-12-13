// Keep the server task-scoped. The guest can request only the same operations as
// the tonk command, never an arbitrary host executable or another task's token.
const operations = {
  mcp: 'Request a connection in chat, list servers, inspect tools or call a tool with JSON arguments',
  task: 'Inspect the current task or a task in this goal',
  memory: 'List, search, get, write or inspect memory history',
  history: 'List or read recorded commands and workspace snapshots',
  a2ui: 'Render or update an inline A2UI v0.9 surface from a JSON message batch',
  ask: 'Ask the user a question and suspend this task',
  delegate: 'Delegate a task to a separate workspace',
  wait: 'Wait for child task IDs',
  schedule: 'Schedule a task at an ISO timestamp',
  verify: 'Queue a Bash check in this guest',
  web: 'Read a URL or search the web',
  browser: 'Control this task’s browser session',
  help: 'List command syntax'
};
const tools = Object.entries(operations).map(([name,description]) => ({
  name, description,
  inputSchema: { type: 'object', properties: {
    args: { type: 'array', items: { type: 'string' }, description: 'Arguments after tonk ' + name }
  }, additionalProperties: false }
}));
const resources = new Map([
  ['tonk://task/current.json', ['task']],
  ['tonk://memory/index.json', ['memory','list']],
  ['tonk://commands/help.txt', ['help']]
]);

const chromeActions = {
  open: ['url'], snapshot: [], text: [], find: ['text'], click: ['ref'], fill: ['ref', 'text'],
  press: ['key'], scroll: ['pixels'], wait: ['text'], act: ['steps'], screenshot: [],
  tabs: [], new: [], switch: ['tab'], close: [], upload: ['ref','file'], download: ['ref','file']
};
const chromeTools = Object.entries(chromeActions).map(([name, fields]) => ({
  name, description: 'Playwright browser ' + name,
  inputSchema: {
    type: 'object', additionalProperties: false, required: fields,
    properties: Object.fromEntries(fields.map(key => [key, { type: key === 'steps' ? 'array' : 'string' }]))
  }
}));
const chromeResources = new Map(['snapshot.yaml','page.txt','url.txt','tabs.json','screenshot.png']
  .map(name => ['chrome://page/' + name, ['browser','resource',name]]));

function toolArgs(params, chrome) {
  const input = params.arguments === undefined ? {} : params.arguments;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid arguments');
  const fields = chrome ? chromeActions[params.name] : ['args'];
  if (!Array.isArray(fields) || Object.keys(input).some(key => !fields.includes(key))) throw new Error('Unexpected tool argument');
  if (chrome) {
    if (!Object.hasOwn(chromeActions, params.name)) throw new Error('Unknown Chrome tool');
    const args = chromeActions[params.name].map(field => {
      if (field === 'steps') {
        if (!Array.isArray(input.steps)) throw new Error('Expected an array of steps');
        return JSON.stringify(input.steps);
      }
      if (typeof input[field] !== 'string') throw new Error('Missing ' + field);
      return input[field];
    });
    return ['browser', params.name, ...args];
  }
  const args = input.args === undefined ? [] : input.args;
  if (!Object.hasOwn(operations, params.name) || !Array.isArray(args) || args.some(a => typeof a !== 'string')) throw new Error('Invalid tool or arguments');
  return [params.name, ...args];
}

async function respond(method, params, invoke, chrome) {
  const catalog = chrome ? chromeResources : resources;
  switch (method) {
    case 'initialize': return {
      protocolVersion: '2025-11-25', serverInfo: { name: chrome ? 'chrome' : 'tonk', version: '0.1.0' },
      capabilities: { tools: {}, resources: {} }
    };
    case 'ping': return {};
    case 'tools/list': return { tools: chrome ? chromeTools : tools };
    case 'resources/list': return { resources: [...catalog.keys()].map(uri => ({ uri, name: uri.split('/').at(-1) })) };
    case 'resources/templates/list': return { resourceTemplates: [] };
    case 'resources/read': {
      const args = catalog.get(params.uri);
      if (!args) throw new Error('Unknown resource');
      const data = await invoke(args);
      const content = params.uri.endsWith('.png') ? { blob: data, mimeType: 'image/png' } : { text: data };
      return { ttlMs: 0, contents: [{ uri: params.uri, ...content }] };
    }
    case 'tools/call': {
      const args = toolArgs(params, chrome);
      try {
        return { content: [{ type: 'text', text: await invoke(args) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    }
    default: throw new Error('Unknown MCP method');
  }
}

// Unkernel supplies Web Streams for each guest stdio process.
export async function serveMcp({stdin, stdout}, invoke, chrome = false) {
  const writer = stdout.getWriter(), encoder = new TextEncoder();
  let pending = '';
  try {
    for await (const chunk of stdin.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      if (pending.length > 1024 * 1024) throw new Error('MCP request too large');
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0,end);
        pending = pending.slice(end+1);
        if (!line.trim()) continue;
        const { id, method, params = {} } = JSON.parse(line);
        if (id == null) continue;
        const reply = { jsonrpc: '2.0', id };
        try { reply.result = await respond(method, params, invoke, chrome); }
        catch (error) { reply.error = { code: -32602, message: error.message }; }
        await writer.write(encoder.encode(JSON.stringify(reply) + '\n'));
      }
    }
  } finally { writer.releaseLock(); }
}

export async function mountMcp(vm) {
  const setup = await vm.exec('sh', ['-ec', `
    mkdir -p /mcp
    cp /opt/tonk/mcpfs-fusefs /usr/local/bin/mcpfs-fusefs
    chmod 755 /usr/local/bin/mcpfs-fusefs
    cat >/usr/local/bin/tonk <<'CLI'
#!/bin/bash
set -eo pipefail
tool=\${1:-help}
case "$tool" in
  ${Object.keys(operations).join('|')}) ;;
  *) echo 'Unknown command. Run tonk help.' >&2; exit 1 ;;
esac
if (( $# )); then shift; fi
tonk-args "$@" | "/mcp/tools/$tool"
CLI
    chmod 755 /usr/local/bin/tonk
    command -v tonk-mcp
  `], { user: 'root' });
  if (setup.exitCode !== 0) throw new Error('MCPFS setup failed: ' + setup.stderr);
  const driver = await vm.spawn('mcpfs-fusefs', ['mount', '/mcp',
    '--server', 'tonk', 'stdio://', '--command', setup.stdout.trim(),
    '--server', 'chrome', 'stdio://', '--command', setup.stdout.trim(), 'chrome'],
    { user: 'root', pty: false, env: { TOKIO_WORKER_THREADS: '2' } });
  await driver.stdin.close();
  let log = '';
  const logsDone = driver.stderr.pipeThrough(new TextDecoderStream()).pipeTo(
    new WritableStream({ write(chunk) { log = (log + chunk).slice(-4096); } })
  ).catch(() => {});
  driver.stdout.pipeTo(new WritableStream()).catch(() => {});
  const ready = vm.exec('sh', ['-c', 'for i in $(seq 1 300); do test -x /mcp/tools/task && exit 0; sleep 0.05; done; exit 1'], { user: 'root' });
  const result = await Promise.race([ready, driver.ended.then(async () => {
    await logsDone;
    throw new Error('MCPFS exited before mounting: ' + log);
  })]);
  if (result.exitCode !== 0) throw new Error('MCPFS mount failed: ' + result.stderr);
}
