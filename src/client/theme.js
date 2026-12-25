(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var boot = window.__MD_BOOT__ || {};
  var STORAGE_KEY = 'markink-theme';
  var VALID = Object.assign(Object.create(null), { auto: true, light: true, dark: true });
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  var SUN_PATH = 'M10 3.5V2m0 16v-1.5M4.7 4.7 3.6 3.6m12.8 12.8-1.1-1.1M3.5 10H2m16 0h-1.5M4.7 15.3l-1.1 1.1m12.8-12.8-1.1 1.1M13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z';
  var MOON_PATH = 'M15.6 12.4A5.8 5.8 0 0 1 7.6 4.4a6 6 0 1 0 8 8Z';

  function readPref() {
    var fallback = VALID[boot.defaultTheme] ? boot.defaultTheme : 'auto';
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved && VALID[saved]) return saved;
    } catch (_) {}
    return fallback;
  }

  function resolveTheme(pref) {
    if (pref === 'dark') return 'dark';
    if (pref === 'light') return 'light';
    return media && media.matches ? 'dark' : 'light';
  }

  function syncUi(pref, resolved) {
    var toggle = document.getElementById('theme-toggle-btn');
    if (toggle) {
      var isDark = resolved === 'dark';
      var nextLabel = isDark ? '切换浅色外观' : '切换深色外观';
      toggle.setAttribute('aria-label', nextLabel);
      toggle.setAttribute('title', nextLabel + ' (D)');
      toggle.setAttribute('aria-pressed', String(isDark));
      var path = toggle.querySelector('path');
      if (path) path.setAttribute('d', isDark ? SUN_PATH : MOON_PATH);
    }
    document.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
      var active = btn.getAttribute('data-theme-choice') === pref;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('active', active);
    });
  }

  function notifyEmbeds(resolved) {
    document.querySelectorAll('iframe.html-embed-frame').forEach(function (iframe) {
      if (!iframe.contentWindow) return;
      try {
        iframe.contentWindow.postMessage({ type: 'markink-theme', theme: resolved }, '*');
      } catch (_) {}
    });
  }

  function applyTheme(pref, persist) {
    var normalized = VALID[pref] ? pref : 'auto';
    var resolved = resolveTheme(normalized);
    var root = document.documentElement;
    var changed = root.dataset.theme !== resolved;
    root.dataset.themePref = normalized;
    root.dataset.theme = resolved;
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, normalized); } catch (_) {}
    }
    syncUi(normalized, resolved);
    notifyEmbeds(resolved);
    if (changed) {
      document.dispatchEvent(new CustomEvent('markink:theme', {
        detail: { pref: normalized, theme: resolved },
      }));
    }
    return resolved;
  }

  app.getTheme = function () {
    return document.documentElement.dataset.theme || resolveTheme(readPref());
  };
  app.getThemePreference = function () {
    return document.documentElement.dataset.themePref || readPref();
  };
  app.setTheme = function (pref) {
    return applyTheme(pref, true);
  };
  app.toggleTheme = function () {
    var current = app.getTheme();
    return applyTheme(current === 'dark' ? 'light' : 'dark', true);
  };

  var toggleBtn = document.getElementById('theme-toggle-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', function () {
      app.toggleTheme();
    });
  }

  document.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      app.setTheme(btn.getAttribute('data-theme-choice'));
    });
  });

  if (media) {
    var onMediaChange = function () {
      if (app.getThemePreference() === 'auto') {
        applyTheme('auto', false);
      }
    };
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onMediaChange);
    else if (typeof media.addListener === 'function') media.addListener(onMediaChange);
  }

  // Reply immediately when sandboxed HTML iframes boot and ask for the active theme.
  window.addEventListener('message', function (e) {
    if (!e.data || e.data.type !== 'md-preview-theme-req' || !e.source) return;
    try {
      e.source.postMessage({ type: 'markink-theme', theme: app.getTheme() }, '*');
    } catch (_) {}
  });

  // Sync button icons and segmented control with the head boot state.
  syncUi(app.getThemePreference(), app.getTheme());
})();
