(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const state = { board: null, boardPath: null, loadFailed: false, activeColumn: null, activeCard: null, busy: false, saveQueued: false };
  const status = (message, kind = 'info') => { const node=$('#status'); node.textContent=message; node.dataset.kind=kind; };
  const id = () => window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const MAX_DESCRIPTION_CHARS = 5000;
  const MAX_INLINE_DEPTH = 4;

  function appendMarkdownText(parent, value) {
    if (value) parent.appendChild(document.createTextNode(value));
  }

  function markdownElement(tagName, className = '') {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    return element;
  }

  function validMailtoAddress(address) {
    const split = address.lastIndexOf('@');
    if (split < 1 || split === address.length - 1) return false;
    const local = address.slice(0, split);
    const domain = address.slice(split + 1);
    if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !/^[A-Za-z0-9._%+-]+$/.test(local)) return false;
    const labels = domain.split('.');
    if (labels.length < 2) return false;
    return labels.every((label) => label.length > 0 && label.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label));
  }

  function safeMarkdownUrl(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 2048 || value.trim() !== value || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
    const schemeEnd = value.indexOf(':');
    if (schemeEnd < 1) return null;
    const scheme = value.slice(0, schemeEnd).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null;
    if (/%(?:00|0a|0d|7f)/i.test(value)) return null;
    if ((scheme === 'http' || scheme === 'https') && value.slice(schemeEnd + 1, schemeEnd + 3) !== '//') return null;
    try {
      const url = new URL(value);
      if (url.protocol !== `${scheme}:` || url.username || url.password) return null;
      if (scheme === 'http' || scheme === 'https') {
        if (!url.hostname) return null;
        const authorityStart = schemeEnd + 3;
        let authorityEnd = value.length;
        for (let index = authorityStart; index < value.length; index += 1) {
          if (value[index] === '/' || value[index] === '?' || value[index] === '#') { authorityEnd = index; break; }
        }
        if (value.slice(authorityStart, authorityEnd).includes('@')) return null;
      } else {
        if (url.hash || !validMailtoAddress(url.pathname)) return null;
      }
      return url.href;
    } catch (error) {
      return null;
    }
  }

  function findBracketEnd(source, start, depth = 0) {
    let nested = 0;
    for (let index = start; index < source.length; index += 1) {
      if (source[index] === '\\') { index += 1; continue; }
      if (source[index] === '[') {
        if (depth + nested >= MAX_INLINE_DEPTH) return -1;
        nested += 1;
      } else if (source[index] === ']') {
        if (nested === 0) return index;
        nested -= 1;
      }
    }
    return -1;
  }

  function findLinkParenEnd(source, start) {
    let nested = 0;
    for (let index = start; index < source.length; index += 1) {
      if (source[index] === '\\') { index += 1; continue; }
      if (source[index] === '(') {
        nested += 1;
        if (nested > MAX_INLINE_DEPTH) return -1;
      } else if (source[index] === ')') {
        if (nested === 0) return index;
        nested -= 1;
      }
    }
    return -1;
  }

  function findInlineDelimiter(source, start, delimiter) {
    let index = start;
    while (index < source.length) {
      const found = source.indexOf(delimiter, index);
      if (found < 0) return -1;
      let backslashes = 0;
      for (let cursor = found - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) backslashes += 1;
      if (backslashes % 2 === 0) return found;
      index = found + delimiter.length;
    }
    return -1;
  }

  function appendRefusal(parent, label, kind) {
    const refused = markdownElement('span', `markdown-${kind}-refused`);
    appendMarkdownText(refused, label || (kind === 'image' ? 'Image' : 'Lien'));
    const note = markdownElement('span', 'markdown-refusal');
    appendMarkdownText(note, kind === 'image' ? ' [image refusée]' : ' — lien refusé');
    refused.appendChild(note);
    parent.appendChild(refused);
  }

  function renderInlineMarkdown(parent, source, depth = 0, allowLinks = true) {
    if (depth >= MAX_INLINE_DEPTH) {
      appendMarkdownText(parent, source);
      return;
    }
    let plain = '';
    const flush = () => {
      appendMarkdownText(parent, plain);
      plain = '';
    };
    let index = 0;
    while (index < source.length) {
      if (source[index] === '\\' && index + 1 < source.length && '\\`*[]()!'.includes(source[index + 1])) {
        plain += source[index + 1];
        index += 2;
        continue;
      }

      const isImage = source.startsWith('![', index);
      const isLink = !isImage && allowLinks && source[index] === '[';
      if ((isImage || isLink) && depth < MAX_INLINE_DEPTH) {
        const labelStart = index + (isImage ? 2 : 1);
        const bracketEnd = findBracketEnd(source, labelStart, depth);
        if (bracketEnd >= 0 && source[bracketEnd + 1] === '(') {
          const parenEnd = findLinkParenEnd(source, bracketEnd + 2);
          if (parenEnd >= 0) {
            const label = source.slice(labelStart, bracketEnd);
            const destination = source.slice(bracketEnd + 2, parenEnd);
            flush();
            if (isImage) {
              appendRefusal(parent, label, 'image');
            } else {
              const href = safeMarkdownUrl(destination);
              if (!href) {
                appendRefusal(parent, source.slice(index, parenEnd + 1), 'link');
              } else {
                const anchor = markdownElement('a', 'markdown-link');
                anchor.href = href;
                anchor.target = '_blank';
                anchor.rel = 'noopener noreferrer';
                renderInlineMarkdown(anchor, label, depth + 1, false);
                parent.appendChild(anchor);
              }
            }
            index = parenEnd + 1;
            continue;
          }
        }
      }

      if (source[index] === '`') {
        const end = findInlineDelimiter(source, index + 1, '`');
        if (end > index + 1) {
          flush();
          const code = markdownElement('code', 'markdown-code');
          appendMarkdownText(code, source.slice(index + 1, end));
          parent.appendChild(code);
          index = end + 1;
          continue;
        }
      }

      let emphasis = '';
      let tag = '';
      if (source.startsWith('**', index)) { emphasis = '**'; tag = 'strong'; }
      else if (source[index] === '*') { emphasis = '*'; tag = 'em'; }
      if (emphasis) {
        const end = findInlineDelimiter(source, index + emphasis.length, emphasis);
        if (end > index + emphasis.length && source.slice(index + emphasis.length, end).trim()) {
          flush();
          const element = markdownElement(tag, `markdown-${tag}`);
          renderInlineMarkdown(element, source.slice(index + emphasis.length, end), depth + 1, allowLinks);
          parent.appendChild(element);
          index = end + emphasis.length;
          continue;
        }
      }

      plain += source[index];
      index += 1;
    }
    flush();
  }

  function readFence(line) {
    let offset = 0;
    while (offset < line.length && offset < 4 && line[offset] === ' ') offset += 1;
    if (offset > 3 || (line[offset] !== '`' && line[offset] !== '~')) return null;
    const marker = line[offset];
    let end = offset;
    while (end < line.length && line[end] === marker) end += 1;
    if (end - offset < 3) return null;
    return { marker, length: end - offset };
  }

  function readHeading(line) {
    let offset = 0;
    while (offset < line.length && offset < 4 && line[offset] === ' ') offset += 1;
    if (offset > 3 || line[offset] !== '#') return null;
    let end = offset;
    while (end < line.length && line[end] === '#') end += 1;
    const level = end - offset;
    if (level > 6 || (line[end] !== ' ' && line[end] !== '\t')) return null;
    while (end < line.length && (line[end] === ' ' || line[end] === '\t')) end += 1;
    return { level, text: line.slice(end) };
  }

  function readListMarker(line) {
    let offset = 0;
    let indentation = 0;
    while (offset < line.length && (line[offset] === ' ' || line[offset] === '\t')) {
      indentation += line[offset] === '\t' ? 2 : 1;
      offset += 1;
    }
    let tag = '';
    let contentStart = offset;
    let start = 1;
    const marker = line[offset];
    if ((marker === '-' || marker === '*' || marker === '+') && (line[offset + 1] === ' ' || line[offset + 1] === '\t')) {
      tag = 'ul';
      contentStart = offset + 1;
    } else if (marker >= '0' && marker <= '9') {
      let end = offset;
      while (end < line.length && line[end] >= '0' && line[end] <= '9' && end - offset < 9) end += 1;
      if (end === offset || (line[end] !== '.' && line[end] !== ')') || (line[end + 1] !== ' ' && line[end + 1] !== '\t')) return null;
      tag = 'ol';
      start = Number(line.slice(offset, end));
      if (!Number.isSafeInteger(start) || start < 1) return null;
      contentStart = end + 1;
    } else {
      return null;
    }
    while (contentStart < line.length && (line[contentStart] === ' ' || line[contentStart] === '\t')) contentStart += 1;
    return { tag, level: Math.min(2, Math.floor(indentation / 2)), content: line.slice(contentStart), start };
  }

  function renderListBlock(fragment, lines, startIndex) {
    const levels = [];
    let index = startIndex;
    while (index < lines.length) {
      const marker = readListMarker(lines[index]);
      if (!marker) break;
      let level = marker.level;
      if (level > levels.length) level = levels.length;
      while (levels.length > level + 1) levels.pop();

      let current = levels[level];
      if (level === 0) {
        if (!current || current.tag !== marker.tag) {
          const list = markdownElement(marker.tag, `markdown-list markdown-${marker.tag}`);
          if (marker.tag === 'ol') list.start = marker.start;
          fragment.appendChild(list);
          current = { tag: marker.tag, list, lastItem: null };
          levels[0] = current;
        }
      } else {
        const parent = levels[level - 1];
        if (!parent || !parent.lastItem) {
          level = 0;
          if (!current || current.tag !== marker.tag) {
            const list = markdownElement(marker.tag, `markdown-list markdown-${marker.tag}`);
            if (marker.tag === 'ol') list.start = marker.start;
            fragment.appendChild(list);
            current = { tag: marker.tag, list, lastItem: null };
            levels[0] = current;
          }
        } else if (!current || current.tag !== marker.tag) {
          const list = markdownElement(marker.tag, `markdown-list markdown-${marker.tag}`);
          if (marker.tag === 'ol') list.start = marker.start;
          parent.lastItem.appendChild(list);
          current = { tag: marker.tag, list, lastItem: null };
          levels[level] = current;
        }
      }

      const item = markdownElement('li', 'markdown-list-item');
      renderInlineMarkdown(item, marker.content);
      current.list.appendChild(item);
      current.lastItem = item;
      levels.length = level + 1;
      index += 1;
    }
    return index;
  }

  function isFenceEnd(line, fence) {
    let offset = 0;
    while (offset < line.length && offset < 4 && line[offset] === ' ') offset += 1;
    if (offset > 3) return false;
    let end = offset;
    while (end < line.length && line[end] === fence.marker) end += 1;
    if (end - offset < fence.length) return false;
    while (end < line.length && (line[end] === ' ' || line[end] === '\t')) end += 1;
    return end === line.length;
  }

  function renderMarkdown(source) {
    const fragment = document.createDocumentFragment();
    const text = typeof source === 'string' ? source.slice(0, MAX_DESCRIPTION_CHARS) : '';
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let index = 0;
    while (index < lines.length) {
      while (index < lines.length && !lines[index].trim()) index += 1;
      if (index >= lines.length) break;
      const fence = readFence(lines[index]);
      if (fence) {
        index += 1;
        const codeLines = [];
        while (index < lines.length && !isFenceEnd(lines[index], fence)) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        const pre = markdownElement('pre', 'markdown-code-block');
        const code = markdownElement('code');
        appendMarkdownText(code, codeLines.join('\n'));
        pre.appendChild(code);
        fragment.appendChild(pre);
        continue;
      }
      const heading = readHeading(lines[index]);
      if (heading) {
        const element = markdownElement(`h${Math.min(heading.level, 3) + 3}`, 'markdown-heading');
        renderInlineMarkdown(element, heading.text);
        fragment.appendChild(element);
        index += 1;
        continue;
      }
      if (readListMarker(lines[index])) {
        index = renderListBlock(fragment, lines, index);
        continue;
      }
      const paragraphLines = [];
      while (index < lines.length && lines[index].trim() && !readFence(lines[index]) && !readHeading(lines[index]) && !readListMarker(lines[index])) {
        paragraphLines.push(lines[index]);
        index += 1;
      }
      if (paragraphLines.length) {
        const paragraph = markdownElement('p', 'markdown-paragraph');
        renderInlineMarkdown(paragraph, paragraphLines.join('\n'));
        fragment.appendChild(paragraph);
      }
    }
    return fragment;
  }

  window.KanbanMarkdown = Object.freeze({ render: renderMarkdown, maxLength: MAX_DESCRIPTION_CHARS });
  const emptyBoard = () => ({ schemaVersion: 1, title: 'Mon tableau', columns: [
    { id: id(), name: 'À faire', cards: [] }, { id: id(), name: 'En cours', cards: [] }, { id: id(), name: 'Terminé', cards: [] }
  ] });
  function validateBoard(value) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.columns) || value.columns.length < 1 || value.columns.length > 30) throw new Error('Ce tableau ne respecte pas le format Kanban attendu.');
    const columns = value.columns.map((column) => {
      if (!column || typeof column.name !== 'string' || !Array.isArray(column.cards)) throw new Error('Une colonne du tableau est invalide.');
      return { id: typeof column.id === 'string' ? column.id : id(), name: column.name.slice(0,80), cards: column.cards.slice(0,500).map((card) => {
        if (!card || typeof card.title !== 'string') throw new Error('Une carte du tableau est invalide.');
        return { id: typeof card.id === 'string' ? card.id : id(), title: card.title.slice(0,160), description: typeof card.description === 'string' ? card.description.slice(0,5000) : '', label: typeof card.label === 'string' ? card.label.slice(0,40) : '', color: /^#[0-9a-f]{6}$/i.test(card.color || '') ? card.color : '#7c9cff', due: typeof card.due === 'string' ? card.due : '' };
      }) };
    });
    return { schemaVersion: 1, title: typeof value.title === 'string' ? value.title.slice(0,120) : 'Mon tableau', columns };
  }
  function apiPath(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new Error('Le chemin du tableau choisi est invalide.');
    const segments=path.split('/').slice(1);
    if (!segments.length || segments.some((part)=>!part||part==='.'||part==='..'||part.startsWith('.'))) throw new Error('Le chemin du tableau choisi est invalide.');
    return API_BASE + '/' + segments.map(encodeURIComponent).join('/');
  }
  async function loadBoard() {
    state.boardPath = new URLSearchParams(location.search).get('path');
    state.loadFailed = false;
    try {
      if (state.boardPath) {
        const response=await fetch(apiPath(state.boardPath), { headers:{Accept:'application/json'} });
        if (!response.ok) throw new Error(`Impossible de lire le fichier choisi (HTTP ${response.status}).`);
        state.board=validateBoard(await response.json()); $('#mode').textContent='Fichier .kanban choisi';
      } else {
        const response=await fetch(`${API_BASE}/data/boards.json`, { headers:{Accept:'application/json'} });
        if (response.status===404) state.board=emptyBoard();
        else { if(!response.ok) throw new Error(`Impossible de lire les données privées (HTTP ${response.status}).`); const data=await response.json(); state.board=validateBoard(data.board || data); }
        $('#mode').textContent='Tableau privé';
      }
    } catch(error) {
      state.board=emptyBoard();
      state.loadFailed=true;
      status(`${error.message} Rien n’a été sauvegardé. Choisissez « Nouveau tableau » pour repartir sur un tableau privé.`, 'error');
      $('#mode').textContent=state.boardPath ? 'Fichier Kanban non chargé' : 'Tableau privé non chargé';
    }
    $('#board-title').textContent=state.board.title; render();
    if (!state.boardPath && !state.loadFailed) await saveBoard(false);
  }
  async function saveBoard(showMessage=true) {
    if (!state.board) return;
    if (state.loadFailed) {
      status('Le tableau chargé est invalide ou inaccessible. Choisissez « Nouveau tableau » avant toute sauvegarde.', 'error');
      return;
    }
    if (state.busy) { state.saveQueued=true; return; }
    state.busy=true;
    try {
      const url=state.boardPath ? apiPath(state.boardPath) : `${API_BASE}/data/boards.json`;
      const payload=state.boardPath ? state.board : {board:state.board,updatedAt:Date.now()};
      const response=await fetch(url, { method:'PUT', headers:{'Content-Type':'application/json',Accept:'application/json'}, body:JSON.stringify(payload) });
      if(!response.ok) throw new Error(`La sauvegarde a échoué (HTTP ${response.status}).`);
      if(showMessage) status(state.boardPath ? 'Fichier Kanban enregistré dans Peergos.' : 'Tableau privé enregistré dans les données de l’application.', 'success');
    } catch(error) { status(`${error.message} Vous pouvez exporter un fichier .kanban.`, 'error'); }
    finally { state.busy=false; if(state.saveQueued){state.saveQueued=false;void saveBoard(false);} }
  }
  function render() {
    $('#board-title').textContent=state.board.title;
    $('#add-column').disabled=state.loadFailed;
    $('#export').disabled=state.loadFailed;
    $('#save-card').disabled=state.loadFailed;
    $('#delete-card').disabled=state.loadFailed;
    const board=$('#board'); board.replaceChildren();
    for (const column of state.board.columns) {
      const section=document.createElement('section'); section.className='column'; section.dataset.column=column.id;
      section.addEventListener('dragover',(event)=>{event.preventDefault();section.classList.add('drag-over');});
      section.addEventListener('dragleave',(event)=>{if(!section.contains(event.relatedTarget))section.classList.remove('drag-over');});
      section.addEventListener('drop',(event)=>{event.preventDefault();section.classList.remove('drag-over');const cardId=event.dataTransfer.getData('text/plain');moveCard(cardId,column.id);});
      const header=document.createElement('div');header.className='column-head';
      const title=document.createElement('h2');title.textContent=column.name;
      const count=document.createElement('span');count.className='column-count';count.textContent=String(column.cards.length);
      const rename=document.createElement('button');rename.className='icon-button';rename.type='button';rename.textContent='✎';rename.setAttribute('aria-label',`Renommer ${column.name}`);rename.disabled=state.loadFailed;rename.addEventListener('click',()=>renameColumn(column.id));
      const remove=document.createElement('button');remove.className='icon-button';remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`Supprimer ${column.name}`);remove.disabled=state.loadFailed||state.board.columns.length<=1;remove.addEventListener('click',()=>removeColumn(column.id));
      header.append(title,count,rename,remove);
      const list=document.createElement('div');list.className='card-list';list.setAttribute('aria-label',`Cartes ${column.name}`);
      if (!column.cards.length) { const empty=document.createElement('p');empty.className='empty-column';empty.textContent='Déposez une carte ici ou ajoutez-en une.';list.append(empty); }
      column.cards.forEach((card)=>list.append(makeCard(card)));
      const add=document.createElement('button');add.className='button add-card';add.type='button';add.textContent='＋ Ajouter une carte';add.disabled=state.loadFailed;add.addEventListener('click',()=>openCardDialog(column.id));
      section.append(header,list,add);board.append(section);
    }
  }
  function makeCard(card) {
    const article=document.createElement('article');article.className='task-card';article.draggable=!state.loadFailed;article.dataset.card=card.id;
    article.addEventListener('dragstart',(event)=>{event.dataTransfer.setData('text/plain',card.id);event.dataTransfer.effectAllowed='move';});
    const title=document.createElement('h3');title.textContent=card.title;article.append(title);
    if(card.description){const description=document.createElement('div');description.className='task-description';description.append(renderMarkdown(card.description));article.append(description);}
    const meta=document.createElement('div');meta.className='card-meta';
    if(card.label){const label=document.createElement('span');label.className='label-chip';label.style.setProperty('--label',card.color);label.textContent=card.label;meta.append(label);}
    if(card.due){const due=document.createElement('time');due.dateTime=card.due;due.textContent=`Échéance ${card.due}`;meta.append(due);}
    if(meta.childElementCount)article.append(meta);
    article.tabIndex=state.loadFailed?-1:0;article.setAttribute('role','button');article.setAttribute('aria-label',`Modifier ${card.title}`);article.setAttribute('aria-disabled',String(state.loadFailed));article.addEventListener('click',()=>{if(!state.loadFailed)openCardDialog(article.closest('.column').dataset.column,card.id);});
    article.addEventListener('keydown',(event)=>{if(!state.loadFailed&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openCardDialog(article.closest('.column').dataset.column,card.id);}});
    return article;
  }
  function moveCard(cardId,columnId) {
    if(state.loadFailed)return;
    let found=null;
    for(const column of state.board.columns){const index=column.cards.findIndex((card)=>card.id===cardId);if(index>=0){found=column.cards.splice(index,1)[0];break;}}
    const target=state.board.columns.find((column)=>column.id===columnId);if(found&&target){target.cards.push(found);render();saveBoard();}
  }
  function renameColumn(columnId) {
    if(state.loadFailed)return;
    const column=state.board.columns.find((entry)=>entry.id===columnId);const name=prompt('Nom de la colonne',column.name);if(name&&name.trim()){column.name=name.trim().slice(0,80);render();saveBoard();}
  }
  function removeColumn(columnId) {
    if(state.loadFailed||state.board.columns.length<=1)return;
    const index=state.board.columns.findIndex((entry)=>entry.id===columnId);if(index<0)return;
    const [removed]=state.board.columns.splice(index,1);state.board.columns[Math.max(0,index-1)].cards.push(...removed.cards);render();saveBoard();
  }
  function openCardDialog(columnId,cardId=null) {
    if(state.loadFailed)return;
    state.activeColumn=columnId;state.activeCard=cardId;
    const card=cardId&&state.board.columns.find((column)=>column.id===columnId)?.cards.find((entry)=>entry.id===cardId);
    const destination=$('#card-status');destination.replaceChildren(...state.board.columns.map((column)=>{const option=document.createElement('option');option.value=column.id;option.textContent=column.name;option.selected=column.id===columnId;return option;}));
    $('#card-dialog-title').textContent=card?'Modifier la carte':'Nouvelle carte';$('#card-title').value=card?.title||'';$('#card-description').value=card?.description||'';$('#card-label').value=card?.label||'';$('#card-color').value=card?.color||'#7c9cff';$('#card-due').value=card?.due||'';$('#delete-card').hidden=!card;
    $('#card-dialog').showModal();$('#card-title').focus();
  }
  function saveCard() {
    if(state.loadFailed)return;
    const title=$('#card-title').value.trim();if(!title){$('#card-title').focus();return;}
    const column=state.board.columns.find((entry)=>entry.id===$('#card-status').value);if(!column)return;
    const value={id:state.activeCard||id(),title,description:$('#card-description').value.slice(0,MAX_DESCRIPTION_CHARS),label:$('#card-label').value.trim(),color:$('#card-color').value,due:$('#card-due').value};
    if(state.activeCard){for(const source of state.board.columns){const index=source.cards.findIndex((entry)=>entry.id===state.activeCard);if(index>=0){source.cards.splice(index,1);break;}}column.cards.push(value);}
    else column.cards.push(value);
    $('#card-dialog').close();render();saveBoard();
  }
  async function exportBoard() {
    if(state.loadFailed){status('Le tableau chargé est invalide ou inaccessible; aucun fichier ne sera exporté.', 'error');return;}
    const name=(state.board.title.trim().replace(/[^\p{L}\p{N}._ -]/gu,'-').trim()||'tableau').replace(/\.kanban$/i,'')+'.kanban';
    try {const response=await fetch(`${API_BASE}/save/${encodeURIComponent(name)}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(state.board)});if(!response.ok)throw new Error(`Export impossible (HTTP ${response.status}).`);status(`Export demandé dans Peergos : ${name}`,'success');}
    catch(error){status(error.message,'error');}
  }
  function init() {
    $('#add-column').addEventListener('click',()=>{if(state.loadFailed)return;const name=prompt('Nom de la nouvelle colonne','À planifier');if(name&&name.trim()){state.board.columns.push({id:id(),name:name.trim().slice(0,80),cards:[]});render();saveBoard();}});
    $('#new-board').addEventListener('click',async()=>{
      if(state.loadFailed&&!window.confirm('Le chargement précédent a échoué. Créer un tableau privé vide peut remplacer le tableau privé déjà enregistré. Continuer ?'))return;
      state.board=emptyBoard();state.boardPath=null;state.loadFailed=false;$('#mode').textContent='Tableau privé';render();await saveBoard();
    });
    $('#export').addEventListener('click',exportBoard);
    $('#save-card').addEventListener('click',(event)=>{event.preventDefault();saveCard();});
    $('#delete-card').addEventListener('click',()=>{if(state.loadFailed)return;for(const column of state.board.columns)column.cards=column.cards.filter((card)=>card.id!==state.activeCard);$('#card-dialog').close();render();saveBoard();});
    $('#card-form').addEventListener('submit',(event)=>{event.preventDefault();saveCard();});
    loadBoard();
  }
  document.addEventListener('DOMContentLoaded',init,{once:true});
})();
