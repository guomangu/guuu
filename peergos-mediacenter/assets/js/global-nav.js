(() => {
  function createUploadNavigationGuard(options) {
    const settings = options || {};
    const getQueue = typeof settings.getQueue === 'function' ? settings.getQueue : () => null;
    const confirmAction = typeof settings.confirm === 'function'
      ? settings.confirm
      : (typeof window.confirm === 'function' ? window.confirm.bind(window) : () => false);
    const onError = typeof settings.onError === 'function' ? settings.onError : () => {};
    let shellUnloadApproved = false;
    let shellUnloadTimer = null;

    function clearShellUnloadApproval() {
      shellUnloadApproved = false;
      if (shellUnloadTimer !== null) window.clearTimeout(shellUnloadTimer);
      shellUnloadTimer = null;
    }

    function approveOneShellUnload() {
      clearShellUnloadApproval();
      shellUnloadApproved = true;
      shellUnloadTimer = window.setTimeout(clearShellUnloadApproval, 1500);
    }

    function consumeShellUnloadApproval() {
      if (!shellUnloadApproved) return false;
      // The timer is retained to expire harmlessly; the bypass itself is
      // consumed synchronously and cannot suppress a later unload event.
      shellUnloadApproved = false;
      return true;
    }

    function inspect() {
      const queue = getQueue();
      if (!queue || typeof queue.getItems !== 'function' || typeof queue.getState !== 'function') {
        return { queue: null, items: [], state: { running: false } };
      }
      return { queue, items: queue.getItems(), state: queue.getState() };
    }

    function reviewItems(items) {
      return items.filter((item) => ['needs-review', 'conflict'].includes(item.status) || (item.offset > 0 && item.status !== 'done'));
    }

    function pendingItems(items) {
      return items.filter((item) => ['queued', 'paused', 'checking', 'uploading', 'failed', 'needs-review', 'conflict'].includes(item.status));
    }

    function shouldWarnBeforeUnload() {
      const { items, state } = inspect();
      return Boolean(state.running || pendingItems(items).length || reviewItems(items).length);
    }

    async function requestLeave(shellConfirm) {
      const ask = typeof shellConfirm === 'function' ? shellConfirm : confirmAction;
      let snapshot = inspect();
      const queue = snapshot.queue;
      if (!queue) return true;

      let approvedActiveFile = false;
      if (snapshot.state.running) {
        const decision = ask(
          'Un transfert est en cours. Media Center terminera le fichier actif avant de naviguer; les fichiers suivants ne seront pas envoyés et leur sélection locale sera perdue. Continuer ?'
        );
        const accepted = decision && typeof decision.then === 'function' ? await decision : decision;
        if (!accepted) return false;
        if (typeof queue.stopAfterCurrentFile !== 'function') {
          onError('La file ne peut pas garantir la fin du fichier actif. Restez sur cette page jusqu’à la fin du transfert.');
          return false;
        }
        try {
          await queue.stopAfterCurrentFile();
          approvedActiveFile = true;
        } catch (error) {
          onError('La file n’a pas pu s’arrêter proprement. Restez sur cette page et vérifiez son état.');
          return false;
        }
        snapshot = inspect();
      }

      const needsReview = reviewItems(snapshot.items);
      if (needsReview.length) {
        const names = needsReview.slice(0, 3).map((item) => item.relativePath).join(', ');
        const suffix = needsReview.length > 3 ? ' et ' + (needsReview.length - 3) + ' autre(s)' : '';
        const accepted = await ask(
          'Un fichier Peergos est partiel ou son état est incertain (' + names + suffix + '). Il ne pourra pas être repris automatiquement après navigation; vérifiez-le manuellement dans Peergos. La file locale disparaîtra. Naviguer quand même ?'
        );
        if (!accepted) return false;
        if (typeof queue.markPartialForReview === 'function') {
          queue.markPartialForReview('Navigation confirmée pendant un transfert partiel. Vérifiez le fichier dans Peergos; aucune reprise après rechargement n’est garantie.');
        }
        return true;
      }

      if (!approvedActiveFile && pendingItems(snapshot.items).length) {
        return Boolean(await ask(
          'La sélection locale et les fichiers encore en attente seront perdus en quittant Media Center. Un transfert futur devra être préparé à nouveau. Naviguer ?'
        ));
      }
      return true;
    }

    async function navigateFromShell(action, shellConfirm) {
      if (typeof action !== 'function') return false;
      let accepted = false;
      try {
        accepted = await requestLeave(shellConfirm);
      } catch (error) {
        return false;
      }
      if (!accepted) return false;
      approveOneShellUnload();
      try {
        action();
        return true;
      } catch (error) {
        clearShellUnloadApproval();
        return false;
      }
    }

    return Object.freeze({ requestLeave, shouldWarnBeforeUnload, navigateFromShell, consumeShellUnloadApproval });
  }

  window.MediaCenterNavigationGuard = Object.freeze({ createUploadNavigationGuard });

  const nav = document.querySelector('[data-global-nav]');
  if (!nav) return;

  const menu = nav.querySelector('.global-app-menu');
  const syncNavHeight = () => {
    document.documentElement.style.setProperty('--global-nav-height', `${nav.getBoundingClientRect().height}px`);
  };

  syncNavHeight();
  if (menu) menu.addEventListener('toggle', syncNavHeight);
  window.addEventListener('resize', syncNavHeight, { passive: true });

  const backButton = nav.querySelector('[data-global-back]');
  let navigationPending = false;
  let approvedNavigation = false;
  let approvedNavigationTimer = null;

  async function allowNavigation() {
    const guard = window.MediaCenterUploadNavigation;
    if (!guard || typeof guard.requestLeave !== 'function') return true;
    try {
      return await guard.requestLeave();
    } catch (error) {
      return false;
    }
  }

  async function runGuardedNavigation(action, control) {
    if (navigationPending) return;
    if (!window.MediaCenterUploadNavigation) {
      action();
      return;
    }
    navigationPending = true;
    const oldBusy = nav.getAttribute('aria-busy');
    const oldDisabled = control && 'disabled' in control ? control.disabled : null;
    nav.setAttribute('aria-busy', 'true');
    if (control && 'disabled' in control) control.disabled = true;
    try {
      if (await allowNavigation()) {
        approvedNavigation = true;
        action();
        if (approvedNavigationTimer !== null) window.clearTimeout(approvedNavigationTimer);
        approvedNavigationTimer = window.setTimeout(() => {
          approvedNavigation = false;
          approvedNavigationTimer = null;
        }, 1000);
      }
    } finally {
      navigationPending = false;
      if (oldBusy === null) nav.removeAttribute('aria-busy');
      else nav.setAttribute('aria-busy', oldBusy);
      if (control && 'disabled' in control && oldDisabled !== null) control.disabled = oldDisabled;
    }
  }

  if (backButton) {
    backButton.addEventListener('click', () => {
      runGuardedNavigation(() => {
        let sameOriginReferrer = false;
        try {
          sameOriginReferrer = Boolean(document.referrer) && new URL(document.referrer).origin === window.location.origin;
        } catch {
          sameOriginReferrer = false;
        }

        if (window.history.length > 1 && sameOriginReferrer) {
          window.history.back();
        } else {
          window.location.assign('/');
        }
      }, backButton);
    });
  }

  const appLinks = typeof nav.querySelectorAll === 'function' ? nav.querySelectorAll('a[data-app-link]') : [];
  const paths = { 'media-center': '/', 'comic-reader': '/apps/comic-reader/' };
  appLinks.forEach((link) => {
    // Ignore stale links to retired tools or other origins.
    let target;
    try { target = new URL(link.href, window.location.href); } catch { link.remove(); return; }
    if (!Object.prototype.hasOwnProperty.call(paths, link.dataset.appLink) ||
        target.origin !== window.location.origin || target.pathname !== paths[link.dataset.appLink]) {
      link.remove();
      return;
    }
    link.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (link.target && link.target !== '_self' || link.hasAttribute('download')) return;
      event.preventDefault();
      const targetUrl = new URL(link.href, window.location.href);
      if (targetUrl.href === window.location.href) return;
      runGuardedNavigation(() => window.location.assign(targetUrl.href), link);
    });
  });

  window.addEventListener('beforeunload', (event) => {
    if (approvedNavigation) {
      approvedNavigation = false;
      if (approvedNavigationTimer !== null) window.clearTimeout(approvedNavigationTimer);
      approvedNavigationTimer = null;
      return;
    }
    const guard = window.MediaCenterUploadNavigation;
    if (guard && typeof guard.consumeShellUnloadApproval === 'function' && guard.consumeShellUnloadApproval()) return;
    if (!guard || typeof guard.shouldWarnBeforeUnload !== 'function' || !guard.shouldWarnBeforeUnload()) return;
    event.preventDefault();
    event.returnValue = '';
  });
})();
