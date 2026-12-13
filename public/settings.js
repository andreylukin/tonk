const $ = id => document.getElementById(id);
const models = {openai:'gpt-5-mini',anthropic:'claude-sonnet-4-6',compatible:''};

export function modelSettings({api,refresh,toast,el,icon}) {
  const provider = $('provider-input');
  const model = $('model-input');
  const key = $('api-key-input');
  const url = $('base-url-input');
  const dialog = $('settings-dialog');
  const submit = $('save-settings');
  let saved;

  function providerChanged() {
    const same = saved.provider === provider.value;
    const compatible = provider.value === 'compatible';
    model.value = (same && saved.model) || models[provider.value];
    url.value = same ? saved.baseUrl || '' : '';
    url.required = compatible;
    $('base-url-label').classList.toggle('hidden',!compatible && !url.value);
    key.value = '';
    key.disabled = Boolean(saved.keyFromEnvironment);
    provider.disabled = key.disabled;
    url.readOnly = key.disabled;
    key.required = !compatible && !(same && saved.hasApiKey);
    key.placeholder = key.disabled ? 'Managed by environment' : same && saved.hasApiKey ? 'Leave blank to keep saved key' : 'Paste your API key';
    $('key-status').textContent = key.disabled ? 'Managed' : same && saved.hasApiKey ? 'Saved' : compatible ? 'Optional' : '';
    $('settings-error').textContent = '';
  }
  provider.onchange = providerChanged;
  url.oninput = () => {
    const changed = url.value.trim().replace(/\/+$/,'') !== saved.baseUrl?.replace(/\/+$/,'');
    const keep = saved.hasApiKey && provider.value === saved.provider && !changed;
    key.required = provider.value !== 'compatible' && !keep;
    key.placeholder = keep ? 'Leave blank to keep saved key' : 'Paste your API key';
    $('key-status').textContent = keep ? 'Saved' : saved.hasApiKey ? 'Previous key will be removed' : key.required ? '' : 'Optional';
  };
  dialog.addEventListener('close',()=>{key.value='';});
  $('settings-form').onsubmit = async e=>{
    e.preventDefault();
    if (submit.disabled) return;
    $('settings-error').textContent = '';
    submit.disabled = true;
    try {
      const body = {provider:provider.value,model:model.value.trim(),apiKey:key.value.trim(),baseUrl:url.value.trim(),maxWorkers:Number($('workers-input').value)};
      if (!body.model) throw new Error('Enter a model ID.');
      await api('/api/settings',{method:'PUT',body});
      dialog.close();
      await refresh();
      toast('Settings saved.');
    } catch (err) { $('settings-error').textContent = err.message; }
    finally { submit.disabled = false; }
  };

  return function open(state,setup) {
    saved = state.settings;
    $('settings-title').textContent = setup ? 'Set up tonk' : 'Settings';
    submit.textContent = setup ? 'Save and chat' : 'Save settings';
    provider.value = saved.provider || 'openai';
    providerChanged();
    $('workers-input').value = saved.maxWorkers || 3;
    const cap = $('capability-list');
    cap.replaceChildren();
    for(const [name,prop] of [['Git history','git'],['Unkernel','unkernel'],['MCPFS','mcpfs'],['Browser','browser']]){
      const available = Boolean(state.capabilities[prop]);
      const badge = el('span','capability-badge'+(available?'':' unavailable'));
      badge.append(icon(available?'check':'close'),document.createTextNode(name+(available?' available':' not installed')));
      cap.append(badge);
    }
    for(const section of dialog.querySelectorAll('details')) section.open=false;
    dialog.showModal();
    dialog.scrollTop = 0;
    if (setup && key.required) key.focus({preventScroll:true});
  };
}
