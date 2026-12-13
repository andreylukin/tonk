// The active chat determines the project, including after a reload or OAuth return.
export function projectBrowser({ $, api, button, el, dateLabel, setHidden, current, activate, activateCreatedChat, chatTitle, newChat, refresh, setSidebar, toast }) {
  const dialog = $('projects-dialog');
  let selected, editing, panel, generation = 0;
  const editor = $('project-editor');
  const draftKey = project => 'tonk.projectDraft.' + (project?.id ?? 'new');
  function fields() {
    return { name:$('project-name').value, instructions:$('project-instructions').value,
      notes:$('project-notes').value, revision:editing?.revision };
  }
  function readDraft(project) {
    try { return JSON.parse(sessionStorage.getItem(draftKey(project))); }
    catch { return null; }
  }
  function discard(project) {
    try { sessionStorage.removeItem(draftKey(project)); } catch { /* No tab storage. */ }
  }
  function rememberEdits() {
    const value = fields();
    const changed = ['name','instructions','notes'].some(k=>value[k] !== (editing?.[k] ?? ''));
    $('cancel-project').textContent = changed ? 'Discard draft' : 'Cancel';
    if (!changed) return discard(editing);
    try { sessionStorage.setItem(draftKey(editing), JSON.stringify(value)); }
    catch { $('project-error').textContent = 'This tab cannot keep a draft. Save before closing.'; }
  }
  editor.addEventListener('input',event=>{
    if (event.target.type !== 'file') rememberEdits();
  });
  const activeProject = () => current().projects?.find(p => p.id === current().chat?.projectId);
  const chats = project => current().conversations
    .filter(c => (c.projectId ?? null) === (project?.id ?? null))
    .sort((a,b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));

  function show(next,title) {
    generation++;
    panel = next;
    for (const id of ['project-picker','project-editor','project-home']) setHidden($(id),id !== next);
    setHidden($('project-back'),next === 'project-picker');
    $('projects-title').textContent = title;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  function picker() {
    setSidebar(false);
    show('project-picker','Projects');
    const {projects=[]} = current();
    const list = $('project-list');
    setHidden($('project-hint'),projects.length > 0);
    list.replaceChildren();
    for (const project of [null,...projects.slice().reverse()]) {
      const row = button('','project-row',()=>home(project),project ? 'folder' : 'chat');
      const count = chats(project).length;
      row.append(el('strong','',project?.name || 'Personal chats'),el('small','',count+' '+(count===1?'chat':'chats')));
      if ((project?.id ?? null) === (current().chat?.projectId ?? null)) row.setAttribute('aria-current','true');
      list.append(row);
    }
    $('create-project').focus();
  }

  function home(project) {
    if (project) project = current().projects.find(p=>p.id===project.id) ?? project;
    selected = project;
    show('project-home',project?.name || 'Personal chats');
    setHidden($('edit-project'),!project);
    $('project-summary').textContent = !project ? 'These chats have no project instructions.' :
      project.instructions || (project.notes ? 'Reference notes added.' : 'Add instructions or reference notes in Edit project.');
    const list = $('project-chats');
    list.replaceChildren();
    for (const chat of chats(project)) {
      const row = button('','project-row',()=>{dialog.close();activate(chat.id);},'chat');
      row.append(el('strong','',chatTitle(chat)),el('small','',dateLabel(chat.updatedAt || chat.createdAt)));
      if (current().chat?.id === chat.id) row.setAttribute('aria-current','page');
      list.append(row);
    }
    $('project-chat').focus();
  }

  function countNotes() {
    const length = $('project-notes').value.length;
    $('notes-count').textContent = length ? length.toLocaleString() + ' / 12,000' : 'Optional';
  }

  function edit(project) {
    editing = project;
    show('project-editor',project ? 'Edit project' : 'New project');
    const draft = readDraft(project);
    const value = draft || project;
    const stale = draft && draft.revision !== project?.revision;
    $('project-error').textContent = '';
    $('project-draft').textContent = stale
      ? 'This project changed in another tab. Copy any edits you want to keep, then discard this draft to see the latest version.'
      : 'Restored your unsaved draft in this tab.';
    setHidden($('project-draft'),!draft);
    $('project-name').value = value?.name || '';
    $('project-instructions').value = value?.instructions || '';
    $('project-notes').value = value?.notes || '';
    $('project-reference').open = Boolean(value?.notes);
    $('save-project').textContent = project ? 'Save changes' : 'Create project';
    $('cancel-project').disabled = false;
    $('cancel-project').textContent = draft ? 'Discard draft' : 'Cancel';
    $('save-project').disabled = Boolean(stale);
    $('import-notes').disabled = Boolean(stale);
    for (const field of editor.querySelectorAll('input:not([type=file]),textarea')) field.readOnly = Boolean(stale);
    countNotes();
    $('project-name').focus();
  }

  function back() {
    if (panel === 'project-editor' && editing) home(editing);
    else picker();
  }
  $('open-projects').onclick = picker;
  $('switch-project').onclick = () => activeProject() ? home(activeProject()) : picker();
  $('create-project').onclick = () => edit(null);
  $('edit-project').onclick = () => edit(selected);
  $('project-back').onclick = back;
  $('cancel-project').onclick = () => { discard(editing); back(); };
  $('project-chat').onclick = () => { dialog.close(); newChat(selected?.id ?? null); };
  $('project-notes').oninput = countNotes;
  $('import-notes').onclick = () => $('notes-file').click();
  $('notes-file').onchange = async e => {
    const opened = generation;
    const [file] = e.target.files;
    e.target.value = '';
    if (!file) return;
    const notes = $('project-notes');
    const error = $('project-error');
    error.textContent = '';
    try {
      if (file.size > 48000 || !/\.(txt|md|markdown)$/i.test(file.name)) throw new Error('Choose a text or Markdown file up to 12,000 characters.');
      const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if (generation !== opened || !dialog.open || $('save-project').disabled) return;
      if (text.includes('\0')) throw new Error('Choose a plain text file.');
      const next = [notes.value,text].filter(Boolean).join('\n\n');
      if (next.length > notes.maxLength) throw new Error('Combined notes must fit in 12,000 characters.');
      notes.value = next;
      countNotes();
      rememberEdits();
    } catch (err) { if (opened === generation) error.textContent = err.message; }
  };
  editor.onsubmit = async e => {
    e.preventDefault();
    const submit = $('save-project');
    if (submit.disabled) return;
    const opened = generation;
    const source = editing;
    const body = fields();
    const currentEditor = () => dialog.open && generation === opened;
    const setSaving = saving => {
      for (const field of editor.querySelectorAll('input:not([type=file]),textarea')) field.readOnly = saving;
      submit.disabled = $('cancel-project').disabled = $('import-notes').disabled = saving;
      submit.textContent = saving ? 'Saving…' : source ? 'Save changes' : 'Create project';
    };
    setSaving(true);
    try {
      const {project,conversation} = await api('/api/projects'+(source ? '/'+source.id : ''),{method:source?'PUT':'POST',body});
      if (JSON.stringify(readDraft(source)) === JSON.stringify(body)) discard(source);
      if (!currentEditor()) {
        toast('Saved '+project.name+'.');
        await refresh();
      } else if (conversation) {
        dialog.close();
        await activateCreatedChat(conversation,project);
        if (!dialog.open) $('message-input').focus();
      } else {
        await refresh();
        if (currentEditor()) home(project);
      }
    } catch (err) {
      if (currentEditor()) $('project-error').textContent = err.message;
      else toast(err.message,true);
    } finally {
      if (generation === opened) setSaving(false);
    }
  };

  let recentKey;
  function recent(project) {
    const list = $('project-recent');
    const items = project ? chats(project).filter(c=>c.id!==current().chat?.id && c.updatedAt).slice(0,3) : [];
    setHidden(list,!items.length);
    const key = JSON.stringify([project?.revision,items,items.map(chatTitle)]);
    if (recentKey === key) return;
    recentKey = key;
    list.replaceChildren();
    if (!items.length) return;
    const heading = el('header');
    heading.append(el('h2','','Recent chats'),button('View all','text-button',()=>home(project)));
    list.append(heading);
    for (const chat of items) {
      const row = button('','project-row',()=>activate(chat.id),'chat');
      row.append(el('strong','',chatTitle(chat)),el('small','',dateLabel(chat.updatedAt)));
      list.append(row);
    }
  }

  return {
    activeProject,
    render() {
      const project = activeProject();
      $('project-label').textContent = project?.name || 'Projects';
      $('switch-project').title = project ? 'Open '+project.name : 'Browse projects';
      const heading = $('chat-messages').querySelector('.welcome h1');
      if (heading) heading.textContent = project?.name || 'How can I help?';
      recent(heading ? project : null);
      const tools = $('project-context');
      setHidden(tools,!project);
      if (project) {
        tools.textContent = project.instructions || project.notes ? 'Project context' : 'Add instructions';
        tools.onclick = () => edit(project);
      }
    }
  };
}
