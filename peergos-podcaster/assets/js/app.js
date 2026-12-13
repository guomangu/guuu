(() => {
  'use strict';

  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const AUDIO_EXTENSIONS = new Set(['m4b', 'mp3', 'ogg', 'opus', 'm4a']);
  const MAX_CHAPTERS = 100;
  const MAX_CHAPTER_TITLE_LENGTH = 200;
  const $ = (selector) => document.querySelector(selector);
  const state = { grants: [], tracks: [], current: null, saved: { items: {} }, savedReady: false, timer: null, ticker: null };
  let pendingSaveBody = null;
  let savePump = null;

  function status(message, kind = 'info') {
    const node = $('#status');
    node.textContent = message;
    node.dataset.kind = kind;
  }

  function showSavedStateWarning() {
    $('#saved-state-message').textContent = 'Impossible de charger votre progression. La lecture reste disponible, mais aucune position ni aucun signet ne sera enregistré avant une nouvelle tentative.';
    $('#saved-state-warning').hidden = false;
  }

  function clearSavedStateWarning() {
    $('#saved-state-warning').hidden = true;
    $('#saved-state-message').textContent = '';
  }

  function safeRelative(path) {
    if (typeof path !== 'string' || path.startsWith('/') || path.startsWith('\\')) throw new TypeError('Chemin relatif attendu.');
    if (!path) return '';
    const parts = path.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') || /[\\\u0000-\u001f\u007f]/.test(part))) throw new TypeError('Le chemin contient un segment interdit.');
    return parts.map(encodeURIComponent).join('/');
  }

  function safeAbsolute(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new TypeError('Chemin Peergos absolu invalide.');
    const parts = path.slice(1).split('/').filter(Boolean);
    if (parts.some((part) => part === '.' || part === '..' || part.startsWith('.') || /[\u0000-\u001f\u007f]/.test(part))) throw new TypeError('Le chemin contient un segment interdit.');
    return parts.map(encodeURIComponent).join('/');
  }

  function grantUrl(grantId, relativePath = '') {
    if (typeof grantId !== 'string' || !grantId || /[\\/\u0000-\u001f\u007f]/.test(grantId)) throw new TypeError('Identifiant de grant invalide.');
    return `${API}/folder/${encodeURIComponent(grantId)}/${safeRelative(relativePath)}`;
  }

  function directUrl(path) { return `${API}/${safeAbsolute(path)}`; }

  async function fetchChecked(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
    return response;
  }

  async function jsonAt(url) {
    const response = await fetchChecked(url, { headers: { Accept: 'application/json' } });
    const body = await response.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Réponse JSON Peergos invalide.');
    return body;
  }

  function extension(path) {
    const file = String(path).split('/').pop() || '';
    const dot = file.lastIndexOf('.');
    return dot < 0 ? '' : file.slice(dot + 1).toLowerCase();
  }

  function leaf(path) { return String(path).split('/').filter(Boolean).pop() || 'Livre audio'; }
  function displayName(track) { return track.title || leaf(track.relativePath || track.directPath); }
  function itemKey(track) { return track.grantId ? `${track.grantId}:${track.relativePath}` : `path:${track.directPath}`; }
  function fileUrl(track) { return track.grantId ? grantUrl(track.grantId, track.relativePath) : directUrl(track.directPath); }

  function normalizeChapters(value, duration = null) {
    if (!Array.isArray(value)) return [];
    const durationKnown = typeof duration === 'number' && Number.isFinite(duration) && duration >= 0;
    const seen = new Set();
    const normalized = [];
    for (const [index, chapter] of value.slice(0, MAX_CHAPTERS).entries()) {
      if (!chapter || typeof chapter !== 'object' || Array.isArray(chapter)) continue;
      const rawSeconds = chapter.startSeconds;
      if (!(typeof rawSeconds === 'number' || typeof rawSeconds === 'string' && rawSeconds.trim() !== '')) continue;
      const startSeconds = Number(rawSeconds);
      if (!Number.isFinite(startSeconds) || startSeconds < 0 || durationKnown && startSeconds >= duration || seen.has(startSeconds)) continue;
      seen.add(startSeconds);
      const title = typeof chapter.title === 'string'
        ? chapter.title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CHAPTER_TITLE_LENGTH)
        : '';
      normalized.push({ title: title || `Chapitre ${index + 1}`, startSeconds });
    }
    return normalized.sort((left, right) => left.startSeconds - right.startSeconds);
  }

  async function listGrants() {
    const body = await fetchChecked(`${API}/grants/`, { headers: { Accept: 'application/json' } }).then((response) => response.json());
    if (!Array.isArray(body)) throw new Error('La liste des dossiers Peergos est invalide.');
    return body.filter((grant) => grant && typeof grant.grantId === 'string' && grant.grantId && typeof grant.stale === 'boolean' && !grant.stale);
  }

  async function requestGrant() {
    const body = await fetchChecked(`${API}/folders?persist=true`, { headers: { Accept: 'application/json' } }).then((response) => response.json());
    if (!Array.isArray(body)) throw new Error('La réponse du sélecteur Peergos est invalide.');
    const grant = body.find((entry) => entry && typeof entry.grantId === 'string' && entry.grantId && entry.stale === false);
    return grant || null;
  }

  async function listGrantFolder(grantId, path) {
    const body = await jsonAt(grantUrl(grantId, path));
    if (!Array.isArray(body.files) || !Array.isArray(body.subFolders)) throw new Error('Le dossier ne contient pas une liste de fichiers valide.');
    return body;
  }

  async function listDirectFolder(path) {
    const body = await jsonAt(directUrl(path));
    if (!Array.isArray(body.files) || !Array.isArray(body.subFolders)) throw new Error('Le dossier ne contient pas une liste de fichiers valide.');
    return body;
  }

  async function readText(url) {
    return fetchChecked(url).then((response) => response.text());
  }

  async function loadState() {
    state.savedReady = false;
    const retry = $('#retry-state');
    retry.disabled = true;
    retry.textContent = 'Chargement…';
    try {
      const response = await fetch(`${API}/data/audiobooks-state.json`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (response.status === 404) {
        state.saved = { items: {} };
        state.savedReady = true;
        clearSavedStateWarning();
        return true;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || !body.items || typeof body.items !== 'object' || Array.isArray(body.items)) {
        throw new Error('Données de reprise invalides.');
      }
      state.saved = body;
      state.savedReady = true;
      clearSavedStateWarning();
      return true;
    } catch (error) {
      showSavedStateWarning();
      return false;
    } finally {
      retry.disabled = false;
      retry.textContent = 'Réessayer la progression';
    }
  }

  function saveState() {
    if (!state.savedReady) return Promise.resolve(false);
    try {
      pendingSaveBody = JSON.stringify(state.saved);
    } catch (error) {
      status('La progression n’a pas pu être enregistrée dans les données privées de l’application.', 'error');
      return Promise.resolve();
    }

    if (savePump) return savePump;
    savePump = (async () => {
      while (pendingSaveBody !== null) {
        const body = pendingSaveBody;
        pendingSaveBody = null;
        try {
          await fetchChecked(`${API}/data/audiobooks-state.json`, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body,
          });
        } catch (error) {
          status('La progression n’a pas pu être enregistrée dans les données privées de l’application.', 'error');
        }
      }
      savePump = null;
      if (pendingSaveBody !== null) return saveState();
    })();
    return savePump;
  }

  function sortTracks(tracks) {
    return tracks.sort((a, b) => displayName(a).localeCompare(displayName(b), 'fr', { numeric: true, sensitivity: 'base' }));
  }

  async function scanGrant(grant) {
    const records = [];
    const visited = new Set();
    let directories = 0;
    async function walk(path, depth) {
      if (depth > 12 || directories >= 800 || visited.has(path)) return;
      directories += 1;
      visited.add(path);
      const listing = await listGrantFolder(grant.grantId, path);
      let metadata = {};
      if (listing.files.includes('metadata.json')) {
        try {
          const parsed = JSON.parse(await readText(grantUrl(grant.grantId, path ? `${path}/metadata.json` : 'metadata.json')));
          metadata = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        }
        catch (_) { metadata = {}; }
      }
      for (const file of listing.files) {
        if (!AUDIO_EXTENSIONS.has(extension(file))) continue;
        const relativePath = path ? `${path}/${file}` : file;
        const sidecarTargetsThisFile = typeof metadata.audioFile !== 'string' || metadata.audioFile === file;
        records.push({ grantId: grant.grantId, relativePath, title: metadata.title || leaf(relativePath), author: metadata.author || '', album: metadata.album || '', chapters: sidecarTargetsThisFile ? normalizeChapters(metadata.chapters) : [] });
        if (records.length >= 5000) return;
      }
      for (const folder of listing.subFolders) {
        if (records.length >= 5000) break;
        const child = path ? `${path}/${folder}` : folder;
        safeRelative(child);
        await walk(child, depth + 1);
      }
    }
    await walk('', 0);
    return records;
  }

  async function scanDirectFolder(folderPath) {
    const records = [];
    const visited = new Set();
    let directories = 0;
    async function walk(path, depth) {
      if (depth > 12 || directories >= 800 || visited.has(path)) return;
      directories += 1;
      visited.add(path);
      const listing = await listDirectFolder(path);
      for (const file of listing.files) {
        if (!AUDIO_EXTENSIONS.has(extension(file))) continue;
        const directPath = `${path.replace(/\/$/, '')}/${file}`;
        records.push({ directPath, title: leaf(directPath), chapters: [] });
        if (records.length >= 5000) return;
      }
      for (const folder of listing.subFolders) {
        if (records.length >= 5000) break;
        const child = `${path.replace(/\/$/, '')}/${folder}` || '/';
        safeAbsolute(child);
        await walk(child, depth + 1);
      }
    }
    await walk(folderPath, 0);
    return records;
  }

  async function scanLibrary() {
    try {
      status('Scan des dossiers accordés…');
      const grants = await listGrants();
      state.grants = grants;
      const lists = await Promise.all(grants.map((grant) => scanGrant(grant).catch((error) => { console.warn('Dossier ignoré', error); return []; })));
      state.tracks = sortTracks(lists.flat());
      renderTracks();
      status(state.tracks.length ? `${state.tracks.length} livre(s) ou piste(s) audio indexé(s).` : 'Aucun fichier audio trouvé dans les dossiers accordés.');
    } catch (error) { status(error.message || 'Le scan des dossiers a échoué.', 'error'); }
  }

  async function chooseFolder() {
    try {
      status('Choisissez le dossier que l’application pourra lire.');
      const grant = await requestGrant();
      if (!grant) { status('Sélection annulée. Aucun accès n’a été ajouté.'); return; }
      state.grants = [...state.grants.filter((item) => item.grantId !== grant.grantId), grant];
      await scanLibrary();
    } catch (error) { status(error.message || 'Le sélecteur Peergos a échoué.', 'error'); }
  }

  function renderTracks() {
    const list = $('#track-list');
    const filter = $('#filter').value.trim().toLocaleLowerCase();
    const tracks = state.tracks.filter((track) => `${displayName(track)} ${track.author || ''} ${track.album || ''}`.toLocaleLowerCase().includes(filter));
    $('#track-count').textContent = String(state.tracks.length);
    list.replaceChildren();
    if (!tracks.length) {
      const empty = document.createElement('li'); empty.className = 'empty'; empty.textContent = state.tracks.length ? 'Aucun résultat pour ce filtre.' : 'Aucun livre audio indexé.'; list.append(empty); return;
    }
    for (const track of tracks) {
      const item = document.createElement('li');
      const button = document.createElement('button'); button.className = `track${state.current && itemKey(state.current) === itemKey(track) ? ' active' : ''}`; button.type = 'button';
      const icon = document.createElement('span'); icon.className = 'track-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = '♫';
      const text = document.createElement('span'); text.className = 'track-name';
      const title = document.createElement('strong'); title.textContent = displayName(track);
      const sub = document.createElement('small'); sub.textContent = track.author || track.album || track.relativePath || track.directPath;
      text.append(title, sub); button.append(icon, text); button.addEventListener('click', () => play(track)); item.append(button); list.append(item);
    }
  }

  function activeSaved(track = state.current) {
    if (!track || !state.savedReady) return null;
    const key = itemKey(track);
    if (!state.saved.items[key]) state.saved.items[key] = { positionSeconds: 0, updatedAt: 0, bookmarks: [] };
    if (!Array.isArray(state.saved.items[key].bookmarks)) state.saved.items[key].bookmarks = [];
    return state.saved.items[key];
  }

  async function persistPosition() {
    if (!state.savedReady || !state.current || !Number.isFinite($('#audio').currentTime)) return;
    const saved = activeSaved();
    saved.positionSeconds = Math.floor($('#audio').currentTime);
    saved.updatedAt = Date.now();
    await saveState();
  }

  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    return `${Math.floor(value / 3600)}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  }

  function renderBookmarks() {
    const list = $('#bookmark-list'); list.replaceChildren();
    $('#add-bookmark').disabled = !state.current || !state.savedReady;
    if (!state.savedReady) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = 'Les signets sont indisponibles tant que la progression n’a pas été chargée.';
      list.append(empty);
      return;
    }
    const saved = activeSaved();
    if (!saved || !saved.bookmarks.length) { const empty = document.createElement('li'); empty.className = 'empty'; empty.textContent = 'Aucun repère sur ce livre.'; list.append(empty); return; }
    saved.bookmarks.forEach((bookmark, index) => {
      const row = document.createElement('li');
      const jump = document.createElement('button'); jump.type = 'button'; jump.textContent = formatTime(bookmark.positionSeconds); jump.addEventListener('click', () => { $('#audio').currentTime = bookmark.positionSeconds; });
      const note = document.createElement('span'); note.className = 'note'; note.textContent = bookmark.note || 'Repère sans note';
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'remove'; remove.textContent = 'Supprimer'; remove.addEventListener('click', async () => { saved.bookmarks.splice(index, 1); renderBookmarks(); await saveState(); });
      row.append(jump, note, remove); list.append(row);
    });
  }

  function renderChapters(track) {
    const container = $('#chapters-section'); const list = $('#chapter-list'); list.replaceChildren();
    const audio = $('#audio');
    const chapters = normalizeChapters(track && track.chapters, audio.duration);
    if (!chapters.length) { container.hidden = true; return; }
    container.hidden = false;
    chapters.forEach((chapter) => {
      const row = document.createElement('li');
      const button = document.createElement('button'); button.type = 'button'; button.textContent = formatTime(chapter.startSeconds); button.addEventListener('click', () => {
        const player = $('#audio');
        if (state.current !== track || !Number.isFinite(chapter.startSeconds) || chapter.startSeconds < 0
          || Number.isFinite(player.duration) && chapter.startSeconds >= player.duration) return;
        player.currentTime = chapter.startSeconds;
      });
      const title = document.createElement('span'); title.className = 'note'; title.textContent = chapter.title;
      row.append(button, title); list.append(row);
    });
  }

  function restoreSavedPosition(track) {
    const audio = $('#audio');
    if (!state.savedReady || state.current !== track || audio.currentTime > 0.5) return;
    const saved = activeSaved(track);
    const durationKnown = Number.isFinite(audio.duration) && audio.duration > 0;
    const position = saved && typeof saved.positionSeconds === 'number' && Number.isFinite(saved.positionSeconds)
      && saved.positionSeconds > 0 && (!durationKnown || saved.positionSeconds < audio.duration - 2)
      ? saved.positionSeconds : null;
    if (position !== null) audio.currentTime = position;
  }

  function reconcileRetryPosition(track) {
    const audio = $('#audio');
    if (!state.savedReady || state.current !== track) return false;
    const saved = activeSaved(track);
    if (!saved) return false;

    if (audio.ended) {
      saved.positionSeconds = 0;
      saved.updatedAt = Date.now();
      return true;
    }

    const durationKnown = Number.isFinite(audio.duration) && audio.duration > 0;
    const localPosition = Number.isFinite(audio.currentTime) && audio.currentTime >= 0
      && (!durationKnown || audio.currentTime < audio.duration)
      ? audio.currentTime : 0;
    const remotePosition = typeof saved.positionSeconds === 'number' && Number.isFinite(saved.positionSeconds)
      && saved.positionSeconds > 0 && (!durationKnown || saved.positionSeconds < audio.duration - 2)
      ? saved.positionSeconds : 0;
    const position = Math.max(localPosition, remotePosition);

    if (position > localPosition) audio.currentTime = position;
    if (position <= 0) return false;
    saved.positionSeconds = Math.floor(position);
    saved.updatedAt = Date.now();
    return true;
  }

  async function retrySavedState() {
    const loaded = await loadState();
    if (!loaded) return;
    if (state.current) {
      const positionChanged = reconcileRetryPosition(state.current);
      renderBookmarks();
      if (positionChanged) await saveState();
    }
    status('Progression chargée.', 'success');
  }

  function play(track) {
    const audio = $('#audio');
    state.current = track;
    $('#current-title').textContent = displayName(track);
    $('#current-detail').textContent = [track.author, track.album, track.relativePath || track.directPath].filter(Boolean).join(' · ');
    audio.src = fileUrl(track);
    audio.load();
    $('#back-15').disabled = false; $('#forward-30').disabled = false; $('#add-bookmark').disabled = !state.savedReady;
    audio.onloadedmetadata = () => {
      restoreSavedPosition(track);
      renderBookmarks(); renderChapters(track);
      const result = audio.play(); if (result && typeof result.catch === 'function') result.catch(() => {});
    };
    audio.onerror = () => status('Ce navigateur ne peut pas lire ce format. Essayez MP3, M4A ou un livre audio compatible.', 'error');
    renderTracks();
    status('Chargement du fichier audio…');
    clearInterval(state.ticker);
    state.ticker = setInterval(() => { if (!audio.paused && state.current) persistPosition(); }, 10000);
  }

  async function loadContextPath(path) {
    safeAbsolute(path);
    if (AUDIO_EXTENSIONS.has(extension(path))) {
      const track = { directPath: path, title: leaf(path), chapters: [] };
      state.tracks = [track]; renderTracks(); play(track); return;
    }
    const direct = await listDirectFolder(path);
    const tracks = direct.files.filter((file) => AUDIO_EXTENSIONS.has(extension(file))).map((file) => ({ directPath: `${path.replace(/\/$/, '')}/${file}`, title: leaf(file), chapters: [] }));
    state.tracks = sortTracks(tracks); renderTracks();
    status(state.tracks.length ? 'Dossier ouvert depuis Peergos.' : 'Aucun fichier audio dans ce dossier.');
  }

  function bind() {
    $('#choose-folder').addEventListener('click', chooseFolder);
    $('#scan-folder').addEventListener('click', scanLibrary);
    $('#retry-state').addEventListener('click', retrySavedState);
    $('#filter').addEventListener('input', renderTracks);
    $('#back-15').addEventListener('click', () => { $('#audio').currentTime = Math.max(0, $('#audio').currentTime - 15); });
    $('#forward-30').addEventListener('click', () => { $('#audio').currentTime = Math.min(Number.isFinite($('#audio').duration) ? $('#audio').duration : Infinity, $('#audio').currentTime + 30); });
    $('#speed').addEventListener('change', () => { $('#audio').playbackRate = Number($('#speed').value); });
    $('#audio').addEventListener('pause', persistPosition);
    $('#audio').addEventListener('ended', async () => { const saved = activeSaved(); if (saved) { saved.positionSeconds = 0; await saveState(); } });
    $('#add-bookmark').addEventListener('click', async () => {
      if (!state.current || !state.savedReady) return;
      const note = window.prompt('Note pour ce repère (facultative) :', '') || '';
      const saved = activeSaved(); saved.bookmarks.push({ positionSeconds: Math.floor($('#audio').currentTime), note: note.slice(0, 300) });
      renderBookmarks(); await saveState();
    });
    $('#sleep-timer').addEventListener('change', () => {
      clearTimeout(state.timer); state.timer = null;
      const minutes = Number($('#sleep-timer').value);
      if (!minutes) { $('#timer-status').textContent = 'Désactivée'; return; }
      $('#timer-status').textContent = `Arrêt dans ${minutes} min`;
      state.timer = setTimeout(() => { $('#audio').pause(); $('#timer-status').textContent = 'Lecture mise en pause'; $('#sleep-timer').value = '0'; }, minutes * 60 * 1000);
    });
  }

  async function initialize() {
    const lang = new URLSearchParams(location.search).get('lang') || navigator.language || 'fr';
    document.documentElement.lang = lang;
    bind();
    const savedLoaded = await loadState();
    const queryPath = new URLSearchParams(location.search).get('path');
    if (queryPath) {
      try { await loadContextPath(queryPath); }
      catch (error) { status('Impossible d’ouvrir ce fichier ou dossier Peergos : ' + error.message, 'error'); }
      return;
    }
    try {
      state.grants = await listGrants();
      if (state.grants.length) await scanLibrary();
      else status('Aucun dossier accordé. Choisissez un dossier pour demander explicitement un accès en lecture.');
    } catch (error) { status(error.message || 'Impossible de charger les dossiers accordés.', 'error'); }
    if (!savedLoaded) showSavedStateWarning();
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
