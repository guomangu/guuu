(() => {
  'use strict';

  const api = window.GUUUModules;
  if (!api) throw new Error('GUUUModules is required before the suite shell.');

  const $ = (selector) => document.querySelector(selector);
  const nav = $('#module-nav');
  const cards = $('#module-cards');
  const frame = $('#module-frame');
  const welcome = $('#welcome-view');
  const moduleView = $('#module-view');
  const contextPanel = $('#launch-context');
  const activeTitle = $('#active-title');
  const activeIcon = $('#active-icon');
  const shellStatus = $('#shell-status');
  const confirmDialog = $('#navigation-confirm');
  const confirmCancel = $('#navigation-cancel');
  const confirmAccept = $('#navigation-accept');
  const requestedModule = api.requestedModule(window.location.search);
  const nativeMode = Boolean(requestedModule && new URLSearchParams(window.location.search).get('native') === '1'
    && window.parent && window.parent !== window);
  if (nativeMode) document.documentElement.dataset.nativeSuite = 'true';
  const route = { ...api.routeContext(window.location.search) };
  const launchRoute = { ...route };
  const colorPreference = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    if (document.documentElement && document.documentElement.dataset) {
      document.documentElement.dataset.theme = api.resolveTheme(route.theme, Boolean(colorPreference && colorPreference.matches));
    }
  }
  applyTheme();
  if (route.theme === null && colorPreference) {
    if (typeof colorPreference.addEventListener === 'function') colorPreference.addEventListener('change', applyTheme);
    else if (typeof colorPreference.addListener === 'function') colorPreference.addListener(applyTheme);
  }
  let activeModule = null;
  let pendingModule = null;
  let frameLoaded = false;
  let expectedFrameUrl = null;
  let changePending = false;
  let confirmation = null;

  function notifyNativeModule(id) {
    // The Peergos sandbox wrapper is the only recipient. Standalone previews
    // have no wrapper and never send messages to another window.
    if (!window.parent || window.parent === window || !window.location.origin || window.location.origin === 'null') return;
    try { window.parent.postMessage({ type: 'guuu-module', module: id || '' }, window.location.origin); }
    catch { /* The wrapper may have closed while the module was loading. */ }
  }

  function finishConfirmation(accepted) {
    if (!confirmation) return;
    const { resolve, previousFocus } = confirmation;
    confirmation = null;
    if (confirmDialog.open) confirmDialog.close();
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
      previousFocus.focus({ preventScroll: true });
    }
    resolve(accepted);
  }

  function confirmNavigation(message) {
    // Fail closed if a second request arrives or the dialog cannot be opened.
    if (confirmation || !confirmDialog || typeof confirmDialog.showModal !== 'function') return Promise.resolve(false);
    return new Promise((resolve) => {
      confirmation = { resolve, previousFocus: document.activeElement };
      $('#navigation-confirm-message').textContent = message;
      try {
        confirmDialog.showModal();
        confirmCancel.focus();
      } catch {
        finishConfirmation(false);
      }
    });
  }

  confirmCancel.addEventListener('click', () => finishConfirmation(false));
  confirmAccept.addEventListener('click', () => finishConfirmation(true));
  confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finishConfirmation(false);
  });
  confirmDialog.addEventListener('close', () => {
    if (!confirmDialog.open) finishConfirmation(false);
  });

  function announce(message) {
    if (shellStatus) shellStatus.textContent = message;
  }

  function findModule(id) {
    return api.modules.find((item) => item.id === id) || null;
  }

  function makeButton(module, className) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.moduleId = module.id;
    const icon = document.createElement('span');
    icon.className = 'module-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = module.icon;
    const copy = document.createElement('span');
    copy.className = 'module-copy';
    const title = document.createElement('strong');
    title.textContent = module.title;
    const description = document.createElement('small');
    description.textContent = module.description;
    copy.append(title, description);
    button.append(icon, copy);
    button.addEventListener('click', () => openModule(module.id));
    return button;
  }

  function renderCatalog(ids) {
    const selected = ids.length ? api.modules.filter((item) => ids.includes(item.id)) : api.modules;
    cards.replaceChildren(...selected.map((module) => makeButton(module, 'module-card')));
    $('#tool-count').textContent = `${selected.length} ${selected.length === 1 ? 'outil' : 'outils'}`;
  }

  function renderNavigation() {
    nav.replaceChildren(...api.modules.map((module) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'nav-item';
      button.dataset.moduleId = module.id;
      button.setAttribute('aria-label', `${module.title} — ${module.category}`);
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = module.icon;
      const label = document.createElement('span');
      label.textContent = module.title;
      button.append(icon, label);
      button.addEventListener('click', () => openModule(module.id));
      return button;
    }));
  }

  function renderLaunchContext() {
    if (route.kind === 'landing') {
      contextPanel.hidden = true;
      renderCatalog([]);
      return;
    }
    contextPanel.hidden = false;
    const title = $('#context-title');
    const description = $('#context-description');
    const pathLabel = route.path ? route.path.split(/[\\/]/).filter(Boolean).pop() || route.path : '';
    const folderButton = $('#use-folder');
    folderButton.hidden = route.contextKind === 'invalid';
    if (route.kind === 'choice') {
      title.textContent = `Choisissez un outil pour « ${pathLabel} »`;
      folderButton.textContent = route.contextKind === 'folder' ? 'Revenir au choix de fichier' : 'Utiliser comme dossier';
      description.textContent = route.contextKind === 'folder'
        ? 'Ce chemin sera utilisé comme dossier. Choisissez Wiki ou Podcaster.'
        : route.modules.length
          ? 'Choisissez un outil pour ouvrir ce chemin comme fichier, ou utilisez-le comme dossier.'
          : 'Aucun outil ne correspond à cette extension. Utilisez ce chemin comme dossier ou ouvrez un outil avec son sélecteur Peergos.';
      renderCatalog(route.modules);
    } else {
      title.textContent = 'Chemin Peergos invalide';
      description.textContent = 'Choisissez un outil et utilisez son sélecteur Peergos. Aucun chemin ne sera transmis.';
      renderCatalog([]);
    }
  }

  function setModuleState(id) {
    activeModule = id;
    const module = findModule(id);
    activeTitle.textContent = module ? module.title : '';
    activeIcon.textContent = module ? module.icon : '';
    $('#return-home').hidden = false;
    $('#module-view').hidden = false;
    welcome.hidden = true;
    nav.querySelectorAll('.nav-item').forEach((item) => {
      const current = item.dataset.moduleId === id;
      item.classList.toggle('is-current', current);
      if (current) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
  }

  function hideModule() {
    frame.hidden = true;
    moduleView.hidden = true;
    welcome.hidden = false;
    $('#return-home').hidden = true;
    nav.querySelectorAll('.nav-item').forEach((item) => {
      item.classList.remove('is-current');
      item.removeAttribute('aria-current');
    });
    activeModule = null;
    frameLoaded = false;
    pendingModule = null;
    expectedFrameUrl = null;
    frame.removeAttribute('src');
    frame.title = 'Application GUUU';
    $('#module-loading').hidden = false;
    $('#module-error').hidden = true;
    announce('Retour aux outils GUUU.');
    notifyNativeModule('');
    $('#workspace').focus({ preventScroll: true });
  }

  function currentFrameWindow() {
    try { return frame.contentWindow; } catch { return null; }
  }

  async function authorizedChange(nextId, action) {
    if (changePending) return false;
    const currentId = activeModule;
    if (!currentId || currentId === nextId) {
      action();
      return true;
    }
    changePending = true;
    try {
      const allowed = await api.requestModuleChange(currentId, currentFrameWindow(), action, confirmNavigation);
      if (!allowed) announce('Le changement a été annulé. Le module actuel reste ouvert.');
      return allowed;
    } finally {
      changePending = false;
    }
  }

  function makeModuleUrl(id) {
    // Never pass a launch path to an unrelated module. In particular, Kanban
    // can edit a chosen file, so an arbitrary Peergos path must not reach it.
    const context = api.contextForModule(id, route);
    return api.moduleUrl(id, context, document.baseURI);
  }

  function openModule(id) {
    const module = findModule(id);
    if (!module) return Promise.resolve(false);
    const action = () => {
      const moduleUrl = makeModuleUrl(id);
      pendingModule = id;
      frameLoaded = false;
      $('#module-loading').hidden = false;
      $('#module-error').hidden = true;
      frame.hidden = false;
      frame.title = `${module.title} — GUUU Peergos`;
      setModuleState(id);
      expectedFrameUrl = moduleUrl;
      frame.src = expectedFrameUrl;
      $('#workspace').focus({ preventScroll: true });
      announce(`${module.title} s’ouvre dans la suite GUUU.`);
    };
    if (activeModule === id && frameLoaded) {
      notifyNativeModule(id);
      return Promise.resolve(true);
    }
    if (pendingModule === id) return Promise.resolve(true);
    return authorizedChange(id, action).catch(() => {
      announce('Le module ne peut pas être quitté en sécurité. Réessayez après avoir enregistré ou arrêté votre travail.');
      return false;
    });
  }

  frame.addEventListener('load', () => {
    if (!pendingModule) return;
    try {
      const childDocument = frame.contentDocument;
      const marker = childDocument && childDocument.querySelector('[data-global-nav]');
      if (!childDocument || !api.isExpectedModuleDocument(childDocument.location.href, expectedFrameUrl, Boolean(marker), window.location.origin)) {
        throw new Error('The requested module document was not loaded.');
      }
      marker.remove();
      childDocument.documentElement.style.setProperty('--global-nav-height', '0px');
      frameLoaded = true;
      $('#module-loading').hidden = true;
      $('#module-error').hidden = true;
      announce(`${findModule(pendingModule)?.title || 'Module'} est prêt.`);
      notifyNativeModule(pendingModule);
    } catch (error) {
      $('#module-loading').hidden = true;
      $('#module-error').hidden = false;
      frame.hidden = true;
      announce('Le document du module est introuvable ou ne respecte pas l’origine locale de la suite. Vous pouvez réessayer.');
      notifyNativeModule(activeModule);
    }
    pendingModule = null;
  });

  $('#retry-module').addEventListener('click', () => {
    if (activeModule) openModule(activeModule);
  });
  $('#close-module').addEventListener('click', () => {
    authorizedChange(null, hideModule).catch(() => announce('Le module ne peut pas être quitté en sécurité.'));
  });
  $('#return-home').addEventListener('click', () => {
    authorizedChange(null, hideModule).catch(() => announce('Le module ne peut pas être quitté en sécurité.'));
  });
  $('#clear-context').addEventListener('click', () => {
    contextPanel.hidden = true;
    route.path = null;
    route.modules = [];
    route.kind = 'landing';
    route.contextKind = null;
    renderCatalog([]);
    announce('Contexte Peergos ignoré. Tous les outils sont affichés.');
  });
  $('#use-folder').addEventListener('click', () => {
    if (launchRoute.kind !== 'choice' || !launchRoute.path || route.kind === 'landing') return;
    if (route.contextKind === 'folder') Object.assign(route, launchRoute);
    else Object.assign(route, api.folderContext(launchRoute));
    renderLaunchContext();
    announce(route.contextKind === 'folder' ? 'Chemin choisi comme dossier.' : 'Choix de fichier rétabli.');
  });
  $('[data-home-link]').addEventListener('click', (event) => {
    event.preventDefault();
    authorizedChange(null, hideModule).catch(() => announce('Le module ne peut pas être quitté en sécurité.'));
  });

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('message', async (event) => {
      if (!window.parent || window.parent === window || !window.location.origin || window.location.origin === 'null'
        || event.source !== window.parent || event.origin !== window.location.origin) return;
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (message.type === 'guuu-exit' && nativeMode && Number.isSafeInteger(message.requestId) && message.requestId > 0) {
        window.parent.postMessage({ type: 'guuu-exit-pending', requestId: message.requestId }, window.location.origin);
        let allowed = false;
        try { allowed = await authorizedChange(null, () => {}); }
        catch { announce('Le module ne peut pas être quitté en sécurité.'); }
        window.parent.postMessage({ type: 'guuu-exit-result', requestId: message.requestId, allowed: Boolean(allowed) }, window.location.origin);
        return;
      }
      if (message.type !== 'guuu-navigate' || typeof message.module !== 'string' || !findModule(message.module)) return;
      // Reuse the same confirmation, upload wait and dirty-editor guards as
      // local navigation. A canceled request restores the wrapper's selection.
      const allowed = await openModule(message.module);
      if (!allowed) notifyNativeModule(activeModule);
    });
  }

  renderNavigation();
  renderLaunchContext();
  // A native menu selection uses the same guarded entry point as the shell
  // navigation. Invalid IDs and invalid launch paths stay on the safe view.
  if (requestedModule && route.contextKind !== 'invalid') openModule(requestedModule);
  else notifyNativeModule('');
})();
