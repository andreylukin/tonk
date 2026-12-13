// Render only the validated subset of the A2UI v0.9 basic catalog.
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

// A revision is unique to one server-issued card. Never carry edits into a
// later card, even if it has the same surface ID and component names.
const draftPrefix = 'tonk.a2ui.';
const liveCard = task => task.status === 'waiting' && task.waitReason === 'a2ui';

export function pruneSurfaceDrafts(tasks) {
  try {
    const live = new Set(tasks.filter(liveCard).map(t => draftPrefix + t.surface?.revision));
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(draftPrefix) && !live.has(key)) sessionStorage.removeItem(key);
    }
  } catch { /* The controls also work without storage. */ }
}

export function renderSurface(task, send) {
  const {surfaceId, components, revision, data: initial} = task.surface;
  const nodes = new Map(components.map(c => [c.id,c]));
  const data = structuredClone(initial);
  const live = liveCard(task);
  const draftKey = draftPrefix + revision;
  const edits = Object.create(null);
  if (live) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey));
      for (const c of components) {
        const value = saved?.[c.value?.path ?? c.id];
        if (value == null) continue;
        if (c.component === 'Tabs' && Number.isInteger(value) && c.tabs[value]) edits[c.id] = value;
        if (!c.value) continue;
        const name = c.value.path.slice(1);
        const valid = Array.isArray(initial[name])
          ? Array.isArray(value) && value.every(x=>c.options.some(o=>o.value===x))
          : typeof value === typeof initial[name];
        if (valid) data[name] = edits[c.value.path] = value;
      }
    } catch { /* Corrupt or unavailable tab storage. */ }
  }
  function remember(id,value) {
    if (!live) return;
    edits[id] = value;
    try { sessionStorage.setItem(draftKey,JSON.stringify(edits)); }
    catch { /* Edits still work in memory. */ }
  }
  const box = element('section');
  box.className = 'a2ui';
  box.dataset.task = task.id;
  box.setAttribute('aria-label','Interactive response');
  const error = element('div');
  error.setAttribute('role','alert');
  const bindings = [];
  const resolve = value => value?.path ? data[value.path.slice(1)] : value;
  const refresh = () => bindings.forEach(fn=>fn());
  let busy = false;

  async function dispatch(c,button) {
    if (busy || !live) return;
    const {name,context = {}} = c.action.event;
    const action = {name,surfaceId,sourceComponentId:c.id,timestamp:new Date().toISOString(),
      context:Object.fromEntries(Object.entries(context).map(([key,value])=>[key,resolve(value)]))};
    busy = box.inert = true;
    box.setAttribute('aria-busy','true');
    error.textContent = '';
    const label = button.textContent;
    button.textContent = 'Sending…';
    try { await send({revision,message:{version:'v0.9',action}}); }
    catch (e) {
      error.textContent = e.message;
      busy = box.inert = false;
      box.removeAttribute('aria-busy');
      button.textContent = label;
      button.focus({preventScroll:true});
    }
  }

  function render(id) {
    const c = nodes.get(id);
    const node = element('div');
    node.className = 'ui-' + c.component;
    if (c.children) node.append(...c.children.map(render));
    else if (c.component === 'Card') node.append(render(c.child));
    else if (c.component === 'Text') {
      const text = element(/^h[1-5]$/.test(c.variant) ? c.variant : c.variant === 'caption' ? 'small' : 'span');
      bindings.push(()=>{ text.textContent = resolve(c.text); });
      node.append(text);
    } else if (c.component === 'Button') {
      const button = element('button',nodes.get(c.child).text);
      button.className = c.variant === 'primary' ? 'primary-button' : c.variant === 'borderless' ? 'composer-tool' : 'secondary-button';
      button.disabled = !live;
      button.onclick = ()=>dispatch(c,button);
      node.append(button);
    } else if (c.component === 'Tabs') {
      const nav = element('div');
      const panels = c.tabs.map(tab=>render(tab.child));
      const select = index => panels.forEach((panel,i)=>{
        panel.hidden = index !== i;
        nav.children[i].setAttribute('aria-pressed',String(i === index));
      });
      c.tabs.forEach(({title},i)=>{
        const button = element('button',title);
        button.onclick = ()=>{ select(i); remember(c.id,i); };
        nav.append(button);
      });
      node.append(nav,...panels);
      select(edits[c.id] ?? 0);
    } else if (c.value) {
      const write = value => { data[c.value.path.slice(1)] = value; remember(c.value.path,value); refresh(); };
      if (c.component === 'ChoicePicker') {
        const group = element('fieldset');
        group.append(element('legend',c.label));
        const multi = c.variant === 'multipleSelection';
        for (const option of c.options) {
          const label = element('label');
          const input = element('input');
          input.type = multi ? 'checkbox' : 'radio';
          input.name = revision + '-' + id;
          input.disabled = !live;
          input.onchange = () => {
            const others = multi ? resolve(c.value).filter(v=>v!==option.value) : [];
            write(input.checked ? [...others,option.value] : others);
          };
          bindings.push(()=>{ input.checked = resolve(c.value).includes(option.value); });
          label.append(input,option.label);
          group.append(label);
        }
        node.append(group);
      } else {
        const label = element('label',c.label);
        const input = element(c.variant === 'longText' ? 'textarea' : 'input');
        const output = element('output');
        input.disabled = !live;
        input.autocomplete = 'off';
        if (input.tagName === 'INPUT') input.type = ({
          Slider:'range', CheckBox:'checkbox', TextField:c.variant === 'number' ? 'number':'text',
          DateTimeInput:c.enableDate === false ? 'time' : c.enableTime ? 'datetime-local' : 'date'
        })[c.component];
        if (input.type === 'range') {
          input.min = c.min ?? 0;
          input.max = c.max;
          label.append(output);
        }
        if (['textarea','text'].includes(input.type)) input.maxLength = 3000;
        input.oninput = () => write(input.type === 'checkbox' ? input.checked : input.type === 'range' ? input.valueAsNumber : input.value);
        bindings.push(()=>{
          const value = resolve(c.value);
          if (input.type === 'checkbox') input.checked = value;
          else if (input.value !== String(value)) input.value = value;
          output.textContent = value;
        });
        label.append(input);
        node.append(label);
      }
    }
    return node;
  }
  box.append(render('root'),error);
  refresh();
  return box;
}
