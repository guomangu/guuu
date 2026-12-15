(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const all = (selector) => Array.from(document.querySelectorAll(selector));
  const PAGE_SIZE = 48;
  const MAX_COPY_BYTES = 32 * 1024 * 1024;
  const labels = { movie: 'Film', series: 'Série', episode: 'Épisode', music: 'Musique' };
  const empty = () => ({ items: [], favorites: [], lastOpened: {} });
  const state = {
    catalog: empty(), grants: [], ready: false, busy: false, epoch: 0,
    controller: null, filter: 'all', query: '', page: 0, selected: null,
    pendingCopy: null, copyKind: null, legacySources: [], legacyMapping: new Map()
  };
  let client = null;
  let catalog = null;
  let launchHandled = false;
  const launchPath = validLaunchPath(new URLSearchParams(window.location.search).get('path'));
  const cardButtons = new Map();
  const legacyRows = new Map();

  function validLaunchPath(value) {
    if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('/') ||
        /[\\\u0000-\u001f\u007f]/.test(value)) return null;
    const path = value.length > 1 ? value.replace(/\/$/, '') : value;
    if (path !== '/' && path.slice(1).split('/').some(part => !part || part === '.' || part === '..')) return null;
    return path;
  }

  function applyLaunchContext() {
    $('#launch-context').hidden = !state.ready || !launchPath;
    $('#launch-context-text').textContent = state.ready && launchPath ? launchPath : '';
    if (!state.ready || !launchPath || launchHandled) return;
    const match = flatItems().find(item => {
      const source = validLaunchPath(item.sourcePath);
      const relative = typeof item.relativePath === 'string' ? item.relativePath : '';
      const path = source && relative ? validLaunchPath((source === '/' ? '' : source) + '/' + relative) : source;
      return path === launchPath;
    });
    if (match) {
      // The context only selects a record already verified against current grants.
      state.selected = match.id;
      launchHandled = true;
    }
  }

  function status(message, kind = '') {
    $('#status').textContent = message;
    $('.status-row').dataset.kind = kind;
    $('#retry').hidden = kind !== 'error';
  }

  function clearCopy() {
    state.pendingCopy = null;
    state.copyKind = null;
    state.legacySources = [];
    state.legacyMapping.clear();
    legacyRows.clear();
    $('#import-file').value = '';
    $('#copy-confirm').hidden = true;
    $('#legacy-map').hidden = true;
    $('#legacy-old-source').replaceChildren();
    $('#legacy-new-source').replaceChildren();
    $('#legacy-mappings').replaceChildren();
    $('#copy-confirm-title').textContent = '';
    $('#copy-confirm-text').textContent = '';
  }

  function clearData() {
    state.catalog = empty();
    state.grants = [];
    state.ready = false;
    state.selected = null;
    state.page = 0;
    state.query = '';
    $('#search').value = '';
    cardButtons.clear();
    clearCopy();
  }

  function current(ticket) { return ticket === state.epoch; }

  function controls() {
    const disabled = !state.ready || state.busy;
    $('#add-folder').disabled = disabled;
    $('#scan').disabled = disabled || !state.grants.length;
    $('#refresh').disabled = state.busy || !catalog;
    $('#cancel-scan').hidden = !state.controller;
    $('#cancel-scan').disabled = Boolean(state.controller && state.controller.signal.aborted);
    $('#scan-progress').hidden = !state.controller;
    $('#export').disabled = disabled;
    $('#import').disabled = disabled;
    $('#copy-accept').disabled = state.busy ||
      (state.copyKind === 'legacy' && state.legacyMapping.size !== state.legacySources.length);
    $('#copy-cancel').disabled = state.busy;
    $('#legacy-assign').disabled = state.busy || !$('#legacy-old-source').value || !$('#legacy-new-source').value;
    $('#legacy-old-source').disabled = state.busy;
    $('#legacy-new-source').disabled = state.busy;
    $('#detail-favorite').disabled = disabled;
    $('#detail-opened').disabled = disabled;
    for (const pair of cardButtons.values()) pair.favorite.disabled = disabled;
  }

  function sourceLabel(grant, index = 0) {
    return typeof grant.path === 'string' && grant.path ? grant.path : 'Dossier autorisé ' + (index + 1);
  }

  function renderSources() {
    const list = $('#sources');
    list.replaceChildren();
    state.grants.forEach((grant, index) => {
      const row = document.createElement('li');
      row.textContent = sourceLabel(grant, index);
      list.append(row);
    });
    $('#sources-empty').hidden = Boolean(state.grants.length);
  }

  function flatItems() {
    const result = [];
    const seen = new Set();
    const queue = [...state.catalog.items];
    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index];
      if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
      if (Array.isArray(item.children)) queue.push(...item.children);
    }
    return result;
  }

  function normalize(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr');
  }

  function matches(item, query) {
    if (!query) return true;
    const fields = [item.title, item.artist, item.album, item.year, item.sourcePath, item.relativePath,
      ...(Array.isArray(item.genres) ? item.genres : [])];
    if (fields.some(value => normalize(value).includes(query))) return true;
    return Array.isArray(item.children) && item.children.some(child => matches(child, query));
  }

  function viewItems() {
    const favorites = new Set(state.catalog.favorites);
    const recent = state.catalog.lastOpened;
    let items = state.filter === 'all' || state.filter === 'series'
      ? [...state.catalog.items] : flatItems();
    if (state.filter === 'favorite') items = items.filter(item => favorites.has(item.id));
    else if (state.filter === 'recent') {
      items = items.filter(item => Number.isFinite(recent[item.id]) && recent[item.id] > 0)
        .sort((a, b) => recent[b.id] - recent[a.id]);
    } else if (state.filter !== 'all') items = items.filter(item => item.type === state.filter);
    const query = normalize(state.query.trim());
    return query ? items.filter(item => matches(item, query)) : items;
  }

  function meta(item) {
    return [labels[item.type] || 'Média', item.year, item.artist, item.album]
      .filter(value => typeof value === 'string' && value || Number.isFinite(value))
      .join(' · ');
  }

  function pathLabel(item) {
    const source = item.sourcePath || 'Dossier autorisé';
    const path = item.relativePath || '';
    return path ? source + ' / ' + path : source;
  }

  function openedLabel(id) {
    const timestamp = state.catalog.lastOpened[id];
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return '';
    return 'Marqué ouvert le ' + new Intl.DateTimeFormat('fr', {
      dateStyle: 'medium', timeStyle: 'short'
    }).format(date);
  }

  function makeArt(item) {
    const art = document.createElement('div');
    art.className = 'card-art';
    const fallback = document.createElement('span');
    fallback.textContent = labels[item.type] || 'Média';
    art.append(fallback);
    if (!item.posterPath || !item.grantId || !client || typeof client.fileUrl !== 'function') return art;
    try {
      const src = client.fileUrl(item.grantId, item.posterPath);
      // Only a same-origin Peergos folder resource may be used for a thumbnail.
      if (typeof src !== 'string' || !src.startsWith('/peergos-api/v0/folder/')) return art;
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.addEventListener('load', () => { fallback.hidden = true; });
      image.addEventListener('error', () => { image.remove(); fallback.hidden = false; });
      art.append(image);
      image.src = src;
    } catch { /* A missing or invalid thumbnail does not hide the media. */ }
    return art;
  }

  function button(text, className = '') {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function favoriteLabel(element, isFavorite) {
    element.textContent = isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris';
    element.setAttribute('aria-pressed', String(isFavorite));
  }

  function showDetail(id) {
    const item = flatItems().find(record => record.id === id);
    if (!item) return;
    state.selected = id;
    renderDetail();
    $('#detail-title').focus();
  }

  function closeDetail() {
    const id = state.selected;
    state.selected = null;
    render();
    const pair = cardButtons.get(id);
    (pair ? pair.title : $('#search')).focus();
  }

  function renderGrid() {
    const grid = $('#media-grid');
    grid.replaceChildren();
    cardButtons.clear();
    const items = viewItems();
    const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    state.page = Math.min(state.page, pageCount - 1);
    const visible = items.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
    const favorites = new Set(state.catalog.favorites);
    for (const item of visible) {
      const card = document.createElement('article');
      card.className = 'media-card';
      const title = button(item.title || 'Sans titre', 'card-title');
      title.addEventListener('click', () => showDetail(item.id));
      const description = document.createElement('p');
      description.className = 'card-meta';
      description.textContent = meta(item);
      const path = document.createElement('p');
      path.className = 'card-path';
      path.textContent = pathLabel(item);
      const favorite = button('', 'card-favorite');
      favoriteLabel(favorite, favorites.has(item.id));
      favorite.addEventListener('click', () => toggleFavorite(item.id, true));
      cardButtons.set(item.id, { title, favorite });
      card.append(makeArt(item), title, description, path, favorite);
      if (state.filter === 'recent') {
        const opened = document.createElement('p');
        opened.className = 'card-meta';
        opened.textContent = openedLabel(item.id);
        card.append(opened);
      }
      grid.append(card);
    }
    $('#result-count').textContent = items.length + (items.length === 1 ? ' média' : ' médias');
    $('#empty-library').hidden = Boolean(items.length) || !state.ready;
    const isFiltered = state.filter !== 'all' || Boolean(state.query.trim());
    $('#empty-title').textContent = isFiltered ? 'Aucun résultat' : 'Votre bibliothèque est vide';
    $('#empty-help').textContent = isFiltered
      ? 'Modifiez la recherche ou choisissez un autre filtre.'
      : 'Choisissez un dossier, puis lancez le scan pour afficher vos médias.';
    $('#pages').hidden = pageCount <= 1;
    $('#page-label').textContent = 'Page ' + (state.page + 1) + ' sur ' + pageCount;
    $('#prev-page').disabled = state.page === 0;
    $('#next-page').disabled = state.page >= pageCount - 1;
  }

  function renderDetail() {
    const item = state.selected && flatItems().find(record => record.id === state.selected);
    $('#detail').hidden = !item;
    $('#library').hidden = Boolean(item);
    if (!item) {
      state.selected = null;
      $('#detail-title').textContent = '';
      $('#detail-meta').textContent = '';
      $('#detail-last-opened').textContent = '';
      $('#detail-last-opened').hidden = true;
      $('#detail-overview').textContent = '';
      $('#detail-path').textContent = '';
      $('#children').replaceChildren();
      return;
    }
    $('#detail-type').textContent = labels[item.type] || 'Média';
    $('#detail-title').textContent = item.title || 'Sans titre';
    $('#detail-meta').textContent = meta(item) +
      (Array.isArray(item.genres) && item.genres.length ? ' · ' + item.genres.join(', ') : '');
    $('#detail-last-opened').textContent = openedLabel(item.id);
    $('#detail-last-opened').hidden = !$('#detail-last-opened').textContent;
    $('#detail-overview').textContent = item.overview || '';
    $('#detail-path').textContent = pathLabel(item);
    favoriteLabel($('#detail-favorite'), state.catalog.favorites.includes(item.id));
    const isSeries = item.type === 'series';
    $('#detail-opened').hidden = isSeries;
    $('#open-guide').hidden = isSeries;
    $('#children-section').hidden = !isSeries;
    const children = $('#children');
    children.replaceChildren();
    if (isSeries) {
      const entries = Array.isArray(item.children) ? item.children : [];
      if (!entries.length) {
        const row = document.createElement('li');
        row.textContent = 'Aucun épisode indexé.';
        children.append(row);
      }
      for (const child of entries) {
        const row = document.createElement('li');
        const choice = button(child.title || 'Épisode');
        choice.addEventListener('click', () => showDetail(child.id));
        row.append(choice);
        children.append(row);
      }
    }
  }

  function render() {
    applyLaunchContext();
    renderSources();
    renderGrid();
    renderDetail();
    controls();
    all('#filters button').forEach(element => {
      element.setAttribute('aria-pressed', String(element.dataset.filter === state.filter));
    });
  }

  function acceptCatalog(data, grants) {
    if (!data || !Array.isArray(data.items) || !Array.isArray(data.favorites) ||
        !data.lastOpened || typeof data.lastOpened !== 'object' || Array.isArray(data.lastOpened)) {
      throw new Error('Invalid catalog');
    }
    const allowed = new Set(grants.map(grant => grant.grantId));
    const filterRecords = records => records.filter(item =>
      item && typeof item.id === 'string' && allowed.has(item.grantId)
    ).map(item => ({ ...item, children: Array.isArray(item.children) ? filterRecords(item.children) : [] }));
    state.catalog = {
      items: filterRecords(data.items),
      favorites: data.favorites.filter(id => typeof id === 'string'),
      lastOpened: data.lastOpened
    };
    state.grants = grants;
    state.ready = true;
  }

  async function fetchCurrent(ticket) {
    if (!current(ticket)) return false;
    // Hide the previous account's metadata while permissions are revalidated.
    clearData();
    render();
    const grants = (await client.listGrants()).filter(grant =>
      grant && grant.persist === true && grant.stale === false && typeof grant.grantId === 'string');
    if (!current(ticket)) return false;
    const data = await catalog.load();
    if (!current(ticket)) return false;
    acceptCatalog(data, grants);
    return true;
  }

  async function operation(task, errorMessage) {
    if (state.busy || !catalog) return;
    const ticket = state.epoch;
    state.busy = true;
    controls();
    try {
      await task(ticket);
    } catch {
      if (current(ticket)) {
        clearData();
        status(errorMessage || 'Impossible de vérifier ou d’enregistrer le catalogue. Vérifiez la connexion et les autorisations, puis réessayez.', 'error');
      }
    } finally {
      if (current(ticket)) {
        state.busy = false;
        state.controller = null;
        render();
      }
    }
  }

  function refresh(message = 'Catalogue et autorisations actualisés.') {
    return operation(async ticket => {
      status('Vérification des autorisations…');
      if (await fetchCurrent(ticket)) status(message);
    });
  }

  function toggleFavorite(id, fromCard = false) {
    const ticket = state.epoch;
    return operation(async () => {
      const data = await catalog.toggleFavorite(id);
      if (!current(ticket)) return;
      acceptCatalog(data, state.grants);
      status('Favoris enregistrés.');
    }).then(() => {
      if (fromCard && current(ticket) && state.ready) (cardButtons.get(id)?.favorite || $('#search')).focus();
    });
  }

  function showCopyConfirmation(kind, data = null) {
    state.copyKind = kind;
    state.pendingCopy = data;
    $('#copy-confirm-title').textContent = kind === 'export' ? 'Exporter le catalogue ?' :
      kind === 'legacy' ? 'Migrer cette ancienne copie ?' : 'Restaurer cette copie ?';
    $('#copy-confirm-text').textContent = kind === 'export'
      ? 'Le fichier JSON téléchargé contiendra les titres, chemins, favoris et dates de dernière ouverture. Il ne sera pas chiffré. Conservez-le dans un endroit sûr.'
      : kind === 'legacy'
        ? 'Associez chaque ancien dossier à un dossier actuellement autorisé. La migration remplacera le catalogue et les favoris. Les médias d’origine resteront intacts.'
        : 'Cette copie remplacera le catalogue, les favoris et les dates de dernière ouverture. Les dossiers de la copie doivent être autorisés. Les médias d’origine resteront intacts.';
    $('#copy-confirm').hidden = false;
    $('#copy-confirm-title').focus();
    controls();
  }

  function option(value, text) {
    const element = document.createElement('option');
    element.value = value;
    element.textContent = text;
    return element;
  }

  function prepareLegacy(value) {
    if (!Array.isArray(value.grantIds) || value.grantIds.length > 4096 ||
        !Array.isArray(value.items) || value.items.length > 10000) throw new Error('Invalid legacy copy');
    const ids = new Set();
    for (const id of value.grantIds) {
      if (typeof id !== 'string' || !id || id.length > 256 || /[\\/\u0000-\u001f\u007f]/.test(id) || ids.has(id)) {
        throw new Error('Invalid legacy source');
      }
      ids.add(id);
    }
    const examples = new Map();
    const queue = value.items.map(item => ({ item, depth: 0 }));
    let count = 0;
    for (let index = 0; index < queue.length; index += 1) {
      const { item, depth } = queue[index];
      if (++count > 10000 || depth > 16 || !item || !ids.has(item.grantId) ||
          (item.children !== undefined && !Array.isArray(item.children))) throw new Error('Invalid legacy item');
      if (!examples.has(item.grantId) && typeof item.title === 'string') {
        const path = typeof item.relativePath === 'string' ? ' · ' + item.relativePath.slice(0, 140) : '';
        examples.set(item.grantId, item.title.slice(0, 100) + path);
      }
      if (Array.isArray(item.children)) {
        if (queue.length + item.children.length > 10000) throw new Error('Invalid legacy items');
        for (const child of item.children) queue.push({ item: child, depth: depth + 1 });
      }
    }
    const paths = [...new Set(state.grants.map(grant => grant.path).filter(path => typeof path === 'string' && path))];
    if (ids.size && !paths.length) {
      status('Autorisez d’abord les dossiers correspondant à cette ancienne copie.', 'warning');
      return;
    }
    state.legacySources = [...ids].map((id, index) => ({
      id, label: 'Source ' + (index + 1) + (examples.has(id) ? ' · ' + examples.get(id) : '')
    }));
    const old = $('#legacy-old-source');
    const target = $('#legacy-new-source');
    old.append(option('', 'Choisir une ancienne source'));
    target.append(option('', 'Choisir un dossier autorisé'));
    for (const source of state.legacySources) {
      old.append(option(source.id, source.label));
      const row = document.createElement('li');
      row.textContent = source.label + ' → Non associé';
      legacyRows.set(source.id, row);
      $('#legacy-mappings').append(row);
    }
    for (const path of paths) target.append(option(path, path));
    $('#legacy-map').hidden = false;
    showCopyConfirmation('legacy', value);
  }

  function assignLegacy() {
    const id = $('#legacy-old-source').value;
    const path = $('#legacy-new-source').value;
    if (!state.legacySources.some(source => source.id === id) ||
        !state.grants.some(grant => grant.path === path)) return;
    for (const [otherId, otherPath] of state.legacyMapping) {
      if (otherId !== id && otherPath === path) {
        status('Ce dossier est déjà associé à une autre source.', 'warning');
        return;
      }
    }
    state.legacyMapping.set(id, path);
    const source = state.legacySources.find(item => item.id === id);
    legacyRows.get(id).textContent = source.label + ' → ' + path;
    const next = state.legacySources.find(item => !state.legacyMapping.has(item.id));
    $('#legacy-old-source').value = next ? next.id : '';
    $('#legacy-new-source').value = '';
    status(next ? 'Association enregistrée dans cette fenêtre. Continuez avec la source suivante.'
      : 'Toutes les sources sont associées. Vérifiez avant de confirmer la restauration.');
    controls();
  }

  async function readCopy(file) {
    if (!file) return;
    clearCopy();
    const ticket = state.epoch;
    if (file.size > MAX_COPY_BYTES) {
      status('La copie dépasse la limite de 32 Mio.', 'warning');
      $('#import-file').value = '';
      return;
    }
    try {
      const value = JSON.parse(await file.text());
      if (!current(ticket) || !state.ready || state.busy) return;
      if (value && value.schemaVersion === undefined && Array.isArray(value.grantIds)) {
        prepareLegacy(value);
        return;
      }
      if (!value || value.schemaVersion !== 1 || !Array.isArray(value.items) ||
          !Array.isArray(value.favorites) || !value.lastOpened || typeof value.lastOpened !== 'object' ||
          Array.isArray(value.lastOpened)) {
        throw new Error('Invalid copy');
      }
      if (!state.ready || state.busy) return;
      showCopyConfirmation('import', value);
    } catch {
      if (current(ticket)) {
        clearCopy();
        status('Copie JSON invalide. Choisissez un fichier exporté par Media Center.', 'warning');
      }
    }
  }

  function downloadCopy(data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'media-center-catalogue.json';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function bind() {
    $('#add-folder').addEventListener('click', () => operation(async ticket => {
      const grant = await catalog.addFolder();
      if (!current(ticket)) return;
      if (!grant) { status('Sélection du dossier annulée.'); return; }
      if (await fetchCurrent(ticket)) status('Dossier autorisé. Lancez le scan pour l’indexer.');
    }));
    $('#scan').addEventListener('click', () => operation(async ticket => {
      const controller = new AbortController();
      state.controller = controller;
      $('#scan-counts').textContent = '';
      controls();
      status('Indexation des dossiers autorisés…');
      try {
        await catalog.scan({ signal: controller.signal, onProgress: progress => {
          if (!current(ticket) || state.controller !== controller) return;
          $('#scan-counts').textContent = progress.folders + ' dossiers · ' + progress.files + ' fichiers examinés';
        } });
        if (await fetchCurrent(ticket)) status('Scan terminé. Catalogue enregistré.');
      } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') {
          if (await fetchCurrent(ticket)) status('Scan annulé. Le catalogue précédent est conservé.');
        } else throw error;
      }
    }));
    $('#cancel-scan').addEventListener('click', () => {
      if (state.controller) {
        state.controller.abort();
        status('Annulation du scan…');
        controls();
      }
    });
    $('#refresh').addEventListener('click', () => refresh());
    $('#retry').addEventListener('click', () => catalog ? refresh() : initialize());
    $('#search').addEventListener('input', event => {
      state.query = event.currentTarget.value;
      state.page = 0;
      renderGrid();
      controls();
    });
    all('#filters button').forEach(element => element.addEventListener('click', () => {
      state.filter = element.dataset.filter;
      state.page = 0;
      render();
    }));
    $('#prev-page').addEventListener('click', () => { state.page = Math.max(0, state.page - 1); render(); });
    $('#next-page').addEventListener('click', () => { ++state.page; render(); });
    $('#detail-back').addEventListener('click', closeDetail);
    $('#detail-favorite').addEventListener('click', () => {
      if (state.selected) toggleFavorite(state.selected);
    });
    $('#detail-opened').addEventListener('click', () => {
      if (!state.selected) return;
      const id = state.selected;
      operation(async ticket => {
        const data = await catalog.markOpened(id);
        if (!current(ticket)) return;
        acceptCatalog(data, state.grants);
        status('Dernière ouverture enregistrée.');
      }, 'Impossible d’enregistrer la dernière ouverture. Vérifiez la connexion et les autorisations, puis actualisez avant de réessayer.');
    });
    $('#export').addEventListener('click', () => showCopyConfirmation('export'));
    $('#import').addEventListener('click', () => $('#import-file').click());
    $('#import-file').addEventListener('change', event => readCopy(event.currentTarget.files[0]));
    $('#legacy-old-source').addEventListener('change', () => {
      $('#legacy-new-source').value = state.legacyMapping.get($('#legacy-old-source').value) || '';
      controls();
    });
    $('#legacy-new-source').addEventListener('change', controls);
    $('#legacy-assign').addEventListener('click', assignLegacy);
    $('#copy-cancel').addEventListener('click', () => {
      clearCopy();
      status('Opération annulée.');
    });
    $('#copy-accept').addEventListener('click', () => {
      const kind = state.copyKind;
      const data = state.pendingCopy;
      if (!kind || (kind === 'legacy' && state.legacyMapping.size !== state.legacySources.length)) return;
      const mapping = Object.create(null);
      if (kind === 'legacy') for (const [id, path] of state.legacyMapping) mapping[id] = path;
      operation(async ticket => {
        if (kind === 'export') {
          const copy = await catalog.exportCopy();
          if (!current(ticket)) return;
          downloadCopy(copy);
          clearCopy();
          status('Copie exportée.');
        } else {
          await catalog.importCopy(data, kind === 'legacy' ? mapping : undefined);
          if (!current(ticket)) return;
          clearCopy();
          if (await fetchCurrent(ticket)) status('Copie restaurée pour les dossiers autorisés.');
        }
      }, kind === 'export'
        ? 'Export interrompu. Vérifiez la connexion et réessayez après actualisation.'
        : 'Restauration refusée ou interrompue. Vérifiez la copie et les dossiers autorisés, puis actualisez avant de réessayer.');
    });
    const hidePrivateData = () => {
      ++state.epoch;
      if (state.controller) state.controller.abort();
      state.controller = null;
      state.busy = false;
      clearData();
      render();
      status('Catalogue masqué jusqu’à la vérification des accès.');
    };
    window.addEventListener('pagehide', hidePrivateData);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') hidePrivateData();
      else if (!state.ready) refresh();
    });
  }

  function initialize() {
    if (!initialize.bound) {
      bind();
      initialize.bound = true;
    }
    try {
      client = window.PeergosClient;
      catalog = window.StandaloneCatalog.create(client, window.MediaScanner);
      render();
      refresh('Bibliothèque prête.');
    } catch {
      status('Media Center ne peut pas accéder aux composants Peergos. Rechargez l’application.', 'error');
    }
  }
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
