(() => {
  'use strict';

  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const AUDIO_EXTENSIONS = new Set(['m4b', 'mp3', 'ogg', 'opus', 'm4a']);
  const MIB = 1024 * 1024;
  const MAX_CHAPTERS = 100;
  const MAX_CHAPTER_TITLE_LENGTH = 200;
  const MAX_SCAN_DEPTH = 12;
  const MAX_SCAN_DIRECTORIES = 800;
  const MAX_SCAN_TRACKS = 5000;
  // Each valid grant requires one root directory visit, so this matches the global directory budget.
  const MAX_GRANTS = 800;
  const MAX_LISTING_FILES = 10000;
  const MAX_LISTING_FOLDERS = 5000;
  const MAX_LISTING_ENTRIES = MAX_LISTING_FILES + MAX_LISTING_FOLDERS;
  const MAX_BOOKMARKS_PER_TRACK = 100;
  const MAX_RESPONSE_CHUNKS = 8192;
  const MAX_JSON_DEPTH = 32;
  const HARD_BYTE_CAPS = Object.freeze({ grant: MIB, listing: 8 * MIB, state: 8 * MIB, metadata: 4 * MIB, scan: 32 * MIB });
  const BYTE_BUDGETS = Object.freeze({
    unknown: Object.freeze({ grant: 256 * 1024, listing: 4 * MIB, state: 4 * MIB, metadata: 4 * MIB, scan: 8 * MIB }),
    low: Object.freeze({ grant: 256 * 1024, listing: 4 * MIB, state: 4 * MIB, metadata: 4 * MIB, scan: 8 * MIB }),
    moderate: Object.freeze({ grant: 512 * 1024, listing: 4 * MIB, state: 4 * MIB, metadata: 4 * MIB, scan: 16 * MIB }),
    high: Object.freeze({ grant: 768 * 1024, listing: 6 * MIB, state: 6 * MIB, metadata: 4 * MIB, scan: 24 * MIB }),
    veryHigh: Object.freeze({ grant: MIB, listing: 8 * MIB, state: 8 * MIB, metadata: 4 * MIB, scan: 32 * MIB }),
  });
  const TRACKS_PER_PAGE = 50;
  const $ = (selector) => document.querySelector(selector);
  const state = { grants: [], tracks: [], current: null, playbackStarted: false, saved: { items: {} }, savedReady: false, timer: null, ticker: null, scanPromise: null, scanPage: 1 };
  let pendingSaveBody = null;
  let savePump = null;
  let savedEtag = null;
  let savedWrittenBody = null;
  const pendingPositions = new Map();

  function status(message, kind = 'info') {
    const node = $('#status');
    node.textContent = message;
    node.dataset.kind = kind;
  }

  function showSavedStateWarning(message = 'Impossible de charger votre progression. La lecture reste disponible, mais aucune position ni aucun signet ne sera enregistré avant une nouvelle tentative.') {
    $('#saved-state-message').textContent = message;
    $('#saved-state-warning').hidden = false;
  }

  function clearSavedStateWarning() {
    $('#saved-state-warning').hidden = true;
    $('#saved-state-message').textContent = '';
  }

  function resourceProfile(memoryGiB = typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : null) {
    if (memoryGiB === null || !Number.isFinite(memoryGiB) || memoryGiB <= 0) return 'unknown';
    if (memoryGiB <= 2) return 'low';
    if (memoryGiB <= 4) return 'moderate';
    if (memoryGiB <= 8) return 'high';
    return 'veryHigh';
  }

  function byteBudget(kind, memoryGiB) {
    if (!Object.prototype.hasOwnProperty.call(HARD_BYTE_CAPS, kind)) throw new TypeError('Type de budget Podcaster invalide.');
    const profile = resourceProfile(memoryGiB);
    return Math.min(BYTE_BUDGETS[profile][kind], HARD_BYTE_CAPS[kind]);
  }

  function resourceError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function cancelResponseBody(response, reader = null) {
    try {
      const cancellation = reader && typeof reader.cancel === 'function'
        ? reader.cancel()
        : response.body && typeof response.body.cancel === 'function' ? response.body.cancel() : null;
      if (cancellation && typeof cancellation.catch === 'function') cancellation.catch(() => {});
    } catch (error) {
      // Cancellation is best effort; bounded readers still fail closed.
    }
  }

  function declaredContentLength(response) {
    const raw = response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('content-length') : null;
    if (typeof raw !== 'string' || !/^\s*\d+\s*$/.test(raw)) return null;
    const value = Number(raw.trim());
    return Number.isSafeInteger(value) ? value : null;
  }

  async function readBoundedText(response, { kind, endpoint, maxBytes } = {}) {
    const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0
      ? Math.min(maxBytes, HARD_BYTE_CAPS[kind])
      : byteBudget(kind);
    const declared = declaredContentLength(response);
    if (declared !== null && declared > limit) {
      cancelResponseBody(response);
      throw resourceError('PODCAST_RESPONSE_TOO_LARGE', `La réponse ${kind} dépasse la limite de sécurité de ${Math.ceil(limit / MIB)} Mio.`);
    }
    if (!response.body || typeof response.body.getReader !== 'function' || typeof TextDecoder !== 'function') {
      cancelResponseBody(response);
      throw resourceError('PODCAST_RESPONSE_STREAM_UNAVAILABLE', 'Le navigateur ne permet pas de lire cette réponse par blocs; aucun contenu n’a été chargé.');
    }
    let reader;
    try { reader = response.body.getReader(); }
    catch (error) {
      cancelResponseBody(response);
      throw resourceError('PODCAST_RESPONSE_STREAM_UNAVAILABLE', 'Le flux de réponse Peergos est indisponible.');
    }

    const decoder = new TextDecoder('utf-8', { fatal: true });
    const chunks = [];
    let byteCount = 0;
    let chunkCount = 0;
    let complete = false;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) { complete = true; break; }
        chunkCount += 1;
        if (chunkCount > MAX_RESPONSE_CHUNKS) {
          throw resourceError('PODCAST_RESPONSE_TOO_FRAGMENTED', 'La réponse Peergos contient trop de petits blocs et a été interrompue.');
        }
        const chunk = part.value;
        if (!chunk || !Number.isSafeInteger(chunk.byteLength) || typeof chunk.byteLength !== 'number') {
          throw resourceError('PODCAST_RESPONSE_INVALID', 'Peergos a renvoyé un flux de réponse invalide.');
        }
        byteCount = Math.min(Number.MAX_SAFE_INTEGER, byteCount + chunk.byteLength);
        if (byteCount > limit) {
          throw resourceError('PODCAST_RESPONSE_TOO_LARGE', `La réponse ${kind} dépasse la limite de sécurité de ${Math.ceil(limit / MIB)} Mio.`);
        }
        try {
          const decoded = decoder.decode(chunk, { stream: true });
          if (decoded) chunks.push(decoded);
        } catch (error) {
          throw resourceError('PODCAST_RESPONSE_INVALID', 'Peergos a renvoyé du texte UTF‑8 invalide.');
        }
      }
      let tail;
      try { tail = decoder.decode(); }
      catch (error) { throw resourceError('PODCAST_RESPONSE_INVALID', 'Peergos a renvoyé une séquence UTF‑8 incomplète.'); }
      if (tail) chunks.push(tail);
      return { text: chunks.join(''), bytes: byteCount };
    } catch (error) {
      if (!complete) cancelResponseBody(response, reader);
      const boundedError = error && error.code
        ? error : resourceError('PODCAST_RESPONSE_READ_FAILED', 'La réponse Peergos n’a pas pu être lue complètement.');
      boundedError.bytesRead = byteCount;
      throw boundedError;
    } finally {
      try { reader.releaseLock(); } catch (error) { /* A failed stream may not release cleanly. */ }
    }
  }

  function assertJsonDepth(text, maxDepth = MAX_JSON_DEPTH) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (inString) {
        if (escaped) escaped = false;
        else if (code === 0x5c) escaped = true;
        else if (code === 0x22) inString = false;
      } else if (code === 0x22) inString = true;
      else if (code === 0x7b || code === 0x5b) {
        depth += 1;
        if (depth > maxDepth) throw resourceError('PODCAST_RESPONSE_INVALID', 'Les données Peergos dépassent la profondeur maximale prise en charge.');
      } else if (code === 0x7d || code === 0x5d) depth -= 1;
    }
  }

  async function readBoundedJson(response, { kind, endpoint, maxBytes, maxDepth = MAX_JSON_DEPTH } = {}) {
    const result = await readBoundedText(response, { kind, endpoint, maxBytes });
    let body;
    try {
      assertJsonDepth(result.text, maxDepth);
      body = JSON.parse(result.text);
    } catch (error) {
      const invalid = error && error.code
        ? error : resourceError('PODCAST_RESPONSE_INVALID', 'Peergos a renvoyé des données JSON invalides.');
      invalid.bytesRead = result.bytes;
      throw invalid;
    }
    return { body, bytes: result.bytes };
  }

  function utf8ByteLength(value, limit = Number.MAX_SAFE_INTEGER) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; index += 1; }
        else bytes += 3;
      } else bytes += 3;
      if (bytes > limit) return bytes;
    }
    return bytes;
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
    if (!response.ok) {
      cancelResponseBody(response);
      throw new Error(`Peergos a répondu HTTP ${response.status}.`);
    }
    return response;
  }

  async function jsonAt(url, kind = 'listing', maxBytes = byteBudget(kind)) {
    const response = await fetchChecked(url, { headers: { Accept: 'application/json' } });
    const result = await readBoundedJson(response, { kind, endpoint: url, maxBytes });
    return result.body;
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

  function normalizeGrants(body) {
    if (!Array.isArray(body) || body.length > MAX_GRANTS) {
      throw resourceError('PODCAST_RESPONSE_INVALID', 'La liste des dossiers Peergos dépasse la limite prise en charge ou a un format invalide.');
    }
    const grants = [];
    for (const grant of body) {
      if (!grant || typeof grant !== 'object' || Array.isArray(grant)
        || typeof grant.grantId !== 'string' || !grant.grantId.trim()
        || grant.grantId.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(grant.grantId)
        || typeof grant.stale !== 'boolean') {
        throw resourceError('PODCAST_RESPONSE_INVALID', 'La liste des dossiers Peergos contient une entrée invalide.');
      }
      if (!grant.stale) grants.push({ grantId: grant.grantId, stale: false });
    }
    return grants;
  }

  async function listGrants() {
    const url = `${API}/grants/`;
    const response = await fetchChecked(url, { headers: { Accept: 'application/json' } });
    const { body } = await readBoundedJson(response, { kind: 'grant', endpoint: url });
    return normalizeGrants(body);
  }

  async function requestGrant() {
    const url = `${API}/folders/?persist=true`;
    const response = await fetchChecked(url, { headers: { Accept: 'application/json' } });
    const { body } = await readBoundedJson(response, { kind: 'grant', endpoint: url });
    if (!Array.isArray(body) || body.length > MAX_GRANTS) throw resourceError('PODCAST_RESPONSE_INVALID', 'La réponse du sélecteur Peergos est invalide.');
    if (body.length === 0) return null;
    const grant = body.find((entry) => entry && typeof entry.grantId === 'string' && entry.grantId.trim() && entry.stale === false);
    if (!grant || grant.grantId.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(grant.grantId)) {
      throw resourceError('PODCAST_RESPONSE_INVALID', 'Le sélecteur n’a pas renvoyé un grant valide.');
    }
    return { grantId: grant.grantId, stale: false };
  }

  function safeListingName(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 1024
      && !value.startsWith('.') && value !== '.' && value !== '..'
      && !/[\\/\u0000-\u001f\u007f]/.test(value);
  }

  function normalizeListing(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || !Array.isArray(body.files) || !Array.isArray(body.subFolders)
      || body.files.length > MAX_LISTING_FILES || body.subFolders.length > MAX_LISTING_FOLDERS
      || body.files.length + body.subFolders.length > MAX_LISTING_ENTRIES
      || !body.files.every(safeListingName) || !body.subFolders.every(safeListingName)) {
      throw resourceError('PODCAST_RESPONSE_INVALID', 'Le dossier contient une liste de fichiers invalide ou trop grande.');
    }
    return { files: body.files, subFolders: body.subFolders };
  }

  async function listGrantFolder(grantId, path, budget) {
    const url = grantUrl(grantId, path);
    const remaining = remainingScanBytes(budget);
    if (remaining <= 0) throw scanLimitError('des réponses cumulées');
    let result;
    try {
      const response = await fetchChecked(url, { headers: { Accept: 'application/json' } });
      result = await readBoundedJson(response, { kind: 'listing', endpoint: url, maxBytes: Math.min(byteBudget('listing'), remaining) });
    } catch (error) {
      budget.listingBytes += error && Number.isSafeInteger(error.bytesRead) ? error.bytesRead : 0;
      if (remainingScanBytes(budget) <= 0) throw scanLimitError('des réponses cumulées');
      if (error && error.code === 'PODCAST_RESPONSE_TOO_LARGE' && remaining <= byteBudget('listing')) throw scanLimitError('des réponses cumulées');
      throw error;
    }
    budget.listingBytes += result.bytes;
    return normalizeListing(result.body);
  }

  async function listDirectFolder(path, budget) {
    const url = directUrl(path);
    const remaining = remainingScanBytes(budget);
    if (remaining <= 0) throw scanLimitError('des réponses cumulées');
    let result;
    try {
      const response = await fetchChecked(url, { headers: { Accept: 'application/json' } });
      result = await readBoundedJson(response, { kind: 'listing', endpoint: url, maxBytes: Math.min(byteBudget('listing'), remaining) });
    } catch (error) {
      budget.listingBytes += error && Number.isSafeInteger(error.bytesRead) ? error.bytesRead : 0;
      if (remainingScanBytes(budget) <= 0) throw scanLimitError('des réponses cumulées');
      if (error && error.code === 'PODCAST_RESPONSE_TOO_LARGE' && remaining <= byteBudget('listing')) throw scanLimitError('des réponses cumulées');
      throw error;
    }
    budget.listingBytes += result.bytes;
    return normalizeListing(result.body);
  }

  async function readText(url, maxBytes = byteBudget('metadata')) {
    const response = await fetchChecked(url);
    return readBoundedText(response, { kind: 'metadata', endpoint: url, maxBytes });
  }

  function validateSavedState(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || !body.items || typeof body.items !== 'object' || Array.isArray(body.items)) {
      throw resourceError('PODCAST_RESPONSE_INVALID', 'Données de reprise invalides.');
    }
    const entries = Object.entries(body.items);
    if (entries.length > MAX_SCAN_TRACKS) throw resourceError('PODCAST_RESPONSE_INVALID', 'La progression contient trop de livres audio.');
    const normalizedItems = {};
    for (const [key, item] of entries) {
      if (!key || key.length > 2048 || !item || typeof item !== 'object' || Array.isArray(item)) {
        throw resourceError('PODCAST_RESPONSE_INVALID', 'Une entrée de progression est invalide.');
      }
      const bookmarks = item.bookmarks === undefined ? [] : item.bookmarks;
      if (!Array.isArray(bookmarks) || bookmarks.length > MAX_BOOKMARKS_PER_TRACK) {
        throw resourceError('PODCAST_RESPONSE_INVALID', 'Un livre audio contient trop de signets.');
      }
      const normalizedBookmarks = [];
      for (const bookmark of bookmarks) {
        if (!bookmark || typeof bookmark !== 'object' || Array.isArray(bookmark)
          || !Number.isFinite(bookmark.positionSeconds) || bookmark.positionSeconds < 0
          || bookmark.note !== undefined && (typeof bookmark.note !== 'string' || bookmark.note.length > 300)) {
          throw resourceError('PODCAST_RESPONSE_INVALID', 'Un signet de progression est invalide.');
        }
        normalizedBookmarks.push({ positionSeconds: bookmark.positionSeconds, note: bookmark.note || '' });
      }
      if (item.positionSeconds !== undefined && (!Number.isFinite(item.positionSeconds) || item.positionSeconds < 0)) {
        throw resourceError('PODCAST_RESPONSE_INVALID', 'Une position de reprise est invalide.');
      }
      normalizedItems[key] = {
        positionSeconds: item.positionSeconds === undefined ? 0 : item.positionSeconds,
        updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
        bookmarks: normalizedBookmarks,
      };
    }
    return { items: normalizedItems };
  }

  function estimateSavedStateBytes(saved, limit) {
    let bytes = utf8ByteLength('{"items":{');
    const add = (value) => {
      bytes += value;
      return bytes <= limit;
    };
    const entries = Object.entries(saved.items);
    let firstItem = true;
    for (const [key, item] of entries) {
      if ((!firstItem && !add(1)) || !add(utf8ByteLength(JSON.stringify(key))) || !add(1)) return bytes;
      firstItem = false;
      if (!add(utf8ByteLength(JSON.stringify(item)))) return bytes;
    }
    add(2);
    return bytes;
  }

  async function loadState() {
    state.savedReady = false;
    savedEtag = null;
    savedWrittenBody = null;
    const retry = $('#retry-state');
    retry.disabled = true;
    retry.textContent = 'Chargement…';
    try {
      const response = await fetch(`${API}/data/audiobooks-state.json`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (response.status === 404) {
        cancelResponseBody(response);
        state.saved = { items: {} };
        state.savedReady = true;
        clearSavedStateWarning();
        return true;
      }
      if (!response.ok) {
        cancelResponseBody(response);
        throw new Error(`HTTP ${response.status}`);
      }
      savedEtag = response.headers.get('ETag');
      if (!savedEtag) { cancelResponseBody(response); throw new Error('Version de la progression indisponible.'); }
      const { body } = await readBoundedJson(response, { kind: 'state', endpoint: `${API}/data/audiobooks-state.json` });
      const validState = validateSavedState(body);
      state.saved = validState;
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
      const safeState = validateSavedState(state.saved);
      const stateLimit = byteBudget('state');
      if (estimateSavedStateBytes(safeState, stateLimit) > stateLimit) {
        status(`La progression dépasse la limite de sécurité de ${Math.ceil(stateLimit / MIB)} Mio sur cet appareil. Supprimez des signets ou utilisez un sous-ensemble de la bibliothèque.`, 'error');
        return Promise.resolve(false);
      }
      pendingSaveBody = JSON.stringify(safeState);
    } catch (error) {
      status(error.message || 'La progression n’a pas pu être enregistrée dans les données privées de l’application.', 'error');
      return Promise.resolve(false);
    }
    const stateLimit = byteBudget('state');
    if (utf8ByteLength(pendingSaveBody, stateLimit) > stateLimit) {
      pendingSaveBody = null;
      status(`La progression dépasse la limite de sécurité de ${Math.ceil(stateLimit / MIB)} Mio sur cet appareil. Supprimez des signets ou utilisez un sous-ensemble de la bibliothèque.`, 'error');
      return Promise.resolve(false);
    }

    if (savePump) return savePump;
    savePump = (async () => {
      let allSaved = true;
      while (pendingSaveBody !== null) {
        const body = pendingSaveBody;
        pendingSaveBody = null;
        let creating = false;
        try {
          const endpoint = `${API}/data/audiobooks-state.json`;
          if (savedWrittenBody !== null) {
            const check = await fetchChecked(endpoint, { headers: { Accept: 'application/json' } });
            const result = await readBoundedText(check, { kind: 'state', endpoint });
            savedEtag = check.headers.get('ETag');
            if (result.text !== savedWrittenBody || !savedEtag) {
              state.savedReady = false;
              throw new Error('La progression a changé dans une autre session. Rechargez-la avant de continuer.');
            }
            savedWrittenBody = null;
          }
          creating = !savedEtag && savedWrittenBody === null;
          const response = await fetch(endpoint, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(savedEtag ? { 'If-Match': savedEtag } : {}) },
            body,
          });
          if (response.status === 412) { state.savedReady = false; throw new Error('La progression a changé dans une autre session. Rechargez-la avant de continuer.'); }
          if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
          savedEtag = null;
          savedWrittenBody = body;
        } catch (error) {
          allSaved = false;
          if (creating) state.savedReady = false;
          if (!state.savedReady) {
            pendingSaveBody = null;
            showSavedStateWarning('La progression n’a pas été enregistrée. Rechargez-la pour vérifier la version Peergos.');
          }
          status(error.message || 'La progression n’a pas pu être enregistrée dans les données privées de l’application.', 'error');
        }
      }
      savePump = null;
      if (pendingSaveBody !== null) return saveState();
      return allSaved;
    })();
    return savePump;
  }

  function sortTracks(tracks) {
    return tracks.sort((a, b) => displayName(a).localeCompare(displayName(b), 'fr', { numeric: true, sensitivity: 'base' }));
  }

  function createScanBudget() {
    const scanBytes = byteBudget('scan');
    return { directories: 0, tracks: 0, metadataBytes: 0, listingBytes: 0, maxMetadataBytes: scanBytes, maxScanBytes: scanBytes };
  }

  function remainingScanBytes(budget) {
    return budget.maxScanBytes - budget.metadataBytes - budget.listingBytes;
  }

  function scanLimitError(detail) {
    return resourceError('PODCAST_SCAN_LIMIT', `Le scan a atteint sa limite de sécurité ${detail}. Réduisez le dossier choisi; la bibliothèque précédente est conservée.`);
  }

  async function readSidecarMetadata(grantId, path, budget) {
    const remainingMetadata = budget.maxMetadataBytes - budget.metadataBytes;
    const remainingScan = remainingScanBytes(budget);
    if (remainingMetadata <= 0 || remainingScan <= 0) throw scanLimitError('des réponses cumulées');
    const url = grantUrl(grantId, path ? `${path}/metadata.json` : 'metadata.json');
    let result;
    try {
      result = await readText(url, Math.min(byteBudget('metadata'), remainingMetadata, remainingScan));
    } catch (error) {
      budget.metadataBytes += error && Number.isSafeInteger(error.bytesRead) ? error.bytesRead : 0;
      if (remainingScanBytes(budget) <= 0 || budget.metadataBytes >= budget.maxMetadataBytes) throw scanLimitError('des réponses cumulées');
      if (error && error.code === 'PODCAST_RESPONSE_TOO_LARGE'
        && (remainingScan <= byteBudget('metadata') || remainingMetadata <= byteBudget('metadata'))) throw scanLimitError('des réponses cumulées');
      return {};
    }
    budget.metadataBytes += result.bytes;
    try {
      assertJsonDepth(result.text, 16);
      const parsed = JSON.parse(result.text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return {
        title: typeof parsed.title === 'string' ? parsed.title.slice(0, 512) : '',
        author: typeof parsed.author === 'string' ? parsed.author.slice(0, 512) : '',
        album: typeof parsed.album === 'string' ? parsed.album.slice(0, 512) : '',
        audioFile: typeof parsed.audioFile === 'string' ? parsed.audioFile.slice(0, 1024) : undefined,
        chapters: normalizeChapters(parsed.chapters),
      };
    } catch (error) {
      return {};
    }
  }

  async function scanGrant(grant, budget) {
    const records = [];
    const visited = new Set();
    async function walk(path, depth) {
      if (visited.has(path)) return;
      if (depth > MAX_SCAN_DEPTH) throw scanLimitError('de profondeur');
      if (budget.directories >= MAX_SCAN_DIRECTORIES) throw scanLimitError('de dossiers');
      budget.directories += 1;
      visited.add(path);
      const listing = await listGrantFolder(grant.grantId, path, budget);
      let metadata = {};
      if (listing.files.includes('metadata.json')) {
        metadata = await readSidecarMetadata(grant.grantId, path, budget);
      }
      for (const file of listing.files) {
        if (!AUDIO_EXTENSIONS.has(extension(file))) continue;
        if (budget.tracks >= MAX_SCAN_TRACKS) throw scanLimitError('de pistes audio');
        const relativePath = path ? `${path}/${file}` : file;
        const sidecarTargetsThisFile = typeof metadata.audioFile !== 'string' || metadata.audioFile === file;
        records.push({ grantId: grant.grantId, relativePath, title: metadata.title || leaf(relativePath), author: metadata.author || '', album: metadata.album || '', chapters: sidecarTargetsThisFile ? normalizeChapters(metadata.chapters) : [] });
        budget.tracks += 1;
      }
      for (const folder of listing.subFolders) {
        const child = path ? `${path}/${folder}` : folder;
        safeRelative(child);
        if (!visited.has(child)) await walk(child, depth + 1);
      }
    }
    await walk('', 0);
    return records;
  }

  async function scanDirectFolder(folderPath, budget = createScanBudget()) {
    const records = [];
    const visited = new Set();
    async function walk(path, depth) {
      if (visited.has(path)) return;
      if (depth > MAX_SCAN_DEPTH) throw scanLimitError('de profondeur');
      if (budget.directories >= MAX_SCAN_DIRECTORIES) throw scanLimitError('de dossiers');
      budget.directories += 1;
      visited.add(path);
      const listing = await listDirectFolder(path, budget);
      for (const file of listing.files) {
        if (!AUDIO_EXTENSIONS.has(extension(file))) continue;
        if (budget.tracks >= MAX_SCAN_TRACKS) throw scanLimitError('de pistes audio');
        const directPath = `${path.replace(/\/$/, '')}/${file}`;
        records.push({ directPath, title: leaf(directPath), chapters: [] });
        budget.tracks += 1;
      }
      for (const folder of listing.subFolders) {
        const child = `${path.replace(/\/$/, '')}/${folder}` || '/';
        safeAbsolute(child);
        if (!visited.has(child)) await walk(child, depth + 1);
      }
    }
    await walk(folderPath, 0);
    return records;
  }

  async function scanLibraryCore(additionalGrant = null) {
    status('Scan des dossiers accordés…');
    let grants = await listGrants();
    if (additionalGrant && !grants.some((grant) => grant.grantId === additionalGrant.grantId)) grants = [...grants, additionalGrant];
    if (grants.length > MAX_GRANTS) throw scanLimitError('de dossiers accordés');
    const budget = createScanBudget();
    const tracks = [];
    for (const grant of grants) tracks.push(...await scanGrant(grant, budget));
    const nextTracks = sortTracks(tracks);
    state.grants = grants;
    state.tracks = nextTracks;
    state.scanPage = 1;
    renderTracks();
    status(state.tracks.length ? `${state.tracks.length} livre(s) ou piste(s) audio indexé(s).` : 'Aucun fichier audio trouvé dans les dossiers accordés.');
    return true;
  }

  function setScanBusy(busy) {
    state.scanBusy = busy;
    for (const selector of ['#scan-folder', '#choose-folder']) {
      const button = $(selector);
      if (button) button.disabled = busy;
    }
    const node = $('#status');
    if (node && typeof node.setAttribute === 'function') node.setAttribute('aria-busy', String(busy));
  }

  function runExclusiveScan(operation) {
    if (state.scanPromise) {
      status('Un scan est déjà en cours. Attendez son résultat avant de relancer une action.', 'info');
      return state.scanPromise;
    }
    setScanBusy(true);
    const request = (async () => {
      try { return await operation(); }
      catch (error) {
        status(error && error.message ? error.message : 'Le scan des dossiers a échoué.', 'error');
        return false;
      } finally {
        setScanBusy(false);
      }
    })();
    state.scanPromise = request;
    return request.finally(() => {
      if (state.scanPromise === request) state.scanPromise = null;
    });
  }

  async function scanLibrary() {
    return runExclusiveScan(() => scanLibraryCore());
  }

  async function chooseFolder() {
    return runExclusiveScan(async () => {
      status('Choisissez le dossier que l’application pourra lire.');
      const grant = await requestGrant();
      if (!grant) { status('Sélection annulée. Aucun accès n’a été ajouté.'); return false; }
      return scanLibraryCore(grant);
    });
  }

  function renderTracks() {
    const list = $('#track-list');
    const filter = $('#filter').value.trim().toLocaleLowerCase();
    const tracks = state.tracks.filter((track) => `${displayName(track)} ${track.author || ''} ${track.album || ''}`.toLocaleLowerCase().includes(filter));
    const pageCount = Math.max(1, Math.ceil(tracks.length / TRACKS_PER_PAGE));
    state.scanPage = Math.max(1, Math.min(state.scanPage, pageCount));
    const start = (state.scanPage - 1) * TRACKS_PER_PAGE;
    const visibleTracks = tracks.slice(start, start + TRACKS_PER_PAGE);
    $('#track-count').textContent = String(state.tracks.length);
    list.replaceChildren();
    if (!tracks.length) {
      const empty = document.createElement('li'); empty.className = 'empty'; empty.textContent = state.tracks.length ? 'Aucun résultat pour ce filtre.' : 'Aucun livre audio indexé.'; list.append(empty);
    }
    for (const track of visibleTracks) {
      const item = document.createElement('li');
      const button = document.createElement('button'); button.className = `track${state.current && itemKey(state.current) === itemKey(track) ? ' active' : ''}`; button.type = 'button';
      const icon = document.createElement('span'); icon.className = 'track-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = '♫';
      const text = document.createElement('span'); text.className = 'track-name';
      const title = document.createElement('strong'); title.textContent = displayName(track);
      const sub = document.createElement('small'); sub.textContent = track.author || track.album || track.relativePath || track.directPath;
      text.append(title, sub); button.append(icon, text); button.addEventListener('click', () => play(track)); item.append(button); list.append(item);
    }
    const previous = $('#track-page-prev');
    const next = $('#track-page-next');
    const pageStatus = $('#track-page-status');
    if (previous) previous.disabled = state.scanPage <= 1;
    if (next) next.disabled = state.scanPage >= pageCount;
    if (pageStatus) pageStatus.textContent = tracks.length ? `Page ${state.scanPage} sur ${pageCount} · ${tracks.length} résultat(s)` : 'Aucun résultat';
  }

  function changeTrackPage(delta) {
    const filter = $('#filter').value.trim().toLocaleLowerCase();
    const count = state.tracks.filter((track) => `${displayName(track)} ${track.author || ''} ${track.album || ''}`.toLocaleLowerCase().includes(filter)).length;
    const pageCount = Math.max(1, Math.ceil(count / TRACKS_PER_PAGE));
    state.scanPage = Math.max(1, Math.min(pageCount, state.scanPage + delta));
    renderTracks();
  }

  function savedFor(track = state.current) {
    if (!track || !state.savedReady) return null;
    return state.saved.items[itemKey(track)] || null;
  }

  function activeSaved(track = state.current) {
    if (!track || !state.savedReady) return null;
    const key = itemKey(track);
    if (!state.saved.items[key]) state.saved.items[key] = { positionSeconds: 0, updatedAt: 0, bookmarks: [] };
    if (!Array.isArray(state.saved.items[key].bookmarks)) state.saved.items[key].bookmarks = [];
    return state.saved.items[key];
  }

  function rememberPosition(track, position) {
    if (!track || !Number.isFinite(position) || position < 0) return;
    pendingPositions.set(itemKey(track), { positionSeconds: Math.floor(position), updatedAt: Date.now() });
  }

  function applyPendingPositions() {
    const applied = [];
    if (!state.savedReady) return applied;
    for (const [key, update] of pendingPositions) {
      const previous = state.saved.items[key];
      if (previous && previous.updatedAt > update.updatedAt) {
        pendingPositions.delete(key);
        continue;
      }
      state.saved.items[key] = { bookmarks: [], ...previous, ...update };
      applied.push([key, update]);
    }
    return applied;
  }

  async function flushPendingPositions() {
    if (!state.savedReady) return false;
    const applied = applyPendingPositions();
    if (!applied.length) return true;
    const saved = await saveState();
    if (saved) {
      for (const [key, update] of applied) {
        if (pendingPositions.get(key) === update) pendingPositions.delete(key);
      }
    } else {
      showSavedStateWarning('La progression reste en attente. Réessayez pour la fusionner avec les données privées.');
    }
    return saved;
  }

  async function persistPosition() {
    if (!state.current || !state.playbackStarted || !Number.isFinite($('#audio').currentTime)) return;
    rememberPosition(state.current, $('#audio').currentTime);
    if (state.savedReady) await flushPendingPositions();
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
    const saved = savedFor();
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
    const saved = savedFor(track);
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
    applyPendingPositions();
    if (state.current) {
      const positionChanged = state.playbackStarted ? reconcileRetryPosition(state.current) : false;
      if (!state.playbackStarted && $('#audio').readyState >= 1) restoreSavedPosition(state.current);
      renderBookmarks();
      if (positionChanged) rememberPosition(state.current, activeSaved().positionSeconds);
    }
    if (await flushPendingPositions()) status('Progression chargée.', 'success');
  }

  function prepareTrack(track, autoplay = false) {
    const audio = $('#audio');
    if (state.current && state.playbackStarted) void persistPosition();
    state.playbackStarted = false;
    state.current = track;
    $('#current-title').textContent = displayName(track);
    $('#current-detail').textContent = [track.author, track.album, track.relativePath || track.directPath].filter(Boolean).join(' · ');
    $('#back-15').disabled = false; $('#forward-30').disabled = false; $('#add-bookmark').disabled = !state.savedReady;
    audio.onloadedmetadata = () => {
      if (state.current !== track) return;
      restoreSavedPosition(track);
      renderBookmarks(); renderChapters(track);
      status('Livre sélectionné. Lancez la lecture dans le lecteur.');
      if (autoplay) {
        const result = audio.play();
        if (result && typeof result.catch === 'function') result.catch(() => status('Lancez la lecture dans le lecteur.'));
      }
    };
    audio.onerror = () => status('Ce navigateur ne peut pas lire ce format. Essayez MP3, M4A ou un livre audio compatible.', 'error');
    audio.src = fileUrl(track);
    audio.load();
    renderTracks();
    status('Chargement du fichier audio…');
    clearInterval(state.ticker);
    state.ticker = setInterval(() => { if (!audio.paused && state.current) persistPosition(); }, 10000);
  }

  function play(track) { prepareTrack(track, true); }

  async function loadContextPath(path) {
    safeAbsolute(path);
    if (AUDIO_EXTENSIONS.has(extension(path))) {
      const track = { directPath: path, title: leaf(path), chapters: [] };
      state.tracks = [track]; state.scanPage = 1; prepareTrack(track); return;
    }
    return runExclusiveScan(async () => {
      status('Scan du dossier Peergos…');
      const tracks = sortTracks(await scanDirectFolder(path, createScanBudget()));
      state.tracks = tracks;
      state.scanPage = 1;
      renderTracks();
      status(state.tracks.length ? 'Dossier ouvert depuis Peergos.' : 'Aucun fichier audio dans ce dossier.');
      return true;
    });
  }

  function bind() {
    $('#choose-folder').addEventListener('click', chooseFolder);
    $('#scan-folder').addEventListener('click', scanLibrary);
    $('#retry-state').addEventListener('click', retrySavedState);
    $('#filter').addEventListener('input', () => { state.scanPage = 1; renderTracks(); });
    $('#track-page-prev').addEventListener('click', () => changeTrackPage(-1));
    $('#track-page-next').addEventListener('click', () => changeTrackPage(1));
    $('#back-15').addEventListener('click', () => { $('#audio').currentTime = Math.max(0, $('#audio').currentTime - 15); });
    $('#forward-30').addEventListener('click', () => { $('#audio').currentTime = Math.min(Number.isFinite($('#audio').duration) ? $('#audio').duration : Infinity, $('#audio').currentTime + 30); });
    $('#speed').addEventListener('change', () => { $('#audio').playbackRate = Number($('#speed').value); });
    $('#audio').addEventListener('play', () => { if (state.current) state.playbackStarted = true; });
    $('#audio').addEventListener('pause', persistPosition);
    $('#audio').addEventListener('ended', async () => {
      if (!state.playbackStarted) return;
      state.playbackStarted = false;
      rememberPosition(state.current, 0);
      if (state.savedReady) await flushPendingPositions();
    });
    $('#add-bookmark').addEventListener('click', async () => {
      if (!state.current || !state.savedReady) return;
      if (activeSaved().bookmarks.length >= MAX_BOOKMARKS_PER_TRACK) {
        status(`Ce livre audio a atteint la limite de ${MAX_BOOKMARKS_PER_TRACK} signets.`, 'error');
        return;
      }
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
    await scanLibrary();
    if (!savedLoaded) showSavedStateWarning();
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
