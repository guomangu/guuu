(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const state = {
    client: null,
    clientReady: false,
    grants: [],
    items: [],
    catalogCoversActiveGrants: false,
    legacyProgressOwnersByPath: new Map(),
    progress: { items: {} },
    progressScopeCache: new Map(),
    progressIdentityUnavailable: false,
    progressReady: false,
    progressSaveBlocked: false,
    progressPendingSnapshot: null,
    progressSavePump: null,
    progressPendingLocal: new Map(),
    progressLoadPromise: null,
    progressRetryPromise: null,
    progressReadError: '',
    progressWriteError: '',
    progressRetryReadError: '',
    catalogSavePendingSnapshot: null,
    catalogSavePromise: null,
    catalogSaveBlocked: false,
    catalogSaveError: '',
    activeView: 'home',
    detailReturnView: 'home',
    playerReturnView: 'home',
    activeCategory: 'movie',
    resumeRowDirty: false,
    libraryPage: 1,
    searchPage: 1,
    searchQuery: '',
    searchResults: [],
    selected: null,
    seasonBySeries: new Map(),
    activeMedia: null,
    playerSessionId: 0,
    playerPlaybackStarted: false,
    fuseMountRoot: '',
    fuseStorageNotice: '',
    sort: 'recent',
    progressTimer: null,
    uploadQueue: null,
    uploadHasWork: false,
    uploadRunning: false,
    uploadGrant: null,
    uploadSessionStore: null,
    uploadRecoveryLoaded: false,
    uploadRecoveryBlocked: false,
    uploadRecoveryManifest: null,
    uploadDestinationFingerprint: null,
    uploadDestinationMismatch: false,
    uploadPersistenceWarning: '',
    uploadSessionSaved: false,
    uploadSourceFeedback: '',
    uploadRenderTimer: null,
    uploadRenderItems: null,
    uploadRenderQueueState: null,
    uploadPage: 0,
    uploadScanPromptVisible: false,
    uploadScanPromptDismissed: false,
    uploadScanRunning: false,
    uploadTargetBusy: false,
    scanningLibrary: false
  };

  // The token is read from the password field only for a user-initiated
  // request. It is never part of catalog state or a persisted snapshot.
  let metadataRequest = null;
  let metadataRequestId = 0;
  let metadataCandidate = null;

  // Signaling, fingerprints and the connection live only for this player session.
  let castSource = null;
  let castGeneration = 0;
  let castFingerprint = '';

  function receiverAddress() {
    try {
      const current = new URL(window.location.href);
      const controller = window.navigator?.serviceWorker?.controller;
      const script = controller && new URL(controller.scriptURL, current);
      // Peergos places the app sandbox on one subdomain of the host.
      // The public receiver lives on that host and needs no app session.
      if (script?.origin === current.origin && script.pathname === '/guuu-sw-sandbox.js'
        && current.pathname === '/modules/peergos-mediacenter/assets/index.html'
        && (current.hostname.split('.').length >= 3 || current.hostname.endsWith('.localhost'))
        && !/^\d+(?:\.\d+){3}$/.test(current.hostname)) {
        const host = current.host.slice(current.host.indexOf('.') + 1);
        return new URL('/guuu-cast/', current.protocol + '//' + host).href;
      }
      return new URL('cast-receiver.html', current).href;
    } catch { return ''; }
  }

  function castMediaElement() {
    return $('#video-player').hidden ? $('#audio-player') : $('#video-player');
  }

  function castSupport(media) {
    if (!window.isSecureContext || !window.crypto?.subtle || typeof window.RTCPeerConnection !== 'function') {
      return 'Une connexion HTTPS et un navigateur compatible WebRTC sont nécessaires.';
    }
    if (!window.GuuuCast || typeof window.GuuuCast.Source !== 'function') {
      return 'Le composant de diffusion est indisponible. Rechargez Media Center.';
    }
    if (!media || !['captureStream', 'mozCaptureStream', 'webkitCaptureStream'].some((key) => typeof media[key] === 'function')) {
      return 'Ce navigateur ne permet pas de capturer ce lecteur. Essayez un navigateur compatible avec captureStream.';
    }
    return '';
  }

  function castStatus(message) {
    $('#cast-status').textContent = message;
  }

  function resetCastSession(message = '', closePanel = false) {
    ++castGeneration;
    const source = castSource;
    castSource = null;
    castFingerprint = '';
    if (source) {
      try { source.stop(); } catch { /* The connection may already be closed. */ }
    }
    $('#cast-offer').value = '';
    $('#cast-answer').value = '';
    $('#cast-source-fingerprint').textContent = '';
    $('#cast-source-confirmation').hidden = true;
    $('#cast-source-verified').checked = false;
    $('#cast-source-verified').disabled = false;
    $('#cast-copy-offer').disabled = true;
    $('#cast-import-answer').disabled = true;
    $('#cast-answer').readOnly = false;
    $('#cast-start').disabled = true;
    $('#cast-stop').disabled = true;
    $('#cast-create-offer').disabled = false;
    if (closePanel) {
      $('#cast-panel').hidden = true;
      $('#player-cast').setAttribute('aria-expanded', 'false');
    }
    castStatus(message);
  }

  async function copyCastText(selector, label) {
    const field = $(selector);
    if (!field.value) return;
    try {
      if (!window.navigator?.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await window.navigator.clipboard.writeText(field.value);
      castStatus(label + ' copiée.');
    } catch {
      field.focus();
      field.select();
      castStatus('Copie automatique indisponible. Le texte est sélectionné pour une copie manuelle.');
    }
  }

  function initializeCastControls() {
    const address = receiverAddress();
    $('#receiver-link').href = address || 'cast-receiver.html';
    $('#cast-receiver-url').value = address;
    $('#cast-copy-url').addEventListener('click', () => copyCastText('#cast-receiver-url', 'Adresse'));
    $('#cast-copy-offer').addEventListener('click', () => copyCastText('#cast-offer', 'Offre'));
    $('#player-cast').addEventListener('click', () => {
      if (!$('#cast-panel').hidden) {
        resetCastSession('', true);
        return;
      }
      $('#cast-panel').hidden = false;
      $('#player-cast').setAttribute('aria-expanded', 'true');
      castStatus(castSupport(castMediaElement()) || 'Créez une offre pour commencer.');
    });
    $('#cast-create-offer').addEventListener('click', async () => {
      const unavailable = castSupport(castMediaElement());
      if (unavailable) { castStatus(unavailable); return; }
      resetCastSession();
      const generation = castGeneration;
      const messages = {
        gathering: 'Préparation des informations réseau…',
        'awaiting-answer': 'Transmettez l’offre au récepteur et collez sa réponse.',
        'awaiting-confirmation': 'En attente de la confirmation des deux appareils.',
        connecting: 'Connexion au récepteur…',
        streaming: 'Diffusion active vers le récepteur.',
        stopped: 'Connexion arrêtée.',
        error: 'La connexion a échoué. Arrêtez puis créez une nouvelle offre.'
      };
      try {
        castSource = new window.GuuuCast.Source({ onState: (stateName) => {
          if (generation !== castGeneration) return;
          if (stateName === 'error' || stateName === 'stopped') {
            resetCastSession(messages[stateName]);
          } else if (messages[stateName]) castStatus(messages[stateName]);
        } });
        $('#cast-create-offer').disabled = true;
        $('#cast-stop').disabled = false;
        castStatus('Préparation de l’offre…');
        const offer = await castSource.createOffer();
        if (generation !== castGeneration) return;
        $('#cast-offer').value = offer;
        $('#cast-copy-offer').disabled = false;
        $('#cast-import-answer').disabled = !$('#cast-answer').value.trim();
        castStatus('Transmettez l’offre au récepteur et collez sa réponse.');
      } catch {
        if (generation === castGeneration) resetCastSession('Impossible de créer l’offre. Vérifiez le réseau et réessayez.');
      }
    });
    $('#cast-answer').addEventListener('input', () => {
      $('#cast-import-answer').disabled = !castSource || !$('#cast-offer').value || !$('#cast-answer').value.trim() || Boolean(castFingerprint);
    });
    $('#cast-import-answer').addEventListener('click', async () => {
      if (!castSource || !$('#cast-answer').value.trim() || castFingerprint) return;
      const generation = castGeneration;
      $('#cast-import-answer').disabled = true;
      $('#cast-answer').readOnly = true;
      try {
        const fingerprint = await castSource.acceptAnswer($('#cast-answer').value.trim());
        if (generation !== castGeneration) return;
        if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error('Invalid fingerprint');
        castFingerprint = fingerprint;
        $('#cast-source-fingerprint').textContent = fingerprint;
        $('#cast-source-confirmation').hidden = false;
        castStatus('Comparez l’empreinte sur les deux appareils avant de diffuser.');
      } catch {
        if (generation === castGeneration) resetCastSession('Réponse invalide ou connexion impossible. Créez une nouvelle offre.');
      }
    });
    $('#cast-source-verified').addEventListener('change', () => {
      $('#cast-start').disabled = !castFingerprint || !$('#cast-source-verified').checked;
    });
    $('#cast-start').addEventListener('click', async () => {
      if (!castSource || !castFingerprint || !$('#cast-source-verified').checked) return;
      const generation = castGeneration;
      const media = castMediaElement();
      $('#cast-start').disabled = true;
      $('#cast-source-verified').disabled = true;
      try {
        if (media.paused) await media.play();
        if (generation !== castGeneration) return;
        castStatus('En attente de la confirmation du récepteur…');
        await castSource.start(media, castFingerprint);
        if (generation === castGeneration) castStatus('Diffusion active vers le récepteur.');
      } catch {
        if (generation === castGeneration) resetCastSession('Diffusion impossible. Vérifiez la lecture, les confirmations et le réseau.');
      }
    });
    $('#cast-stop').addEventListener('click', () => resetCastSession('Diffusion arrêtée. Les informations d’appairage ont été effacées.'));
  }

  const uploadRowNodes = new Map();
  let libraryItemsCache = {
    catalog: null,
    category: null,
    sort: null,
    progress: null,
    items: []
  };
  const UPLOAD_ROWS_PER_PAGE = 100;
  const MEDIA_CARDS_PER_PAGE = 48;
  const HOME_RESUME_LIMIT = 12;
  const TERMINAL_UPLOAD_STATUSES = new Set(['done', 'duplicate', 'rejected']);

  const fileKinds = {
    audio: new Set(['mp3', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'wav', 'm4b']),
    video: new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v'])
  };
  // Only items created from a validated launch context can use a direct URL.
  const directPlaybackUrls = new WeakMap();

  function directLaunchItem(path) {
    if (typeof path !== 'string' || path.length > 2048 || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) return null;
    const parts = path.slice(1).split('/');
    if (parts.some((part) => !part || part.startsWith('.'))) return null;
    const name = parts[parts.length - 1];
    const extension = extensionOf(name);
    if (!fileKinds.audio.has(extension) && !fileKinds.video.has(extension)) return null;
    try {
      if (!state.client || typeof state.client.chosenFileUrl !== 'function') return null;
      const url = state.client.chosenFileUrl(path, window.location.href);
      const item = { name, mediaPath: name, type: fileKinds.audio.has(extension) ? 'music' : 'movie' };
      directPlaybackUrls.set(item, url);
      return item;
    } catch (_) { return null; }
  }

  const FUSE_MOUNT_STORAGE_KEY = 'guuu.media-center.fuse-mount-root.v1';
  const pathControls = /[\u0000-\u001f\u007f]/;
  const windowsDriveRoot = /^([a-z]):[\\/]/i;

  function normalizeMountRoot(value) {
    if (typeof value !== 'string' || value.length > 4096 || pathControls.test(value)) return null;
    const raw = value.trim();
    if (!raw || pathControls.test(raw)) return null;

    const drive = raw.match(windowsDriveRoot);
    if (drive) {
      const remainder = raw.slice(3).replace(/[\\/]+/g, '/');
      const segments = remainder ? remainder.replace(/\/$/, '').split('/') : [];
      if (segments.some((segment) => !segment || segment === '.' || segment === '..' || /[<>:"|?*]/.test(segment) || /[ .]$/.test(segment))) return null;
      return `${drive[1].toUpperCase()}:\\${segments.join('\\')}`;
    }

    if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
    const withoutTrailingSlash = raw === '/' ? raw : raw.replace(/\/+$/, '');
    if (withoutTrailingSlash !== '/') {
      const segments = withoutTrailingSlash.slice(1).split('/');
      if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
    }
    return withoutTrailingSlash;
  }

  function normalizeRelativePath(value) {
    if (typeof value !== 'string' || !value || value.length > 4096 || pathControls.test(value)) return null;
    if (value.startsWith('/') || value.startsWith('\\') || /^[a-z]:/i.test(value) || value.includes('\\')) return null;
    const segments = value.split('/');
    if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
    return value;
  }

  function normalizeGrantPath(value) {
    if (typeof value !== 'string' || value.length > 4096 || pathControls.test(value) || value.startsWith('//') || value.startsWith('\\') || value.includes('\\')) return null;
    const relative = value.startsWith('/') ? value.slice(1) : value;
    const withoutTrailingSlashes = relative.replace(/\/+$/, '');
    if (!withoutTrailingSlashes) return '';
    return normalizeRelativePath(withoutTrailingSlashes);
  }

  function buildLocalPath(root, relativePath, grantPath = '') {
    const mountRoot = normalizeMountRoot(root);
    const safeRelativePath = normalizeRelativePath(relativePath);
    const safeGrantPath = normalizeGrantPath(grantPath);
    if (!mountRoot || !safeRelativePath || safeGrantPath === null) return null;
    const combinedRelativePath = [safeGrantPath, safeRelativePath].filter(Boolean).join('/');
    if (combinedRelativePath.length > 8192) return null;
    const safeCombinedPath = normalizeRelativePath(combinedRelativePath);
    if (!safeCombinedPath) return null;
    const windows = /^[A-Z]:\\/i.test(mountRoot);
    const segments = safeCombinedPath.split('/');
    if (windows && segments.some((segment) => /[<>:"|?*]/.test(segment) || /[ .]$/.test(segment))) return null;
    const relative = windows ? segments.join('\\') : safeCombinedPath;
    if (windows) return `${mountRoot.endsWith('\\') ? mountRoot : `${mountRoot}\\`}${relative}`;
    return mountRoot === '/' ? `/${relative}` : `${mountRoot}/${relative}`;
  }

  function loadMountRoot(storage) {
    if (!storage || typeof storage.getItem !== 'function') return { mountRoot: '', available: false, invalidStored: false };
    try {
      const saved = storage.getItem(FUSE_MOUNT_STORAGE_KEY);
      const mountRoot = normalizeMountRoot(saved);
      return { mountRoot: mountRoot || '', available: true, invalidStored: Boolean(saved && !mountRoot) };
    } catch (error) {
      return { mountRoot: '', available: false, invalidStored: false };
    }
  }

  function saveMountRoot(value, storage) {
    const mountRoot = normalizeMountRoot(value);
    if (!mountRoot) return { ok: false, mountRoot: null, persisted: false };
    if (!storage || typeof storage.setItem !== 'function') return { ok: true, mountRoot, persisted: false };
    try {
      storage.setItem(FUSE_MOUNT_STORAGE_KEY, mountRoot);
      return { ok: true, mountRoot, persisted: true };
    } catch (error) {
      return { ok: true, mountRoot, persisted: false };
    }
  }

  function playbackErrorDetails(code) {
    const errorCodes = window.HTMLMediaElement || {};
    const numericCode = Number(code);
    if (numericCode === (errorCodes.MEDIA_ERR_SRC_NOT_SUPPORTED || 4)) {
      return {
        kind: 'unsupported',
        showFallback: true,
        message: 'Ce conteneur ou codec n’est pas pris en charge par le navigateur (MEDIA_ERR_SRC_NOT_SUPPORTED). Essayez un fichier dans un format compatible HTML5.'
      };
    }
    if (numericCode === (errorCodes.MEDIA_ERR_NETWORK || 2)) {
      return {
        kind: 'network',
        showFallback: false,
        message: 'Le fichier n’a pas pu être chargé depuis Peergos. Vérifiez la connexion réseau et l’accès au dossier, puis réessayez.'
      };
    }
    if (numericCode === (errorCodes.MEDIA_ERR_DECODE || 3)) {
      return {
        kind: 'decode',
        showFallback: false,
        message: 'Le fichier a été chargé, mais son contenu n’a pas pu être décodé. Il peut être endommagé ou contenir des données illisibles.'
      };
    }
    if (numericCode === (errorCodes.MEDIA_ERR_ABORTED || 1)) {
      return { kind: 'aborted', showFallback: false, message: 'Le chargement du média a été interrompu.' };
    }
    return { kind: 'unknown', showFallback: false, message: 'Une erreur inconnue a interrompu la lecture du média.' };
  }

  function resolveTrustedFileUrl(value, pageHref, configuredApiBase) {
    try {
      const pageUrl = new URL(pageHref);
      const allowedOrigins = new Set([pageUrl.origin]);
      if (typeof configuredApiBase === 'string' && configuredApiBase.trim()) {
        const apiUrl = new URL(configuredApiBase.trim(), pageUrl.href);
        if (['http:', 'https:'].includes(apiUrl.protocol) && !apiUrl.username && !apiUrl.password) {
          allowedOrigins.add(apiUrl.origin);
        }
      }
      const mediaUrl = new URL(value, pageUrl.href);
      if (!['http:', 'https:'].includes(mediaUrl.protocol) || mediaUrl.username || mediaUrl.password || !allowedOrigins.has(mediaUrl.origin)) return '';
      return mediaUrl.href;
    } catch (error) {
      return '';
    }
  }

  window.MediaCenterFuse = Object.freeze({
    storageKey: FUSE_MOUNT_STORAGE_KEY,
    normalizeMountRoot,
    normalizeRelativePath,
    normalizeGrantPath,
    buildLocalPath,
    loadMountRoot,
    saveMountRoot
  });
  window.MediaCenterPlayback = Object.freeze({ errorDetails: playbackErrorDetails, resolveTrustedFileUrl });

  function showStatus(message, kind = 'info') {
    const banner = $('#status-banner');
    banner.textContent = message;
    banner.dataset.kind = kind;
    banner.hidden = !message;
  }

  function hideStatus() { showStatus(''); }

  function updateCatalogSaveWarning() {
    const warning = $('#catalog-save-warning');
    if (!warning) return;
    const message = $('#catalog-save-message');
    const retry = $('#retry-catalog-save');
    const visible = state.catalogSaveBlocked && Boolean(state.catalogSavePendingSnapshot);
    warning.hidden = !visible;
    if (!visible) return;
    if (message) {
      message.textContent = state.catalogSaveError
        || 'Scan terminé — cache catalogue non sauvegardé. Les résultats restent affichés; réessayez sans relancer le scan.';
    }
    if (retry) {
      retry.textContent = state.catalogSavePromise ? 'Sauvegarde en cours…' : 'Réessayer la sauvegarde';
      retry.disabled = Boolean(state.catalogSavePromise || state.scanningLibrary);
    }
  }

  function setThemeAndLanguage() {
    const params = new URLSearchParams(window.location.search);
    const theme = params.get('theme') || '';
    const language = params.get('lang') || navigator.language || 'fr';
    document.documentElement.lang = language;
    document.documentElement.dataset.theme = theme === 'dark-mode' || theme.toLowerCase().includes('dark') ? 'dark' : 'light';
    if (document.documentElement.dataset.theme === 'light') {
      document.documentElement.style.colorScheme = 'light';
    }
  }

  function activeGrants() {
    return state.grants.filter((grant) => grant && grant.grantId && !grant.stale);
  }

  function updateGrantSummary() {
    const count = activeGrants().length;
    $('#grant-summary').textContent = count ? `${count} dossier${count > 1 ? 's' : ''} accordé${count > 1 ? 's' : ''}` : 'Aucun dossier accordé';
  }

  function progressData(item) {
    const key = getProgressStorageKey(item);
    if (key && state.progress?.items && Object.prototype.hasOwnProperty.call(state.progress.items, key)) {
      return state.progress.items[key];
    }
    const path = mediaPath(item);
    return path && legacyProgressIsUnambiguous(item, path) && state.progress?.items
      ? state.progress.items[path] || null
      : null;
  }

  function collectPlayableItems(items) {
    const result = [];
    const seen = new Set();
    const visit = (item) => {
      if (!item || typeof item !== 'object' || seen.has(item)) return;
      seen.add(item);
      if (item.grantId && mediaPath(item)) result.push(item);
      if (Array.isArray(item.children)) item.children.forEach(visit);
      if (Array.isArray(item.episodes)) item.episodes.forEach(visit);
      if (Array.isArray(item.seasons)) {
        item.seasons.forEach((season) => {
          if (Array.isArray(season?.episodes)) season.episodes.forEach(visit);
        });
      }
    };
    if (Array.isArray(items)) items.forEach(visit);
    return result;
  }

  async function getProgressScope(grantId) {
    if (typeof grantId !== 'string' || !grantId) return null;
    if (state.progressScopeCache.has(grantId)) {
      return await state.progressScopeCache.get(grantId);
    }

    const promise = (async () => {
      const cryptoApi = window.crypto;
      if (!cryptoApi?.subtle || typeof cryptoApi.subtle.digest !== 'function' || typeof TextEncoder !== 'function') return null;
      const input = new TextEncoder().encode(`guuu-media-progress-v2\u0000${grantId}`);
      const digest = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', input));
      return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    })();
    state.progressScopeCache.set(grantId, promise);
    try {
      const scope = await promise;
      state.progressScopeCache.set(grantId, scope);
      return scope;
    } catch (error) {
      state.progressScopeCache.set(grantId, null);
      return null;
    }
  }

  async function prepareProgressKeys(items) {
    const playableItems = collectPlayableItems(items);
    const grants = new Set(playableItems.map((item) => item.grantId));
    const ownersByPath = new Map();
    for (const item of playableItems) {
      const path = mediaPath(item);
      if (!ownersByPath.has(path)) ownersByPath.set(path, new Set());
      ownersByPath.get(path).add(item.grantId);
    }
    state.legacyProgressOwnersByPath = ownersByPath;
    let available = true;
    // Keep the work sequential and limited to short grant identifiers. No media bytes are read or hashed.
    for (const grantId of grants) {
      if (!await getProgressScope(grantId)) available = false;
    }
    state.progressIdentityUnavailable = !available;
    updateProgressWarning();
    return available;
  }

  function getProgressStorageKey(item) {
    const path = mediaPath(item);
    const grantId = item && item.grantId;
    if (!path || typeof grantId !== 'string' || !grantId) return null;
    const scope = state.progressScopeCache.get(grantId);
    if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) return null;
    return `v2:${scope}:${path}`;
  }

  function legacyProgressIsUnambiguous(item, path) {
    if (!item?.grantId) return false;
    const activeIds = new Set(activeGrants().map((grant) => grant.grantId));
    if (!activeIds.has(item.grantId)) return false;
    const matchingGrants = state.legacyProgressOwnersByPath.get(path);
    if (!matchingGrants) return false;
    if (matchingGrants.size !== 1 || !matchingGrants.has(item.grantId)) return false;
    return activeIds.size === 1 || state.catalogCoversActiveGrants;
  }

  function extensionOf(path) {
    const match = String(path || '').toLowerCase().match(/\.([a-z0-9]+)(?:$|[?#])/);
    return match ? match[1] : '';
  }

  function safeFileUrl(item, relativePath) {
    if (item && directPlaybackUrls.has(item) && relativePath === mediaPath(item)) return directPlaybackUrls.get(item);
    if (!item || !item.grantId || !relativePath || !state.client || typeof state.client.fileUrl !== 'function') return '';
    try {
      const value = state.client.fileUrl(item.grantId, relativePath);
      return window.MediaCenterPlayback.resolveTrustedFileUrl(value, window.location.href, window.PEERGOS_API_BASE);
    } catch (error) { console.warn('URL de fichier indisponible', error); return ''; }
  }

  function setImage(image, fallback, item, path) {
    const url = safeFileUrl(item, path);
    if (!url) {
      image.hidden = true;
      fallback.hidden = false;
      return;
    }
    image.onload = () => { image.hidden = false; fallback.hidden = true; };
    image.onerror = () => { image.hidden = true; fallback.hidden = false; };
    image.src = url;
  }

  function normalizeType(item) {
    const type = String(item.type || item.kind || '').toLowerCase();
    if (['movie', 'film', 'video'].includes(type)) return 'movie';
    if (['series', 'show', 'tv'].includes(type)) return 'series';
    if (['episode'].includes(type)) return 'episode';
    if (['music', 'audio', 'album', 'track', 'song'].includes(type)) return 'music';
    const extension = extensionOf(item.mediaPath || item.relativePath || item.videoFile);
    return fileKinds.audio.has(extension) ? 'music' : fileKinds.video.has(extension) ? 'movie' : 'other';
  }

  function mediaTitle(item) { return String(item.title || item.name || 'Sans titre'); }
  function mediaPath(item) { return item.mediaPath || item.relativePath || item.videoFile || ''; }
  function posterPath(item) { return item.posterPath || item.poster || ''; }
  function backdropPath(item) { return item.backdropPath || item.backdrop || ''; }
  function metaLine(item) {
    const parts = [];
    if (normalizeType(item) === 'music') {
      const title = mediaTitle(item).trim().toLocaleLowerCase();
      const album = String(item.album || '').trim();
      if (item.artist) parts.push(String(item.artist));
      if (album && album.toLocaleLowerCase() !== title) parts.push(album);
      if (Number.isInteger(item.trackNumber)) {
        parts.push(Number.isInteger(item.discNumber) && item.discNumber > 1
          ? `Disque ${item.discNumber} · piste ${item.trackNumber}`
          : `Piste ${item.trackNumber}`);
      } else if (Number.isInteger(item.discNumber)) {
        parts.push(`Disque ${item.discNumber}`);
      }
      if (item.year) parts.push(String(item.year));
    } else {
      if (item.year) parts.push(String(item.year));
      if (item.durationMinutes) parts.push(`${item.durationMinutes} min`);
      if (item.rating !== undefined && item.rating !== null && item.rating !== '') parts.push(`★ ${item.rating}`);
    }
    return parts.join(' · ');
  }

  function createCard(item, options = {}) {
    const article = document.createElement('article');
    article.className = `media-card${options.progress ? ' progress-card' : ''}${normalizeType(item) === 'music' ? ' music-card' : ''}`;
    const detailsButton = document.createElement('button');
    detailsButton.className = 'card-details';
    detailsButton.type = 'button';
    detailsButton.setAttribute('aria-label', `Afficher ${mediaTitle(item)}`);
    const poster = document.createElement('span');
    poster.className = 'poster-wrap';
    const image = document.createElement('img');
    image.className = 'poster-image';
    image.alt = '';
    image.loading = 'lazy';
    image.hidden = true;
    const fallback = document.createElement('span');
    fallback.className = 'poster-fallback';
    fallback.setAttribute('aria-hidden', 'true');
    fallback.textContent = normalizeType(item) === 'music' ? '♫' : '✦';
    poster.append(image, fallback);
    setImage(image, fallback, item, posterPath(item));

    const playButton = document.createElement('button');
    playButton.className = 'card-play';
    playButton.type = 'button';
    playButton.setAttribute('aria-label', `Lire ${mediaTitle(item)}`);
    playButton.textContent = '▶';
    playButton.addEventListener('click', () => openPlayer(item));

    if (options.progress) {
      const progress = progressData(item);
      const fill = document.createElement('span');
      fill.className = 'progress-fill';
      const ratio = progress && progress.durationSeconds ? Math.min(100, Math.max(0, progress.positionSeconds / progress.durationSeconds * 100)) : 0;
      fill.style.width = `${ratio}%`;
      poster.append(fill);
    }
    const info = document.createElement('span');
    info.className = 'card-info';
    const labels = document.createElement('span');
    labels.className = 'card-labels';
    const title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = mediaTitle(item);
    const meta = document.createElement('span');
    meta.className = 'card-meta';
    meta.textContent = options.progress ? `${Math.floor(progressData(item).positionSeconds / 60)} min vus` : (metaLine(item) || (normalizeType(item) === 'music' ? 'Audio' : ''));
    labels.append(title, meta);
    info.append(labels);
    if (item.rating) {
      const rating = document.createElement('span');
      rating.className = 'card-rating';
      rating.textContent = `★ ${item.rating}`;
      info.append(rating);
    }
    detailsButton.append(poster, info);
    detailsButton.addEventListener('click', () => showDetails(item));
    article.append(detailsButton, playButton);
    return article;
  }

  function renderRow(selector, emptySelector, items, options = {}) {
    const row = $(selector);
    row.replaceChildren(...items.map((item) => createCard(item, options)));
    if (emptySelector) $(emptySelector).hidden = items.length > 0;
  }

  function renderPagination(items, requestedPage, selectors) {
    const pageCount = Math.max(1, Math.ceil(items.length / MEDIA_CARDS_PER_PAGE));
    const page = Math.min(Math.max(1, requestedPage), pageCount);
    const startIndex = (page - 1) * MEDIA_CARDS_PER_PAGE;
    const start = items.length ? startIndex + 1 : 0;
    const end = Math.min(startIndex + MEDIA_CARDS_PER_PAGE, items.length);
    const nav = $(selectors.nav);
    const previous = $(selectors.previous);
    const status = $(selectors.status);
    const next = $(selectors.next);

    nav.hidden = items.length === 0;
    previous.hidden = pageCount <= 1;
    next.hidden = pageCount <= 1;
    previous.disabled = page <= 1;
    next.disabled = page >= pageCount;
    status.textContent = items.length
      ? `${start}–${end} sur ${items.length} · Page ${page} sur ${pageCount}`
      : 'Aucun résultat';

    return {
      page,
      items: items.slice(startIndex, startIndex + MEDIA_CARDS_PER_PAGE),
      pageCount,
    };
  }

  function allMovies() { return state.items.filter((item) => normalizeType(item) === 'movie'); }
  function allSeries() { return state.items.filter((item) => normalizeType(item) === 'series'); }
  function allMusic() { return state.items.filter((item) => normalizeType(item) === 'music'); }
  function allResumableItems() {
    return state.items.filter((item) => {
      const progress = progressData(item);
      return progress && progress.positionSeconds > 0 && !progress.completed;
    }).sort((a, b) => Number(progressData(b).updatedAt || 0) - Number(progressData(a).updatedAt || 0));
  }

  function renderResumeRow() {
    const resumable = allResumableItems().slice(0, HOME_RESUME_LIMIT);
    renderRow('#continue-row', null, resumable, { progress: true });
    $('#continue-section').hidden = resumable.length === 0;
    state.resumeRowDirty = false;
  }

  function markResumeRowDirty(renderWhenHomeIsVisible = false) {
    state.resumeRowDirty = true;
    if (renderWhenHomeIsVisible && state.activeView === 'home') renderResumeRow();
  }

  function renderHome() {
    const movies = allMovies();
    const series = allSeries();
    const music = allMusic();
    $('#library-count').textContent = String(state.items.length);
    renderResumeRow();
    renderRow('#recent-row', '#recent-empty', movies.slice().sort((a, b) => Number(b.addedAt || 0) - Number(a.addedAt || 0)).slice(0, 12));
    renderRow('#series-row', '#series-empty', series.slice(0, 12));
    renderRow('#music-row', '#music-empty', music.slice(0, 12));
    if (movies.length) setHero(movies[Math.floor(Math.random() * movies.length)]);
  }

  function setHero(item) {
    state.heroItem = item;
    $('#hero-title').textContent = mediaTitle(item);
    $('#hero-meta').textContent = metaLine(item) || 'Film';
    $('#hero-overview').textContent = item.overview || 'Découvrez ce titre dans votre bibliothèque personnelle.';
    $('#hero-play').disabled = !mediaPath(item);
    $('#hero-details').disabled = false;
    const url = safeFileUrl(item, backdropPath(item));
    const hero = $('#hero');
    if (url) {
      hero.style.backgroundImage = `url("${url.replace(/["\\\n\r]/g, '')}")`;
      hero.classList.add('has-art');
    } else {
      hero.style.backgroundImage = '';
      hero.classList.remove('has-art');
    }
  }

  function updateUploadVisibility() {
    const isHome = state.activeView === 'home';
    $('#upload-panel').hidden = !isHome;
    const activity = $('#upload-activity');
    activity.hidden = isHome || !(state.uploadRunning || state.uploadHasWork);
    const status = $('#upload-activity-status');
    const message = state.uploadRunning ? 'Import en cours.' : 'Des fichiers attendent dans la file d’import.';
    if (status.textContent !== message) status.textContent = message;
  }

  function setView(view) {
    if (state.activeView === 'player' && view !== 'player') resetCastSession('', true);
    if (view !== 'details') resetMetadataPanel();
    state.activeView = view;
    updateUploadVisibility();
    if (view === 'home' && state.resumeRowDirty) renderResumeRow();
    $$('.view').forEach((section) => section.classList.remove('is-visible'));
    const target = view === 'library' ? $('#library-view') : view === 'details' ? $('#details-view') : view === 'player' ? $('#player-view') : $('#home-view');
    target.hidden = false;
    target.classList.add('is-visible');
    const currentNavView = view === 'library' ? state.activeCategory : view === 'home' ? 'home' : '';
    $$('.nav-link').forEach((button) => {
      const current = button.dataset.view === currentNavView;
      button.classList.toggle('is-active', current);
      if (current) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function focusViewStart(view) {
    const selector = view === 'library'
      ? '#library-title'
      : view === 'details'
        ? '#detail-title'
        : view === 'player'
          ? '#player-title'
          : state.searchQuery.trim()
            ? '#search-input'
            : '#hero-title';
    const target = $(selector);
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  function returnFromDetails() {
    const returnView = ['home', 'library'].includes(state.detailReturnView) ? state.detailReturnView : 'home';
    setView(returnView);
    focusViewStart(returnView);
  }

  function openLibrary(category) {
    if (state.activeCategory !== category || state.activeView !== 'library') state.libraryPage = 1;
    state.activeCategory = category;
    const names = {
      movie: ['Films', 'FILMS', 'Films et longs métrages de vos dossiers accordés.', 'Aucun film dans cette catégorie. Scannez un dossier média pour actualiser.'],
      series: ['Séries', 'SÉRIES', 'Séries et épisodes indexés dans vos dossiers.', 'Aucune série dans cette catégorie. Scannez un dossier média pour actualiser.'],
      music: ['Musique', 'MUSIQUE', 'Albums et morceaux audio de votre bibliothèque.', 'Aucun morceau dans cette catégorie. Scannez un dossier média pour actualiser.'],
      resume: ['Reprendre la lecture', 'VOTRE HISTOIRE', 'Retrouvez toutes les lectures commencées et non terminées.', 'Aucune lecture à reprendre pour le moment.'],
    };
    const [title, eyebrow, description] = names[category] || names.movie;
    $('#library-title').textContent = title;
    $('#library-eyebrow').textContent = eyebrow;
    $('#library-description').textContent = description;
    $('#library-empty').textContent = names[category]?.[3] || names.movie[3];
    renderLibrary();
    setView('library');
    focusViewStart('library');
  }

  function getLibraryItems() {
    const category = state.activeCategory;
    const progress = category === 'resume' ? state.progress : null;
    const cache = libraryItemsCache;
    if (cache.catalog !== state.items || cache.category !== category || cache.sort !== state.sort || cache.progress !== progress) {
      let items = category === 'resume'
        ? allResumableItems()
        : state.items.filter((item) => normalizeType(item) === category);
      items = items.slice().sort(state.sort === 'title'
        ? (a, b) => mediaTitle(a).localeCompare(mediaTitle(b), undefined, { sensitivity: 'base' })
        : category === 'resume'
          ? (a, b) => Number(progressData(b).updatedAt || 0) - Number(progressData(a).updatedAt || 0)
          : (a, b) => Number(b.addedAt || 0) - Number(a.addedAt || 0));
      libraryItemsCache = {
        catalog: state.items,
        category,
        sort: state.sort,
        progress,
        items
      };
    }
    return libraryItemsCache.items;
  }

  function renderLibrary() {
    const items = getLibraryItems();
    const page = renderPagination(items, state.libraryPage, {
      nav: '#library-pagination',
      previous: '#library-page-prev',
      status: '#library-page-status',
      next: '#library-page-next',
    });
    state.libraryPage = page.page;
    $('#library-grid').replaceChildren(...page.items.map((item) => createCard(item, { progress: state.activeCategory === 'resume' })));
    $('#library-empty').hidden = items.length > 0;
  }

  function renderSearchPage() {
    const page = renderPagination(state.searchResults, state.searchPage, {
      nav: '#search-pagination',
      previous: '#search-page-prev',
      status: '#search-page-status',
      next: '#search-page-next',
    });
    state.searchPage = page.page;
    $('#search-results').replaceChildren(...page.items.map((item) => createCard(item)));
    $('#search-empty').hidden = state.searchResults.length > 0;
  }

  function openSearch(query) {
    const cleanQuery = query.trim();
    const q = cleanQuery.toLocaleLowerCase();
    const section = $('#search-results-section');
    const home = $('#home-view');
    const panels = $$('.content-section', home).filter((node) => node.id !== 'search-results-section');
    section.hidden = !q;
    panels.forEach((node) => { node.hidden = Boolean(q); });
    if (cleanQuery !== state.searchQuery) {
      state.searchQuery = cleanQuery;
      state.searchPage = 1;
      state.searchResults = q ? state.items.filter((item) => {
        const haystack = [mediaTitle(item), item.artist, item.album, item.trackNumber, item.discNumber, item.year, item.overview, ...(item.genres || []), ...(item.cast || [])].join(' ').toLocaleLowerCase();
        return haystack.includes(q);
      }) : [];
    }
    if (!q) {
      $('#search-results').replaceChildren();
      $('#search-pagination').hidden = true;
      $('#search-empty').hidden = true;
      return;
    }
    $('#search-title').textContent = `Résultats pour « ${cleanQuery} »`;
    renderSearchPage();
  }

  function showDetails(item) {
    resetMetadataPanel();
    state.detailReturnView = state.activeView;
    state.selected = item;
    const type = normalizeType(item);
    $('#detail-type').textContent = type === 'series' ? 'SÉRIE' : type === 'music' ? 'MUSIQUE' : 'FILM';
    $('#detail-title').textContent = mediaTitle(item);
    $('#detail-meta').textContent = metaLine(item);
    $('#detail-overview').textContent = item.overview || 'Aucun synopsis disponible.';
    $('#detail-cast').textContent = item.cast && item.cast.length ? `Avec ${item.cast.join(' · ')}` : '';
    const editableMetadata = ['movie', 'series'].includes(type) && Boolean(catalogItemByKey(catalogKey(item)));
    $('#metadata-tools').hidden = !editableMetadata;
    const source = item.metadataOverride?.source;
    $('#metadata-source').hidden = !source || source.provider !== 'TMDb';
    $('#metadata-source').textContent = source?.provider === 'TMDb' ? 'Fiche enrichie avec les données TMDB.' : '';

    const tags = $('#detail-tags');
    tags.replaceChildren(...(item.genres || []).map((genre) => {
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = genre; return tag;
    }));
    const poster = $('#detail-poster');
    const fallback = $('#detail-poster-fallback');
    setImage(poster, fallback, item, posterPath(item));
    const backdrop = safeFileUrl(item, backdropPath(item));
    $('#detail-backdrop').style.backgroundImage = backdrop ? `url("${backdrop.replace(/["\\\n\r]/g, '')}")` : '';
    const firstEpisode = firstPlayableEpisode(item);
    $('#detail-play').disabled = normalizeType(item) === 'series' ? !firstEpisode : !mediaPath(item);
    $('#episode-list').hidden = type !== 'series';
    renderEpisodes(item);
    setView('details');
    focusViewStart('details');
  }

  function catalogKey(item) {
    return item && typeof item.id === 'string' && typeof item.grantId === 'string'
      ? JSON.stringify([item.grantId, item.id]) : '';
  }

  function catalogItemByKey(key, items = state.items) {
    if (!key) return null;
    for (const item of items) {
      if (catalogKey(item) === key) return item;
      if (item && Array.isArray(item.children)) {
        const found = catalogItemByKey(key, item.children);
        if (found) return found;
      }
    }
    return null;
  }

  function cleanMetadataOverride(value, expectedType) {
    if (!value || typeof value !== 'object' || value.type !== expectedType
      || !['movie', 'series'].includes(expectedType)
      || !Number.isSafeInteger(value.id) || value.id < 1
      || value.source?.provider !== 'TMDb' || value.source.id !== value.id
      || value.source.mediaType !== (expectedType === 'series' ? 'tv' : 'movie')) return null;
    const text = (input, max) => typeof input === 'string' ? input.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
    const list = (input) => Array.isArray(input) ? input.filter((entry) => typeof entry === 'string').slice(0, 50).map((entry) => text(entry, 200)).filter(Boolean) : [];
    const date = (input) => typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input) ? input : '';
    const title = text(value.title, 300);
    if (!title) return null;
    const mediaType = expectedType === 'series' ? 'tv' : 'movie';
    return {
      id: value.id, type: expectedType, title,
      year: Number.isInteger(value.year) && value.year >= 1000 && value.year <= 9999 ? value.year : null,
      overview: text(value.overview, 5000), genres: list(value.genres), cast: list(value.cast),
      rating: Number.isFinite(value.rating) && value.rating >= 0 && value.rating <= 10 ? value.rating : null,
      durationMinutes: Number.isInteger(value.durationMinutes) && value.durationMinutes > 0 && value.durationMinutes <= 1440 ? value.durationMinutes : null,
      releaseDate: date(value.releaseDate), airDate: date(value.airDate),
      source: {
        provider: 'TMDb', id: value.id, mediaType,
        url: `https://www.themoviedb.org/${mediaType}/${value.id}`,
        retrievedAt: text(value.source.retrievedAt, 40)
      }
    };
  }

  function withMetadataOverride(item, override) {
    const clean = cleanMetadataOverride(override, normalizeType(item));
    if (!clean) return item;
    // Preserve Peergos identity, file paths, grants, children and artwork.
    const { id, type, ...fields } = clean;
    const available = Object.fromEntries(Object.entries(fields).filter(([, value]) =>
      value !== null && value !== '' && (!Array.isArray(value) || value.length > 0)));
    return { ...item, ...available, metadataOverride: clean };
  }

  function mapCatalog(items, transform) {
    return items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const mapped = Array.isArray(item.children) ? { ...item, children: mapCatalog(item.children, transform) } : item;
      return transform(mapped);
    });
  }

  function preserveMetadataOverrides(scanned, previous) {
    const overrides = new Map();
    mapCatalog(previous, (item) => {
      const key = catalogKey(item);
      if (!key) return item;
      const override = cleanMetadataOverride(item.metadataOverride, normalizeType(item));
      if (key && override) overrides.set(key, override);
      return item;
    });
    if (!overrides.size) return scanned;
    return mapCatalog(scanned, (item) => withMetadataOverride(item, overrides.get(catalogKey(item))));
  }

  function cancelMetadataRequest() {
    metadataRequestId += 1;
    if (metadataRequest) metadataRequest.abort();
    metadataRequest = null;
  }

  function resetMetadataPanel() {
    cancelMetadataRequest();
    metadataCandidate = null;
    $('#metadata-panel').hidden = true;
    $('#metadata-toggle').setAttribute('aria-expanded', 'false');
    $('#metadata-token').value = '';
    $('#metadata-query').value = '';
    $('#metadata-results').replaceChildren();
    $('#metadata-preview').hidden = true;
    $('#metadata-status').textContent = '';
    $('#metadata-save-status').textContent = '';
    $('#metadata-search').disabled = false;
  }

  function openMetadataPanel() {
    const panel = $('#metadata-panel');
    if (!panel.hidden) {
      resetMetadataPanel();
      return;
    }
    resetMetadataPanel();
    panel.hidden = false;
    $('#metadata-toggle').setAttribute('aria-expanded', 'true');
    $('#metadata-query').value = state.selected ? mediaTitle(state.selected).slice(0, 160) : '';
    $('#metadata-query').focus();
  }

  function beginMetadataRequest() {
    cancelMetadataRequest();
    metadataRequest = typeof AbortController === 'function' ? new AbortController() : null;
    return { id: metadataRequestId, signal: metadataRequest?.signal };
  }

  async function searchMetadata(event) {
    event.preventDefault();
    const item = state.selected;
    const type = item && normalizeType(item);
    const query = $('#metadata-query').value.trim().slice(0, 160);
    const token = $('#metadata-token').value.trim();
    if (!['movie', 'series'].includes(type) || !query || !token) return;
    if (!window.MediaMetadata || typeof window.MediaMetadata.search !== 'function') {
      $('#metadata-status').textContent = 'La recherche TMDB est indisponible dans cette version.';
      return;
    }
    const request = beginMetadataRequest();
    metadataCandidate = null;
    $('#metadata-preview').hidden = true;
    $('#metadata-results').replaceChildren();
    $('#metadata-search').disabled = true;
    $('#metadata-status').textContent = 'Recherche TMDB en cours…';
    try {
      const results = await window.MediaMetadata.search({ type, query, token, signal: request.signal, language: 'fr-FR' });
      if (request.id !== metadataRequestId || state.selected !== item) return;
      const list = $('#metadata-results');
      for (const result of (Array.isArray(results) ? results : []).slice(0, 20)) {
        if (!Number.isSafeInteger(result?.id) || result.id < 1 || typeof result.title !== 'string') continue;
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button button-quiet';
        button.textContent = `${result.title.slice(0, 300)}${result.year ? ' · ' + String(result.year).slice(0, 4) : ''} — Prévisualiser`;
        button.addEventListener('click', () => { void previewMetadata(type, result.id, item); });
        row.append(button);
        list.append(row);
      }
      $('#metadata-status').textContent = Array.isArray(results) && results.length
        ? 'Choisissez le résultat correspondant à votre média.' : 'Aucun résultat trouvé. Modifiez le titre et réessayez.';
    } catch (error) {
      if (request.id === metadataRequestId) {
        $('#metadata-token').value = '';
        const known = [
          'La recherche TMDb nécessite le bac à sable Peergos connecté.',
          'Accès TMDb refusé.', 'Limite de requêtes TMDb atteinte.', 'Service TMDb indisponible.',
          'Délai de recherche TMDb dépassé.'
        ];
        $('#metadata-status').textContent = known.includes(error?.message)
          ? error.message : 'Recherche impossible. Vérifiez le jeton et la connexion, puis réessayez.';
      }
    } finally {
      if (request.id === metadataRequestId) {
        metadataRequest = null;
        $('#metadata-search').disabled = false;
      }
    }
  }

  async function previewMetadata(type, id, item) {
    const token = $('#metadata-token').value.trim();
    if (!token || !window.MediaMetadata || typeof window.MediaMetadata.details !== 'function') {
      $('#metadata-status').textContent = 'Saisissez un jeton valide et relancez la recherche.';
      return;
    }
    const request = beginMetadataRequest();
    metadataCandidate = null;
    $('#metadata-preview').hidden = true;
    $('#metadata-status').textContent = 'Chargement de la fiche TMDB…';
    try {
      const result = await window.MediaMetadata.details({ type, id, token, signal: request.signal, language: 'fr-FR' });
      if (request.id !== metadataRequestId || state.selected !== item) return;
      const clean = cleanMetadataOverride(result, type);
      if (!clean || clean.id !== id) throw new Error('Invalid metadata');
      metadataCandidate = clean;
      $('#metadata-preview-title').textContent = clean.title;
      $('#metadata-preview-overview').textContent = clean.overview || 'Aucun synopsis disponible.';
      $('#metadata-preview-facts').textContent = [clean.year, ...clean.genres, clean.rating === null ? '' : `${clean.rating}/10`].filter(Boolean).join(' · ');
      $('#metadata-preview').hidden = false;
      $('#metadata-status').textContent = 'Vérifiez la fiche avant de l’enregistrer.';
      $('#metadata-apply').focus();
    } catch (_) {
      if (request.id === metadataRequestId) $('#metadata-status').textContent = 'Impossible de charger cette fiche. Relancez la recherche avec votre jeton.';
    } finally {
      if (request.id === metadataRequestId) {
        metadataRequest = null;
        $('#metadata-token').value = '';
      }
    }
  }

  async function applyMetadata() {
    const item = state.selected;
    const key = catalogKey(item);
    const candidate = metadataCandidate;
    if (!key || !candidate || !catalogItemByKey(key)) return;
    if (state.scanningLibrary || state.catalogSavePromise || state.catalogSavePendingSnapshot) {
      $('#metadata-status').textContent = 'Terminez ou réessayez la sauvegarde du catalogue avant de modifier cette fiche.';
      return;
    }
    const items = mapCatalog(state.items, (entry) => catalogKey(entry) === key ? withMetadataOverride(entry, candidate) : entry);
    const updated = catalogItemByKey(key, items);
    if (!updated || !updated.metadataOverride) return;
    state.items = items;
    const returnView = state.detailReturnView;
    showDetails(updated);
    state.detailReturnView = returnView;
    renderHome();
    renderLibrary();
    $('#metadata-save-status').textContent = 'Sauvegarde dans le catalogue privé…';
    const saved = await saveCatalogSnapshot({
      items, grantIds: activeGrants().map((grant) => grant.grantId), scannedAt: Date.now()
    });
    if (state.selected === updated) {
      $('#metadata-save-status').textContent = saved ? 'Fiche enregistrée dans le catalogue privé Peergos.'
        : 'Fiche affichée localement. Sauvegarde échouée, utilisez « Réessayer la sauvegarde ».';
    }
  }

  let batchPlan = null, batchOffset = 0, batchProposals = [], batchRequest = null;
  const BATCH_SIZE = 20;

  function resetMetadataBatch() {
    if (batchRequest) batchRequest.abort();
    batchRequest = null;
    batchPlan = null;
    batchOffset = 0;
    batchProposals = [];
    $('#batch-token').value = '';
    $('#batch-token').disabled = false;
    $('#batch-results').replaceChildren();
    $('#batch-status').textContent = '';
    $('#batch-search').disabled = false;
    $('#batch-cancel').disabled = true;
    $('#batch-apply').disabled = true;
    $('#batch-next').disabled = true;
  }

  function makeBatchPlan() {
    const entries = [];
    const grants = new Set(activeGrants().map(grant => grant.grantId));
    mapCatalog(state.items, item => {
      const type = normalizeType(item), key = catalogKey(item);
      const title = mediaTitle(item).trim();
      if (key && grants.has(item.grantId) && ['movie', 'series'].includes(type) &&
          !item.metadataOverride && title.length <= 160 && !/[\\/\u0000-\u001f]/.test(title)) {
        entries.push({ key, type, title, year: Number.isInteger(item.year) ? item.year : null });
      }
      return item;
    });
    return entries;
  }

  async function searchMetadataBatch(event) {
    event.preventDefault();
    const token = $('#batch-token').value.trim();
    if (batchRequest || !token || !window.MediaMetadata?.enrichBatch || state.scanningLibrary) return;
    if (!batchPlan) batchPlan = makeBatchPlan();
    const entries = batchPlan.slice(batchOffset, batchOffset + BATCH_SIZE);
    if (!entries.length) {
      $('#batch-token').value = '';
      $('#batch-status').textContent = 'Aucun film ou série à enrichir dans ce lot.';
      return;
    }
    const request = new AbortController();
    batchRequest = request;
    batchProposals = [];
    $('#batch-results').replaceChildren();
    $('#batch-search').disabled = true;
    $('#batch-cancel').disabled = false;
    $('#batch-apply').disabled = true;
    $('#batch-next').disabled = true;
    $('#batch-token').disabled = true;
    try {
      const result = await window.MediaMetadata.enrichBatch({
        entries, token, signal: request.signal,
        onProgress: (done, total) => {
          if (batchRequest === request) $('#batch-status').textContent = `Recherche ${done} / ${total}…`;
        }
      });
      if (batchRequest !== request) return;
      batchProposals = result.proposals.filter(proposal => {
        const item = catalogItemByKey(proposal.key);
        return item && cleanMetadataOverride(proposal.metadata, normalizeType(item));
      });
      batchProposals.forEach((proposal, index) => {
        const row = document.createElement('li'), label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.index = String(index);
        const source = catalogItemByKey(proposal.key);
        label.append(checkbox, document.createTextNode(
          ` ${source ? mediaPath(source) || mediaTitle(source) : 'Média'} → ` +
          `${proposal.metadata.title} · ${proposal.metadata.year || 'année inconnue'}` +
          (proposal.metadata.overview ? ' — ' + proposal.metadata.overview.slice(0, 180) : '')));
        row.append(label);
        $('#batch-results').append(row);
        checkbox.addEventListener('change', () => {
          $('#batch-apply').disabled = !$('#batch-results input:checked');
        });
      });
      $('#batch-status').textContent = `${batchProposals.length} proposition(s), ${result.skipped} sans correspondance unique. ` +
        (result.stopped || 'Cochez les fiches à conserver après vérification.');
      $('#batch-next').disabled = Boolean(result.stopped) || batchOffset + BATCH_SIZE >= batchPlan.length;
    } catch (error) {
      if (batchRequest === request) $('#batch-status').textContent = error?.name === 'AbortError'
        ? 'Recherche annulée.' : 'Recherche interrompue. Vérifiez la connexion et réessayez.';
    } finally {
      if (batchRequest === request) {
        batchRequest = null;
        $('#batch-token').value = '';
        $('#batch-token').disabled = false;
        $('#batch-search').disabled = false;
        $('#batch-cancel').disabled = true;
      }
    }
  }

  async function applyMetadataBatch() {
    if (state.scanningLibrary || state.catalogSavePromise || state.catalogSavePendingSnapshot || batchRequest) {
      $('#batch-status').textContent = 'Terminez la sauvegarde ou le scan en cours avant de continuer.';
      return;
    }
    const selected = new Map($$('#batch-results input:checked').map(input => {
      const proposal = batchProposals[Number(input.dataset.index)];
      return [proposal?.key, proposal?.metadata];
    }));
    const grants = new Set(activeGrants().map(grant => grant.grantId));
    let updated = 0;
    const items = mapCatalog(state.items, item => {
      const metadata = selected.get(catalogKey(item));
      if (!metadata || !grants.has(item.grantId) || item.metadataOverride) return item;
      const result = withMetadataOverride(item, metadata);
      if (result !== item) updated += 1;
      return result;
    });
    if (!updated) { $('#batch-status').textContent = 'Aucune fiche sélectionnée encore accessible.'; return; }
    state.items = items;
    $('#batch-apply').disabled = true;
    $('#batch-next').disabled = true;
    renderHome();
    renderLibrary();
    const saved = await saveCatalogSnapshot({ items, grantIds: activeGrants().map(g => g.grantId), scannedAt: Date.now() });
    batchProposals = [];
    $('#batch-results').replaceChildren();
    $('#batch-status').textContent = saved ? `${updated} fiche(s) enregistrée(s).`
      : 'Fiches affichées localement. Réessayez la sauvegarde du catalogue.';
    $('#batch-next').disabled = !batchPlan || batchOffset + BATCH_SIZE >= batchPlan.length;
  }

  function seriesKey(item) {
    return String(item.id || [item.grantId || '', item.folderPath || item.relativePath || item.mediaPath || '', mediaTitle(item)].join(':'));
  }

  function episodePaths(item) {
    return [item.mediaPath, item.relativePath, item.folderPath, item.videoFile]
      .filter((path) => typeof path === 'string' && path)
      .map(String);
  }

  function episodeSeasonNumber(episode) {
    if (Number.isInteger(episode.seasonNumber) && episode.seasonNumber >= 0 && episode.seasonNumber <= 9999) return episode.seasonNumber;
    for (const path of episodePaths(episode)) {
      const folderMatch = path.match(/(?:^|[/\\])(?:saison|season)\s*0*(\d{1,4})(?=$|[/\\])/i);
      const namedMatch = path.match(/\bS\s*0*(\d{1,4})\s*E\s*\d{1,4}\b/i);
      const value = folderMatch?.[1] ?? namedMatch?.[1];
      if (value !== undefined) return Number(value);
    }
    return null;
  }

  function episodeNumber(episode) {
    if (Number.isInteger(episode.episodeNumber) && episode.episodeNumber >= 0 && episode.episodeNumber <= 9999) return episode.episodeNumber;
    for (const path of episodePaths(episode)) {
      const seasonPattern = path.match(/\bS\s*\d{1,4}\s*E\s*0*(\d{1,4})\b/i);
      const namedPattern = path.match(/\b(?:episode|ep|e)\s*0*(\d{1,4})\b/i);
      const filename = path.split(/[\\/]/).pop() || '';
      const leadingPattern = filename.match(/^0*(\d{1,4})(?=[\s._-]|$)/);
      const value = seasonPattern?.[1] ?? namedPattern?.[1] ?? leadingPattern?.[1];
      if (value !== undefined) return Number(value);
    }
    return null;
  }

  function compareNumbersWithUnknownLast(left, right) {
    if (left === null) return right === null ? 0 : 1;
    if (right === null) return -1;
    return left - right;
  }

  function orderedSeasonGroups(item) {
    const groups = new Map();
    (Array.isArray(item.children) ? item.children : []).forEach((episode, index) => {
      const number = episodeSeasonNumber(episode);
      const key = number === null ? 'unknown' : String(number);
      if (!groups.has(key)) groups.set(key, { key, number, label: number === null ? 'Saison inconnue' : number === 0 ? 'Spéciaux' : `Saison ${number}`, entries: [] });
      groups.get(key).entries.push({ episode, index, number: episodeNumber(episode) });
    });
    (Array.isArray(item.seasonNumbers) ? item.seasonNumbers : []).forEach((number) => {
      if (!Number.isInteger(number) || number < 0 || number > 9999) return;
      const key = String(number);
      if (!groups.has(key)) groups.set(key, { key, number, label: number === 0 ? 'Spéciaux' : `Saison ${number}`, entries: [] });
    });
    return [...groups.values()]
      .sort((left, right) => compareNumbersWithUnknownLast(left.number, right.number))
      .map((group) => ({
        ...group,
        entries: group.entries.sort((left, right) => compareNumbersWithUnknownLast(left.number, right.number) || left.index - right.index),
        episodes: group.entries.map((entry) => entry.episode)
      }));
  }

  function firstPlayableEpisode(item) {
    if (!item || !Array.isArray(item.children)) return null;
    return orderedSeasonGroups(item).flatMap((group) => group.episodes).find((episode) => mediaPath(episode) && (episode.grantId || item.grantId)) || null;
  }

  function renderSelectedSeasonEpisodes(item, selectedKey, groups = orderedSeasonGroups(item)) {
    const episodeContainer = $('#episode-season-episodes');
    const emptyMessage = $('#episode-empty');
    episodeContainer.replaceChildren();
    const group = groups.find((candidate) => candidate.key === selectedKey);
    if (!group || !group.episodes.length) {
      emptyMessage.textContent = group ? `Aucun épisode indexé pour ${group.label}.` : 'Aucun épisode indexé pour cette série.';
      emptyMessage.hidden = false;
      return;
    }
    emptyMessage.textContent = '';
    emptyMessage.hidden = true;
    const section = document.createElement('section');
    section.className = 'episode-season';
    const heading = document.createElement('h2');
    heading.id = 'episode-season-heading';
    heading.textContent = group.label;
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading);
    group.entries.forEach((entry) => {
      const { episode } = entry;
      const button = document.createElement('button');
      button.className = 'episode-button';
      button.type = 'button';
      const number = document.createElement('span');
      number.className = 'episode-number';
      number.textContent = entry.number === null ? '—' : String(entry.number).padStart(2, '0');
      const title = document.createElement('span');
      title.className = 'episode-name';
      title.textContent = mediaTitle(episode);
      button.setAttribute('aria-label', `${entry.number === null ? 'Épisode sans numéro' : `Épisode ${entry.number}`} : ${mediaTitle(episode)}`);
      button.append(number, title);
      button.addEventListener('click', () => openPlayer({ ...episode, grantId: episode.grantId || item.grantId }));
      section.append(button);
    });
    episodeContainer.append(section);
  }

  function renderEpisodes(item) {
    const selector = $('#episode-season-select');
    const groups = orderedSeasonGroups(item);
    selector.replaceChildren();
    $('#episode-season-episodes').replaceChildren();
    const emptyMessage = $('#episode-empty');
    if (!groups.length) {
      $('#episode-season-picker').hidden = true;
      selector.hidden = true;
      emptyMessage.textContent = 'Aucun épisode indexé pour cette série.';
      emptyMessage.hidden = false;
      return;
    }
    $('#episode-season-picker').hidden = false;
    selector.hidden = false;
    emptyMessage.hidden = true;
    groups.forEach((group) => {
      const option = document.createElement('option');
      option.value = group.key;
      option.textContent = group.label;
      selector.append(option);
    });
    const rememberedKey = state.seasonBySeries.get(seriesKey(item));
    const selectedGroup = groups.find((group) => group.key === rememberedKey) || groups[0];
    selector.value = selectedGroup.key;
    state.seasonBySeries.set(seriesKey(item), selectedGroup.key);
    renderSelectedSeasonEpisodes(item, selectedGroup.key, groups);
  }

  function showPlayerMessage(message) {
    const element = $('#player-message'); element.textContent = message; element.hidden = false;
  }

  function localStorageForFuse() {
    try { return window.localStorage; } catch (error) { return null; }
  }

  function setFuseFeedback(message, kind = 'info') {
    const element = $('#fuse-mount-status');
    element.textContent = message;
    element.dataset.kind = kind;
  }

  function grantPathForItem(item) {
    const grant = state.grants.find((entry) => entry && entry.grantId === item?.grantId);
    return typeof grant?.path === 'string' ? grant.path : '';
  }

  function updateFusePath() {
    const output = $('#fuse-path-output');
    const copyButton = $('#copy-fuse-path');
    const path = state.activeMedia
      ? window.MediaCenterFuse.buildLocalPath(state.fuseMountRoot, mediaPath(state.activeMedia), grantPathForItem(state.activeMedia))
      : null;
    output.value = path || '';
    copyButton.disabled = !path;
    return path;
  }

  function showCodecFallback() {
    $('#codec-fallback').hidden = false;
    $('#fuse-path-output').hidden = true;
    $('#fuse-path-output-label').hidden = true;
    const mountInput = $('#fuse-mount-root');
    mountInput.value = state.fuseMountRoot;
    if (!state.fuseMountRoot) {
      $('#copy-fuse-path').disabled = true;
      setFuseFeedback(state.fuseStorageNotice || 'Saisissez le chemin absolu du montage Peergos/FUSE, puis enregistrez-le sur cet appareil.', 'info');
      return;
    }
    if (updateFusePath()) {
      setFuseFeedback('Le chemin local du média est prêt à être copié.', 'success');
    } else {
      setFuseFeedback('Le chemin du montage ou le chemin relatif du média n’est pas valide; la copie reste désactivée.', 'error');
    }
  }

  function handleFuseMountInput() {
    const mountInput = $('#fuse-mount-root');
    const candidate = normalizeMountRoot(mountInput.value);
    const copyButton = $('#copy-fuse-path');
    const output = $('#fuse-path-output');
    output.value = '';
    if (!candidate) {
      copyButton.disabled = true;
      setFuseFeedback('Saisissez un chemin absolu sans segments « . » ou « .. » ni caractères de contrôle.', 'error');
      return;
    }
    if (candidate !== state.fuseMountRoot) {
      copyButton.disabled = true;
      setFuseFeedback('Enregistrez ce chemin sur cet appareil pour activer la copie.', 'info');
      return;
    }
    if (updateFusePath()) setFuseFeedback('Le chemin local du média est prêt à être copié.', 'success');
    else setFuseFeedback('Le chemin relatif du média n’est pas valide; la copie reste désactivée.', 'error');
  }

  function saveFuseMountRoot(event) {
    event.preventDefault();
    const result = window.MediaCenterFuse.saveMountRoot($('#fuse-mount-root').value, localStorageForFuse());
    if (!result.ok) {
      $('#copy-fuse-path').disabled = true;
      $('#fuse-path-output').value = '';
      setFuseFeedback('Chemin invalide. Saisissez un chemin absolu de montage sans segments « . » ou « .. ».', 'error');
      return;
    }
    state.fuseMountRoot = result.mountRoot;
    $('#fuse-mount-root').value = result.mountRoot;
    const path = updateFusePath();
    if (result.persisted) {
      setFuseFeedback(path ? 'Chemin enregistré uniquement dans le stockage local de ce navigateur. Le chemin du média est prêt à être copié.' : 'Chemin enregistré localement, mais le chemin relatif du média n’est pas valide.', path ? 'success' : 'error');
    } else {
      setFuseFeedback(path ? 'Stockage local indisponible; le chemin reste utilisé pour cette session seulement.' : 'Stockage local indisponible et chemin relatif du média invalide.', path ? 'info' : 'error');
    }
  }

  async function copyFusePath() {
    const path = updateFusePath();
    if (!path) {
      setFuseFeedback('Enregistrez un point de montage valide pour calculer le chemin local.', 'error');
      return;
    }
    const output = $('#fuse-path-output');
    const outputLabel = $('#fuse-path-output-label');
    let clipboard = null;
    try { clipboard = window.navigator && window.navigator.clipboard; } catch (error) { clipboard = null; }
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(path);
        output.hidden = true;
        outputLabel.hidden = true;
        setFuseFeedback('Chemin copié. Ouvrez-le manuellement dans VLC ou MPV sur le même appareil.', 'success');
        return;
      } catch (error) {
        // Continue with the selectable text field when browser clipboard access is unavailable.
      }
    }
    output.value = path;
    output.hidden = false;
    outputLabel.hidden = false;
    output.focus();
    output.select();
    try { output.setSelectionRange(0, output.value.length); } catch (error) { /* selection is still best-effort */ }
    setFuseFeedback('La copie automatique est indisponible. Le chemin est sélectionné; copiez-le manuellement, puis ouvrez-le dans VLC ou MPV.', 'info');
  }

  function hideCodecFallback() {
    $('#codec-fallback').hidden = true;
    $('#fuse-path-output').hidden = true;
    $('#fuse-path-output-label').hidden = true;
    $('#fuse-path-output').value = '';
    $('#copy-fuse-path').disabled = true;
    setFuseFeedback('');
  }

  function initializeFuseMountRoot() {
    const result = window.MediaCenterFuse.loadMountRoot(localStorageForFuse());
    state.fuseMountRoot = result.mountRoot;
    $('#fuse-mount-root').value = result.mountRoot;
    if (!result.available) state.fuseStorageNotice = 'Le stockage local est indisponible; le chemin ne pourra être conservé que pendant cette session.';
    else if (result.invalidStored) state.fuseStorageNotice = 'Le chemin local enregistré était invalide et n’a pas été chargé.';
  }

  function updateProgressWarning() {
    const banner = $('#progress-state-warning');
    if (!banner) return;
    const message = $('#progress-state-message');
    const retry = $('#retry-progress-state');
    const visible = !state.progressReady || state.progressSaveBlocked || state.progressIdentityUnavailable;
    banner.hidden = !visible;
    if (!visible) return;
    if (state.progressIdentityUnavailable) {
      if (message) message.textContent = 'Certaines clés de reprise isolées ne peuvent pas être créées dans ce navigateur. La lecture reste disponible, mais la progression ne sera pas enregistrée pour les dossiers concernés.';
      if (retry) retry.hidden = true;
      return;
    }
    if (retry) retry.hidden = false;
    if (state.progressSaveBlocked) {
      if (state.progressRetryReadError) {
        if (message) message.textContent = 'La progression distante n’a pas pu être relue avant la nouvelle tentative. Aucun nouvel envoi n’a été fait; vos changements restent en attente. Réessayez la vérification.';
        if (retry) retry.textContent = 'Relire et réessayer';
      } else {
        if (message) message.textContent = 'La progression n’a pas pu être sauvegardée. La lecture reste disponible et les changements locaux sont conservés en mémoire. Réessayez pour vérifier l’état distant puis envoyer la dernière version.';
        if (retry) retry.textContent = 'Vérifier et réessayer';
      }
    } else {
      if (message) message.textContent = 'La progression n’a pas pu être lue. La lecture reste disponible, mais aucune sauvegarde ne sera envoyée avant une nouvelle lecture réussie.';
      if (retry) retry.textContent = 'Réessayer la lecture';
    }
  }

  function isProgressStore(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value)
      && value.items && typeof value.items === 'object' && !Array.isArray(value.items));
  }

  function mergeLocalProgress(remoteProgress, localProgress) {
    const remoteItems = remoteProgress.items || {};
    const mergedItems = { ...remoteItems };
    let localChangeWon = false;
    for (const [key, local] of localProgress) {
      if (!local || typeof local !== 'object' || Array.isArray(local)) continue;
      const remote = remoteItems[key];
      const hasRemoteRecord = Boolean(remote && typeof remote === 'object' && !Array.isArray(remote));
      const remoteCompleted = hasRemoteRecord && remote.completed === true;
      const localCompleted = local.completed === true;
      const remotePosition = hasRemoteRecord && Number.isFinite(remote.positionSeconds) ? remote.positionSeconds : -1;
      const localPosition = Number.isFinite(local.positionSeconds) ? local.positionSeconds : -1;
      const localUpdatedAt = Number.isFinite(local.updatedAt) ? local.updatedAt : -1;
      const remoteUpdatedAt = hasRemoteRecord && Number.isFinite(remote.updatedAt) ? remote.updatedAt : -1;
      const localWins = !hasRemoteRecord || (localCompleted !== remoteCompleted
        ? (localUpdatedAt >= 0 && remoteUpdatedAt >= 0 && localUpdatedAt !== remoteUpdatedAt
          ? localUpdatedAt > remoteUpdatedAt
          : localCompleted)
        : localPosition > remotePosition || (localPosition === remotePosition && localUpdatedAt > remoteUpdatedAt));
      if (localWins) {
        mergedItems[key] = local;
        localChangeWon = true;
      }
    }
    return {
      progress: { ...remoteProgress, items: mergedItems },
      localChangeWon
    };
  }

  async function readProgressStore() {
    if (!state.client || typeof state.client.readData !== 'function') throw new Error('Progress storage is unavailable.');
    const value = await state.client.readData('watch-progress.json');
    if (value !== null && !isProgressStore(value)) throw new Error('Invalid playback progress format');
    return value === null ? { items: {} } : value;
  }

  function reconcileActivePlayerProgress() {
    if (!state.activeMedia) return;
    const saved = progressData(state.activeMedia);
    if (!saved || saved.completed || !Number.isFinite(saved.positionSeconds)) return;
    const player = $('#video-player').hidden ? $('#audio-player') : $('#video-player');
    if (!player || !Number.isFinite(player.duration) || saved.positionSeconds >= player.duration - 5) return;
    if (!Number.isFinite(player.currentTime) || saved.positionSeconds > player.currentTime) {
      player.currentTime = saved.positionSeconds;
    }
  }

  async function loadProgress() {
    if (state.progressLoadPromise) return state.progressLoadPromise;
    if (!state.client || typeof state.client.readData !== 'function') {
      state.progressReadError = 'Progress storage is unavailable.';
      state.progressReady = false;
      updateProgressWarning();
      return false;
    }

    const request = (async () => {
      try {
        const remoteProgress = await readProgressStore();
        const localEntries = new Map(state.progressPendingLocal);
        const merged = mergeLocalProgress(remoteProgress, localEntries);
        state.progress = merged.progress;
        markResumeRowDirty(true);
        state.progressPendingLocal.clear();
        state.progressReady = true;
        state.progressSaveBlocked = false;
        state.progressReadError = '';
        state.progressWriteError = '';
        state.progressRetryReadError = '';
        updateProgressWarning();
        if (localEntries.size) {
          reconcileActivePlayerProgress();
          if (merged.localChangeWon) await queueProgressSave();
        }
        return true;
      } catch (error) {
        console.warn('Impossible de charger la progression', error);
        state.progressReadError = 'Progress could not be loaded.';
        state.progressReady = false;
        updateProgressWarning();
        return false;
      }
    })();
    state.progressLoadPromise = request;
    try {
      return await request;
    } finally {
      if (state.progressLoadPromise === request) state.progressLoadPromise = null;
    }
  }

  function queueProgressSave() {
    if (!state.progressReady || !state.client || typeof state.client.writeData !== 'function') return Promise.resolve(false);
    // Progress is persistent state: every update replaces the root/items map and
    // each entry instead of mutating an existing snapshot. Keep that immutable
    // reference until writeData performs its bounded serialization.
    state.progressPendingSnapshot = state.progress;
    if (state.progressSaveBlocked) return Promise.resolve(false);
    if (state.progressSavePump) return state.progressSavePump;

    let pump;
    pump = (async () => {
      while (state.progressPendingSnapshot && state.progressReady && !state.progressSaveBlocked) {
        const snapshot = state.progressPendingSnapshot;
        state.progressPendingSnapshot = null;
        try {
          await state.client.writeData('watch-progress.json', snapshot);
        } catch (error) {
          if (!state.progressPendingSnapshot) state.progressPendingSnapshot = snapshot;
          state.progressSaveBlocked = true;
          state.progressWriteError = 'Progress could not be saved.';
          console.warn('Impossible de sauvegarder la progression', error);
          updateProgressWarning();
          return false;
        }
      }
      if (!state.progressPendingSnapshot && !state.progressSaveBlocked) {
        state.progressWriteError = '';
        updateProgressWarning();
      }
      return !state.progressSaveBlocked;
    })().finally(() => {
      if (state.progressSavePump === pump) state.progressSavePump = null;
      if (state.progressPendingSnapshot && state.progressReady && !state.progressSaveBlocked) void queueProgressSave();
    });
    state.progressSavePump = pump;
    return pump;
  }

  function persistProgress(item, player, completed = false) {
    if (item && directPlaybackUrls.has(item)) return Promise.resolve(false);
    if (!item || !player || !state.client || typeof state.client.writeData !== 'function') return Promise.resolve(false);
    const key = getProgressStorageKey(item);
    if (!key) {
      state.progressIdentityUnavailable = true;
      updateProgressWarning();
      return Promise.resolve(false);
    }
    if (!Number.isFinite(player.currentTime)) return Promise.resolve(false);
    const entry = {
      positionSeconds: completed ? 0 : Math.floor(player.currentTime),
      durationSeconds: Number.isFinite(player.duration) ? Math.floor(player.duration) : 0,
      updatedAt: Date.now(),
      completed: Boolean(completed)
    };
    const previous = state.progress.items || {};
    state.progress = { ...state.progress, items: { ...previous, [key]: entry } };
    markResumeRowDirty();
    if (!state.progressReady) {
      state.progressPendingLocal.set(key, entry);
      return Promise.resolve(false);
    }
    return queueProgressSave();
  }

  function captureActiveProgress() {
    if (!state.activeMedia || !state.playerPlaybackStarted) return;
    const player = $('#video-player').hidden ? $('#audio-player') : $('#video-player');
    const key = getProgressStorageKey(state.activeMedia);
    const pending = key && state.progressPendingLocal.get(key);
    const completed = Boolean(player.ended || (pending && pending.completed && player.ended !== false));
    persistProgress(state.activeMedia, player, completed);
  }

  async function retryProgressState() {
    if (state.progressRetryPromise) return state.progressRetryPromise;
    if (!state.progressReady) {
      if (state.activeMedia) captureActiveProgress();
      return loadProgress();
    }
    if (!state.progressSaveBlocked) return true;

    const retry = (async () => {
      captureActiveProgress();
      try {
        const remoteProgress = await readProgressStore();
        const localEntries = new Map(Object.entries((state.progress && state.progress.items) || {}));
        const merged = mergeLocalProgress(remoteProgress, localEntries);
        state.progress = merged.progress;
        markResumeRowDirty(true);
        state.progressPendingSnapshot = state.progress;
        state.progressRetryReadError = '';
        state.progressReadError = '';
        state.progressWriteError = '';
        reconcileActivePlayerProgress();
        state.progressSaveBlocked = false;
        updateProgressWarning();
        return queueProgressSave();
      } catch (error) {
        console.warn('Impossible de relire la progression avant une nouvelle sauvegarde', error);
        state.progressRetryReadError = 'Progress could not be reloaded before retrying the save.';
        state.progressPendingSnapshot = state.progress;
        state.progressSaveBlocked = true;
        updateProgressWarning();
        return false;
      }
    })();
    state.progressRetryPromise = retry;
    try {
      return await retry;
    } finally {
      if (state.progressRetryPromise === retry) state.progressRetryPromise = null;
    }
  }

  function setVideoFit(mode) {
    if (mode !== 'contain' && mode !== 'cover') return;
    $('#player-stage').dataset.videoFit = mode;
    $('#video-fit-contain').setAttribute('aria-pressed', String(mode === 'contain'));
    $('#video-fit-cover').setAttribute('aria-pressed', String(mode === 'cover'));
  }

  function openPlayer(item) {
    if (!item) return;
    const path = mediaPath(item);
    const url = safeFileUrl(item, path);
    if (!url) { showStatus('Ce média ne dispose pas d’une URL de lecture dans le dossier accordé.', 'error'); return; }
    resetCastSession('', true);
    if (state.activeMedia && state.playerPlaybackStarted) captureActiveProgress();
    if (state.progressTimer !== null) {
      window.clearInterval(state.progressTimer);
      state.progressTimer = null;
    }
    const playerSessionId = ++state.playerSessionId;
    state.playerPlaybackStarted = false;
    let playbackStarted = false;
    state.playerReturnView = state.activeView === 'player' ? state.playerReturnView : state.activeView;
    state.activeMedia = item;
    $('#player-title').textContent = mediaTitle(item);
    $('#player-subtitle').textContent = metaLine(item);
    $('#player-type').textContent = normalizeType(item) === 'music' ? 'LECTURE AUDIO' : 'LECTURE VIDÉO';
    const extension = extensionOf(path);
    const isAudio = fileKinds.audio.has(extension) || normalizeType(item) === 'music';
    const video = $('#video-player');
    const audio = $('#audio-player');
    const stage = $('#player-stage');
    stage.dataset.mediaKind = isAudio ? 'audio' : 'video';
    stage.style.removeProperty('--video-ratio');
    $('#player-fit-controls').hidden = isAudio;
    video.pause(); audio.pause();
    video.removeAttribute('src');
    audio.removeAttribute('src');
    video.querySelectorAll('track').forEach((track) => track.remove());
    const player = isAudio ? audio : video;
    const other = isAudio ? video : audio;
    other.hidden = true;
    other.load();
    player.hidden = false;
    const castUnavailable = castSupport(player);
    $('#player-cast').disabled = Boolean(castUnavailable);
    $('#player-cast-help').textContent = castUnavailable
      ? castUnavailable + ' La lecture locale reste disponible.'
      : 'Appairez un navigateur compatible sur le même réseau. Aucun grant ni URL privée n’est transmis. La lecture locale reste disponible.';
    hideCodecFallback();
    if (!isAudio) {
      (item.subtitles || []).forEach((subtitle, index) => {
        const subtitlePath = typeof subtitle === 'string' ? subtitle : subtitle.path || subtitle.file;
        const subtitleUrl = safeFileUrl(item, subtitlePath);
        if (!subtitleUrl) return;
        const track = document.createElement('track');
        track.kind = 'subtitles';
        track.srclang = (subtitle.lang || 'fr').slice(0, 8);
        track.label = subtitle.label || subtitle.lang || `Sous-titres ${index + 1}`;
        track.src = subtitleUrl;
        if (index === 0) track.default = true;
        player.append(track);
      });
    }
    showPlayerMessage('Chargement du média…');
    const isCurrentPlayerSession = () => (
      state.playerSessionId === playerSessionId
      && state.activeMedia === item
      && player === (video.hidden ? audio : video)
    );
    const showPlayRejection = (error) => {
      if (
        !error
        || error.name !== 'NotAllowedError'
        || !isCurrentPlayerSession()
        || state.activeView !== 'player'
      ) return;
      showPlayerMessage('Appuyez sur Lecture dans le lecteur pour démarrer la lecture.');
    };
    const updateVideoRatio = () => {
      if (isAudio || !isCurrentPlayerSession()) return;
      const { videoWidth, videoHeight } = video;
      if (Number.isFinite(videoWidth) && Number.isFinite(videoHeight) && videoWidth > 0 && videoHeight > 0) {
        stage.style.setProperty('--video-ratio', String(videoWidth / videoHeight));
      }
    };
    video.onresize = updateVideoRatio;
    player.onloadedmetadata = () => {
      if (!isCurrentPlayerSession()) return;
      updateVideoRatio();
      const saved = progressData(item);
      if (state.progressReady && saved && saved.positionSeconds > 0 && saved.durationSeconds && saved.positionSeconds < saved.durationSeconds - 5) player.currentTime = saved.positionSeconds;
      $('#player-message').hidden = true;
      hideCodecFallback();
      try {
        const playResult = player.play();
        if (playResult && typeof playResult.catch === 'function') playResult.catch(showPlayRejection);
      } catch (error) {
        showPlayRejection(error);
      }
    };
    player.onerror = () => {
      if (!isCurrentPlayerSession() || state.activeView !== 'player') return;
      if (castSource) resetCastSession('La diffusion a été arrêtée à la suite d’une erreur de lecture.');
      if (state.progressTimer !== null) {
        window.clearInterval(state.progressTimer);
        state.progressTimer = null;
      }
      const errorCode = player.error ? player.error.code : null;
      const details = window.MediaCenterPlayback.errorDetails(errorCode);
      showPlayerMessage(details.message);
      if (details.showFallback) showCodecFallback();
      else hideCodecFallback();
      if (!state.client || typeof state.client.probeFile !== 'function') return;
      // A late diagnostic must not overwrite a newer playback session.
      Promise.resolve().then(() => state.client.probeFile(url)).then((status) => {
        if (!isCurrentPlayerSession() || state.activeView !== 'player') return;
        if ([401, 403, 404, 503].includes(status)) {
          hideCodecFallback();
          const message = status === 401 || status === 403
            ? 'Peergos refuse l’accès au média. Vérifiez le dossier autorisé et réessayez.'
            : status === 404
              ? 'Peergos ne retrouve pas ce média. Vérifiez le fichier et l’accès au dossier, puis actualisez la bibliothèque.'
              : 'Le service de lecture Peergos se reconnecte. Réessayez dans quelques instants.';
          showPlayerMessage(message);
        }
      }).catch(() => { /* Keep the original media error if the probe fails. */ });
    };
    player.onplay = () => {
      if (!isCurrentPlayerSession()) return;
      playbackStarted = true;
      state.playerPlaybackStarted = true;
      $('#player-message').hidden = true;
      hideCodecFallback();
      if (!directPlaybackUrls.has(item) && state.progressTimer === null) {
        state.progressTimer = window.setInterval(() => {
          if (isCurrentPlayerSession() && playbackStarted) persistProgress(item, player);
        }, 15000);
      }
    };
    player.onpause = () => {
      if (isCurrentPlayerSession() && playbackStarted) persistProgress(item, player);
    };
    player.onended = () => {
      if (isCurrentPlayerSession() && castSource) resetCastSession('Diffusion terminée avec la lecture locale.');
      if (isCurrentPlayerSession() && playbackStarted) persistProgress(item, player, true);
    };
    player.ontimeupdate = () => {
      if (isCurrentPlayerSession() && playbackStarted && player.currentTime > 0 && (!state.lastSavedAt || Date.now() - state.lastSavedAt >= 15000)) {
        state.lastSavedAt = Date.now();
        persistProgress(item, player);
      }
    };
    setView('player');
    focusViewStart('player');
    player.src = url;
  }

  async function loadCatalogCache() {
    try {
      const cached = await state.client.readData('catalog.json');
      const cachedItems = Array.isArray(cached) ? cached : Array.isArray(cached?.items) ? cached.items : [];
      const validIds = new Set(activeGrants().map((grant) => grant.grantId));
      // Cache entries are only useful while their own folder capability is still active.
      state.items = cachedItems.filter((item) => item && item.grantId && validIds.has(item.grantId));
      // A cached grant list can be stale or incomplete; only a fresh full scan
      // proves coverage when more than one grant is active.
      state.catalogCoversActiveGrants = false;
      await prepareProgressKeys(state.items);
      return state.items.length > 0;
    } catch (error) {
      // Keep the last complete catalogue visible after a transient or oversized
      // cache response, but never retain records for grants that are no longer active.
      const validIds = new Set(activeGrants().map((grant) => grant.grantId));
      state.items = state.items.filter((item) => item && validIds.has(item.grantId));
      state.catalogCoversActiveGrants = false;
      await prepareProgressKeys(state.items);
      return state.items.length > 0;
    }
  }

  async function refreshGrants() {
    if (typeof state.client.listGrants === 'function') {
      const result = await state.client.listGrants();
      state.grants = Array.isArray(result) ? result : [];
    }
    updateGrantSummary();
  }

  async function chooseFolder() {
    if (state.uploadQueue && state.uploadQueue.getState().running) {
      showStatus('Attendez la pause ou la fin de la file d’import avant de lancer un scan.', 'info');
      return;
    }
    try {
      showStatus('Choisissez le dossier que Media Center pourra lire.', 'loading');
      const grant = await state.client.requestGrant({ persist: true });
      if (!grant || !grant.grantId || grant.stale) {
        hideStatus();
        return;
      }
      state.grants = [...state.grants.filter((entry) => entry.grantId !== grant.grantId), grant];
      state.catalogCoversActiveGrants = false;
      updateGrantSummary();
      await scanLibrary();
    } catch (error) {
      showStatus(error.message || 'Le choix du dossier a échoué.', 'error');
    }
  }

  function saveCatalogSnapshot(snapshot = null) {
    if (snapshot !== null && snapshot !== undefined) {
      if (!snapshot || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.grantIds)) {
        state.catalogSaveBlocked = true;
        state.catalogSaveError = 'Le catalogue n’a pas pu être préparé pour sa sauvegarde.';
        updateCatalogSaveWarning();
        return Promise.resolve(false);
      }
      // The scanner replaces state.items instead of mutating its array, so this
      // stable document can share the items reference without copying the catalog.
      state.catalogSavePendingSnapshot = Object.freeze({
        items: snapshot.items,
        grantIds: Object.freeze(snapshot.grantIds.slice()),
        scannedAt: snapshot.scannedAt
      });
    }
    if (!state.catalogSavePendingSnapshot) return Promise.resolve(false);
    if (state.catalogSavePromise) return state.catalogSavePromise;
    if (!state.client || typeof state.client.writeData !== 'function') {
      state.catalogSaveBlocked = true;
      state.catalogSaveError = 'Scan terminé — cache catalogue non sauvegardé. Le stockage est indisponible; réessayez sans relancer le scan.';
      updateCatalogSaveWarning();
      return Promise.resolve(false);
    }

    let request;
    request = (async () => {
      while (state.catalogSavePendingSnapshot) {
        const snapshotToWrite = state.catalogSavePendingSnapshot;
        try {
          await state.client.writeData('catalog.json', snapshotToWrite);
        } catch (error) {
          state.catalogSaveBlocked = true;
          state.catalogSaveError = 'Scan terminé — cache catalogue non sauvegardé. Les résultats restent affichés; réessayez sans relancer le scan.';
          console.warn('Impossible de sauvegarder le catalogue', error);
          updateCatalogSaveWarning();
          return false;
        }
        if (state.catalogSavePendingSnapshot === snapshotToWrite) {
          state.catalogSavePendingSnapshot = null;
        }
      }
      state.catalogSaveBlocked = false;
      state.catalogSaveError = '';
      updateCatalogSaveWarning();
      return true;
    })().finally(() => {
      if (state.catalogSavePromise === request) state.catalogSavePromise = null;
      updateCatalogSaveWarning();
      if (state.catalogSavePendingSnapshot && !state.catalogSaveBlocked) {
        void saveCatalogSnapshot();
      }
    });
    state.catalogSavePromise = request;
    updateCatalogSaveWarning();
    return request;
  }

  function retryCatalogSave() {
    if (state.scanningLibrary || !state.catalogSavePendingSnapshot) return Promise.resolve(false);
    if (state.catalogSavePromise) return state.catalogSavePromise;
    return saveCatalogSnapshot();
  }

  async function scanLibrary() {
    if (state.uploadQueue && state.uploadQueue.getState().running) {
      showStatus('La bibliothèque ne peut pas être scannée pendant un transfert.', 'info');
      return;
    }
    if (state.scanningLibrary) return;
    if (state.catalogSavePromise) {
      showStatus('Attendez la fin de la sauvegarde du catalogue avant de lancer un nouveau scan.', 'info');
      return;
    }
    if (!state.client || !window.MediaScanner || typeof window.MediaScanner.scan !== 'function') {
      showStatus('Le scanner de bibliothèque n’est pas disponible.', 'error');
      return;
    }
    const grants = activeGrants();
    if (!grants.length) {
      showStatus('Choisissez un dossier avant de lancer le scan.', 'info');
      return;
    }
    state.scanningLibrary = true;
    renderUploadQueue();
    updateCatalogSaveWarning();
    try {
      showStatus('Scan de vos dossiers accordés…', 'loading');
      const result = await window.MediaScanner.scan(state.client, grants);
      const scanned = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : [];
      state.items = preserveMetadataOverrides(scanned, state.items);
      await prepareProgressKeys(state.items);
      state.catalogCoversActiveGrants = activeGrants().every((grant) => grants.some((scanned) => scanned.grantId === grant.grantId));
      renderHome();
      renderLibrary();
      if (!state.progressReady) await loadProgress();
      renderLibrary();
      const saved = await saveCatalogSnapshot({
        items: state.items,
        grantIds: grants.map((grant) => grant.grantId),
        scannedAt: Date.now()
      });
      if (saved) {
        hideStatus();
        if (!state.items.length) showStatus('Scan terminé. Aucun média compatible n’a été trouvé dans les dossiers accordés.', 'info');
      } else {
        showStatus('Scan terminé — cache catalogue non sauvegardé. Réessayez sans relancer le scan.', 'error');
      }
    } catch (error) {
      showStatus(error.message || 'Le scan a échoué. Vérifiez le dossier accordé puis réessayez.', 'error');
    } finally {
      state.scanningLibrary = false;
      updateCatalogSaveWarning();
      renderUploadQueue();
    }
  }

  function formatUploadBytes(value) {
    const bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return Math.round(bytes) + ' o';
    const units = ['Kio', 'Mio', 'Gio', 'Tio'];
    let amount = bytes;
    let unit = -1;
    do {
      amount /= 1024;
      unit += 1;
    } while (amount >= 1024 && unit < units.length - 1);
    return amount.toFixed(amount < 10 ? 1 : 0) + ' ' + units[unit];
  }

  function uploadStatusLabel(status) {
    const labels = {
      queued: 'En attente',
      checking: 'Vérification Peergos…',
      uploading: 'Envoi en cours',
      paused: 'En pause',
      done: 'Terminé',
      duplicate: 'Doublon ignoré',
      rejected: 'Fichier refusé',
      failed: 'Échec',
      'needs-review': 'État distant à vérifier',
      conflict: 'Conflit Peergos'
    };
    return labels[status] || 'État inconnu';
  }

  function uploadSessionHasProgress(manifest) {
    return Boolean(manifest && Array.isArray(manifest.items) && manifest.items.some((item) =>
      !TERMINAL_UPLOAD_STATUSES.has(item.status) && (Number(item.offset) > 0 || Boolean(item.lastAttempt))));
  }

  function uploadRecoveryMessage() {
    if (state.uploadRecoveryBlocked) {
      return 'L’état de reprise enregistré est illisible ou incomplet. Aucun upload ne démarrera et il ne sera pas remplacé automatiquement. Effacez explicitement la file enregistrée pour repartir.';
    }
    if (state.uploadDestinationMismatch) {
      return 'Le dossier Peergos choisi ne correspond pas à celui de la file enregistrée. Aucun transfert ne démarrera; réautorisez le dossier d’origine ou effacez explicitement cette file.';
    }
    if (state.uploadSourceFeedback) return state.uploadSourceFeedback;
    if (state.uploadRecoveryLoaded) {
      const items = state.uploadQueue ? state.uploadQueue.getItems() : [];
      const actionableItems = items.filter((item) => !TERMINAL_UPLOAD_STATUSES.has(item.status));
      if (!actionableItems.length) return 'L’inventaire restauré ne contient aucun transfert à reprendre. L’état reste dans cet onglet jusqu’à ce que vous l’effaciez explicitement.';
      const missingSources = items.filter((item) => !TERMINAL_UPLOAD_STATUSES.has(item.status) && item.sourceAttached === false).length;
      if (missingSources) {
        return `File restaurée pour cet onglet : ${items.length} entrée(s). Resélectionnez explicitement le même dossier local pour associer les sources (${missingSources} à retrouver). Aucun transfert ne démarre automatiquement.`;
      }
      const needsRemoteVerification = items.some((item) => !TERMINAL_UPLOAD_STATUSES.has(item.status)
        && (item.requiresRemoteVerification === true || Number(item.offset) > 0));
      if (!state.uploadGrant) {
        if (needsRemoteVerification) {
          return 'Choisissez à nouveau le dossier de destination Peergos, puis utilisez « Vérifier et réessayer » pour contrôler l’état incertain (y compris une première tentative restée à 0) avant tout nouvel envoi.';
        }
        return 'Les sources correspondent à la file restaurée. Choisissez à nouveau le dossier de destination Peergos; aucune reprise ne démarre automatiquement.';
      }
      const uncertainFirstAttempt = items.some((item) =>
        item.requiresRemoteVerification === true && Number(item.offset) === 0 && !TERMINAL_UPLOAD_STATUSES.has(item.status));
      if (uncertainFirstAttempt) {
        return 'Une première tentative peut avoir atteint Peergos même si la progression reste à 0. Utilisez « Vérifier et réessayer » pour contrôler l’état distant avant tout nouvel envoi.';
      }
      const pendingVerification = items.some((item) =>
        !TERMINAL_UPLOAD_STATUSES.has(item.status)
        && (item.requiresRemoteVerification === true || Number(item.offset) > 0));
      if (pendingVerification) {
        return 'La destination et les sources ont été réautorisées. Pour chaque fichier partiel, utilisez « Vérifier et réessayer » : le dernier bloc distant sera comparé avant tout append.';
      }
      return 'La file de cet onglet a été restaurée. Vérifiez-la puis démarrez explicitement le transfert.';
    }
    if (state.uploadPersistenceWarning) return state.uploadPersistenceWarning;
    return '';
  }

  function renderUploadRecoveryStatus() {
    const node = $('#upload-recovery-status');
    if (!node) return;
    const baseMessage = uploadRecoveryMessage();
    const message = state.uploadPersistenceWarning && baseMessage && !baseMessage.includes(state.uploadPersistenceWarning)
      ? baseMessage + ' ' + state.uploadPersistenceWarning
      : baseMessage;
    node.textContent = message;
    node.hidden = !message;
    const discard = $('#upload-discard-session');
    if (discard) {
      const hasItems = state.uploadQueue && state.uploadQueue.getItems().length > 0;
      discard.hidden = !state.uploadRecoveryBlocked && !state.uploadRecoveryLoaded && !state.uploadSessionSaved && !hasItems;
      discard.disabled = Boolean(state.uploadQueue && state.uploadQueue.getState().running);
    }
  }

  function persistUploadSessionCheckpoint(_reason, manifest, options) {
    if (state.uploadRecoveryBlocked) return false;
    const itemOnly = Boolean(options && options.itemOnly === true);
    const previousWarning = state.uploadPersistenceWarning;
    const previousSaved = state.uploadSessionSaved;
    const store = state.uploadSessionStore;
    const saveMethod = itemOnly ? store && store.saveItem : store && store.save;
    if (typeof saveMethod !== 'function') {
      state.uploadPersistenceWarning = 'La file continue dans cette page, mais le stockage de reprise est indisponible : un rechargement ne pourra pas être repris de façon garantie.';
      if (!itemOnly) state.uploadSessionSaved = false;
      if (previousWarning !== state.uploadPersistenceWarning || (!itemOnly && previousSaved)) renderUploadRecoveryStatus();
      return false;
    }
    let result;
    let checkpointManifest = null;
    try {
      checkpointManifest = manifest || (state.uploadQueue && typeof state.uploadQueue.getSessionManifest === 'function'
        ? state.uploadQueue.getSessionManifest(state.uploadDestinationFingerprint)
        : null);
      if (!itemOnly && !state.uploadRecoveryLoaded && checkpointManifest && Array.isArray(checkpointManifest.items) && checkpointManifest.items.length === 0) {
        state.uploadPersistenceWarning = '';
        if (previousWarning) renderUploadRecoveryStatus();
        return true;
      }
      result = saveMethod.call(store, checkpointManifest);
    } catch (error) {
      result = { ok: false, reason: 'Le stockage de reprise a refusé la file.' };
    }
    if (!result || result.ok !== true) {
      state.uploadPersistenceWarning = 'La file continue dans cette page, mais sa sauvegarde de reprise a échoué. Un rechargement ne pourra pas être repris de façon garantie.';
      if (!itemOnly) state.uploadSessionSaved = false;
      if (previousWarning !== state.uploadPersistenceWarning || (!itemOnly && previousSaved)) renderUploadRecoveryStatus();
      return false;
    }
    if (itemOnly) {
      if (state.uploadSessionSaved && previousWarning) {
        state.uploadPersistenceWarning = '';
        renderUploadRecoveryStatus();
      }
      return true;
    }
    state.uploadPersistenceWarning = '';
    state.uploadSessionSaved = Boolean(checkpointManifest && Array.isArray(checkpointManifest.items) && checkpointManifest.items.length);
    if (previousWarning || previousSaved !== state.uploadSessionSaved) renderUploadRecoveryStatus();
    return true;
  }

  function createUploadRow(item) {
    const row = document.createElement('li');
    row.className = 'upload-item';
    row.dataset.uploadId = item.id;

    const main = document.createElement('div');
    main.className = 'upload-item-main';
    const path = document.createElement('span');
    path.className = 'upload-item-path';
    const size = document.createElement('span');
    size.className = 'upload-item-size';
    main.append(path, size);

    const progressWrap = document.createElement('div');
    progressWrap.className = 'upload-item-progress-wrap';
    const status = document.createElement('span');
    status.className = 'upload-item-state';
    const progress = document.createElement('progress');
    progress.className = 'upload-item-progress';
    progress.max = 1;
    progress.value = 0;
    const progressText = document.createElement('span');
    progressText.className = 'upload-item-size';
    progressWrap.append(status, progress, progressText);

    const actions = document.createElement('div');
    actions.className = 'upload-item-actions';
    const remove = document.createElement('button');
    remove.className = 'button button-quiet';
    remove.type = 'button';
    remove.dataset.uploadAction = 'remove';
    remove.dataset.uploadId = item.id;
    remove.textContent = 'Retirer';
    const retry = document.createElement('button');
    retry.className = 'button button-quiet';
    retry.type = 'button';
    retry.dataset.uploadAction = 'retry';
    retry.dataset.uploadId = item.id;
    retry.textContent = 'Vérifier et réessayer';
    actions.append(remove, retry);

    const error = document.createElement('p');
    error.className = 'upload-item-error';
    error.hidden = true;
    error.setAttribute('role', 'status');
    row.append(main, progressWrap, actions, error);
    return { row, path, size, status, progress, progressText, remove, retry, error };
  }

  function renderUploadQueue(itemsSnapshot, queueStateSnapshot) {
    if (state.uploadRenderTimer !== null) {
      window.clearTimeout(state.uploadRenderTimer);
      state.uploadRenderTimer = null;
    }
    const queue = state.uploadQueue;
    if (!queue) return;
    state.uploadRenderItems = null;
    state.uploadRenderQueueState = null;
    const items = Array.isArray(itemsSnapshot) ? itemsSnapshot : queue.getItems();
    const queueState = queueStateSnapshot || queue.getState();
    const list = $('#upload-queue');
    const pageCount = Math.max(1, Math.ceil(items.length / UPLOAD_ROWS_PER_PAGE));
    state.uploadPage = Math.min(Math.max(0, state.uploadPage), pageCount - 1);
    const pageStart = state.uploadPage * UPLOAD_ROWS_PER_PAGE;
    const visibleItems = items.slice(pageStart, pageStart + UPLOAD_ROWS_PER_PAGE);
    const visibleIds = new Set(visibleItems.map((item) => item.id));
    const statuses = {
      done: 0,
      queued: 0,
      paused: 0,
      duplicate: 0,
      rejected: 0,
      failed: 0,
      'needs-review': 0,
      conflict: 0,
      checking: 0,
      uploading: 0
    };
    let totalBytes = 0;
    let transferredBytes = 0;
    let hasSuccessfulUpload = false;
    let hasQueuedWork = false;

    let activeItem = null;
    for (const item of items) {
      statuses[item.status] = (statuses[item.status] || 0) + 1;
      if (item.status !== 'duplicate' && item.status !== 'rejected') {
        totalBytes += item.size;
        transferredBytes += item.offset;
      }
      if (item.status === 'done') hasSuccessfulUpload = true;
      if (['queued', 'paused', 'checking', 'uploading'].includes(item.status)) hasQueuedWork = true;
      if (!activeItem && ['checking', 'uploading'].includes(item.status)) activeItem = item;
    }
    state.uploadHasWork = hasQueuedWork;
    state.uploadRunning = Boolean(queueState.running);
    updateUploadVisibility();

    for (let itemIndex = 0; itemIndex < visibleItems.length; itemIndex += 1) {
      const item = visibleItems[itemIndex];
      let parts = uploadRowNodes.get(item.id);
      if (!parts) {
        parts = createUploadRow(item);
        uploadRowNodes.set(item.id, parts);
      }
      if (parts.row.dataset.state !== item.status) parts.row.dataset.state = item.status;
      const pathText = item.relativePath || 'Chemin non valide';
      if (parts.path.textContent !== pathText) parts.path.textContent = pathText;
      const sizeText = formatUploadBytes(item.size);
      if (parts.size.textContent !== sizeText) parts.size.textContent = sizeText;
      const sourceMissing = item.sourceAttached === false && !['done', 'duplicate', 'rejected'].includes(item.status);
      const statusText = sourceMissing ? 'Resélection requise' : uploadStatusLabel(item.status);
      if (parts.status.textContent !== statusText) parts.status.textContent = statusText;
      const progressValue = item.size ? Math.min(item.size, item.offset) : (item.status === 'done' ? 1 : 0);
      if (parts.progress.max !== (item.size || 1)) parts.progress.max = item.size || 1;
      if (parts.progress.value !== progressValue) parts.progress.value = progressValue;
      const progressText = item.size
        ? formatUploadBytes(item.offset) + ' / ' + formatUploadBytes(item.size)
        : (item.status === 'done' ? 'Fichier vide envoyé' : '0 o');
      if (parts.progressText.textContent !== progressText) parts.progressText.textContent = progressText;
      const canRemove = item.status === 'done'
        || (item.offset === 0 && ['queued', 'rejected', 'duplicate', 'failed'].includes(item.status));
      if (parts.remove.hidden !== !canRemove) parts.remove.hidden = !canRemove;
      const removeDisabled = queueState.running && item.status !== 'queued';
      if (parts.remove.disabled !== removeDisabled) parts.remove.disabled = removeDisabled;
      const retryHidden = !['failed', 'needs-review', 'paused'].includes(item.status)
        && !(item.requiresRemoteVerification === true && !TERMINAL_UPLOAD_STATUSES.has(item.status));
      if (parts.retry.hidden !== retryHidden) parts.retry.hidden = retryHidden;
      const retryDisabled = queueState.running || sourceMissing || state.uploadRecoveryBlocked || state.uploadDestinationMismatch || !state.uploadGrant || !state.clientReady;
      if (parts.retry.disabled !== retryDisabled) parts.retry.disabled = retryDisabled;
      const retryText = item.status === 'paused' ? 'Reprendre' : 'Vérifier et réessayer';
      if (parts.retry.textContent !== retryText) parts.retry.textContent = retryText;
      const verificationError = item.requiresRemoteVerification === true && !TERMINAL_UPLOAD_STATUSES.has(item.status)
        ? 'Une première tentative a pu atteindre Peergos même si la progression reste à 0. Vérifiez l’état distant avant tout nouvel envoi.'
        : '';
      const sourceError = sourceMissing
        ? 'Resélectionnez le même fichier : chemin, taille et métadonnées disponibles doivent correspondre.'
        : '';
      const errorText = [item.error, sourceError, verificationError].filter(Boolean).join(' ');
      if (parts.error.textContent !== errorText) parts.error.textContent = errorText;
      if (parts.error.hidden !== !errorText) parts.error.hidden = !errorText;
      if (list.children[itemIndex] !== parts.row) {
        list.insertBefore(parts.row, list.children[itemIndex] || null);
      }
    }

    for (const [id, parts] of uploadRowNodes.entries()) {
      if (!visibleIds.has(id)) {
        parts.row.remove();
        uploadRowNodes.delete(id);
      }
    }
    const completed = statuses.done;
    const considered = items.length - statuses.duplicate - statuses.rejected;
    const total = items.length;
    const progress = $('#upload-total-progress');
    progress.max = totalBytes || 1;
    progress.value = totalBytes
      ? Math.min(totalBytes, transferredBytes)
      : (considered > 0 && completed === considered ? 1 : 0);
    const summary = $('#upload-progress-summary');
    const activeNode = $('#upload-active-item');
    if (activeItem) {
      const activeLabel = activeItem.status === 'checking'
        ? `Vérification de ${activeItem.relativePath} dans Peergos…`
        : `Envoi de ${activeItem.relativePath} · ${formatUploadBytes(activeItem.offset)} / ${formatUploadBytes(activeItem.size)}`;
      activeNode.textContent = activeLabel;
      activeNode.hidden = false;
    } else {
      activeNode.textContent = '';
      activeNode.hidden = true;
    }
    const pageNav = $('#upload-queue-pages');
    const pageLabel = $('#upload-page-label');
    const previousPage = $('#upload-page-prev');
    const nextPage = $('#upload-page-next');
    pageNav.hidden = pageCount <= 1;
    pageLabel.textContent = `Page ${state.uploadPage + 1} sur ${pageCount} · ${items.length} fichiers`;
    previousPage.disabled = state.uploadPage === 0;
    nextPage.disabled = state.uploadPage >= pageCount - 1;
    if (state.uploadPage === 0 && items.length <= UPLOAD_ROWS_PER_PAGE) pageNav.hidden = true;
    const queueNote = $('#upload-queue-note');
    if (queueNote) {
      const coordination = queueState.crossTabLockAvailable
        ? ' Upload et conversion partagent un verrou exclusif Web Locks entre apps et onglets de cette origine dans ce profil; ce verrou ne plafonne pas le RSS du navigateur.'
        : ' Web Locks est indisponible : aucun upload ni traitement média ne démarre afin d’éviter les chevauchements. Utilisez un navigateur compatible avec Web Locks. Aucun plafond RSS du navigateur n’est imposé.';
      const dutyCycleCapPercent = Number.isFinite(queueState.effectiveUploadDutyCyclePercent)
        ? Math.min(30, Math.max(1, queueState.effectiveUploadDutyCyclePercent))
        : 30;
      const chunkSizeCeiling = Number.isFinite(queueState.chunkSizeCeiling)
        ? queueState.chunkSizeCeiling
        : queueState.chunkSize;
      const note = `Limites de la file : ${queueState.maxFiles} entrées, ${formatUploadBytes(queueState.maxBytes)} au total, un transfert à la fois ; bloc courant ${formatUploadBytes(queueState.chunkSize)}, plafond selon l’appareil et la configuration ${formatUploadBytes(chunkSizeCeiling)} (maximum absolu : 1 Mio). Les indications de l’appareil sont approximatives et ne mesurent pas la mémoire disponible. Une attente coopérative peut suivre la préparation synchrone d’un bloc. Le temps réseau déjà écoulé est déduit de l’attente cible, limitée à 25 ms. La cible de temps de préparation est de ${dutyCycleCapPercent.toFixed(1)} % au plus et ne constitue pas un quota CPU. Les retards de timers ne réduisent pas la taille des blocs. La progression avance seulement après confirmation du bloc. La pause ou l’arrêt attend la fin de la requête en cours puis interrompt l’attente de régulation ; la navigation via le menu attend le fichier actif. La progression est actualisée au plus chaque seconde ; 100 lignes sont affichées par page. Une liste limitée de métadonnées peut être restaurée après rechargement dans le même onglet. La resélection des sources et la réautorisation de la destination restent obligatoires ; un offset partiel doit être vérifié à distance et aucun transfert ne reprend automatiquement. La fermeture de l’onglet efface cet état.${coordination}`;
      if (queueNote.textContent !== note) queueNote.textContent = note;
    }
    if (!items.length) {
      summary.textContent = 'La file est vide.';
    } else if (queueState.running) {
      summary.textContent = completed + ' fichier(s) terminé(s) sur ' + total + ' · ' + formatUploadBytes(transferredBytes) + ' / ' + formatUploadBytes(totalBytes) + ' transférés.';
    } else if (queueState.pauseRequested || statuses.paused > 0) {
      summary.textContent = 'File en pause après le bloc en cours · ' + completed + ' terminé(s), ' + statuses.paused + ' en pause.';
    } else {
      summary.textContent = completed + ' terminé(s), ' + statuses.queued + ' en attente, ' + statuses.duplicate + ' doublon(s) ignoré(s), ' + (statuses.failed + statuses['needs-review'] + statuses.conflict + statuses.rejected) + ' erreur(s)/refus.';
    }

    if (hasSuccessfulUpload && !queueState.running && !hasQueuedWork && !state.uploadScanPromptDismissed) {
      state.uploadScanPromptVisible = true;
    }
    const hasRunnableSource = items.some((item) => ['queued', 'paused'].includes(item.status)
      && item.sourceAttached !== false && item.requiresRemoteVerification !== true);
    const hasUnverifiedRemoteState = items.some((item) =>
      item.requiresRemoteVerification === true && !TERMINAL_UPLOAD_STATUSES.has(item.status));
    const canStart = Boolean(state.clientReady && state.uploadGrant) && !state.uploadRecoveryBlocked
      && !state.uploadDestinationMismatch && !hasUnverifiedRemoteState && hasRunnableSource;
    $('#upload-start').disabled = queueState.running || state.scanningLibrary || !canStart;
    $('#upload-start').textContent = statuses.paused > 0 ? 'Reprendre la file' : 'Démarrer la file';
    $('#upload-pause').disabled = !queueState.running;
    $('#upload-stop').disabled = !queueState.running;
    $('#upload-folder-input').disabled = queueState.running || state.scanningLibrary || state.uploadRecoveryBlocked;
    $('#upload-folder-label').setAttribute('aria-disabled', queueState.running || state.scanningLibrary || state.uploadRecoveryBlocked ? 'true' : 'false');
    $('#choose-upload-target').disabled = queueState.running || state.uploadTargetBusy || state.scanningLibrary || state.uploadRecoveryBlocked || !state.clientReady;
    $('#upload-scan-library').hidden = !state.uploadScanPromptVisible || !activeGrants().length;
    $('#upload-scan-library').disabled = state.uploadScanRunning;
    renderUploadRecoveryStatus();
  }

  function scheduleUploadQueueRender(itemsSnapshot, queueStateSnapshot) {
    state.uploadRenderItems = Array.isArray(itemsSnapshot) ? itemsSnapshot : null;
    state.uploadRenderQueueState = queueStateSnapshot || null;
    if (state.uploadRenderTimer !== null) return;
    state.uploadRenderTimer = window.setTimeout(() => {
      state.uploadRenderTimer = null;
      renderUploadQueue(state.uploadRenderItems, state.uploadRenderQueueState);
    }, 250);
  }

  function initializeUploadQueue() {
    const factory = window.MediaUploadQueue;
    if (!factory || typeof factory.createQueue !== 'function') {
      $('#upload-progress-summary').textContent = 'La file d’import locale n’est pas disponible.';
      $('#upload-start').disabled = true;
      return;
    }
    state.uploadQueue = factory.createQueue({
      client: state.client,
      onChange: scheduleUploadQueueRender,
      onCheckpoint: persistUploadSessionCheckpoint,
    });
    state.uploadSessionStore = window.MediaUploadSessionStore || null;
    if (!state.uploadSessionStore || typeof state.uploadSessionStore.load !== 'function') {
      state.uploadPersistenceWarning = 'La file continue dans cette page, mais le stockage de reprise est indisponible : un rechargement ne pourra pas être repris de façon garantie.';
    } else {
      let loaded;
      try {
        loaded = state.uploadSessionStore.load();
      } catch (error) {
        loaded = { status: 'unavailable' };
      }
      if (loaded && loaded.status === 'ready' && loaded.manifest) {
        state.uploadRecoveryManifest = loaded.manifest;
        state.uploadDestinationFingerprint = loaded.manifest.destinationFingerprint || null;
        state.uploadRecoveryLoaded = true;
        const restoreResult = typeof state.uploadQueue.restoreSessionManifest === 'function'
          ? state.uploadQueue.restoreSessionManifest(loaded.manifest)
          : { ok: false, reason: 'La restauration n’est pas disponible.' };
        if (!restoreResult || restoreResult.ok !== true) {
          state.uploadRecoveryLoaded = false;
          state.uploadRecoveryBlocked = true;
          state.uploadPersistenceWarning = restoreResult && restoreResult.reason ? String(restoreResult.reason) : '';
        } else {
          state.uploadSessionSaved = Array.isArray(loaded.manifest.items) && loaded.manifest.items.length > 0;
        }
      } else if (loaded && loaded.status === 'corrupt') {
        state.uploadRecoveryBlocked = true;
        state.uploadPersistenceWarning = loaded.reason ? String(loaded.reason) : '';
      } else if (!loaded || loaded.status === 'unavailable') {
        state.uploadPersistenceWarning = 'Le stockage de reprise est indisponible. La file peut fonctionner dans cette page, mais aucun redémarrage n’est garanti.';
      }
    }
    const navigationGuardFactory = window.MediaCenterNavigationGuard;
    if (navigationGuardFactory && typeof navigationGuardFactory.createUploadNavigationGuard === 'function') {
      window.MediaCenterUploadNavigation = navigationGuardFactory.createUploadNavigationGuard({
        getQueue: () => state.uploadQueue,
        confirm: (message) => window.confirm(message),
        onError: (message) => {
          $('#upload-target-status').textContent = message;
        },
      });
    }
    renderUploadQueue();
  }

  async function chooseUploadDestination() {
    if (state.uploadRecoveryBlocked) {
      $('#upload-target-status').textContent = 'Effacez explicitement l’état de reprise invalide avant de choisir une destination.';
      return;
    }
    if (!state.clientReady) {
      $('#upload-target-status').textContent = 'La connexion Peergos n’est pas prête.';
      return;
    }
    if (!state.client || typeof state.client.requestUploadGrant !== 'function') {
      $('#upload-target-status').textContent = 'Le choix d’un dossier Peergos inscriptible n’est pas disponible.';
      return;
    }
    if (state.uploadTargetBusy) return;
    state.uploadTargetBusy = true;
    state.uploadGrant = null;
    $('#upload-target-status').textContent = 'Choisissez un dossier et accordez l’écriture dans la fenêtre Peergos.';
    renderUploadQueue();
    try {
      const grant = await state.client.requestUploadGrant();
      if (!grant) {
        $('#upload-target-status').textContent = 'Choix du dossier annulé.';
        return;
      }
      if (grant.write !== true || grant.stale !== false) {
        throw new Error('Peergos n’a pas confirmé un grant d’écriture actif. Aucun fichier ne sera téléversé.');
      }
      let fingerprint = null;
      if (state.uploadSessionStore && typeof state.uploadSessionStore.fingerprintGrantId === 'function') {
        try { fingerprint = await state.uploadSessionStore.fingerprintGrantId(grant.grantId); } catch (error) { fingerprint = null; }
      }
      const confirmFingerprint = state.uploadQueue && state.uploadQueue.confirmDestinationFingerprint;
      const currentManifest = state.uploadQueue && typeof state.uploadQueue.getSessionManifest === 'function'
        ? state.uploadQueue.getSessionManifest(state.uploadDestinationFingerprint)
        : state.uploadRecoveryManifest;
      const accepted = typeof confirmFingerprint === 'function'
        ? confirmFingerprint.call(state.uploadQueue, fingerprint) === true
        : !state.uploadRecoveryLoaded && !uploadSessionHasProgress(currentManifest);
      if (!accepted) {
        state.uploadGrant = null;
        state.uploadDestinationMismatch = true;
        $('#upload-target-status').textContent = 'Le dossier choisi ne correspond pas à la destination enregistrée, ou son identité ne peut pas être vérifiée. Aucun transfert ne démarrera.';
        return;
      }
      state.uploadDestinationMismatch = false;
      state.uploadDestinationFingerprint = fingerprint;
      state.uploadGrant = grant;
      if (!fingerprint) {
        state.uploadPersistenceWarning = 'La destination ne peut pas être empreintée dans ce navigateur. La file courante peut continuer, mais sa reprise après rechargement n’est pas garantie.';
      }
      const destination = typeof grant.path === 'string' && grant.path ? grant.path : 'Dossier choisi';
      const persistence = grant.persist === true ? 'Peergos a aussi confirmé la persistance du grant.' : 'Le grant temporaire expirera à la fermeture de cette app.';
      $('#upload-target-status').textContent = destination + ' · écriture autorisée · ' + persistence;
    } catch (error) {
      $('#upload-target-status').textContent = error.message || 'Le choix du dossier inscriptible a échoué.';
    } finally {
      state.uploadTargetBusy = false;
      renderUploadQueue();
    }
  }

  function handleUploadFolderSelection(event) {
    const input = event.currentTarget;
    const files = input.files || [];
    if (!state.uploadQueue) {
      input.value = '';
      $('#upload-selection-summary').textContent = 'La file d’import locale n’est pas disponible.';
      return;
    }
    if (state.uploadRecoveryBlocked) {
      input.value = '';
      $('#upload-selection-summary').textContent = 'Effacez explicitement l’état de reprise invalide avant de choisir des sources.';
      return;
    }
    if (!files.length) {
      input.value = '';
      $('#upload-selection-summary').textContent = 'Aucun fichier sélectionné.';
      return;
    }
    state.uploadScanPromptVisible = false;
    state.uploadScanPromptDismissed = false;
    if (state.uploadRecoveryLoaded) {
      if (typeof state.uploadQueue.attachReselectedFiles !== 'function') {
        $('#upload-selection-summary').textContent = 'La vérification des sources restaurées n’est pas disponible. Aucun transfert ne démarrera.';
        input.value = '';
        return;
      }
      const result = state.uploadQueue.attachReselectedFiles(files) || {};
      const matched = Number(result.matched) || 0;
      const missing = Number(result.missing) || 0;
      const mismatched = Number(result.mismatched) || 0;
      const ambiguous = Number(result.ambiguous) || 0;
      const extras = Number(result.extras) || 0;
      state.uploadSourceFeedback = missing || mismatched || ambiguous || extras
        ? `Sources associées : ${matched}. ${missing} manquante(s), ${mismatched} métadonnée(s) différente(s), ${ambiguous} ambiguë(s); ${extras} fichier(s) supplémentaire(s) ignoré(s). Aucun fichier différent ne sera envoyé.`
        : '';
      input.value = '';
      $('#upload-selection-summary').textContent = missing || mismatched || ambiguous || extras
        ? (missing || mismatched || ambiguous
          ? 'Certaines sources ne correspondent pas exactement. Aucun fichier supplémentaire n’a été ajouté.'
          : `${matched} source(s) de la file restaurée associée(s); ${extras} fichier(s) supplémentaire(s) ignoré(s).`)
        : `${matched} source(s) de la file restaurée ont été associées. Vérifiez la destination avant toute reprise.`;
      renderUploadQueue();
      return;
    }
    const added = state.uploadQueue.enqueue(files);
    input.value = '';
    const accepted = added.filter((item) => item.status === 'queued').length;
    const duplicates = added.filter((item) => item.status === 'duplicate').length;
    const rejected = added.filter((item) => item.status === 'rejected').length;
    const limitInfo = added.limitInfo || {};
    const limitMessage = [];
    if (limitInfo.rejectedByByteLimit) limitMessage.push(limitInfo.rejectedByByteLimit + ' fichier(s) refusé(s) car le plafond cumulatif de ' + formatUploadBytes(limitInfo.maxBytes) + ' serait dépassé');
    if (limitInfo.omittedByFileLimit) limitMessage.push(limitInfo.omittedByFileLimit + ' fichier(s) non ajouté(s), la limite de ' + limitInfo.maxFiles + ' entrées est atteinte');
    $('#upload-selection-summary').textContent = added.length + ' entrée(s) ajoutée(s) · ' + accepted + ' prête(s), ' + duplicates + ' doublon(s), ' + rejected + ' refusée(s).' + (limitMessage.length ? ' ' + limitMessage.join('. ') + '.' : '');
    renderUploadQueue();
  }

  async function startUploadQueue() {
    if (!state.uploadQueue) return;
    if (state.uploadRecoveryBlocked || state.uploadDestinationMismatch) {
      $('#upload-target-status').textContent = 'Vérifiez ou effacez l’état de reprise avant de démarrer.';
      return;
    }
    if (!state.clientReady) {
      $('#upload-target-status').textContent = 'La connexion Peergos n’est pas prête.';
      return;
    }
    if (!state.uploadGrant || state.uploadGrant.write !== true || state.uploadGrant.stale !== false) {
      $('#upload-target-status').textContent = 'Choisissez un dossier Peergos avec écriture avant de démarrer.';
      return;
    }
    const missingSources = state.uploadQueue.getItems().some((item) =>
      !['done', 'duplicate', 'rejected'].includes(item.status) && item.sourceAttached === false);
    if (missingSources) {
      $('#upload-target-status').textContent = 'Resélectionnez explicitement toutes les sources avant de démarrer.';
      return;
    }
    try {
      await state.uploadQueue.start(state.uploadGrant);
    } catch (error) {
      $('#upload-target-status').textContent = error.message || 'La file n’a pas pu démarrer.';
    }
    renderUploadQueue();
  }

  async function retryUploadItem(id) {
    if (!state.uploadQueue) return;
    if (state.uploadRecoveryBlocked || state.uploadDestinationMismatch) {
      $('#upload-target-status').textContent = 'Vérifiez ou effacez l’état de reprise avant de réessayer.';
      return;
    }
    if (!state.clientReady) {
      $('#upload-target-status').textContent = 'La connexion Peergos n’est pas prête.';
      return;
    }
    if (!state.uploadGrant) {
      $('#upload-target-status').textContent = 'Choisissez à nouveau le même dossier Peergos avant de reprendre.';
      return;
    }
    await state.uploadQueue.retry(id, state.uploadGrant);
    renderUploadQueue();
  }

  function discardUploadSession() {
    if (state.uploadQueue && state.uploadQueue.getState().running) {
      $('#upload-target-status').textContent = 'Attendez la fin du bloc actif avant d’effacer cette file.';
      return;
    }
    if (!window.confirm('Effacer la file restaurée et ses métadonnées de reprise pour cet onglet ? Les fichiers Peergos déjà envoyés ne seront pas supprimés.')) return;
    const store = state.uploadSessionStore;
    if (!store || typeof store.clear !== 'function') {
      state.uploadRecoveryBlocked = true;
      state.uploadPersistenceWarning = 'Le stockage de reprise ne peut pas être effacé dans ce navigateur; aucun nouvel upload ne démarrera.';
      renderUploadQueue();
      return;
    }
    let result;
    try { result = store.clear(); } catch (error) { result = { ok: false }; }
    if (!result || result.ok !== true) {
      state.uploadRecoveryBlocked = true;
      state.uploadPersistenceWarning = 'L’état de reprise n’a pas pu être effacé. Aucun upload ne démarrera tant que ce stockage n’est pas nettoyé.';
      renderUploadQueue();
      return;
    }
    if (state.uploadQueue && typeof state.uploadQueue.discardSession === 'function') {
      const discarded = state.uploadQueue.discardSession();
      if (discarded !== true) {
        state.uploadRecoveryBlocked = true;
        state.uploadPersistenceWarning = 'La file en mémoire n’a pas pu être effacée. Rechargez cette page avant de créer une nouvelle file.';
        renderUploadQueue();
        return;
      }
    }
    state.uploadRecoveryLoaded = false;
    state.uploadRecoveryBlocked = false;
    state.uploadRecoveryManifest = null;
    state.uploadDestinationFingerprint = null;
    state.uploadDestinationMismatch = false;
    state.uploadPersistenceWarning = '';
    state.uploadSessionSaved = false;
    state.uploadSourceFeedback = '';
    state.uploadGrant = null;
    $('#upload-target-status').textContent = 'File et état de reprise effacés pour cet onglet.';
    $('#upload-selection-summary').textContent = 'Aucun fichier sélectionné.';
    renderUploadQueue();
  }

  async function scanAfterUpload() {
    if (state.uploadScanRunning) return;
    state.uploadScanPromptDismissed = true;
    state.uploadScanPromptVisible = false;
    state.uploadScanRunning = true;
    renderUploadQueue();
    try {
      await scanLibrary();
    } finally {
      state.uploadScanRunning = false;
      renderUploadQueue();
    }
  }

  function bindEvents() {
    initializeCastControls();
    $('#metadata-batch').addEventListener('toggle', event => {
      if (!event.currentTarget.open) resetMetadataBatch();
    });
    $('#batch-form').addEventListener('submit', searchMetadataBatch);
    $('#batch-cancel').addEventListener('click', () => { if (batchRequest) batchRequest.abort(); });
    $('#batch-apply').addEventListener('click', () => { void applyMetadataBatch(); });
    $('#batch-next').addEventListener('click', () => {
      if ($('#batch-results input:checked')) {
        $('#batch-status').textContent = 'Enregistrez les fiches cochées avant de passer au lot suivant.';
        return;
      }
      batchOffset += BATCH_SIZE;
      batchProposals = [];
      $('#batch-results').replaceChildren();
      $('#batch-apply').disabled = true;
      $('#batch-next').disabled = true;
      $('#batch-status').textContent = 'Lot suivant prêt. Saisissez votre jeton pour lancer la recherche.';
      $('#batch-token').focus();
    });
    $('#upload-activity-open').addEventListener('click', () => {
      setView('home');
      $('#upload-title').focus();
    });
    $$('.nav-link').forEach((button) => button.addEventListener('click', () => {
      const view = button.dataset.view;
      if (view === 'home') { setView('home'); focusViewStart('home'); return; }
      openLibrary(view);
    }));
    $$('[data-view]').filter((button) => !button.classList.contains('nav-link')).forEach((button) => button.addEventListener('click', () => openLibrary(button.dataset.view)));
    $('#scan-button').addEventListener('click', scanLibrary);
    $('#retry-catalog-save').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      if (button.disabled || state.catalogSavePromise || state.scanningLibrary) return;
      button.disabled = true;
      try {
        const saved = await retryCatalogSave();
        if (saved) {
          showStatus('Le catalogue a été sauvegardé sans relancer le scan.', 'success');
        } else if (state.catalogSaveBlocked) {
          showStatus('Nouvelle tentative de sauvegarde échouée; résultats conservés, aucun rescan effectué.', 'error');
        }
      } finally {
        updateCatalogSaveWarning();
      }
    });
    $('#retry-progress-state').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await retryProgressState();
      } finally {
        button.disabled = false;
        updateProgressWarning();
      }
    });
    $('#grant-button').addEventListener('click', chooseFolder);
    $('#choose-upload-target').addEventListener('click', chooseUploadDestination);
    $('#upload-folder-input').addEventListener('change', handleUploadFolderSelection);
    $('#upload-start').addEventListener('click', startUploadQueue);
    $('#upload-pause').addEventListener('click', () => {
      if (state.uploadQueue) state.uploadQueue.pause();
    });
    $('#upload-stop').addEventListener('click', () => {
      if (state.uploadQueue) state.uploadQueue.stopAfterCurrentBlock();
    });
    $('#upload-discard-session').addEventListener('click', discardUploadSession);
    $('#upload-page-prev').addEventListener('click', () => {
      if (state.uploadPage <= 0) return;
      state.uploadPage -= 1;
      renderUploadQueue();
    });
    $('#upload-page-next').addEventListener('click', () => {
      if (!state.uploadQueue) return;
      const pageCount = Math.max(1, Math.ceil(state.uploadQueue.getItems().length / UPLOAD_ROWS_PER_PAGE));
      if (state.uploadPage >= pageCount - 1) return;
      state.uploadPage += 1;
      renderUploadQueue();
    });
    $('#library-page-prev').addEventListener('click', () => {
      if (state.libraryPage <= 1) return;
      state.libraryPage -= 1;
      renderLibrary();
    });
    $('#library-page-next').addEventListener('click', () => {
      state.libraryPage += 1;
      renderLibrary();
    });
    $('#search-page-prev').addEventListener('click', () => {
      if (state.searchPage <= 1) return;
      state.searchPage -= 1;
      renderSearchPage();
    });
    $('#search-page-next').addEventListener('click', () => {
      state.searchPage += 1;
      renderSearchPage();
    });
    $('#upload-queue').addEventListener('click', (event) => {
      const button = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('button[data-upload-action]')
        : null;
      if (!button || !state.uploadQueue) return;
      const action = button.dataset.uploadAction;
      const id = button.dataset.uploadId;
      if (action === 'remove') {
        state.uploadQueue.remove(id);
        renderUploadQueue();
      } else if (action === 'retry') {
        retryUploadItem(id);
      }
    });
    $('#upload-scan-library').addEventListener('click', scanAfterUpload);
    $('#hero-play').addEventListener('click', () => openPlayer(state.heroItem));
    $('#hero-details').addEventListener('click', () => state.heroItem && showDetails(state.heroItem));
    $('#metadata-toggle').addEventListener('click', openMetadataPanel);
    $('#metadata-cancel').addEventListener('click', () => {
      resetMetadataPanel();
      $('#metadata-toggle').focus();
    });
    $('#metadata-search-form').addEventListener('submit', searchMetadata);
    $('#metadata-apply').addEventListener('click', () => { void applyMetadata(); });
    $('#metadata-query').addEventListener('input', () => {
      cancelMetadataRequest();
      metadataCandidate = null;
      $('#metadata-results').replaceChildren();
      $('#metadata-preview').hidden = true;
      $('#metadata-status').textContent = '';
      $('#metadata-search').disabled = false;
    });
    $('#metadata-token').addEventListener('input', () => {
      cancelMetadataRequest();
      metadataCandidate = null;
      $('#metadata-results').replaceChildren();
      $('#metadata-preview').hidden = true;
      $('#metadata-status').textContent = '';
      $('#metadata-search').disabled = false;
    });
    $('#detail-play').addEventListener('click', () => {
      if (!state.selected) return;
      const item = normalizeType(state.selected) === 'series' ? firstPlayableEpisode(state.selected) : state.selected;
      if (item) openPlayer({ ...item, grantId: item.grantId || state.selected.grantId });
    });
    $('#episode-season-select').addEventListener('change', (event) => {
      const item = state.selected;
      if (!item || normalizeType(item) !== 'series') return;
      const selectedKey = event.currentTarget.value;
      state.seasonBySeries.set(seriesKey(item), selectedKey);
      renderSelectedSeasonEpisodes(item, selectedKey);
    });
    $('#detail-close').addEventListener('click', () => {
      setView('home');
      focusViewStart('home');
    });
    $('#detail-back').addEventListener('click', returnFromDetails);
    $('#player-back').addEventListener('click', () => {
      const returnView = state.playerReturnView || 'home';
      setView(returnView);
      focusViewStart(returnView);
    });
    $('#video-fit-contain').addEventListener('click', () => setVideoFit('contain'));
    $('#video-fit-cover').addEventListener('click', () => setVideoFit('cover'));
    $('#fuse-mount-form').addEventListener('submit', saveFuseMountRoot);
    $('#fuse-mount-root').addEventListener('input', handleFuseMountInput);
    $('#copy-fuse-path').addEventListener('click', copyFusePath);
    $('#search-input').addEventListener('input', (event) => {
      if (state.activeView !== 'home') setView('home');
      openSearch(event.target.value);
    });
    $$('.filter-pill').forEach((button) => button.addEventListener('click', () => {
      state.sort = button.dataset.sort;
      state.libraryPage = 1;
      $$('.filter-pill').forEach((pill) => {
        const selected = pill === button;
        pill.classList.toggle('is-active', selected);
        pill.setAttribute('aria-pressed', String(selected));
      });
      renderLibrary();
    }));
    document.addEventListener('keydown', (event) => {
      if (event.key === '/' && document.activeElement !== $('#search-input') && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
        event.preventDefault(); $('#search-input').focus();
      }
      if (event.key === 'Escape' && state.activeView === 'details') returnFromDetails();
    });
    window.addEventListener('pagehide', () => {
      resetCastSession('', true);
      resetMetadataPanel();
      resetMetadataBatch();
      if (state.activeMedia && state.playerPlaybackStarted) {
        persistProgress(state.activeMedia, $('#video-player').hidden ? $('#audio-player') : $('#video-player'));
      }
    });
  }

  async function initialize() {
    setThemeAndLanguage();
    bindEvents();
    initializeFuseMountRoot();
    const clientApi = window.PeergosClient;
    state.client = clientApi || null;
    initializeUploadQueue();
    if (!clientApi || typeof clientApi.init !== 'function') {
      showStatus('API Peergos indisponible. Rechargez l’application ou vérifiez ses fichiers locaux.', 'error');
      renderUploadQueue();
      return;
    }
    try {
      const result = await clientApi.init();
      state.client = clientApi;
      state.clientReady = true;
      renderUploadQueue();
      state.grants = Array.isArray(result?.grants) ? result.grants : [];
      await refreshGrants();
      const contextPath = new URLSearchParams(window.location.search).get('path');
      if (contextPath) {
        renderHome();
        renderLibrary();
        const item = directLaunchItem(contextPath);
        if (!item) {
          showStatus('Media Center ne peut pas ouvrir ce chemin directement. Choisissez un dossier média avec le bouton ＋, puis lancez le scan.', 'info');
          return;
        }
        showStatus('Fichier ouvert depuis Peergos. La progression de cette lecture ne sera pas enregistrée.', 'info');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button';
        button.textContent = 'Lire ce fichier';
        button.addEventListener('click', () => openPlayer(item));
        $('#status-banner').append(button);
        return;
      }
      await loadCatalogCache();
      await loadProgress();
      renderHome();
      renderLibrary();
      if (!activeGrants().length) showStatus('Choisissez un dossier média pour commencer. Peergos vous demandera votre accord.', 'info');
      else if (window.MediaScanner && typeof window.MediaScanner.scan === 'function') await scanLibrary();
      else showStatus('Le scanner de bibliothèque n’est pas disponible.', 'error');
    } catch (error) {
      showStatus(error.message || 'Impossible de se connecter aux API Peergos.', 'error');
      renderUploadQueue();
    }
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
