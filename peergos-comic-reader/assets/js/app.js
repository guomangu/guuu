(() => {
  'use strict';

  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const MAX_COMPRESSED = 150 * 1024 * 1024;
  const MAX_UNCOMPRESSED = 500 * 1024 * 1024;
  const MAX_PAGES = 2000;
  const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
  const $ = (selector) => document.querySelector(selector);
  const state = { zip: null, archivePath: '', pages: [], index: 0, mode: 'single', direction: 'ltr', urls: [], saveTimer: null, scrollTimer: null };

  function status(message, kind = 'info') { const node = $('#status'); node.textContent = message; node.dataset.kind = kind; }
  function safeAbsolute(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new TypeError('Chemin Peergos invalide.');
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

  async function loadProgress() {
    try {
      const result = await fetch(`${API}/data/comics-progress.json`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (result.status === 404) return { items: {} };
      if (!result.ok) throw new Error(`HTTP ${result.status}`);
      const body = await result.json();
      return body && body.items && typeof body.items === 'object' && !Array.isArray(body.items) ? body : { items: {} };
    } catch (error) { return { items: {} }; }
  }

  async function saveProgress() {
    if (!state.archivePath || !state.zip) return;
    try {
      const progress = await loadProgress();
      progress.items[state.archivePath] = { page: state.index, updatedAt: Date.now() };
      await response(`${API}/data/comics-progress.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(progress) });
      status(`Page ${state.index + 1} mémorisée dans les données privées de l’application.`, 'success');
    } catch (error) { status('La progression n’a pas pu être enregistrée dans Peergos.', 'error'); }
  }

  function revokeUrls() { state.urls.forEach((url) => URL.revokeObjectURL(url)); state.urls = []; }
  function rememberUrl(url) { state.urls.push(url); return url; }

  async function pageImage(page) {
    const entry = state.zip.file(page.name);
    const blob = await entry.async('blob');
    return rememberUrl(URL.createObjectURL(blob));
  }

  async function loadArchive(path) {
    if (!window.JSZip || typeof window.JSZip.loadAsync !== 'function') throw new Error('JSZip local est introuvable. Vérifiez assets/vendor/jszip.min.js.');
    if (!['cbz', 'zip'].includes(extension(path))) throw new Error('Sélectionnez une archive .cbz ou .zip.');
    status('Chargement de l’archive depuis Peergos…');
    const result = await response(archiveUrl(path));
    const declaredSize = Number(result.headers.get('Content-Length'));
    if (Number.isFinite(declaredSize) && declaredSize > MAX_COMPRESSED) throw new Error('Archive trop volumineuse : limite compressée de 150 Mio.');
    const bytes = await result.arrayBuffer();
    if (bytes.byteLength > MAX_COMPRESSED) throw new Error('Archive trop volumineuse : limite compressée de 150 Mio.');
    const zip = await window.JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false });
    const pages = Object.values(zip.files).filter((entry) => !entry.dir && IMAGE_EXTENSIONS.has(extension(entry.name)) && !entry.name.split('/').some((part) => part.startsWith('.')));
    pages.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    if (!pages.length) throw new Error('Aucune planche JPG, PNG, WebP ou GIF dans l’archive.');
    if (pages.length > MAX_PAGES) throw new Error(`Archive trop grande : maximum ${MAX_PAGES} planches.`);
    const expanded = pages.reduce((total, entry) => total + Number(entry._data && entry._data.uncompressedSize || 0), 0);
    if (expanded > MAX_UNCOMPRESSED) throw new Error('Les planches dépassent la limite décompressée de 500 Mio.');
    revokeUrls();
    state.zip = zip; state.pages = pages; state.archivePath = path;
    const progress = await loadProgress();
    const saved = progress.items[path];
    state.index = saved && Number.isInteger(saved.page) ? Math.min(Math.max(0, saved.page), pages.length - 1) : 0;
    $('#book-title').textContent = path.split('/').pop();
    $('#page-count').textContent = `${pages.length} planche(s) · tri alphanumérique`;
    $('#save-progress').disabled = false;
    await render();
    status(`Archive ouverte. Reprise à la page ${state.index + 1} sur ${pages.length}.`);
  }

  function visibleIndices() {
    if (state.mode === 'vertical') return state.pages.map((_, index) => index);
    if (state.mode === 'double') return [state.index, state.index + 1].filter((index) => index < state.pages.length);
    return [state.index];
  }

  async function render() {
    const stage = $('#reader-stage');
    stage.replaceChildren(); stage.classList.toggle('spread', state.mode === 'double'); stage.classList.toggle('vertical', state.mode === 'vertical'); stage.classList.toggle('rtl', state.direction === 'rtl');
    if (!state.pages.length) { const empty = document.createElement('p'); empty.className = 'empty-reader'; empty.textContent = 'Ouvrez une archive pour commencer la lecture.'; stage.append(empty); updateControls(); return; }
    revokeUrls();
    const indices = visibleIndices();
    try {
      for (const index of indices) {
        const url = await pageImage(state.pages[index]);
        const img = document.createElement('img'); img.className = 'page-image'; img.alt = `Planche ${index + 1}`; img.loading = state.mode === 'vertical' ? 'lazy' : 'eager'; img.src = url;
        if (state.mode === 'vertical') img.dataset.pageIndex = String(index);
        stage.append(img);
      }
      if (state.mode === 'vertical') observeVertical();
      updateControls();
    } catch (error) { status('Impossible de décompresser cette planche.', 'error'); }
  }

  function observeVertical() {
    const stage = $('#reader-stage');
    stage.onscroll = () => {
      clearTimeout(state.scrollTimer);
      state.scrollTimer = setTimeout(() => {
        const images = [...stage.querySelectorAll('[data-page-index]')];
        let closest = null; let distance = Infinity;
        images.forEach((image) => { const d = Math.abs(image.getBoundingClientRect().top - stage.getBoundingClientRect().top); if (d < distance) { distance = d; closest = image; } });
        if (closest) { state.index = Number(closest.dataset.pageIndex); updateControls(); }
      }, 120);
    };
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
      const image = $('#reader-stage').querySelector(`[data-page-index="${state.index}"]`);
      if (image) image.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else await render();
    updateControls();
    clearTimeout(state.saveTimer); state.saveTimer = setTimeout(saveProgress, 500);
  }

  async function chooseArchive() {
    try {
      const result = await response(`${API}/file-picker?extension=cbz%2Czip`, { headers: { Accept: 'application/json' } });
      const paths = await result.json();
      if (!Array.isArray(paths)) throw new Error('Réponse de sélecteur Peergos invalide.');
      const path = paths.find((candidate) => typeof candidate === 'string' && ['cbz', 'zip'].includes(extension(candidate)));
      if (!path) { status('Aucune archive choisie.'); return; }
      await loadArchive(path);
    } catch (error) { status(error.message || 'Impossible d’ouvrir l’archive.', 'error'); }
  }

  function bind() {
    $('#open-archive').addEventListener('click', chooseArchive);
    $('#save-progress').addEventListener('click', saveProgress);
    $('#previous').addEventListener('click', () => move(state.mode === 'double' ? -2 : -1));
    $('#next').addEventListener('click', () => move(state.mode === 'double' ? 2 : 1));
    $('#mode').addEventListener('change', async () => { state.mode = $('#mode').value; await render(); });
    $('#direction').addEventListener('change', async () => { state.direction = $('#direction').value; await render(); });
    window.addEventListener('pagehide', () => { if (state.zip) saveProgress(); revokeUrls(); });
  }

  async function initialize() {
    const params = new URLSearchParams(location.search);
    document.documentElement.lang = params.get('lang') || navigator.language || 'fr';
    bind();
    const path = params.get('path');
    if (path) {
      try { await loadArchive(path); }
      catch (error) { status(error.message || 'Impossible d’ouvrir cette archive.', 'error'); }
    }
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
