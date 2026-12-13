export function enableSearch({$,button,el,api,setSidebar,activateConversation}) {
  const dialog = $('search-dialog');
  const field = $('chat-search');
  const list = $('chat-results');
  const hint = $('search-summary');
  let timer, controller;

  function search() {
    clearTimeout(timer);
    controller?.abort();
    const request = new AbortController();
    controller = request;
    const query = field.value.trim();
    list.replaceChildren();
    hint.textContent = 'Searching…';
    timer = setTimeout(async()=>{
      try {
        const hits = await api('/api/chats/search',{method:'POST',body:{query},signal:request.signal});
        if (request.signal.aborted) return;
        hint.textContent = !hits.length ? 'No chats found. Try another word.' :
          !query ? 'Recent chats' : (hits.length===40?'First 40':hits.length)+' matching '+(hits.length===1?'chat':'chats');
        for(const hit of hits) {
          const item = button('','chat-result',async()=>{
            dialog.close();
            await activateConversation(hit.id);
            if (!hit.messageId) return;
            // Let the conversation's initial scroll settle first.
            requestAnimationFrame(()=>{
              const entry = $('chat-messages').querySelector('[data-message-id="'+CSS.escape(hit.messageId)+'"]');
              if (!entry) return;
              entry.tabIndex = -1;
              entry.focus({preventScroll:true});
              entry.scrollIntoView({block:'center',behavior:'instant'});
            });
          });
          item.append(el('strong','',hit.title));
          if (hit.project) item.append(el('small','',hit.project));
          if (hit.excerpt) item.append(el('span','',hit.excerpt));
          list.append(item);
        }
      } catch (err) { if (!request.signal.aborted) hint.textContent = err.message; }
    },query?130:0);
  }

  function open() {
    setSidebar(false);
    field.value = '';
    dialog.showModal();
    field.focus();
    search();
  }
  $('open-search').onclick = open;
  field.oninput = search;
  dialog.addEventListener('close',()=>{clearTimeout(timer);controller?.abort();});
  document.addEventListener('keydown',e=>{
    if ((e.ctrlKey||e.metaKey) && e.shiftKey && e.key.toLowerCase()==='f' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      open();
    }
  });
  dialog.addEventListener('keydown',e=>{
    if (e.isComposing) return;
    const item = e.target.closest('.chat-result');
    if (e.key==='Enter' && e.target===field) {e.preventDefault();list.firstElementChild?.click();}
    if (!item && e.target!==field) return;
    if (e.key==='ArrowDown') {e.preventDefault();(item ? item.nextElementSibling : list.firstElementChild)?.focus();}
    if (e.key==='ArrowUp' && item) {e.preventDefault();(item.previousElementSibling || field).focus();}
  });
}
