import { A2uiMessageSchema, A2uiClientMessageSchema, basicCatalog, MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core/v0_9';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';

export const catalogId = basicCatalog.id;
const key = z.string().regex(/^[a-zA-Z][\w-]{0,63}$/).refine(s => !Object.hasOwn(Object.prototype,s) && s !== 'prototype');
const path = z.string().refine(p => p.startsWith('/') && key.safeParse(p.slice(1)).success);
const binding = z.strictObject({path});
const text = z.string().max(3000);
const scalar = z.union([text,z.number(),z.boolean(),z.array(text).max(24)]);
const children = z.array(key).min(1).max(32);
const shapes = {
  Column:{children}, Row:{children}, List:{children}, Card:{child:key}, Divider:{},
  Tabs:{tabs:z.array(z.strictObject({title:text,child:key})).min(1).max(8)},
  Text:{text:z.union([text,binding]),variant:z.enum(['h1','h2','h3','h4','h5','caption','body']).optional()},
  Button:{child:key,variant:z.enum(['default','primary','borderless']).optional(),
    action:z.strictObject({event:z.strictObject({name:key,context:z.record(key,z.union([scalar,binding])).optional()})})},
  TextField:{label:text,value:binding,variant:z.enum(['shortText','longText','number']).optional()},
  CheckBox:{label:text,value:binding},
  Slider:{label:text,value:binding,min:z.number().optional(),max:z.number()},
  DateTimeInput:{label:text,value:binding,enableDate:z.boolean().optional(),enableTime:z.boolean().optional()},
  ChoicePicker:{label:text,value:binding,options:z.array(z.strictObject({label:text,value:text})).min(1).max(24),
    variant:z.enum(['multipleSelection','mutuallyExclusive']).optional()}
};
const component = z.discriminatedUnion('component',Object.entries(shapes).map(([name,props]) =>
  z.strictObject({id:key,component:z.literal(name),...props})));
const dataSchema = z.record(key,scalar);
const fail = reason => { throw new Error('A2UI: ' + reason); };
const read = (schema,value) => {
  const result = schema.safeParse(value);
  if (!result.success) fail(result.error.issues[0].path.join('.') + ' ' + result.error.issues[0].message);
  return result.data;
};

function checkValue(c,v) {
  switch (c.component) {
    case 'ChoicePicker':
      return Array.isArray(v) && new Set(v).size === v.length &&
        (c.variant === 'multipleSelection' || v.length <= 1) && v.every(x => c.options.some(o => o.value === x));
    case 'CheckBox': return typeof v === 'boolean';
    case 'Slider': return typeof v === 'number' && v >= (c.min ?? 0) && v <= c.max;
    case 'DateTimeInput':
      return v === '' || (c.enableDate === false ? z.iso.time() : c.enableTime ? z.iso.datetime({local:true}) : z.iso.date()).safeParse(v).success;
    case 'TextField': return typeof v === 'string' && (c.variant !== 'number' || !v || Number.isFinite(Number(v)));
  }
}

function validateTree(surface) {
  const nodes = new Map(surface.components.map(c => [c.id,c]));
  const seen = new Set();
  function visit(id,depth) {
    const c = nodes.get(id);
    if (!c || seen.has(id) || depth > 12) fail('Expected a bounded tree rooted at root. Check ' + id);
    seen.add(id);
    if (c.component === 'Button') {
      const label = nodes.get(c.child);
      if (label?.component !== 'Text' || typeof label.text !== 'string' || !label.text.trim()) fail('Buttons require a literal Text child');
    }
    if (c.value) {
      const name = c.value.path.slice(1);
      if (!Object.hasOwn(surface.data,name)) {
        surface.data[name] = ({Slider:c.min ?? 0,CheckBox:false,ChoicePicker:[]})[c.component] ?? '';
      }
      if (!checkValue(c,surface.data[name])) fail('Invalid value for ' + id);
    }
    for (const child of c.children ?? c.tabs?.map(t=>t.child) ?? (c.child ? [c.child] : [])) visit(child,depth+1);
  }
  visit('root',0);
  if (seen.size !== nodes.size) fail('Unreachable components');
  for (const c of nodes.values()) {
    for (const value of [c.text,...Object.values(c.action?.event.context ?? {})]) {
      if (value?.path && !Object.hasOwn(surface.data,value.path.slice(1))) fail('Missing data at '+value.path);
    }
  }
}

// One live surface per task. Apply the entire batch atomically before publishing.
export function updateSurface(previous, json) {
  if (typeof json !== 'string' || json.length > 32000) fail('Provide a quoted JSON message batch up to 32000 characters');
  const parsed = JSON.parse(json);
  const batch = Array.isArray(parsed) ? parsed : [parsed];
  if (!batch.length || batch.length > 32) fail('Expected 1–32 messages');
  let surface = structuredClone(previous);
  for (const raw of batch) {
    read(A2uiMessageSchema,raw);
    const op = Object.keys(raw).filter(k=>k!=='version');
    if (op.length !== 1 || raw.version !== 'v0.9') fail('Use v0.9');
    const body = raw[op[0]];
    const surfaceId = read(key,body.surfaceId);
    if (op[0] === 'createSurface') {
      if (surface || body.catalogId !== catalogId || body.sendDataModel || body.theme) fail('Delete the previous surface first and use '+catalogId);
      surface = {surfaceId,components:[],data:{}};
    } else if (surface?.surfaceId !== surfaceId) fail('Unknown surface');
    else if (op[0] === 'deleteSurface') surface = null;
    else if (op[0] === 'updateComponents') {
      const map = new Map(surface.components.map(c=>[c.id,c]));
      for (const c of read(z.array(component).max(64),body.components)) map.set(c.id,c);
      surface.components = [...map.values()];
    } else if (op[0] === 'updateDataModel') {
      if (!body.path || body.path === '/') surface.data = read(dataSchema,body.value ?? {});
      else {
        const name = read(path,body.path).slice(1);
        if (body.value === undefined) delete surface.data[name];
        else surface.data[name] = read(scalar,body.value);
      }
    } else fail('Unsupported operation');
  }
  if (!surface) return null;
  const {surfaceId,components,data} = surface;
  if (components.length > 64 || JSON.stringify(surface).length > 40000) fail('Surface too large');
  if (/password|passphrase|api[ _-]?key|access[ _-]?token|one[ -]?time code|verification code/i.test(JSON.stringify(components)))
    fail('Use trusted sign-in controls for credentials');
  validateTree(surface);
  const processor = new MessageProcessor([basicCatalog],undefined,{validationConfig:STRICT_VALIDATION});
  try {
    processor.processMessages([
      {version:'v0.9',createSurface:{surfaceId,catalogId}},
      {version:'v0.9',updateDataModel:{surfaceId,value:data}},
      {version:'v0.9',updateComponents:{surfaceId,components}}
    ]);
  } finally { processor.dispose(); }
  surface.revision = randomUUID();
  return surface;
}

export function acceptAction(surface, message) {
  read(A2uiClientMessageSchema,message);
  const a = message.action;
  const button = surface.components.find(c=>c.id===a?.sourceComponentId && c.component==='Button');
  const event = button?.action.event;
  if (!event || a.surfaceId !== surface.surfaceId || event.name !== a.name) fail('Unexpected action');
  if (JSON.stringify(message).length > 32000) fail('Action too large');
  const context = read(dataSchema,a.context);
  const declared = event.context ?? {};
  if (Object.keys(context).length !== Object.keys(declared).length) fail('Unexpected context');
  const data = {...surface.data}, changes = new Map();
  for (const [k,ref] of Object.entries(declared)) {
    const value = context[k];
    if (!Object.hasOwn(context,k)) fail('Missing context');
    const inputs = surface.components.filter(c=>c.value && c.value.path===ref?.path);
    if (inputs.length) {
      if (!inputs.every(c=>checkValue(c,value)) || (changes.has(ref.path) && !isDeepStrictEqual(changes.get(ref.path),value))) fail('Invalid bound value');
      changes.set(ref.path,value);
      data[ref.path.slice(1)] = value;
    } else if (!isDeepStrictEqual(value,ref?.path ? data[ref.path.slice(1)] : ref)) fail('Unexpected literal');
  }
  if (JSON.stringify({...surface,data}).length > 40000) fail('Surface too large');
  const summary = surface.components.find(c=>c.id===button.child).text;
  const content = JSON.stringify({version:'v0.9',action:{surfaceId:a.surfaceId,name:a.name,sourceComponentId:button.id,timestamp:a.timestamp,context}});
  return {summary,content,data};
}
