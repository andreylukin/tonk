import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Agent, EnvHttpProxyAgent } from 'undici';
import ipaddr from 'ipaddr.js';
import { auth, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { atomicWrite } from './store.mjs';

const presets = new Map([
  ['parallel', 'https://search-mcp.parallel.ai/mcp'],
  ['parallel-task', 'https://task-mcp.parallel.ai/mcp']
]);
const scopeRoot = 'https://www.googleapis.com/auth/';
const gmail = 'https://gmailmcp.googleapis.com/mcp/v1self';
const calendar = 'https://calendarmcp.googleapis.com/mcp/v1self';
const googleScopes = new Map([
  [gmail, scopeRoot+'gmail.readonly'],
  [calendar, [scopeRoot+'calendar.calendarlist.readonly',scopeRoot+'calendar.events.readonly'].join(' ')]
]);
// Google may advertise write tools even with read-only access. Expose only
// reviewed names for this service; server-supplied annotations are not authority.
const googleTools = new Map([
  [gmail,new Set(['get_message','get_thread','search_threads','get_draft','list_drafts','list_labels','list_filters'])],
  [calendar,new Set(['get_event','list_events','search_events','list_calendars'])]
]);
const googleOrigins = ['https://accounts.google.com','https://oauth2.googleapis.com'];
const googleAuthorization = googleOrigins[0]+'/o/oauth2/v2/auth';
const googleToken = googleOrigins[1]+'/token';
const scopeList = value => typeof value === 'string' ? value.trim().split(/\s+/).filter(Boolean) : [];
const sameScopes = (actual, expected) => scopeList(actual).sort().join(' ') === scopeList(expected).sort().join(' ');
const googleHost = url => [...googleScopes.keys()].some(endpoint => new URL(endpoint).hostname === new URL(url).hostname.replace(/\.$/,''));
const validGoogleGrant = (server, tokens) => Boolean(tokens?.access_token && tokens.refresh_token &&
  typeof tokens.token_type === 'string' && tokens.token_type.toLowerCase() === 'bearer' && sameScopes(tokens.scope,googleScopes.get(server.url)));
class ScopeMismatch extends Error {
  constructor() { super('Google did not request or grant exactly the approved read-only OAuth scopes.'); }
}
const reconnect = 'Reconnect this server from the chat tools.';
const publicIP = address => ipaddr.process(address).range() === 'unicast';

// Check the address at socket creation, not just before a second DNS lookup.
function publicLookup(host, options, callback) {
  lookup(host, {...options, all:true}, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(a => !publicIP(a.address))) return callback(new Error('Private address'));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

function parseEndpoint(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error('Enter a valid HTTPS MCP URL.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !host.includes('.') || /\.(localhost|local|internal)$/i.test(host) ||
      (ipaddr.isValid(host) && !publicIP(host))) {
    throw new Error('Use a public HTTPS endpoint without credentials, query or fragment.');
  }
  return url.href;
}

function checkOrigin(server, input) {
  const url = new URL(input);
  const parallel = presets.get(server.id) === server.url && url.protocol === 'https:' &&
    !url.port && (url.hostname === 'parallel.ai' || url.hostname.endsWith('.parallel.ai'));
  // Providers such as Google authorize and issue tokens on separate hosts, so
  // a connection can declare every trusted OAuth origin.
  const trusted = [new URL(server.url).origin,
    ...(server.authOrigins || (server.authOrigin ? [server.authOrigin] : []))];
  if (url.username || url.password || (!parallel && !trusted.includes(url.origin)))
    throw new Error('Untrusted OAuth origin');
  return url;
}

function provider(server, flow, persist) {
  return {
    redirectUrl: server.redirect,
    clientMetadata: {
      client_name:'Tonk', redirect_uris:[server.redirect], response_types:['code'],
      grant_types:['authorization_code','refresh_token'], token_endpoint_auth_method:'none',
      ...(server.scopes ? { scope: server.scopes } : {})
    },
    state: () => flow.state,
    clientInformation: () => server.client,
    saveClientInformation: value => { server.client = value; },
    tokens: () => server.tokens,
    saveTokens(value) {
      if (googleScopes.has(server.url)) {
        if (!validGoogleGrant(server,value)) {
          delete server.tokens;
          delete server.expiresAt;
          persist();
          throw new ScopeMismatch();
        }
        server.expiresAt = Number.isFinite(value.expires_in) ? Date.now()+value.expires_in*1000 : 0;
      }
      server.tokens = value;
      persist();
    },
    discoveryState: () => server.discovery,
    saveDiscoveryState: value => { server.discovery = value; },
    invalidateCredentials(scope) {
      if (scope === 'all' || scope === 'tokens') delete server.tokens;
      if ((scope === 'all' || scope === 'client') && !googleScopes.has(server.url)) delete server.client;
      if (scope === 'all' || scope === 'discovery') delete server.discovery;
      persist();
    },
    saveCodeVerifier: value => { flow.verifier = value; },
    codeVerifier: () => flow.verifier,
    redirectToAuthorization(url) {
      if (!flow.interactive) throw new Error(reconnect);
      const checked = checkOrigin(server, url);
      if (googleScopes.has(server.url)) {
        if (checked.origin + checked.pathname !== googleAuthorization)
          throw new Error('Unexpected Google authorization endpoint.');
        const values = checked.searchParams.getAll('scope');
        if (values.length !== 1 || !sameScopes(values[0], googleScopes.get(server.url))) throw new ScopeMismatch();
        checked.searchParams.delete('include_granted_scopes');
        checked.searchParams.set('access_type','offline');
        checked.searchParams.set('prompt','consent');
      }
      // Pre-registered providers such as Google only issue a refresh token
      // when the authorization request asks for offline access.
      if (server.offline && !checked.searchParams.has('access_type'))
        checked.searchParams.set('access_type', 'offline');
      flow.authorization = checked.href;
    }
  };
}

export class Integrations {
  constructor(dataDir, change) {
    this.file = join(dataDir,'mcp-servers.json');
    this.change = change;
    this.pending = new Map();
    this.busy = new Set();
    this.servers = new Map();

    const options = { connect:{lookup:publicLookup} };
    this.dispatcher = process.env.HTTPS_PROXY || process.env.https_proxy
      ? new EnvHttpProxyAgent(options) : new Agent(options);
    try {
      for (const server of JSON.parse(readFileSync(this.file,'utf8'))) {
        // Old anonymous entries must not appear connected after upgrade.
        if (googleHost(server.url) && (!googleScopes.has(server.url) ||
            !sameScopes(server.scopes,googleScopes.get(server.url)) || !validGoogleGrant(server,server.tokens))) continue;
        this.servers.set(server.id,server);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  request(url, init) {
    return fetch(url, {...init, dispatcher:this.dispatcher});
  }

  isConnected(id) {
    const server = this.servers.get(id);
    return Boolean(server && (!googleScopes.has(server.url) || validGoogleGrant(server,server.tokens)));
  }

  list() {
    return [...this.servers.values()].filter(({id}) => this.isConnected(id)).map(({id,url,count}) => ({id,url,count}));
  }

  save() {
    atomicWrite(this.file,JSON.stringify([...this.servers.values()]));
    this.change();
  }

  async exclusive(id, fn) {
    if (this.busy.has(id)) throw new Error('This MCP server is busy. Try again shortly.');
    this.busy.add(id);
    try { return await fn(); } finally { this.busy.delete(id); }
  }

  async session(server, flow, fn, signal) {
    const deadline = AbortSignal.timeout(45000);
    const googleScope = googleScopes.get(server.url);
    const authProvider = provider(server, flow, () => {
      if (this.servers.get(server.id) === server) this.save();
    });
    const fetchFn = async (input, init = {}) => {
      const url = checkOrigin(server, input);
      if (googleScope) {
        const headers = new Headers(init.headers);
        const tokenRequest = init.body instanceof URLSearchParams ||
          headers.get('content-type')?.startsWith('application/x-www-form-urlencoded');
        const allowed = tokenRequest ? url.href === googleToken : [server.url,
          new URL('/.well-known/oauth-protected-resource/mcp/v1self',server.url).href,
          googleOrigins[0]+'/.well-known/oauth-authorization-server',
          googleOrigins[0]+'/.well-known/openid-configuration'].includes(url.href);
        if (!allowed) throw new Error('Unexpected Google OAuth URL.');
      }
      const combined = AbortSignal.any([deadline, signal, init.signal].filter(Boolean));
      let response;
      try {
        response = await this.request(url, { ...init, signal:combined, redirect:'error' });
        flow.unreachable = null;
      } catch (error) {
        flow.unreachable = url.hostname;
        throw error;
      }
      // Narrow provider-advertised scopes to this connection's configured
      // set, so consent never requests more than the user approved.
      if (server.scopes && url.pathname.includes('/.well-known/oauth-protected-resource') && response.ok) {
        try {
          const meta = await response.json();
          if (Array.isArray(meta.scopes_supported)) {
            const allowed = new Set(server.scopes.split(/\s+/));
            meta.scopes_supported = meta.scopes_supported.filter(scope => allowed.has(scope));
            if (!meta.scopes_supported.length) delete meta.scopes_supported;
            response = new Response(JSON.stringify(meta),
              { status: response.status, headers: { 'content-type': 'application/json' } });
          }
        } catch { /* leave provider metadata untouched */ }
      }
      if (googleScope && [401,403].includes(response.status)) {
        const {scope} = extractWWWAuthenticateParams(response);
        if (scope && !sameScopes(scope,googleScope)) {
          await response.body?.cancel();
          throw new ScopeMismatch();
        }
      }
      // Do not transparently retry a potentially side-effecting tool invocation.
      if (flow.calling && [401,403].includes(response.status)) {
        await response.body?.cancel();
        throw new Error(reconnect);
      }
      return response;
    };
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {authProvider,fetch:fetchFn});
    const client = new Client({name:'tonk',version:'0.1.0'});
    try {
      if (googleScope) {
        // Google serves public metadata without an authorization challenge.
        // Start consent explicitly, and obtain a valid grant before MCP discovery.
        if (flow.code || !validGoogleGrant(server,server.tokens) || !(server.expiresAt > Date.now()+30000)) {
          const result = await auth(authProvider,{serverUrl:server.url,scope:googleScope,authorizationCode:flow.code,fetchFn});
          if (result === 'REDIRECT' && flow.authorization) return {authorization:flow.authorization};
          if (result !== 'AUTHORIZED' || !validGoogleGrant(server,server.tokens)) throw new ScopeMismatch();
        }
      } else if (flow.code) await transport.finishAuth(flow.code);
      await client.connect(transport);
      return await fn(client);
    } catch (error) {
      if (flow.authorization && !flow.code) return { authorization: flow.authorization };
      if (signal?.aborted) throw signal.reason;
      if (error instanceof ScopeMismatch) throw error;
      // SDK errors can contain HTTP bodies, authorization codes or token URLs.
      if (flow.calling) throw new Error('MCP call failed. Check the remote result before retrying.');
      if (flow.unreachable) throw new Error('Tonk could not reach ' + flow.unreachable + '. Check outbound HTTPS access on the tonk host.');
      throw new Error('Could not connect. Check the MCP URL, OAuth settings and server permissions.');
    } finally {
      if (transport.sessionId) await transport.terminateSession().catch(() => {});
      await client.close().catch(() => {});
    }
  }

  async tools(client, server) {
    const allowed = googleTools.get(server.url);
    const tools = [];
    let cursor;
    for (let page=0; page<20; page++) {
      const result = await client.listTools(cursor ? {cursor} : {});
      tools.push(...result.tools.filter(({name}) => !allowed || allowed.has(name)).map(({name,description,inputSchema}) => ({name,description,inputSchema})));
      cursor = result.nextCursor;
      if (!cursor) return tools;
    }
    throw new Error('Too many MCP tool pages');
  }

  async verify(server, flow) {
    return this.session(server, flow, async client => {
      if (googleScopes.has(server.url) && !validGoogleGrant(server,server.tokens)) throw new ScopeMismatch();
      const tools = await this.tools(client,server);
      if (googleTools.has(server.url) && !tools.length) throw new Error('Google did not expose an approved read-only tool.');
      server.count = tools.length;
      flow.complete?.validate();
      const previous = this.servers.get(server.id);
      this.servers.set(server.id,server);
      try {
        this.save();
        flow.complete?.resume();
      } catch (error) {
        if (previous) this.servers.set(server.id,previous);
        else this.servers.delete(server.id);
        this.save();
        throw error;
      }
      return {connected:true, count:tools.length};
    });
  }

  async connect({id,url,authOrigin,clientId,clientSecret,scopes}, origin, complete) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(id) || ['chrome','tonk'].includes(id))
      throw new Error('Use a short lowercase server name with letters, numbers and hyphens.');
    return this.exclusive(id, async () => {
      if (presets.has(id) && url) throw new Error('Use the built-in Parallel buttons or choose a different server name.');
      const existing = this.isConnected(id) ? this.servers.get(id) : undefined;
      if (existing && complete) {
        complete.resume();
        return {connected:true,count:existing.count};
      }
      const endpoint = presets.get(id) || parseEndpoint(url);
      if (existing && existing.url !== endpoint) throw new Error('Disconnect the previous server first.');
      const server = {id, url:endpoint, redirect:origin + '/oauth/mcp/callback'};
      if (authOrigin && !presets.has(id))
        server.authOrigins = authOrigin.trim().split(/\s+/).map(value => new URL(parseEndpoint(value)).origin);
      if (clientId || clientSecret) {
        if (!clientId || !clientSecret || /\s/.test(clientId) || /\s/.test(clientSecret))
          throw new Error('Enter both the OAuth client ID and secret, without spaces.');
        server.client = { client_id: clientId, client_secret: clientSecret };
        server.offline = true;
      }
      if (scopes && scopes.trim()) {
        const list = scopes.trim().split(/\s+/);
        if (list.some(scope => !/^[\w:.\-/]+$/.test(scope)))
          throw new Error('Enter OAuth scopes separated by spaces.');
        server.scopes = list.join(' ');
      }
      if (googleHost(endpoint)) {
        const required = googleScopes.get(endpoint);
        if (!required) throw new Error('Use the official Gmail or Calendar self-mode MCP endpoint (/mcp/v1self).');
        if (!server.client) throw new Error('Google requires a pre-registered OAuth client ID and secret.');
        if (server.scopes && !sameScopes(server.scopes,required)) throw new ScopeMismatch();
        server.scopes = required;
        server.authOrigins = googleOrigins;
      }
      for (const [key,p] of this.pending) {
        if (p.server.id === id || p.expires <= Date.now()) this.pending.delete(key);
      }
      const flow = {complete, interactive:true, state:randomBytes(32).toString('base64url')};
      const result = await this.verify(server, flow);
      if (result.authorization) {
        delete flow.authorization;
        this.pending.set(flow.state,{flow,server,expires:Date.now()+600000});
      }
      return result;
    });
  }

  async callback(params, origin) {
    const state = params.get('state');
    if (params.getAll('state').length !== 1 || params.getAll('code').length > 1) throw new Error('Invalid sign-in state');
    const pending = this.pending.get(state);
    if (!pending || pending.server.redirect !== origin + '/oauth/mcp/callback') throw new Error('Invalid sign-in state');
    this.pending.delete(state);
    const {server,flow,expires} = pending;
    if (expires <= Date.now() || params.has('error') || !params.get('code')) throw new Error('Sign-in cancelled or expired');
    const required = googleScopes.get(server.url);
    const reported = params.getAll('scope');
    // The callback scope is optional, but if Google sends it, it must agree.
    // The token endpoint's grant is authoritative and checked before use.
    if (required && (reported.length > 1 || (reported.length === 1 && !sameScopes(reported[0],required))))
      throw new ScopeMismatch();
    flow.complete?.validate();
    return this.exclusive(server.id, () => this.verify(server,{...flow,interactive:false,code:params.get('code')}));
  }

  disconnect(id) {
    if (this.busy.has(id)) throw new Error('Wait for the current MCP call to finish.');
    for (const [key,p] of this.pending) if (p.server.id === id) this.pending.delete(key);
    this.servers.delete(id);
    this.save();
  }

  async command([action='list',id,name,raw,...extra], signal) {
    if (action === 'list') return this.list();
    const server = this.servers.get(id);
    if (!this.isConnected(id)) throw new Error('Server is not connected. Use tonk mcp connect SERVER.');
    if (action === 'tools') return this.exclusive(id, () => this.session(server,{},c => this.tools(c,server),signal));
    if (action !== 'call' || !name || extra.length) throw new Error('Use tonk mcp call SERVER TOOL JSON');
    const allowed = googleTools.get(server.url);
    if (allowed && !allowed.has(name)) throw new Error('This Google tool is not on the read-only allowlist.');
    let args;
    try { args = JSON.parse(raw ?? '{}'); } catch { throw new Error('Expected JSON arguments.'); }
    if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('Expected a JSON object.');
    const flow = {};
    return this.exclusive(id, () => this.session(server,flow,async client => {
      flow.calling = true;
      const result = await client.callTool({name,arguments:args},undefined,{signal});
      return {isError:!!result.isError,content:result.content,structuredContent:result.structuredContent};
    },signal));
  }

  async close() {
    this.pending.clear();
    await this.dispatcher.destroy();
  }
}
