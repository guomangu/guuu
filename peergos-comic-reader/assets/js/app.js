(() => {
  'use strict';

  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const RESOURCE_BUDGET = window.ComicReaderResourceBudget;
  const RESOURCE_PROFILE = RESOURCE_BUDGET
    ? RESOURCE_BUDGET.profileFromNavigator(window.navigator || (typeof navigator !== 'undefined' ? navigator : {}))
    : null;
  const IMAGE_LIMITS = window.ComicReaderImageLimits;
  const PROGRESS_STORE = window.ComicReaderProgressStore;
  const MAX_PATH_LENGTH = PROGRESS_STORE && PROGRESS_STORE.LIMITS ? PROGRESS_STORE.LIMITS.maxPathLength : 0;
  const progressStore = new PROGRESS_STORE({
    url: `${API}/data/comics-progress.json`,
    fetcher: window.fetch.bind(window)
  });
  const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
  const $ = (selector) => document.querySelector(selector);
  const state = {
    zip: null, archivePath: '', pages: [], index: 0, mode: 'single', direction: 'ltr',
    urls: new Set(), saveTimer: null, scrollTimer: null, renderGeneration: 0,
    archiveLoadGeneration: 0, archiveAbortController: null, verticalWindow: null, verticalObserver: null,
    verticalSettling: Promise.resolve(),
    verticalCandidates: new Map(), verticalSlots: [], actualPageBytes: new Map(), actualExpandedBytes: 0
  };

  function status(message, kind = 'info') { const node = $('#status'); node.textContent = message; node.dataset.kind = kind; }
  function unreadablePageStatus(index) { return `Planche ${index + 1} : image corrompue ou format non pris en charge par ce navigateur.`; }
  function safeAbsolute(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.length > MAX_PATH_LENGTH || path.includes('\\')) throw new TypeError('Chemin Peergos invalide.');
    const parts = path === '/' ? [] : path.slice(1).split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') || /[\u0000-\u001f\u007f]/.test(part))) throw new TypeError('Chemin Peergos invalide.');
    return parts.map(encodeURIComponent).join('/');
  }
  function extension(path) { const name = path.split('/').pop() || ''; return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''; }
  function archiveUrl(path) { return `${API}/${safeAbsolute(path)}`; }

  async function response(url, options = {}) {
    const result = await fetch(url, { credentials: 'same-origin', ...options });
    if (!result.ok) throw new Error(`Peergos a répondu HTTP ${result.status}.`);
    return result;
  }

  async function cancelResponseBody(result) {
    if (!result || !result.body || typeof result.body.cancel !== 'function') return;
    try { await result.body.cancel(); } catch (error) { /* a completed or locked body needs no further cleanup */ }
  }

  async function saveProgress(options = {}) {
    const snapshot = Object.freeze({ path: state.archivePath, page: state.index });
    const quiet = Boolean(options && options.quiet);
    if (!snapshot.path || !state.zip) return;
    try {
      await progressStore.save(snapshot);
      if (!quiet) status(`Page ${snapshot.page + 1} mémorisée dans les données privées de l’application.`, 'success');
    } catch (error) {
      if (!quiet) status('La progression n’a pas pu être enregistrée dans Peergos. Aucune progression existante n’a été remplacée.', 'error');
    }
  }

  function releaseUrl(url) {
    if (!state.urls.delete(url)) return;
    URL.revokeObjectURL(url);
  }
  function revokeUrls() {
    for (const url of state.urls) URL.revokeObjectURL(url);
    state.urls.clear();
  }

  async function pageImage(page, zip = state.zip) {
    const entry = zip.file(page.name);
    if (!entry) throw new Error('Planche absente de l’archive.');
    if (!IMAGE_LIMITS || typeof IMAGE_LIMITS.collectEntry !== 'function') throw new Error('Le contrôle des dimensions d’image est indisponible.');
    const result = await IMAGE_LIMITS.collectEntry(entry, extension(page.name), {
      maxEncodedBytes: RESOURCE_PROFILE.maxImageBytes,
      maxPixels: RESOURCE_PROFILE.maxPixels,
      onBytes(bytesRead) {
        if (zip !== state.zip) throw new Error('La lecture de cette archive a été interrompue.');
        const previous = state.actualPageBytes.get(page.name) || 0;
        const observed = Math.max(previous, bytesRead);
        const additional = observed - previous;
        if (additional > RESOURCE_PROFILE.maxUncompressedBytes - state.actualExpandedBytes) {
          throw new Error(`Les planches dépassent la limite réelle décompressée de ${mib(RESOURCE_PROFILE.maxUncompressedBytes)} Mio pour ce profil.`);
        }
        if (additional) {
          state.actualPageBytes.set(page.name, observed);
          state.actualExpandedBytes += additional;
        }
      }
    });
    const blob = result.blob;
    const url = URL.createObjectURL(blob);
    state.urls.add(url);
    return url;
  }

  function mib(bytes) { return Math.floor(bytes / (1024 * 1024)); }

  function renderResourceProfile() {
    const note = $('#resource-profile');
    if (!note || !RESOURCE_PROFILE) return;
    note.textContent = `Profil ${RESOURCE_PROFILE.label} · archive ${mib(RESOURCE_PROFILE.maxArchiveBytes)} Mio max · extraction ${mib(RESOURCE_PROFILE.maxUncompressedBytes)} Mio max · ${RESOURCE_PROFILE.maxPages} planches max · image ${mib(RESOURCE_PROFILE.maxImageBytes)} Mio / ${Math.round(RESOURCE_PROFILE.maxPixels / 1_000_000)} MP max · fenêtre ${RESOURCE_PROFILE.maxInflight} chargement(s), ${RESOURCE_PROFILE.maxResident} planche(s). Assemblage de l’archive : jusqu’à ${mib(RESOURCE_PROFILE.maxArchiveWorkingBytes)} Mio temporaires. Profil indicatif : les indices navigateur ne mesurent pas la mémoire libre et n’imposent aucun quota au système.`;
  }

  function disposeVertical() {
    if (state.verticalObserver) state.verticalObserver.disconnect();
    state.verticalObserver = null;
    const settling = state.verticalWindow ? state.verticalWindow.dispose() : Promise.resolve();
    state.verticalWindow = null;
    state.verticalCandidates.clear();
    state.verticalSlots = [];
    const stage = $('#reader-stage');
    if (stage) stage.onscroll = null;
    clearTimeout(state.scrollTimer);
    state.scrollTimer = null;
    state.verticalSettling = Promise.all([state.verticalSettling, settling]).then(() => undefined);
    return state.verticalSettling;
  }

  function supportsVertical() {
    return typeof window.IntersectionObserver === 'function' && typeof window.ComicReaderPageWindow === 'function';
  }

  async function loadArchive(path) {
    if (!RESOURCE_BUDGET || typeof RESOURCE_BUDGET.readResponseLimited !== 'function' || !RESOURCE_PROFILE) {
      throw new Error('Le contrôle des ressources du lecteur est indisponible; l’archive n’a pas été chargée.');
    }
    if (!IMAGE_LIMITS || typeof IMAGE_LIMITS.declaredSize !== 'function') throw new Error('Le contrôle des dimensions d’image est indisponible.');
    if (!window.JSZip || typeof window.JSZip.loadAsync !== 'function') throw new Error('JSZip local est introuvable. Vérifiez assets/vendor/jszip.min.js.');
    if (!['cbz', 'zip'].includes(extension(path))) throw new Error('Comics ouvre une archive .cbz ou .zip, pas un dossier. Choisissez une archive avec le sélecteur Peergos.');
    safeAbsolute(path);
    const loadGeneration = ++state.archiveLoadGeneration;
    if (state.archiveAbortController) state.archiveAbortController.abort();
    const requestController = typeof AbortController === 'function' ? new AbortController() : null;
    state.archiveAbortController = requestController;
    clearTimeout(state.saveTimer); state.saveTimer = null;
    const priorProgressSave = state.archivePath && state.zip ? saveProgress({ quiet: true }) : Promise.resolve();
    const priorResourcesSettled = disposeVertical();
    revokeUrls();
    state.zip = null; state.pages = []; state.archivePath = ''; state.index = 0;
    state.actualPageBytes.clear(); state.actualExpandedBytes = 0;
    $('#save-progress').disabled = true;
    $('#book-title').textContent = 'Chargement de l’archive…';
    $('#page-count').textContent = '—';
    await render();
    await priorResourcesSettled;
    await priorProgressSave;
    if (loadGeneration !== state.archiveLoadGeneration) return;
    revokeUrls();
    status('Chargement de l’archive depuis Peergos…');
    let progress = { items: {} };
    let progressError = false;
    try { progress = await progressStore.load(); }
    catch (error) { progressError = true; }
    if (loadGeneration !== state.archiveLoadGeneration) return;
    const requestOptions = requestController ? { signal: requestController.signal } : {};
    let result;
    try { result = await response(archiveUrl(path), requestOptions); }
    catch (error) { if (loadGeneration !== state.archiveLoadGeneration) return; throw error; }
    if ((result.headers.get('Content-Type') || '').toLowerCase().includes('application/json')) {
      await cancelResponseBody(result);
      throw new Error('Ce chemin désigne un dossier. Choisissez une archive avec le sélecteur Peergos.');
    }
    if (loadGeneration !== state.archiveLoadGeneration) { await cancelResponseBody(result); return; }
    let bytes;
    try { bytes = await RESOURCE_BUDGET.readResponseLimited(result, RESOURCE_PROFILE.maxArchiveBytes, { signal: requestController ? requestController.signal : undefined }); }
    catch (error) { if (loadGeneration !== state.archiveLoadGeneration) return; throw error; }
    if (loadGeneration !== state.archiveLoadGeneration) return;
    const zip = await window.JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false });
    if (loadGeneration !== state.archiveLoadGeneration) return;
    state.archiveAbortController = null;
    const pages = Object.values(zip.files).filter((entry) => !entry.dir && IMAGE_EXTENSIONS.has(extension(entry.name)) && !entry.name.split('/').some((part) => part.startsWith('.')));
    pages.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    if (!pages.length) throw new Error('Aucune planche JPG, PNG, WebP ou GIF dans l’archive.');
    if (pages.length > RESOURCE_PROFILE.maxPages) throw new Error(`Archive trop grande pour ce profil : maximum ${RESOURCE_PROFILE.maxPages} planches.`);
    let expanded = 0;
    for (const entry of pages) {
      const size = IMAGE_LIMITS.declaredSize(entry);
      if (size > RESOURCE_PROFILE.maxImageBytes) throw new Error(`Une planche dépasse la limite de ${mib(RESOURCE_PROFILE.maxImageBytes)} Mio par image pour ce profil.`);
      if (size > RESOURCE_PROFILE.maxUncompressedBytes - expanded) throw new Error(`Les planches dépassent la limite décompressée estimée de ${mib(RESOURCE_PROFILE.maxUncompressedBytes)} Mio pour ce profil.`);
      expanded += size;
    }
    disposeVertical();
    revokeUrls();
    state.zip = zip; state.pages = pages; state.archivePath = path;
    if (loadGeneration !== state.archiveLoadGeneration) return;
    const saved = progress.items[path];
    state.index = saved && Number.isInteger(saved.page) ? Math.min(Math.max(0, saved.page), pages.length - 1) : 0;
    $('#book-title').textContent = path.split('/').pop();
    $('#page-count').textContent = `${pages.length} planche(s) · tri alphanumérique`;
    $('#save-progress').disabled = false;
    await render();
    if (loadGeneration === state.archiveLoadGeneration) {
      status(progressError
        ? `Archive ouverte à la page 1. La progression n’a pas pu être lue; elle ne sera pas remplacée par une valeur vide.`
        : `Archive ouverte. Reprise à la page ${state.index + 1} sur ${pages.length}.`);
    }
  }

  function visibleIndices() {
    if (state.mode === 'double') return [state.index, state.index + 1].filter((index) => index < state.pages.length);
    return [state.index];
  }

  function updateVerticalIndex(stage) {
    if (!state.verticalCandidates.size) return;
    const stageTop = stage.getBoundingClientRect().top + (stage.clientTop || 0);
    let closest = -1; let distance = Infinity;
    for (const [index, slot] of state.verticalCandidates) {
      const candidateDistance = Math.abs(slot.getBoundingClientRect().top - stageTop);
      if (candidateDistance < distance) { distance = candidateDistance; closest = index; }
    }
    if (closest >= 0 && closest !== state.index) {
      state.index = closest;
      updateControls();
      clearTimeout(state.saveTimer);
      state.saveTimer = setTimeout(saveProgress, 500);
    }
  }

  function trackVerticalIndex(stage) {
    stage.onscroll = () => {
      clearTimeout(state.scrollTimer);
      state.scrollTimer = setTimeout(() => updateVerticalIndex(stage), 100);
    };
  }

  function makeVerticalSlot(index) {
    const slot = document.createElement('div');
    slot.className = 'vertical-page-slot';
    slot.dataset.pageIndex = String(index);
    slot.setAttribute('aria-label', `Planche ${index + 1}`);
    return slot;
  }

  function renderVertical(stage, renderGeneration) {
    const archive = state.zip;
    const pages = state.pages;
    const slots = pages.map((_, index) => makeVerticalSlot(index));
    state.verticalSlots = slots;
    state.verticalCandidates = new Map();
    const windowed = new window.ComicReaderPageWindow({
      maxInflight: RESOURCE_PROFILE.maxInflight,
      maxResident: RESOURCE_PROFILE.maxResident,
      load: (index) => pageImage(pages[index], archive),
      release: (url, index) => {
        const slot = slots[index];
        if (slot) {
          const image = slot.firstElementChild;
          if (image) image.removeAttribute('src');
          slot.replaceChildren();
          slot.classList.remove('is-loaded', 'is-loading', 'is-error');
        }
        releaseUrl(url);
      },
      onReady: (index, url) => {
        const slot = slots[index];
        if (!slot || state.renderGeneration !== renderGeneration || state.verticalSlots !== slots) { releaseUrl(url); return; }
        const image = document.createElement('img');
        image.className = 'page-image';
        image.alt = `Planche ${index + 1}`;
        image.loading = 'eager';
        image.addEventListener('load', () => {
          if (state.verticalSlots !== slots || !slot.contains(image)) return;
          if (image.naturalWidth > 0 && image.naturalHeight > 0) slot.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`;
          slot.classList.add('is-loaded');
          slot.classList.remove('is-loading');
        }, { once: true });
        image.addEventListener('error', () => {
          if (state.verticalSlots !== slots || !slot.contains(image)) return;
          if (!windowed.fail(index)) {
            image.removeAttribute('src');
            slot.replaceChildren();
            releaseUrl(url);
          }
          slot.classList.add('is-error');
          slot.classList.remove('is-loading', 'is-loaded');
          status(unreadablePageStatus(index), 'error');
        }, { once: true });
        slot.classList.add('is-loading');
        slot.classList.remove('is-error');
        slot.replaceChildren(image);
        image.src = url;
      },
      onError: (index, error) => {
        const slot = slots[index];
        if (slot && state.renderGeneration === renderGeneration && state.verticalSlots === slots) {
          slot.classList.add('is-error');
          slot.classList.remove('is-loading');
          const reason = error && typeof error.message === 'string' ? error.message : 'Impossible de lire la planche.';
          status(`Planche ${index + 1} : ${reason}`, 'error');
        }
      }
    });
    state.verticalWindow = windowed;
    for (const slot of slots) stage.append(slot);
    const resumeSlot = slots[state.index];
    if (resumeSlot) {
      const stageTop = stage.getBoundingClientRect().top + (stage.clientTop || 0);
      stage.scrollTop += resumeSlot.getBoundingClientRect().top - stageTop;
    }
    state.verticalObserver = new window.IntersectionObserver((entries) => {
      if (state.renderGeneration !== renderGeneration || state.verticalWindow !== windowed) return;
      for (const entry of entries) {
        const index = Number(entry.target.dataset.pageIndex);
        if (!Number.isInteger(index)) continue;
        if (entry.isIntersecting) {
          state.verticalCandidates.set(index, entry.target);
          windowed.activate(index);
        } else if (state.verticalCandidates.has(index)) {
          state.verticalCandidates.delete(index);
          windowed.deactivate(index);
        }
      }
      updateVerticalIndex(stage);
    }, { root: stage, rootMargin: '120px 0px', threshold: 0 });
    slots.forEach((slot) => state.verticalObserver.observe(slot));
    trackVerticalIndex(stage);
  }

  async function render() {
    const renderGeneration = ++state.renderGeneration;
    const stage = $('#reader-stage');
    const pendingVerticalLoads = disposeVertical();
    revokeUrls();
    stage.replaceChildren();
    await pendingVerticalLoads;
    if (renderGeneration !== state.renderGeneration) return;
    revokeUrls();
    stage.classList.toggle('spread', state.mode === 'double');
    stage.classList.toggle('vertical', state.mode === 'vertical');
    stage.classList.toggle('rtl', state.direction === 'rtl');
    if (!state.pages.length) {
      const empty = document.createElement('p'); empty.className = 'empty-reader'; empty.textContent = 'Ouvrez une archive pour commencer la lecture.';
      stage.append(empty); updateControls(); return;
    }
    if (state.mode === 'vertical') {
      if (!supportsVertical()) {
        state.mode = 'single'; $('#mode').value = 'single';
        stage.classList.remove('vertical');
        status('Le défilement continu nécessite IntersectionObserver. Le mode Page simple est activé pour garder le chargement borné.');
      } else {
        renderVertical(stage, renderGeneration);
        updateControls();
        return;
      }
    }
    const zip = state.zip;
    let currentIndex = state.index;
    try {
      for (const index of visibleIndices()) {
        currentIndex = index;
        const url = await pageImage(state.pages[index], zip);
        if (renderGeneration !== state.renderGeneration || zip !== state.zip) { releaseUrl(url); return; }
        const image = document.createElement('img'); image.className = 'page-image'; image.alt = `Planche ${index + 1}`; image.loading = 'eager';
        image.addEventListener('error', () => {
          if (renderGeneration !== state.renderGeneration || zip !== state.zip || !stage.contains(image)) return;
          image.removeAttribute('src');
          image.remove();
          releaseUrl(url);
          status(unreadablePageStatus(index), 'error');
        }, { once: true });
        stage.append(image);
        image.src = url;
      }
      updateControls();
    } catch (error) {
      if (renderGeneration === state.renderGeneration) {
        const reason = error && typeof error.message === 'string' ? error.message : 'Impossible de lire la planche.';
        status(`Planche ${currentIndex + 1} : ${reason}`, 'error');
      }
    }
  }

  function updateControls() {
    const count = state.pages.length;
    $('#page-indicator').textContent = count ? `${state.index + 1} / ${count}` : '0 / 0';
    $('#previous').disabled = !count || state.index <= 0;
    $('#next').disabled = !count || state.index >= count - (state.mode === 'double' ? 2 : 1);
  }

  async function move(delta) {
    if (!state.pages.length) return;
    state.index = Math.min(Math.max(0, state.index + delta), state.pages.length - 1);
    if (state.mode === 'vertical') {
      const slot = state.verticalSlots[state.index];
      if (slot) slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else await render();
    updateControls();
    clearTimeout(state.saveTimer); state.saveTimer = setTimeout(saveProgress, 500);
  }

  async function chooseArchive() {
    try {
      const result = await response(`${API}/file-picker/?extension=cbz%2Czip`, { headers: { Accept: 'application/json' } });
      if (!PROGRESS_STORE || typeof PROGRESS_STORE.readJsonResponse !== 'function' || typeof PROGRESS_STORE.validatePickerPaths !== 'function') {
        throw new Error('Le contrôle borné du sélecteur est indisponible.');
      }
      const paths = await PROGRESS_STORE.readJsonResponse(result, {
        maxBytes: PROGRESS_STORE.LIMITS.maxPickerBytes,
        maxDepth: 4,
        maxTokens: PROGRESS_STORE.LIMITS.maxJsonTokens
      });
      PROGRESS_STORE.validatePickerPaths(paths);
      const path = paths[0];
      if (!path) { status('Aucune archive choisie.'); return; }
      await loadArchive(path);
    } catch (error) { status(error.message || 'Impossible d’ouvrir l’archive.', 'error'); }
  }

  async function changeMode() {
    const requested = $('#mode').value;
    if (requested === 'double' && RESOURCE_PROFILE.maxResident < 2) {
      state.mode = 'single';
      $('#mode').value = 'single';
      await render();
      status('Le profil prudent de cet appareil garde au plus une planche résidente; le mode Double-page en garderait deux. Le mode Page simple est activé.');
      return;
    }
    if (requested === 'vertical' && !supportsVertical()) {
      state.mode = 'single';
      $('#mode').value = 'single';
      await render();
      status('Le défilement continu nécessite IntersectionObserver. Le mode Page simple est activé; aucun chargement massif ne sera lancé.', 'error');
      return;
    }
    state.mode = requested;
    render();
  }

  function bind() {
    $('#open-archive').addEventListener('click', chooseArchive);
    $('#save-progress').addEventListener('click', saveProgress);
    $('#previous').addEventListener('click', () => move(state.mode === 'double' ? -2 : -1));
    $('#next').addEventListener('click', () => move(state.mode === 'double' ? 2 : 1));
    $('#mode').addEventListener('change', changeMode);
    $('#direction').addEventListener('change', async () => { state.direction = $('#direction').value; await render(); });
    window.addEventListener('pagehide', () => {
      if (state.zip) saveProgress();
      disposeVertical();
      revokeUrls();
    });
    window.addEventListener('pageshow', (event) => {
      if (event.persisted && state.zip && state.mode === 'vertical') render();
    });
  }

  async function initialize() {
    const params = new URLSearchParams(location.search);
    document.documentElement.lang = params.get('lang') || navigator.language || 'fr';
    renderResourceProfile();
    const restoredMode = $('#mode').value;
    const limitedDoubleMode = restoredMode === 'double' && RESOURCE_PROFILE && RESOURCE_PROFILE.maxResident < 2;
    state.mode = limitedDoubleMode ? 'single' : restoredMode;
    if (limitedDoubleMode) $('#mode').value = 'single';
    bind();
    const path = params.get('path');
    let initialLoadError = '';
    if (path) {
      try { await loadArchive(path); }
      catch (error) {
        initialLoadError = error.message || 'Impossible d’ouvrir cette archive.';
        status(initialLoadError, 'error');
      }
    }
    if (limitedDoubleMode) {
      const notice = 'Le profil prudent de cet appareil garde au plus une planche résidente; le mode Double-page en garderait deux. Le mode Page simple est activé.';
      status(initialLoadError ? `${initialLoadError} ${notice}` : notice, initialLoadError ? 'error' : 'info');
    }
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
