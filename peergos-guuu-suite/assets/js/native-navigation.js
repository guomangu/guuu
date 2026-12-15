/* Native Peergos navigation bridge. The packaged module is a direct child of
 * sandbox.html so its requests retain the Peergos instance's service worker. */
(function exposeNativeNavigation(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document && root.location) api.install(root);
})(typeof window === 'object' ? window : null, function createNativeNavigation() {
  'use strict';

  const moduleIds = Object.freeze([
    'peergos-mediacenter', 'peergos-pdf-studio', 'peergos-kanban',
    'peergos-clip-studio', 'peergos-calendar-view', 'peergos-podcaster',
    'peergos-comic-reader', 'peergos-wiki',
  ]);
  const transientModules = new Set(['peergos-pdf-studio', 'peergos-clip-studio']);
  const names = Object.freeze({
    'peergos-pdf-studio': 'PDF Studio',
    'peergos-clip-studio': 'Clip Studio',
  });
  const isModule = (id) => typeof id === 'string' && moduleIds.includes(id);
  const isRequestId = (id) => Number.isSafeInteger(id) && id > 0;

  function nativeContext(href) {
    try {
      const url = new URL(href);
      const match = /\/modules\/([^/]+)\/assets\/index\.html$/.exec(url.pathname);
      const params = url.searchParams;
      const module = match && match[1];
      if (!isModule(module) || params.getAll('native').length !== 1 || params.get('native') !== '1'
        || params.getAll('pgi').length !== 1 || !/^[a-f0-9]{32}$/i.test(params.get('pgi') || '')
        || params.getAll('module').length !== 1 || params.get('module') !== module) return null;
      return { module, url };
    } catch { return null; }
  }

  function moduleUrl(context, target) {
    if (!context || !isModule(context.module) || !isModule(target)) throw new TypeError('Module GUUU invalide.');
    const url = new URL('../../' + target + '/assets/index.html', context.url);
    // Launch paths and write grants belong to the initial document. Never
    // forward them to a different tool.
    for (const key of ['pgi', 'theme', 'username', 'lang']) {
      const values = context.url.searchParams.getAll(key);
      if (values.length === 1 && values[0].length <= 256) url.searchParams.set(key, values[0]);
    }
    url.searchParams.set('native', '1');
    url.searchParams.set('module', target);
    return url.href;
  }

  function prepareMediaImport(doc, win) {
    const panel = doc.querySelector('#upload-panel');
    const progress = doc.querySelector('#upload-progress-summary');
    const active = doc.querySelector('#upload-active-item');
    if (!panel || !progress || !panel.parentNode) return;
    const details = doc.createElement('details');
    details.className = 'native-media-import';
    const summary = doc.createElement('summary');
    const title = doc.createElement('span');
    title.textContent = 'Import de médias';
    const status = doc.createElement('span');
    status.className = 'native-media-import-status';
    status.textContent = progress.textContent;
    summary.append(title, status);
    details.append(summary);
    panel.before(details);
    details.append(panel);
    // Keep transfer status visible when the import controls are collapsed.
    if (typeof win.MutationObserver === 'function') {
      const observer = new win.MutationObserver(() => {
        const label = progress.textContent + (active && !active.hidden && active.textContent ? ' · ' + active.textContent : '');
        if (status.textContent !== label) status.textContent = label;
      });
      observer.observe(progress, { childList: true, characterData: true, subtree: true });
      if (active) observer.observe(active, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    }
  }

  function install(win) {
    const doc = win.document;
    const context = nativeContext(win.location.href);
    if (!context || win.parent === win || !win.location.origin || win.location.origin === 'null') return false;
    const origin = win.location.origin;
    const send = (message) => win.parent.postMessage(message, origin);
    let pending = false;
    let dialog = null;

    function ask(message) {
      if (dialog || typeof doc.createElement !== 'function') return Promise.resolve(false);
      const element = doc.createElement('dialog');
      if (typeof element.showModal !== 'function') return Promise.resolve(false);
      element.className = 'guuu-navigation-confirm';
      element.setAttribute('aria-labelledby', 'guuu-navigation-title');
      const title = doc.createElement('h2');
      title.id = 'guuu-navigation-title';
      title.textContent = 'Quitter cet outil ?';
      const text = doc.createElement('p');
      text.textContent = message;
      const actions = doc.createElement('div');
      const cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.textContent = 'Rester ici';
      const accept = doc.createElement('button');
      accept.type = 'button';
      accept.textContent = 'Continuer';
      actions.append(cancel, accept);
      element.append(title, text, actions);
      doc.body.append(element);
      dialog = element;
      return new Promise((resolve) => {
        let settled = false;
        const finish = (allowed) => {
          if (settled) return;
          settled = true;
          if (element.open) element.close();
          element.remove();
          dialog = null;
          resolve(allowed);
        };
        cancel.addEventListener('click', () => finish(false));
        accept.addEventListener('click', () => finish(true));
        element.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
        element.addEventListener('close', () => finish(false));
        try { element.showModal(); cancel.focus(); } catch { finish(false); }
      });
    }

    async function allowLeave() {
      if (context.module === 'peergos-mediacenter' || context.module === 'peergos-wiki') {
        const guard = context.module === 'peergos-mediacenter' ? win.MediaCenterUploadNavigation : win.GUUUModuleLifecycle;
        if (!guard || typeof guard.navigateFromShell !== 'function') return false;
        return Boolean(await guard.navigateFromShell(() => {}, ask));
      }
      if (transientModules.has(context.module)) {
        return Boolean(await ask(names[context.module] + ' peut contenir des résultats ou des sélections locaux. Enregistrez ou exportez ce que vous souhaitez conserver avant de quitter. Continuer ?'));
      }
      return true;
    }

    win.addEventListener('message', async (event) => {
      if (event.source !== win.parent || event.origin !== origin || !event.data || typeof event.data !== 'object') return;
      const message = event.data;
      if (!isRequestId(message.requestId)) return;
      const navigating = message.type === 'guuu-navigate' && isModule(message.module);
      const exiting = message.type === 'guuu-exit';
      if (!navigating && !exiting) return;
      const result = (allowed) => send(navigating
        ? { type: 'guuu-navigate-result', requestId: message.requestId, module: message.module, allowed }
        : { type: 'guuu-exit-result', requestId: message.requestId, allowed });
      if (pending) { result(false); return; }
      if (navigating && message.module === context.module) { result(true); return; }
      const destination = navigating ? moduleUrl(context, message.module) : null;
      pending = true;
      send(navigating
        ? { type: 'guuu-navigate-pending', requestId: message.requestId, module: message.module }
        : { type: 'guuu-exit-pending', requestId: message.requestId });
      let replied = false;
      try {
        const allowed = await allowLeave();
        result(allowed);
        replied = true;
        if (allowed && navigating) win.location.replace(destination);
      } catch {
        if (!replied) result(false);
        else send({ type: 'guuu-module', module: context.module });
      } finally {
        pending = false;
      }
    });

    const ready = () => {
      doc.documentElement.dataset.nativeSuite = 'true';
      doc.documentElement.dataset.nativeModule = context.module;
      const theme = (context.url.searchParams.get('theme') || '').toLowerCase();
      doc.documentElement.dataset.guuuTheme = theme.includes('dark') ? 'dark'
        : theme.includes('light') ? 'light'
          : win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      const nav = doc.querySelector('[data-global-nav]');
      if (nav) nav.remove();
      if (context.module === 'peergos-mediacenter') prepareMediaImport(doc, win);
      doc.documentElement.style.setProperty('--global-nav-height', '0px');
      send({ type: 'guuu-module', module: context.module });
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ready, { once: true });
    else ready();
    return true;
  }

  return Object.freeze({ moduleIds, isModule, isRequestId, nativeContext, moduleUrl, install });
});
