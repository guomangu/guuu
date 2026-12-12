(() => {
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
  if (backButton) {
    backButton.addEventListener('click', () => {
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
    });
  }
})();
