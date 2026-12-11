(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const state = {
    client: null,
    grants: [],
    items: [],
    progress: { items: {} },
    activeView: 'home',
    activeCategory: 'movie',
    selected: null,
    activeMedia: null,
    sort: 'recent',
    progressTimer: null
  };

  const fileKinds = {
    audio: new Set(['mp3', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'wav', 'm4b']),
    video: new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v'])
  };

  function showStatus(message, kind = 'info') {
    const banner = $('#status-banner');
    banner.textContent = message;
    banner.dataset.kind = kind;
    banner.hidden = !message;
  }

  function hideStatus() { showStatus(''); }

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
    const key = item.mediaPath || item.relativePath;
    return key && state.progress && state.progress.items ? state.progress.items[key] : null;
  }

  function extensionOf(path) {
    const match = String(path || '').toLowerCase().match(/\.([a-z0-9]+)(?:$|[?#])/);
    return match ? match[1] : '';
  }

  function safeFileUrl(item, relativePath) {
    if (!item || !item.grantId || !relativePath || !state.client || typeof state.client.fileUrl !== 'function') return '';
    try {
      const value = state.client.fileUrl(item.grantId, relativePath);
      const url = new URL(value, window.location.href);
      if (url.origin !== window.location.origin) return '';
      return url.href;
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
    if (item.year) parts.push(String(item.year));
    if (item.durationMinutes) parts.push(`${item.durationMinutes} min`);
    if (item.rating !== undefined && item.rating !== null && item.rating !== '') parts.push(`★ ${item.rating}`);
    return parts.join(' · ');
  }

  function createCard(item, options = {}) {
    const article = document.createElement('article');
    article.className = `media-card${options.progress ? ' progress-card' : ''}${normalizeType(item) === 'music' ? ' music-card' : ''}`;
    article.tabIndex = 0;
    article.setAttribute('role', 'button');
    article.setAttribute('aria-label', `Afficher ${mediaTitle(item)}`);
    const poster = document.createElement('div');
    poster.className = 'poster-wrap';
    const image = document.createElement('img');
    image.className = 'poster-image';
    image.alt = '';
    image.loading = 'lazy';
    image.hidden = true;
    const fallback = document.createElement('div');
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
    playButton.addEventListener('click', (event) => { event.stopPropagation(); openPlayer(item); });
    poster.append(playButton);

    if (options.progress) {
      const progress = progressData(item);
      const fill = document.createElement('span');
      fill.className = 'progress-fill';
      const ratio = progress && progress.durationSeconds ? Math.min(100, Math.max(0, progress.positionSeconds / progress.durationSeconds * 100)) : 0;
      fill.style.width = `${ratio}%`;
      poster.append(fill);
    }
    const info = document.createElement('div');
    info.className = 'card-info';
    const labels = document.createElement('div');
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
    article.append(poster, info);
    const open = () => showDetails(item);
    article.addEventListener('click', open);
    article.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
    });
    return article;
  }

  function renderRow(selector, emptySelector, items, options = {}) {
    const row = $(selector);
    row.replaceChildren(...items.map((item) => createCard(item, options)));
    if (emptySelector) $(emptySelector).hidden = items.length > 0;
  }

  function allMovies() { return state.items.filter((item) => normalizeType(item) === 'movie'); }
  function allSeries() { return state.items.filter((item) => normalizeType(item) === 'series'); }
  function allMusic() { return state.items.filter((item) => normalizeType(item) === 'music'); }

  function renderHome() {
    const movies = allMovies();
    const series = allSeries();
    const music = allMusic();
    const resumable = state.items.filter((item) => {
      const progress = progressData(item);
      return progress && progress.positionSeconds > 0 && !progress.completed;
    }).sort((a, b) => (progressData(b).updatedAt || 0) - (progressData(a).updatedAt || 0));
    $('#library-count').textContent = String(state.items.length);
    renderRow('#continue-row', null, resumable, { progress: true });
    $('#continue-section').hidden = resumable.length === 0;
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

  function setView(view) {
    state.activeView = view;
    $$('.view').forEach((section) => section.classList.remove('is-visible'));
    const target = view === 'library' ? $('#library-view') : view === 'details' ? $('#details-view') : view === 'player' ? $('#player-view') : $('#home-view');
    target.hidden = false;
    target.classList.add('is-visible');
    $$('.nav-link').forEach((button) => button.classList.toggle('is-active', button.dataset.view === (view === 'library' ? state.activeCategory : view === 'home' ? 'home' : '')));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openLibrary(category) {
    state.activeCategory = category;
    const names = { movie: ['Films', 'FILMS', 'Films et longs métrages de vos dossiers accordés.'], series: ['Séries', 'SÉRIES', 'Séries et épisodes indexés dans vos dossiers.'], music: ['Musique', 'MUSIQUE', 'Albums et morceaux audio de votre bibliothèque.'] };
    const [title, eyebrow, description] = names[category] || names.movie;
    $('#library-title').textContent = title;
    $('#library-eyebrow').textContent = eyebrow;
    $('#library-description').textContent = description;
    renderLibrary();
    setView('library');
  }

  function renderLibrary() {
    let items = state.items.filter((item) => normalizeType(item) === state.activeCategory);
    items = items.slice().sort(state.sort === 'title' ? (a, b) => mediaTitle(a).localeCompare(mediaTitle(b), undefined, { sensitivity: 'base' }) : (a, b) => Number(b.addedAt || 0) - Number(a.addedAt || 0));
    $('#library-grid').replaceChildren(...items.map((item) => createCard(item)));
    $('#library-empty').hidden = items.length > 0;
  }

  function openSearch(query) {
    const q = query.trim().toLocaleLowerCase();
    const section = $('#search-results-section');
    const home = $('#home-view');
    const panels = $$('.content-section', home).filter((node) => node.id !== 'search-results-section');
    section.hidden = !q;
    panels.forEach((node) => { node.hidden = Boolean(q); });
    if (!q) return;
    $('#search-title').textContent = `Résultats pour « ${query.trim()} »`;
    const results = state.items.filter((item) => {
      const haystack = [mediaTitle(item), item.year, item.overview, ...(item.genres || []), ...(item.cast || [])].join(' ').toLocaleLowerCase();
      return haystack.includes(q);
    });
    $('#search-results').replaceChildren(...results.map((item) => createCard(item)));
    $('#search-empty').hidden = results.length > 0;
  }

  function showDetails(item) {
    state.selected = item;
    const type = normalizeType(item);
    $('#detail-type').textContent = type === 'series' ? 'SÉRIE' : type === 'music' ? 'MUSIQUE' : 'FILM';
    $('#detail-title').textContent = mediaTitle(item);
    $('#detail-meta').textContent = metaLine(item);
    $('#detail-overview').textContent = item.overview || 'Aucun synopsis disponible.';
    $('#detail-cast').textContent = item.cast && item.cast.length ? `Avec ${item.cast.join(' · ')}` : '';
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
    $('#episode-list').hidden = type !== 'series' || !(item.children && item.children.length);
    renderEpisodes(item);
    setView('details');
  }

  function firstPlayableEpisode(item) {
    if (!item || !Array.isArray(item.children)) return null;
    return item.children.find((episode) => mediaPath(episode) && (episode.grantId || item.grantId)) || null;
  }

  function renderEpisodes(item) {
    const container = $('#episode-list');
    container.replaceChildren();
    if (!item.children || !item.children.length) return;
    const seasonOf = (episode) => {
      const location = String(episode.folderPath || episode.relativePath || episode.mediaPath || '');
      const match = location.match(/(?:^|[/\\])(?:Saison|Season)\s*0*(\d+)(?:[/\\]|$)|(?:^|[/\\])S(\d{1,2})E\d{1,2}(?:\b|[-_ .])/i);
      const number = match && (match[1] || match[2]);
      return number ? `Saison ${String(Number(number)).padStart(2, '0')}` : 'Épisodes';
    };
    const groups = new Map();
    item.children.forEach((episode) => {
      const season = seasonOf(episode);
      if (!groups.has(season)) groups.set(season, []);
      groups.get(season).push(episode);
    });
    const ordered = [...groups.entries()].sort(([a], [b]) => a === 'Épisodes' ? 1 : b === 'Épisodes' ? -1 : a.localeCompare(b, 'fr', { numeric: true }));
    ordered.forEach(([season, episodes]) => {
      const group = document.createElement('section');
      group.className = 'episode-season';
      group.setAttribute('aria-label', season);
      const heading = document.createElement('h2');
      heading.textContent = season;
      group.append(heading);
      episodes.forEach((episode, index) => {
        const button = document.createElement('button'); button.className = 'episode-button'; button.type = 'button';
        const number = document.createElement('span'); number.className = 'episode-number'; number.textContent = String(index + 1).padStart(2, '0');
        const title = document.createElement('span'); title.className = 'episode-name'; title.textContent = mediaTitle(episode);
        button.append(number, title);
        button.addEventListener('click', () => openPlayer({ ...episode, grantId: episode.grantId || item.grantId }));
        group.append(button);
      });
      container.append(group);
    });
  }

  function showPlayerMessage(message) {
    const element = $('#player-message'); element.textContent = message; element.hidden = false;
  }

  function openPlayer(item) {
    if (!item) return;
    const path = mediaPath(item);
    const url = safeFileUrl(item, path);
    if (!url) { showStatus('Ce média ne dispose pas d’une URL de lecture dans le dossier accordé.', 'error'); return; }
    state.activeMedia = item;
    $('#player-title').textContent = mediaTitle(item);
    $('#player-subtitle').textContent = metaLine(item);
    $('#player-type').textContent = normalizeType(item) === 'music' ? 'LECTURE AUDIO' : 'LECTURE VIDÉO';
    const extension = extensionOf(path);
    const isAudio = fileKinds.audio.has(extension) || normalizeType(item) === 'music';
    const video = $('#video-player');
    const audio = $('#audio-player');
    video.pause(); audio.pause();
    video.removeAttribute('src');
    audio.removeAttribute('src');
    video.querySelectorAll('track').forEach((track) => track.remove());
    const player = isAudio ? audio : video;
    const other = isAudio ? video : audio;
    other.hidden = true;
    other.load();
    player.hidden = false;
    player.src = url;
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
    player.onloadedmetadata = () => {
      const key = mediaPath(item);
      const saved = state.progress.items && state.progress.items[key];
      if (saved && saved.positionSeconds > 0 && saved.durationSeconds && saved.positionSeconds < saved.durationSeconds - 5) player.currentTime = saved.positionSeconds;
      $('#player-message').hidden = true;
      try {
        const playResult = player.play();
        if (playResult && typeof playResult.catch === 'function') playResult.catch(() => {});
      } catch (error) {
        console.info('Le navigateur attend une action de lecture explicite.', error);
      }
    };
    player.onerror = () => showPlayerMessage('Ce navigateur ne peut pas lire ce format. Essayez un fichier MP4/H.264/AAC compatible ou l’application Peergos native.');
    player.onplay = () => { $('#player-message').hidden = true; };
    player.onpause = () => persistProgress(item, player);
    player.onended = () => persistProgress(item, player, true);
    player.ontimeupdate = () => {
      if (player.currentTime > 0 && (!state.lastSavedAt || Date.now() - state.lastSavedAt >= 15000)) {
        state.lastSavedAt = Date.now();
        persistProgress(item, player);
      }
    };
    clearInterval(state.progressTimer);
    state.progressTimer = window.setInterval(() => persistProgress(item, player), 15000);
    setView('player');
  }

  async function persistProgress(item, player, completed = false) {
    if (!item || !player || !state.client || typeof state.client.writeData !== 'function') return;
    const key = mediaPath(item);
    if (!key || !Number.isFinite(player.currentTime)) return;
    const previous = state.progress.items || {};
    state.progress = { ...state.progress, items: { ...previous, [key]: {
      positionSeconds: completed ? 0 : Math.floor(player.currentTime),
      durationSeconds: Number.isFinite(player.duration) ? Math.floor(player.duration) : 0,
      updatedAt: Date.now(),
      completed: Boolean(completed)
    } } };
    try {
      await state.client.writeData('watch-progress.json', state.progress);
    } catch (error) {
      console.warn('Impossible de sauvegarder la progression', error);
    }
  }

  async function loadProgress() {
    try {
      const value = await state.client.readData('watch-progress.json');
      if (value && typeof value === 'object') state.progress = value.items ? value : { items: value };
    } catch (error) {
      state.progress = { items: {} };
    }
  }

  async function loadCatalogCache() {
    try {
      const cached = await state.client.readData('catalog.json');
      const cachedItems = Array.isArray(cached) ? cached : Array.isArray(cached?.items) ? cached.items : [];
      const validIds = new Set(activeGrants().map((grant) => grant.grantId));
      // Cache entries are only useful while their own folder capability is still active.
      state.items = cachedItems.filter((item) => item && item.grantId && validIds.has(item.grantId));
      return state.items.length > 0;
    } catch (error) {
      state.items = [];
      return false;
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
    try {
      showStatus('Choisissez le dossier que Media Center pourra lire.', 'loading');
      const grant = await state.client.requestGrant({ persist: true });
      if (!grant || !grant.grantId || grant.stale) {
        hideStatus();
        return;
      }
      state.grants = [...state.grants.filter((entry) => entry.grantId !== grant.grantId), grant];
      updateGrantSummary();
      await scanLibrary();
    } catch (error) {
      showStatus(error.message || 'Le choix du dossier a échoué.', 'error');
    }
  }

  async function scanLibrary() {
    if (!state.client || !window.MediaScanner || typeof window.MediaScanner.scan !== 'function') {
      showStatus('Le scanner de bibliothèque n’est pas disponible.', 'error');
      return;
    }
    const grants = activeGrants();
    if (!grants.length) {
      showStatus('Choisissez un dossier avant de lancer le scan.', 'info');
      return;
    }
    try {
      showStatus('Scan de vos dossiers accordés…', 'loading');
      const result = await window.MediaScanner.scan(state.client, grants);
      state.items = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : [];
      await state.client.writeData('catalog.json', { items: state.items, grantIds: grants.map((grant) => grant.grantId), scannedAt: Date.now() }).catch(() => {});
      await loadProgress();
      renderHome();
      renderLibrary();
      hideStatus();
      if (!state.items.length) showStatus('Scan terminé. Aucun média compatible n’a été trouvé dans les dossiers accordés.', 'info');
    } catch (error) {
      showStatus(error.message || 'Le scan a échoué. Vérifiez le dossier accordé puis réessayez.', 'error');
    }
  }

  function bindEvents() {
    $$('.nav-link').forEach((button) => button.addEventListener('click', () => {
      const view = button.dataset.view;
      if (view === 'home') { setView('home'); return; }
      openLibrary(view);
    }));
    $$('[data-view]').filter((button) => !button.classList.contains('nav-link')).forEach((button) => button.addEventListener('click', () => openLibrary(button.dataset.view)));
    $('#scan-button').addEventListener('click', scanLibrary);
    $('#grant-button').addEventListener('click', chooseFolder);
    $('#hero-play').addEventListener('click', () => openPlayer(state.heroItem));
    $('#hero-details').addEventListener('click', () => state.heroItem && showDetails(state.heroItem));
    $('#detail-play').addEventListener('click', () => {
      if (!state.selected) return;
      const item = normalizeType(state.selected) === 'series' ? firstPlayableEpisode(state.selected) : state.selected;
      if (item) openPlayer({ ...item, grantId: item.grantId || state.selected.grantId });
    });
    $('#detail-close').addEventListener('click', () => setView('home'));
    $('#detail-back').addEventListener('click', () => setView('home'));
    $('#player-back').addEventListener('click', () => state.selected ? setView('details') : setView('home'));
    $('#search-input').addEventListener('input', (event) => {
      if (state.activeView !== 'home') setView('home');
      openSearch(event.target.value);
    });
    $$('.filter-pill').forEach((button) => button.addEventListener('click', () => {
      state.sort = button.dataset.sort;
      $$('.filter-pill').forEach((pill) => pill.classList.toggle('is-active', pill === button));
      renderLibrary();
    }));
    document.addEventListener('keydown', (event) => {
      if (event.key === '/' && document.activeElement !== $('#search-input') && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
        event.preventDefault(); $('#search-input').focus();
      }
      if (event.key === 'Escape' && state.activeView === 'details') setView('home');
    });
    window.addEventListener('pagehide', () => {
      if (state.activeMedia) persistProgress(state.activeMedia, $('#video-player').hidden ? $('#audio-player') : $('#video-player'));
    });
  }

  async function initialize() {
    setThemeAndLanguage();
    bindEvents();
    const clientApi = window.PeergosClient;
    if (!clientApi || typeof clientApi.init !== 'function') {
      showStatus('API Peergos indisponible. Rechargez l’application ou vérifiez ses fichiers locaux.', 'error');
      return;
    }
    try {
      const result = await clientApi.init();
      state.client = clientApi;
      state.grants = Array.isArray(result?.grants) ? result.grants : [];
      await refreshGrants();
      await loadProgress();
      await loadCatalogCache();
      renderHome();
      renderLibrary();
      if (!activeGrants().length) showStatus('Choisissez un dossier média pour commencer. Peergos vous demandera votre accord.', 'info');
      else if (window.MediaScanner && typeof window.MediaScanner.scan === 'function') await scanLibrary();
      else showStatus('Le scanner de bibliothèque n’est pas disponible.', 'error');
    } catch (error) {
      showStatus(error.message || 'Impossible de se connecter aux API Peergos.', 'error');
    }
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
