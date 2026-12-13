import { lexer } from './marked.js';

// Tokenize Markdown, then build an allowlisted DOM. Untrusted HTML stays text.
// Attachments and embedded media must never contact a remote host on render.
const create = tag => document.createElement(tag);
const tags = {paragraph:'p',strong:'strong',em:'em',del:'del',blockquote:'blockquote',codespan:'code',br:'br',hr:'hr'};

function renderTokens(parent,tokens,depth=0) {
  if (depth>24) throw new Error('Maximum markup depth exceeded');
  for(const token of tokens) {
    let node;
    if (Object.hasOwn(tags,token.type)) node = create(tags[token.type]);
    else switch (token.type) {
      case 'space': case 'def': continue;
      case 'heading': node=create('h'+Math.min(6,token.depth+1)); break;
      case 'list': {
        const list=create(token.ordered?'ol':'ul');
        if (token.ordered) list.start=token.start;
        for (const item of token.items) {
          const li=create('li');
          renderTokens(li,item.tokens,depth+1);
          list.append(li);
        }
        parent.append(list);
        continue;
      }
      case 'checkbox': parent.append(token.checked?'☑ ':'☐ '); continue;
      case 'code': {
        const pre=create('pre'), code=create('code');
        code.textContent=token.text;
        pre.append(code);
        pre.tabIndex=0;
        parent.append(pre);
        continue;
      }
      case 'link': {
        let url;
        try { url = new URL(token.href); } catch { /* Render unsupported links as text. */ }
        if (!url || !['http:','https:'].includes(url.protocol) || url.username || url.password) {
          parent.append(token.raw);
          continue;
        }
        node=create('a');
        node.href=url.href;
        node.title=url.hostname;
        node.target='_blank';
        node.rel='noopener noreferrer';
        break;
      }
      case 'table': {
        const wrap=create('div'), table=create('table');
        wrap.className='message-table';
        wrap.tabIndex=0;
        wrap.setAttribute('role','region');
        wrap.setAttribute('aria-label','Table');
        for (const [i,row] of [token.header,...token.rows].entries()) {
          const tr=create('tr');
          for (const cell of row) {
            const td=create(i?'td':'th');
            if (!i) td.scope='col';
            renderTokens(td,cell.tokens,depth+1);
            tr.append(td);
          }
          table.append(tr);
        }
        wrap.append(table);
        parent.append(wrap);
        continue;
      }
      case 'text':
        if (token.tokens) renderTokens(parent,token.tokens,depth+1);
        else parent.append(token.text);
        continue;
      case 'escape': parent.append(token.text); continue;
      default: parent.append(token.raw); continue;
    }
    if (token.tokens) renderTokens(node,token.tokens,depth+1);
    else if (token.text) node.textContent=token.text;
    parent.append(node);
  }
}

export function renderText(text,plain=false) {
  const body=create('div');
  body.className='message-body';
  const source=String(text??'');
  if (plain || source.length>100000) body.textContent=source;
  else {
    try { renderTokens(body,lexer(source,{gfm:true})); }
    catch { body.textContent=source; }
  }
  return body;
}
