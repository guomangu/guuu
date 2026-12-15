(function exposeModules(root, factory) {
  const api = factory(root);
  if (root) root.GUUUModules = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof globalThis === 'object' ? globalThis : this, function createModuleApi(root) {
  'use strict';

  const modules = Object.freeze([
    Object.freeze({ id: 'peergos-mediacenter', title: 'Media Center', icon: '▶', category: 'Médias', description: 'Films, séries et musique dans votre bibliothèque.', extensions: ['mp4', 'webm', 'mkv', 'mp3', 'flac', 'ogg', 'm4a'], folderAction: false }),
    Object.freeze({ id: 'peergos-pdf-studio', title: 'PDF Studio', icon: '▤', category: 'Documents', description: 'Fusionnez, extrayez, tournez et signez vos PDF.', extensions: ['pdf'], folderAction: false }),
    Object.freeze({ id: 'peergos-kanban', title: 'Kanban', icon: '▥', category: 'Organisation', description: 'Organisez vos tâches et vos listes.', extensions: ['kanban'], folderAction: false }),
    Object.freeze({ id: 'peergos-clip-studio', title: 'Clip Studio', icon: '✂', category: 'Médias', description: 'Préparez vos opérations de découpe et conversion.', extensions: ['mp4', 'webm', 'mkv', 'avi', 'mov'], folderAction: false }),
    Object.freeze({ id: 'peergos-calendar-view', title: 'Agenda', icon: '▦', category: 'Organisation', description: 'Consultez et gérez vos calendriers iCalendar.', extensions: ['ics'], folderAction: false }),
    Object.freeze({ id: 'peergos-podcaster', title: 'Podcaster', icon: '♫', category: 'Médias', description: 'Écoutez vos livres audio et retrouvez votre progression.', extensions: ['m4b', 'mp3', 'ogg', 'opus', 'm4a'], folderAction: true }),
    Object.freeze({ id: 'peergos-comic-reader', title: 'Comics & Manga', icon: '▧', category: 'Lecture', description: 'Lisez vos archives CBZ et ZIP.', extensions: ['cbz', 'zip'], folderAction: false }),
    Object.freeze({ id: 'peergos-wiki', title: 'Wiki', icon: '✎', category: 'Documents', description: 'Parcourez, recherchez et éditez vos notes Markdown.', extensions: ['md', 'markdown'], folderAction: true }),
  ]);
  const moduleIds = new Set(modules.map((item) => item.id));
  const mediaCenterId = 'peergos-mediacenter';
  const wikiId = 'peergos-wiki';
  const transientModules = new Set(['peergos-pdf-studio', 'peergos-clip-studio']);

  function asParams(search) {
    if (search instanceof URLSearchParams) return new URLSearchParams(search);
    if (search && typeof search === 'object') {
      const params = new URLSearchParams();
      for (const key of ['path', 'theme', 'lang']) {
        if (typeof search[key] === 'string' && (search[key] !== '' || key === 'theme')) params.set(key, search[key]);
      }
      return params;
    }
    const value = typeof search === 'string' ? search : '';
    return new URLSearchParams(value.startsWith('?') ? value.slice(1) : value);
  }

  function pathExtension(path) {
    if (typeof path !== 'string' || path.length === 0 || path.endsWith('/') || path.endsWith('\\')) return '';
    const lastSegment = path.split(/[\\/]/).pop() || '';
    const dot = lastSegment.lastIndexOf('.');
    if (dot <= 0 || dot === lastSegment.length - 1) return '';
    return lastSegment.slice(dot + 1).toLowerCase();
  }

  function modulesForPath(path) {
    const extension = pathExtension(path);
    if (!extension) return [];
    return modules.filter((item) => item.extensions.includes(extension)).map((item) => item.id);
  }

  function isValidLaunchPath(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(path)) return false;
    if (path === '/') return true;
    const parts = path.slice(1).replace(/\/$/, '').split('/');
    return parts.every((part) => part.length > 0 && !part.startsWith('.'));
  }

  function routeContext(search) {
    const params = asParams(search);
    const path = params.has('path') ? params.get('path') : null;
    const theme = params.has('theme') ? params.get('theme') : null;
    const lang = params.has('lang') ? params.get('lang') : null;
    if (path === null || path === '') return Object.freeze({ kind: 'landing', path: null, theme, lang, modules: [] });

    if (!isValidLaunchPath(path)) return Object.freeze({ kind: 'unsupported', contextKind: 'invalid', path: null, theme, lang, modules: [] });
    // Peergos may supply a folder without a trailing slash, including names
    // that look like files. The user must choose how to interpret the path.
    return Object.freeze({ kind: 'choice', contextKind: 'launch', path, theme, lang, modules: modulesForPath(path) });
  }

  function folderContext(route) {
    if (!route || !isValidLaunchPath(route.path)) throw new TypeError('Invalid Peergos folder path.');
    const path = route.path === '/' ? '/' : `${route.path.replace(/\/$/, '')}/`;
    return Object.freeze({ kind: 'choice', contextKind: 'folder', path, theme: route.theme, lang: route.lang,
      modules: modules.filter((item) => item.folderAction).map((item) => item.id) });
  }

  function requestedModule(search) {
    // The native menu supplies one exact module ID. Unknown, repeated or
    // malformed values leave the suite on its normal landing/context view.
    const values = asParams(typeof search === 'string' || search instanceof URLSearchParams ? search : '').getAll('module');
    return values.length === 1 && moduleIds.has(values[0]) ? values[0] : null;
  }

  function resolveTheme(theme, prefersDark) {
    if (typeof theme === 'string') {
      const value = theme.toLowerCase();
      if (value.includes('dark')) return 'dark';
      if (value === '' || value.includes('light')) return 'light';
    }
    return prefersDark ? 'dark' : 'light';
  }

  function contextForModule(id, route) {
    if (!moduleIds.has(id)) throw new TypeError('Unknown GUUU module id.');
    const source = route && typeof route === 'object' ? route : {};
    const canReceivePath = source.kind !== 'unsupported' && source.contextKind !== 'ambiguous' && Array.isArray(source.modules) && source.modules.includes(id);
    return Object.freeze({
      path: canReceivePath && typeof source.path === 'string' ? source.path : null,
      theme: typeof source.theme === 'string' ? source.theme : null,
      lang: typeof source.lang === 'string' ? source.lang : null,
    });
  }

  function moduleUrl(id, query, baseUrl) {
    if (!moduleIds.has(id)) throw new TypeError('Unknown GUUU module id.');
    const pageBase = typeof baseUrl === 'string' && baseUrl ? baseUrl : (rootDocumentBase());
    const shellUrl = new URL(pageBase);
    const sandboxIds = shellUrl.searchParams.getAll('pgi');
    if (sandboxIds.length > 1 || (sandboxIds.length === 1 && !/^[0-9a-fA-F]{32}$/.test(sandboxIds[0]))) {
      throw new TypeError('Invalid Peergos sandbox identifier.');
    }
    const base = new URL('.', pageBase);
    const url = new URL(`modules/${id}/assets/index.html`, base);
    // Callers may pass the launch decision directly. Refilter path associations
    // here as well as in the shell so an unrelated module never receives a
    // file path, including consumers that use this helper without the UI.
    const safeQuery = query && typeof query === 'object' && Array.isArray(query.modules)
      ? contextForModule(id, query)
      : query;
    const params = asParams(safeQuery);
    for (const key of ['path', 'theme', 'lang']) {
      const value = params.get(key);
      if (value !== null && (value !== '' || key === 'theme')) url.searchParams.set(key, value);
    }
    // Peergos's sandbox service worker uses pgi to associate nested navigation
    // with the installed app. Never forward arbitrary shell query parameters.
    if (sandboxIds.length === 1) url.searchParams.set('pgi', sandboxIds[0]);
    const currentOrigin = rootLocationOrigin();
    if (currentOrigin && url.origin !== currentOrigin) throw new TypeError('GUUU modules must stay on the suite origin.');
    return url.href;
  }

  function rootDocumentBase() {
    try { return root.document.baseURI; } catch { return ''; }
  }

  function rootLocationOrigin() {
    try { return root.location.origin; } catch { return ''; }
  }

  // A load event also fires for HTTP error pages. Only accept the requested
  // same-origin module document with the native navigation marker.
  function isExpectedModuleDocument(actualUrl, expectedUrl, hasMarker, origin) {
    try {
      const actual = new URL(actualUrl);
      const expected = new URL(expectedUrl);
      return Boolean(hasMarker && origin && actual.origin === origin && expected.origin === origin && actual.pathname === expected.pathname);
    } catch { return false; }
  }

  async function requestModuleChange(currentId, currentWindow, action, confirmAction) {
    if (typeof action !== 'function') return false;
    if (currentId === mediaCenterId) {
      const guard = currentWindow && currentWindow.MediaCenterUploadNavigation;
      if (!guard || typeof guard.navigateFromShell !== 'function') return false;
      return Boolean(await guard.navigateFromShell(action, confirmAction));
    }
    if (currentId === wikiId) {
      const lifecycle = currentWindow && currentWindow.GUUUModuleLifecycle;
      if (!lifecycle || typeof lifecycle.navigateFromShell !== 'function') return false;
      return Boolean(await lifecycle.navigateFromShell(action, confirmAction));
    }
    if (transientModules.has(currentId)) {
      const confirm = typeof confirmAction === 'function' ? confirmAction : (root && typeof root.confirm === 'function' ? root.confirm.bind(root) : () => false);
      const module = modules.find((item) => item.id === currentId);
      const message = `${module ? module.title : 'Ce module'} contient des résultats ou des sélections locaux. Exportez ou enregistrez tout ce que vous souhaitez garder avant de le quitter. Continuer ?`;
      if (!await confirm(message)) return false;
    }
    action();
    return true;
  }

  return Object.freeze({
    modules,
    modulesForPath,
    routeContext,
    folderContext,
    requestedModule,
    resolveTheme,
    contextForModule,
    moduleUrl,
    isExpectedModuleDocument,
    requestModuleChange,
  });
});
