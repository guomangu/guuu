(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const state = { board: null, boardPath: null, activeColumn: null, activeCard: null, busy: false, saveQueued: false };
  const status = (message, kind = 'info') => { const node=$('#status'); node.textContent=message; node.dataset.kind=kind; };
  const id = () => window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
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
      status(`${error.message} Un tableau privé vide est ouvert.`, 'error');
      $('#mode').textContent='Tableau privé'; state.boardPath=null;
    }
    $('#board-title').textContent=state.board.title; render();
    if (!state.boardPath) await saveBoard(false);
  }
  async function saveBoard(showMessage=true) {
    if (!state.board) return;
    if (state.busy) { state.saveQueued=true; return; }
    state.busy=true;
    try {
      const url=state.boardPath ? apiPath(state.boardPath) : `${API_BASE}/data/boards.json`;
      const response=await fetch(url, { method:'PUT', headers:{'Content-Type':'application/json',Accept:'application/json'}, body:JSON.stringify({board:state.board,updatedAt:Date.now()}) });
      if(!response.ok) throw new Error(`La sauvegarde a échoué (HTTP ${response.status}).`);
      if(showMessage) status(state.boardPath ? 'Fichier Kanban enregistré dans Peergos.' : 'Tableau privé enregistré dans les données de l’application.', 'success');
    } catch(error) { status(`${error.message} Vous pouvez exporter un fichier .kanban.`, 'error'); }
    finally { state.busy=false; if(state.saveQueued){state.saveQueued=false;void saveBoard(false);} }
  }
  function render() {
    $('#board-title').textContent=state.board.title;
    const board=$('#board'); board.replaceChildren();
    for (const column of state.board.columns) {
      const section=document.createElement('section'); section.className='column'; section.dataset.column=column.id;
      section.addEventListener('dragover',(event)=>{event.preventDefault();section.classList.add('drag-over');});
      section.addEventListener('dragleave',(event)=>{if(!section.contains(event.relatedTarget))section.classList.remove('drag-over');});
      section.addEventListener('drop',(event)=>{event.preventDefault();section.classList.remove('drag-over');const cardId=event.dataTransfer.getData('text/plain');moveCard(cardId,column.id);});
      const header=document.createElement('div');header.className='column-head';
      const title=document.createElement('h2');title.textContent=column.name;
      const count=document.createElement('span');count.className='column-count';count.textContent=String(column.cards.length);
      const rename=document.createElement('button');rename.className='icon-button';rename.type='button';rename.textContent='✎';rename.setAttribute('aria-label',`Renommer ${column.name}`);rename.addEventListener('click',()=>renameColumn(column.id));
      const remove=document.createElement('button');remove.className='icon-button';remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`Supprimer ${column.name}`);remove.disabled=state.board.columns.length<=1;remove.addEventListener('click',()=>removeColumn(column.id));
      header.append(title,count,rename,remove);
      const list=document.createElement('div');list.className='card-list';list.setAttribute('aria-label',`Cartes ${column.name}`);
      if (!column.cards.length) { const empty=document.createElement('p');empty.className='empty-column';empty.textContent='Déposez une carte ici ou ajoutez-en une.';list.append(empty); }
      column.cards.forEach((card)=>list.append(makeCard(card)));
      const add=document.createElement('button');add.className='button add-card';add.type='button';add.textContent='＋ Ajouter une carte';add.addEventListener('click',()=>openCardDialog(column.id));
      section.append(header,list,add);board.append(section);
    }
  }
  function makeCard(card) {
    const article=document.createElement('article');article.className='task-card';article.draggable=true;article.dataset.card=card.id;
    article.addEventListener('dragstart',(event)=>{event.dataTransfer.setData('text/plain',card.id);event.dataTransfer.effectAllowed='move';});
    const title=document.createElement('h3');title.textContent=card.title;article.append(title);
    if(card.description){const description=document.createElement('p');description.textContent=card.description;article.append(description);}
    const meta=document.createElement('div');meta.className='card-meta';
    if(card.label){const label=document.createElement('span');label.className='label-chip';label.style.setProperty('--label',card.color);label.textContent=card.label;meta.append(label);}
    if(card.due){const due=document.createElement('time');due.dateTime=card.due;due.textContent=`Échéance ${card.due}`;meta.append(due);}
    if(meta.childElementCount)article.append(meta);
    article.tabIndex=0;article.setAttribute('role','button');article.setAttribute('aria-label',`Modifier ${card.title}`);article.addEventListener('click',()=>openCardDialog(article.closest('.column').dataset.column,card.id));
    article.addEventListener('keydown',(event)=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openCardDialog(article.closest('.column').dataset.column,card.id);}});
    return article;
  }
  function moveCard(cardId,columnId) {
    let found=null;
    for(const column of state.board.columns){const index=column.cards.findIndex((card)=>card.id===cardId);if(index>=0){found=column.cards.splice(index,1)[0];break;}}
    const target=state.board.columns.find((column)=>column.id===columnId);if(found&&target){target.cards.push(found);render();saveBoard();}
  }
  function renameColumn(columnId) {
    const column=state.board.columns.find((entry)=>entry.id===columnId);const name=prompt('Nom de la colonne',column.name);if(name&&name.trim()){column.name=name.trim().slice(0,80);render();saveBoard();}
  }
  function removeColumn(columnId) {
    if(state.board.columns.length<=1)return;
    const index=state.board.columns.findIndex((entry)=>entry.id===columnId);if(index<0)return;
    const [removed]=state.board.columns.splice(index,1);state.board.columns[Math.max(0,index-1)].cards.push(...removed.cards);render();saveBoard();
  }
  function openCardDialog(columnId,cardId=null) {
    state.activeColumn=columnId;state.activeCard=cardId;
    const card=cardId&&state.board.columns.find((column)=>column.id===columnId)?.cards.find((entry)=>entry.id===cardId);
    const destination=$('#card-status');destination.replaceChildren(...state.board.columns.map((column)=>{const option=document.createElement('option');option.value=column.id;option.textContent=column.name;option.selected=column.id===columnId;return option;}));
    $('#card-dialog-title').textContent=card?'Modifier la carte':'Nouvelle carte';$('#card-title').value=card?.title||'';$('#card-description').value=card?.description||'';$('#card-label').value=card?.label||'';$('#card-color').value=card?.color||'#7c9cff';$('#card-due').value=card?.due||'';$('#delete-card').hidden=!card;
    $('#card-dialog').showModal();$('#card-title').focus();
  }
  function saveCard() {
    const title=$('#card-title').value.trim();if(!title){$('#card-title').focus();return;}
    const column=state.board.columns.find((entry)=>entry.id===$('#card-status').value);if(!column)return;
    const value={id:state.activeCard||id(),title,description:$('#card-description').value,label:$('#card-label').value.trim(),color:$('#card-color').value,due:$('#card-due').value};
    if(state.activeCard){for(const source of state.board.columns){const index=source.cards.findIndex((entry)=>entry.id===state.activeCard);if(index>=0){source.cards.splice(index,1);break;}}column.cards.push(value);}
    else column.cards.push(value);
    $('#card-dialog').close();render();saveBoard();
  }
  async function exportBoard() {
    const name=(state.board.title.trim().replace(/[^\p{L}\p{N}._ -]/gu,'-').trim()||'tableau').replace(/\.kanban$/i,'')+'.kanban';
    try {const response=await fetch(`${API_BASE}/save/${encodeURIComponent(name)}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(state.board)});if(!response.ok)throw new Error(`Export impossible (HTTP ${response.status}).`);status(`Export demandé dans Peergos : ${name}`,'success');}
    catch(error){status(error.message,'error');}
  }
  function init() {
    $('#add-column').addEventListener('click',()=>{const name=prompt('Nom de la nouvelle colonne','À planifier');if(name&&name.trim()){state.board.columns.push({id:id(),name:name.trim().slice(0,80),cards:[]});render();saveBoard();}});
    $('#new-board').addEventListener('click',async()=>{state.board=emptyBoard();state.boardPath=null;$('#mode').textContent='Tableau privé';render();await saveBoard();});
    $('#export').addEventListener('click',exportBoard);
    $('#save-card').addEventListener('click',(event)=>{event.preventDefault();saveCard();});
    $('#delete-card').addEventListener('click',()=>{for(const column of state.board.columns)column.cards=column.cards.filter((card)=>card.id!==state.activeCard);$('#card-dialog').close();render();saveBoard();});
    $('#card-form').addEventListener('submit',(event)=>{event.preventDefault();saveCard();});
    loadBoard();
  }
  document.addEventListener('DOMContentLoaded',init,{once:true});
})();
