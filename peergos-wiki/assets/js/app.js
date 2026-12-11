(() => {
  'use strict';

  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const $ = (selector) => document.querySelector(selector);
  const state = { grants: [], files: [], current: null, dirty: false, directFolder: null };

  function setStatus(message, kind = 'info') {
    const node = $('#status'); node.textContent = message; node.dataset.kind = kind;
  }

  function relativeSegments(path) {
    if (typeof path !== 'string' || path.startsWith('/') || path.startsWith('\\')) throw new TypeError('Chemin relatif attendu.');
    if (!path) return [];
    return path.split('/').map((part) => {
      if (!part || part === '.' || part === '..' || part.startsWith('.') || /[\\\u0000-\u001f\u007f]/.test(part)) throw new TypeError('Chemin de note invalide.');
      return part;
    });
  }

  function absoluteSegments(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new TypeError('Chemin Peergos invalide.');
    if (path === '/') return [];
    return path.slice(1).split('/').map((part) => {
      if (!part || part === '.' || part === '..' || part.startsWith('.') || /[\u0000-\u001f\u007f]/.test(part)) throw new TypeError('Chemin Peergos invalide.');
      return part;
    });
  }

  function directUrl(path) { return `${API}/${absoluteSegments(path).map(encodeURIComponent).join('/')}`; }
  function grantUrl(grantId, path = '') {
    if (typeof grantId !== 'string' || !grantId || /[\\/\u0000-\u001f\u007f]/.test(grantId)) throw new TypeError('Identifiant de grant invalide.');
    return `${API}/folder/${encodeURIComponent(grantId)}/${relativeSegments(path).map(encodeURIComponent).join('/')}`;
  }

  async function response(url, options = {}) {
    const result = await fetch(url, { credentials: 'same-origin', ...options });
    if (!result.ok) throw new Error(`Peergos a répondu HTTP ${result.status}.`);
    return result;
  }

  async function grants() {
    const result = await response(`${API}/grants/`, { headers: { Accept: 'application/json' } });
    const body = await result.json();
    if (!Array.isArray(body)) throw new Error('Réponse de grants Peergos invalide.');
    return body.filter((grant) => grant && typeof grant.grantId === 'string' && grant.grantId && typeof grant.stale === 'boolean' && !grant.stale);
  }

  async function askForGrant(write = false) {
    const query = write ? '?persist=true&write=true' : '?persist=true';
    const result = await response(`${API}/folders${query}`, { headers: { Accept: 'application/json' } });
    const body = await result.json();
    if (!Array.isArray(body)) throw new Error('Réponse du sélecteur Peergos invalide.');
    const grant = body.find((entry) => entry && typeof entry.grantId === 'string' && entry.grantId && typeof entry.stale === 'boolean' && !entry.stale);
    return grant || null;
  }

  async function folderListing(url) {
    const result = await response(url, { headers: { Accept: 'application/json' } });
    const body = await result.json();
    if (!body || !Array.isArray(body.files) || !Array.isArray(body.subFolders)) throw new Error('Réponse de dossier Peergos invalide.');
    return body;
  }

  async function readText(url) { return response(url).then((result) => result.text()); }
  function markdownPath(path) { return /\.(?:md|markdown)$/i.test(path); }
  function cleanFileName(name) { return String(name).replace(/[/\\\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 100); }

  async function scanGrant(grant) {
    const files = [];
    const visited = new Set();
    let directories = 0;
    async function walk(path, depth) {
      if (depth > 12 || directories >= 800 || visited.has(path) || files.length >= 4000) return;
      directories += 1; visited.add(path);
      const listing = await folderListing(grantUrl(grant.grantId, path));
      for (const name of listing.files) {
        if (typeof name !== 'string' || !markdownPath(name)) continue;
        const relativePath = path ? `${path}/${name}` : name;
        relativeSegments(relativePath);
        files.push({ mode: 'grant', grantId: grant.grantId, relativePath, title: name });
      }
      for (const folder of listing.subFolders) {
        if (files.length >= 4000) break;
        const child = path ? `${path}/${folder}` : folder;
        relativeSegments(child);
        await walk(child, depth + 1);
      }
    }
    await walk('', 0);
    return files;
  }

  async function scanDirectFolder(path) {
    const files = [];
    const visited = new Set();
    let directories = 0;
    async function walk(folder, depth) {
      if (depth > 12 || directories >= 800 || visited.has(folder) || files.length >= 4000) return;
      directories += 1; visited.add(folder);
      const listing = await folderListing(directUrl(folder));
      for (const name of listing.files) {
        if (typeof name !== 'string' || !markdownPath(name)) continue;
        const fullPath = `${folder.replace(/\/$/, '')}/${name}`;
        absoluteSegments(fullPath);
        files.push({ mode: 'direct-readonly', directPath: fullPath, title: fullPath.split('/').pop() });
      }
      for (const child of listing.subFolders) {
        if (files.length >= 4000) break;
        await walk(`${folder.replace(/\/$/, '')}/${child}`, depth + 1);
      }
    }
    await walk(path, 0);
    return files;
  }

  function renderFileList() {
    const list = $('#file-list'); list.replaceChildren();
    const filter = $('#search').value.trim().toLocaleLowerCase();
    const visible = state.files.filter((file) => file.title.toLocaleLowerCase().includes(filter));
    $('#file-count').textContent = `${state.files.length} note${state.files.length === 1 ? '' : 's'}`;
    if (!visible.length) { const empty = document.createElement('li'); empty.className = 'empty'; empty.textContent = state.files.length ? 'Aucun résultat.' : 'Aucune note Markdown trouvée.'; list.append(empty); return; }
    visible.forEach((file) => {
      const row = document.createElement('li'); row.className = 'file-entry';
      const button = document.createElement('button'); button.type = 'button'; button.textContent = file.title; button.title = file.title;
      if (state.current && state.current.title === file.title && state.current.grantId === file.grantId && state.current.directPath === file.directPath) button.classList.add('active');
      button.addEventListener('click', () => openFile(file)); row.append(button); list.append(row);
    });
  }

  function renderPreview(markdown) {
    const target = $('#preview'); target.replaceChildren();
    const lines = String(markdown).split(/\r?\n/);
    let list = null;
    for (const line of lines) {
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
      if (bullet) {
        if (!list) { list = document.createElement('ul'); target.append(list); }
        const item = document.createElement('li'); item.textContent = bullet[1]; list.append(item); continue;
      }
      list = null;
      if (!line.trim()) continue;
      let node;
      if (heading) { node = document.createElement(`h${heading[1].length}`); node.textContent = heading[2]; }
      else if (/^>\s?/.test(line)) { node = document.createElement('blockquote'); node.textContent = line.replace(/^>\s?/, ''); }
      else { node = document.createElement('p'); node.textContent = line; }
      target.append(node);
    }
    if (!target.childNodes.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'Aperçu vide.'; target.append(empty); }
  }

  function updateDirty() {
    state.dirty = true;
    $('#save-note').disabled = false;
    $('#save-mode').textContent = state.current && canSave(state.current) ? 'Modifications non enregistrées' : 'Brouillon local';
  }

  function canSave(file = state.current) {
    if (!file) return false;
    if (file.mode === 'direct-file') return true;
    if (file.mode === 'grant') return state.grants.some((grant) => grant.grantId === file.grantId && grant.stale !== true && grant.write === true);
    return false;
  }

  async function openFile(file) {
    if (state.dirty && !window.confirm('Les modifications non enregistrées seront perdues. Continuer ?')) return;
    try {
      const url = file.mode === 'grant' ? grantUrl(file.grantId, file.relativePath) : directUrl(file.directPath);
      const text = await readText(url);
      state.current = { ...file };
      state.dirty = false;
      $('#doc-title').textContent = file.title;
      $('#markdown').disabled = false;
      $('#markdown').value = text;
      $('#save-note').disabled = !canSave(file);
      $('#save-mode').textContent = canSave(file) ? 'Écriture autorisée' : file.mode === 'direct-file' ? 'Fichier choisi dans Peergos' : 'Lecture seule';
      renderPreview(text); renderFileList();
      setStatus(`Note ouverte : ${file.title}`);
    } catch (error) { setStatus(error.message || 'Impossible de lire la note.', 'error'); }
  }

  async function saveCurrent() {
    const file = state.current;
    if (!file || !canSave(file)) { setStatus('Cette note est en lecture seule. Autorisez explicitement l’écriture du dossier ou ouvrez le fichier depuis Peergos.', 'error'); return; }
    try {
      const url = file.mode === 'grant' ? grantUrl(file.grantId, file.relativePath) : directUrl(file.directPath);
      await response(url, { method: 'PUT', headers: { 'Content-Type': 'text/markdown; charset=utf-8' }, body: $('#markdown').value });
      state.dirty = false; $('#save-note').disabled = true; $('#save-mode').textContent = 'Enregistré';
      renderPreview($('#markdown').value); setStatus('Note enregistrée dans Peergos.', 'success');
    } catch (error) { setStatus(error.message || 'L’enregistrement a échoué.', 'error'); }
  }

  async function saveAs() {
    const name = cleanFileName(window.prompt('Nom du fichier Markdown à enregistrer :', state.current ? state.current.title : 'note.md') || '');
    if (!name) return;
    const filename = /\.(?:md|markdown)$/i.test(name) ? name : `${name}.md`;
    try {
      await response(`${API}/save/${encodeURIComponent(filename)}`, { method: 'POST', headers: { 'Content-Type': 'text/markdown; charset=utf-8' }, body: $('#markdown').value });
      state.dirty = false; $('#save-note').disabled = true; $('#save-mode').textContent = 'Exporté';
      setStatus('Le dialogue Peergos a reçu la note. Choisissez son emplacement dans Drive.', 'success');
    } catch (error) { setStatus(error.message || 'La sauvegarde Peergos a échoué.', 'error'); }
  }

  function newNote() {
    if (state.dirty && !window.confirm('Les modifications non enregistrées seront perdues. Continuer ?')) return;
    state.current = null; state.dirty = true;
    $('#doc-title').textContent = 'Nouvelle note'; $('#markdown').disabled = false; $('#markdown').value = '# Nouvelle note\n\n';
    $('#save-note').disabled = true; $('#save-mode').textContent = 'Brouillon'; renderPreview($('#markdown').value);
    setStatus('Brouillon local. Utilisez « Enregistrer sous… » ou accordez un dossier en écriture.');
  }

  async function chooseFolder(write = false) {
    try {
      setStatus(write ? 'Le sélecteur va demander un consentement d’écriture explicite.' : 'Choisissez un dossier à lire.');
      const grant = await askForGrant(write);
      if (!grant) { setStatus('Sélection annulée. Aucun accès n’a été ajouté.'); return; }
      state.grants = [...state.grants.filter((entry) => entry.grantId !== grant.grantId), grant];
      if (write && grant.write !== true) { setStatus('Le grant est en lecture seule. Le consentement d’écriture n’a pas été accordé.', 'error'); }
      const files = await scanGrant(grant);
      state.files = files; renderFileList();
      setStatus(`${files.length} note(s) Markdown trouvée(s). ${grant.write === true ? 'Écriture autorisée par le grant.' : 'Lecture seule.'}`);
    } catch (error) { setStatus(error.message || 'Le sélecteur Peergos a échoué.', 'error'); }
  }

  async function refresh() {
    try {
      state.grants = (await grants()).filter((grant) => grant.stale !== true);
      const results = await Promise.all(state.grants.map((grant) => scanGrant(grant).catch((error) => { console.warn('Grant ignoré', error); return []; })));
      state.files = results.flat(); renderFileList();
      setStatus(`${state.files.length} note(s) indexée(s) dans les grants actifs.`);
    } catch (error) { setStatus(error.message || 'Impossible de charger les grants.', 'error'); }
  }

  async function loadDirectContext(path) {
    absoluteSegments(path);
    if (markdownPath(path)) { await openFile({ mode: 'direct-file', directPath: path, title: path.split('/').pop() }); return; }
    state.directFolder = path;
    state.files = await scanDirectFolder(path); renderFileList();
    setStatus('Dossier ouvert en lecture. Pour modifier un fichier, ouvrez-le depuis Peergos ou autorisez un grant d’écriture.');
  }

  function bind() {
    $('#choose-folder').addEventListener('click', () => chooseFolder(false));
    $('#write-folder').addEventListener('click', () => chooseFolder(true));
    $('#refresh').addEventListener('click', refresh);
    $('#new-note').addEventListener('click', newNote);
    $('#save-note').addEventListener('click', saveCurrent);
    $('#save-as').addEventListener('click', saveAs);
    $('#search').addEventListener('input', renderFileList);
    $('#markdown').addEventListener('input', () => { updateDirty(); renderPreview($('#markdown').value); });
    window.addEventListener('beforeunload', (event) => { if (state.dirty) { event.preventDefault(); event.returnValue = ''; } });
  }

  async function initialize() {
    const params = new URLSearchParams(location.search);
    document.documentElement.lang = params.get('lang') || navigator.language || 'fr';
    bind();
    const contextPath = params.get('path');
    if (contextPath) {
      try { await loadDirectContext(contextPath); }
      catch (error) { setStatus('Impossible d’ouvrir ce fichier ou dossier Peergos : ' + error.message, 'error'); }
    } else await refresh();
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
