(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var boot = window.__MD_BOOT__ || {};
  var activePageIdx = Number(boot.activeIndex || 0);
  var totalPages = Number(boot.totalPages || 1);
  var isStandalone = Boolean(boot.standalone);

  function getCurrentPageMeta() {
    if (window.__MD_PAGES__) return window.__MD_PAGES__[activePageIdx];
    return window.__MD_CURRENT__ || null;
  }
  function getDocInfo(idx) {
    if (window.__MD_PAGES__) return window.__MD_PAGES__[idx] || null;
    if (window.__MD_DOCS__) return window.__MD_DOCS__[idx] || null;
    return null;
  }
  app.getCurrentPageMeta = getCurrentPageMeta;

  var paper = document.querySelector('.paper');
  var toggleBtn = document.getElementById('toc-toggle-btn');
  var closeBtn = document.getElementById('toc-close-btn');
  var rail = document.getElementById('workspace-rail');
  var railToggle = document.getElementById('rail-toggle');
  var readingBtn = document.getElementById('reading-mode');
  var docsNav = document.getElementById('documents-list');
  var sidebar = document.getElementById('toc-sidebar');
  var isSmall = function () {
    return window.matchMedia('(max-width: 1240px)').matches || document.body.classList.contains('source-editing');
  };

  function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // The live reader and offline bundle share the same server-rendered tree.
  var collapseAllBtn = document.getElementById('toc-collapse-all');
  var foldedDocsKey = 'md-preview-folded-docs:' + location.pathname;
  var COLLAPSE_ICON = 'M4.5 6.5 8 3.5l3.5 3M4.5 9.5 8 12.5l3.5-3';
  var EXPAND_ICON = 'M4.5 5 8 8l3.5-3M4.5 9 8 12l3.5-3';

  function expand(button, open) {
    if (!button) return;
    button.setAttribute('aria-expanded', String(open));
    var panel = document.getElementById(button.getAttribute('aria-controls'));
    if (panel) panel.hidden = !open;
  }

  function saveFoldedDocs() {
    if (!docsNav) return;
    var folded = [];
    docsNav.querySelectorAll('.doc-row').forEach(function (row, i) {
      var btn = row.querySelector('.doc-expand');
      if (btn && btn.getAttribute('aria-expanded') === 'false') folded.push(i);
    });
    try {
      if (folded.length) sessionStorage.setItem(foldedDocsKey, JSON.stringify(folded));
      else sessionStorage.removeItem(foldedDocsKey);
    } catch (_) {}
  }

  function syncCollapseAllBtn() {
    if (!collapseAllBtn || !docsNav) return;
    var buttons = Array.from(docsNav.querySelectorAll('.doc-expand'));
    var anyOpen = buttons.some(function (b) { return b.getAttribute('aria-expanded') === 'true'; });
    var label = anyOpen ? '全部折叠' : '全部展开';
    collapseAllBtn.setAttribute('aria-label', label);
    collapseAllBtn.title = label;
    var path = collapseAllBtn.querySelector('path');
    if (path) path.setAttribute('d', anyOpen ? COLLAPSE_ICON : EXPAND_ICON);
  }

  // Restore any manually folded folders across reloads while keeping all folders open by default.
  if (docsNav) {
    try {
      var savedFolded = JSON.parse(sessionStorage.getItem(foldedDocsKey) || '[]');
      if (Array.isArray(savedFolded) && savedFolded.length) {
        var rowsInit = docsNav.querySelectorAll('.doc-row');
        savedFolded.forEach(function (idx) {
          if (idx !== activePageIdx && rowsInit[idx]) {
            expand(rowsInit[idx].querySelector('.doc-expand'), false);
          }
        });
      }
    } catch (_) {}
    syncCollapseAllBtn();
  }

  if (collapseAllBtn && docsNav) {
    collapseAllBtn.addEventListener('click', function () {
      var buttons = Array.from(docsNav.querySelectorAll('.doc-expand'));
      var anyOpen = buttons.some(function (b) { return b.getAttribute('aria-expanded') === 'true'; });
      buttons.forEach(function (btn) { expand(btn, !anyOpen); });
      saveFoldedDocs();
      syncCollapseAllBtn();
    });
  }

  function activateDocument(idx, linksMatrix) {
    if (!docsNav) return;
    var docs = window.__MD_PAGES__ || window.__MD_DOCS__ || [];
    var getLinks = function (i) {
      if (linksMatrix && Array.isArray(linksMatrix[i])) return linksMatrix[i];
      return (docs[i] && docs[i].links) || [];
    };
    var out = new Set(getLinks(idx));
    var rows = docsNav.querySelectorAll('.doc-row');
    var targetRow = rows[idx];
    var scroller = sidebar ? sidebar.querySelector('.toc-scroll') : null;

    docsNav.querySelector('#toc-nav')?.removeAttribute('id');
    docsNav.querySelectorAll('.toc-link.active').forEach(function (a) {
      a.classList.remove('active');
      a.removeAttribute('aria-current');
    });
    rows.forEach(function (row, i) {
      var title = row.querySelector('.doc-title');
      var current = i === idx;
      if (current) {
        title.setAttribute('aria-current', 'page');
        row.querySelector('.doc-outline').id = 'toc-nav';
        // Keep all other folders persistently open like VS Code; only open target if it was manually folded.
        expand(row.querySelector('.doc-expand'), true);
      } else if (title.hasAttribute('aria-current')) {
        title.removeAttribute('aria-current');
      }
      var incoming = getLinks(i).includes(idx);
      var relation = row.querySelector('.doc-relation');
      if (relation) {
        var empty = !incoming && !out.has(i);
        relation.dataset.empty = empty ? 'true' : 'false';
        if (empty) {
          relation.setAttribute('aria-hidden', 'true');
          relation.removeAttribute('title');
          relation.textContent = '';
        } else {
          relation.removeAttribute('aria-hidden');
          relation.textContent = incoming ? (out.has(i) ? '双向' : '反链') : '出链';
          relation.title = incoming ? (out.has(i) ? '两份文档互相链接' : '这份文档链接到当前页') : '当前文档链接到这里';
        }
      }
    });
    saveFoldedDocs();
    syncCollapseAllBtn();

    if (targetRow && scroller && !scroller.matches(':hover, :focus-within')) {
      var rowRect = targetRow.querySelector('.doc-row-main').getBoundingClientRect();
      var viewRect = scroller.getBoundingClientRect();
      if (rowRect.top < viewRect.top) scroller.scrollTop += rowRect.top - viewRect.top - 8;
      else if (rowRect.bottom > viewRect.bottom) scroller.scrollTop += rowRect.bottom - viewRect.bottom + 8;
    }
  }

  // ---- Sidebar & Right Rail (Default reading-first: empty rail stays quietly tucked on desktop!) ----
  if (toggleBtn) {
    toggleBtn.addEventListener('click', function () {
      if (isSmall()) {
        document.body.classList.toggle('toc-open-mobile');
        if (rail && document.body.classList.contains('toc-open-mobile')) showRail(false);
      } else {
        if (document.body.classList.contains('canvas-zoom-tuck-left')) {
          document.body.classList.remove('canvas-zoom-tuck-left', 'toc-collapsed');
        } else {
          document.body.classList.toggle('toc-collapsed');
        }
        syncDesktopLayout();
      }
    });
  }
  if (closeBtn) {
    closeBtn.addEventListener('click', function () {
      if (isSmall()) document.body.classList.remove('toc-open-mobile');
      else {
        document.body.classList.add('toc-collapsed');
        syncDesktopLayout();
      }
    });
  }

  // Keep article prose and wide blocks clear of a widened TOC sidebar without overlapping
  // the right annotation rail or disturbing the default centered layout.
  function syncDesktopLayout() {
    var root = document.documentElement;
    var layout = app.layoutEl || document.querySelector('.layout');
    if (!paper || !layout) return;
    var scale = (Number(paper.dataset.zoom) || 100) / 100;
    if (isSmall() || document.body.classList.contains('reading-mode') || scale > 1.001) {
      root.style.removeProperty('--canvas-shift');
      root.style.removeProperty('--desktop-wide-measure');
      return;
    }
    var W = layout.clientWidth;
    if (!W) return;
    var rootStyle = getComputedStyle(root);
    var edge = parseFloat(rootStyle.getPropertyValue('--island-edge')) || 12;
    var gap = 20;
    var tocVisible = Boolean(
      sidebar &&
      !document.body.classList.contains('toc-collapsed') &&
      !document.body.classList.contains('canvas-zoom-tuck-left')
    );
    var railVisible = Boolean(
      rail &&
      !document.body.classList.contains('rail-collapsed') &&
      !document.body.classList.contains('canvas-zoom-tuck-right')
    );
    var tocW = tocVisible ? sidebar.getBoundingClientRect().width : 0;
    var railW = railVisible ? rail.getBoundingClientRect().width : 0;
    var reservedRailW = rail ? (parseFloat(rootStyle.getPropertyValue('--rail-width')) || 300) : 0;

    var paperStyle = getComputedStyle(paper);
    var padX = (parseFloat(paperStyle.paddingLeft) || 0) + (parseFloat(paperStyle.paddingRight) || 0);
    var innerMax = Math.max(320, paper.offsetWidth - padX);
    var baseHalf = Math.max(284, reservedRailW) + edge + gap;
    var baseMeasure = Math.max(320, Math.min(innerMax, Math.floor(W - 2 * baseHalf)));

    var leftBound = tocVisible ? (edge + tocW + gap) : 16;
    var rightBound = railVisible ? (W - edge - railW - gap) : (W - 24);
    var corridorW = Math.max(320, Math.floor((rightBound - leftBound) / scale));

    var measure = Math.min(baseMeasure, corridorW);
    var center = W / 2;
    var visualMeasure = measure * scale;
    var neededShift = Math.max(0, leftBound - (center - visualMeasure / 2));
    var maxRightShift = Math.max(0, rightBound - (center + visualMeasure / 2));
    var maxStageShift = Math.max(0, Math.floor((W - 32 - paper.offsetWidth * scale) / 2));
    var shift = Math.min(neededShift, maxRightShift, maxStageShift);

    if (shift < neededShift - 0.5) {
      var availHalf = (center + shift) - leftBound;
      if (availHalf > 160) {
        measure = Math.max(320, Math.min(measure, Math.floor((2 * availHalf) / scale)));
      }
    }

    var measurePx = Math.round(measure) + 'px';
    var shiftPx = Math.round(shift) + 'px';
    if (root.style.getPropertyValue('--desktop-wide-measure') !== measurePx) root.style.setProperty('--desktop-wide-measure', measurePx);
    if (root.style.getPropertyValue('--canvas-shift') !== shiftPx) root.style.setProperty('--canvas-shift', shiftPx);
  }
  app.syncDesktopLayout = syncDesktopLayout;

  // ---- Draggable Left TOC Sidebar Resize (persisted in localStorage, double-click resets) ----
  var tocResizeHandle = document.getElementById('toc-resize-handle');
  var tocWidthKey = 'markink-toc-width';
  function tocBounds() {
    var min = 200;
    var max = Math.max(min, Math.min(520, Math.floor(window.innerWidth * 0.42)));
    return { min: min, max: max };
  }
  function applyTocWidth(widthPx, persist, dragging) {
    var b = tocBounds();
    var clamped = Math.round(Math.max(b.min, Math.min(b.max, widthPx)));
    document.documentElement.style.setProperty('--toc-width', clamped + 'px');
    if (tocResizeHandle) {
      tocResizeHandle.setAttribute('aria-valuemin', String(b.min));
      tocResizeHandle.setAttribute('aria-valuemax', String(b.max));
      tocResizeHandle.setAttribute('aria-valuenow', String(clamped));
    }
    if (persist) {
      try { localStorage.setItem(tocWidthKey, String(clamped)); } catch (_) {}
    }
    if (dragging) syncDesktopLayout();
    else if (app.notifyGeometry) app.notifyGeometry();
  }
  function resetTocWidth() {
    document.documentElement.style.removeProperty('--toc-width');
    try { localStorage.removeItem(tocWidthKey); } catch (_) {}
    if (app.notifyGeometry) app.notifyGeometry();
  }
  if (sidebar && tocResizeHandle) {
    try {
      var savedTocW = Number(localStorage.getItem(tocWidthKey));
      if (Number.isFinite(savedTocW) && savedTocW >= 200) applyTocWidth(savedTocW, false);
    } catch (_) {}

    var resizeDrag = null;
    tocResizeHandle.addEventListener('pointerdown', function (e) {
      if (resizeDrag || e.button !== 0 || isSmall()) return;
      e.preventDefault();
      resizeDrag = {
        id: e.pointerId,
        startX: e.clientX,
        startW: sidebar.getBoundingClientRect().width,
        pendingWidth: null,
        frame: null,
      };
      document.body.classList.add('toc-resizing');
      tocResizeHandle.setPointerCapture(e.pointerId);
    });
    tocResizeHandle.addEventListener('pointermove', function (e) {
      if (!resizeDrag || e.pointerId !== resizeDrag.id) return;
      resizeDrag.pendingWidth = resizeDrag.startW + (e.clientX - resizeDrag.startX);
      if (resizeDrag.frame !== null) return;
      resizeDrag.frame = requestAnimationFrame(function () {
        resizeDrag.frame = null;
        applyTocWidth(resizeDrag.pendingWidth, false, true);
      });
    });
    function finishResize(e) {
      if (!resizeDrag || (e && e.pointerId !== resizeDrag.id)) return;
      if (resizeDrag.frame !== null) cancelAnimationFrame(resizeDrag.frame);
      var finalW = resizeDrag.pendingWidth ?? resizeDrag.startW;
      resizeDrag = null;
      document.body.classList.remove('toc-resizing');
      applyTocWidth(finalW, true);
    }
    tocResizeHandle.addEventListener('pointerup', finishResize);
    tocResizeHandle.addEventListener('pointercancel', finishResize);
    tocResizeHandle.addEventListener('dblclick', function (e) {
      e.preventDefault();
      resetTocWidth();
    });
    tocResizeHandle.addEventListener('keydown', function (e) {
      if (isSmall()) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        var cur = sidebar.getBoundingClientRect().width;
        applyTocWidth(cur + (e.key === 'ArrowRight' ? 16 : -16), true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        resetTocWidth();
      }
    });
    window.addEventListener('resize', function () {
      if (isSmall()) return;
      var cur = document.documentElement.style.getPropertyValue('--toc-width');
      if (cur) applyTocWidth(parseFloat(cur), false);
    });
  }

  var railUserClosed = false;
  var railPrefKey = 'md-preview-rail-open';
  function showRail(on, fromUser) {
    if (!rail || !railToggle) return;
    if (fromUser && !on) railUserClosed = true;
    if (on) {
      railUserClosed = false;
      document.body.classList.remove('canvas-zoom-tuck-right');
    }
    document.body.classList.toggle('rail-collapsed', !on);
    document.body.classList.toggle('rail-open', on);
    railToggle.setAttribute('aria-expanded', String(on));
    try { sessionStorage.setItem(railPrefKey, on ? '1' : '0'); } catch (_) {}
    if (on && isSmall()) document.body.classList.remove('toc-open-mobile');
    if (!on && rail.contains(document.activeElement)) railToggle.focus();
    syncDesktopLayout();
  }
  app.showRail = showRail;

  if (rail) {
    // Align the annotation panel's left & right edges with the top-right floating island on desktop
    // while keeping the centered prose column comfortable.
    var rightIsland = document.querySelector('.preview-island-right');
    function syncRailWidth() {
      if (!rightIsland) return;
      if (isSmall()) {
        document.documentElement.style.removeProperty('--rail-width');
        syncDesktopLayout();
        return;
      }
      var islandW = Math.round(rightIsland.getBoundingClientRect().width);
      var maxSafe = Math.max(248, Math.floor((window.innerWidth - 680) / 2) - 24);
      var matched = Math.max(248, Math.min(islandW, maxSafe));
      if (matched > 0) {
        document.documentElement.style.setProperty('--rail-width', matched + 'px');
      }
      syncDesktopLayout();
    }
    syncRailWidth();
    if (rightIsland && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(syncRailWidth).observe(rightIsland);
    }
    window.addEventListener('resize', syncRailWidth);

    // Reading-first default: stay quietly collapsed on fresh visit with 0 notes,
    // while preserving an active review session across reloads.
    var savedRailPref = null;
    try { savedRailPref = sessionStorage.getItem(railPrefKey); } catch (_) {}
    var openInitially = !isSmall() && savedRailPref === '1';
    if (savedRailPref === '0') railUserClosed = true;
    document.body.classList.toggle('rail-collapsed', !openInitially);
    document.body.classList.toggle('rail-open', openInitially);
    railToggle.setAttribute('aria-expanded', String(openInitially));
    railToggle.addEventListener('click', function () {
      var next = isSmall()
        ? !document.body.classList.contains('rail-open')
        : document.body.matches('.rail-collapsed, .canvas-zoom-tuck-right');
      showRail(next, true);
    });
    document.getElementById('rail-close').addEventListener('click', function () {
      showRail(false, true);
      railToggle.focus();
    });
    rail.addEventListener('review:open', function () { showRail(true); });
    rail.addEventListener('review:close', function () { showRail(false); });
    rail.addEventListener('review:notes-loaded', function (ev) {
      var count = ev.detail && typeof ev.detail.count === 'number' ? ev.detail.count : 0;
      var badge = document.getElementById('rail-badge');
      if (badge) badge.textContent = count > 0 ? String(count) : '';
      if (count > 0 && !isSmall() && !railUserClosed && !document.body.classList.contains('reading-mode')) {
        showRail(true);
      }
    });
  }

  // ---- Reading mode (protects unsaved source edits!) ----
  var readingKey = 'md-preview-reading-mode';
  function setReading(on, persist) {
    if (on && app.closeSourceDrawer && !app.closeSourceDrawer()) return;
    document.body.classList.toggle('reading-mode', on);
    document.body.classList.remove('toc-open-mobile');
    if (readingBtn) readingBtn.setAttribute('aria-pressed', String(on));
    if (persist) {
      try { localStorage.setItem(readingKey, String(on)); } catch (_) {}
    }
    syncDesktopLayout();
    document.dispatchEvent(new Event('preview:mode'));
  }
  syncDesktopLayout();
  if (readingBtn) {
    try { setReading(localStorage.getItem(readingKey) === 'true', false); } catch (_) {}
    readingBtn.addEventListener('click', function () {
      setReading(readingBtn.getAttribute('aria-pressed') !== 'true', true);
    });
  }

  // ---- Scroll-spy + TOC clicks ----
  var clickLockUntil = 0;
  var getTocLinks = function () { return Array.prototype.slice.call(document.querySelectorAll('#toc-nav a.toc-link')); };
  var getHeadings = function () { return Array.prototype.slice.call(document.querySelectorAll('.paper h1[id], .paper h2[id], .paper h3[id], .paper h4[id]')); };

  function setActiveToc(id) {
    if (!sidebar) return;
    var active = sidebar.querySelector('.toc-link.active');
    if (active && active.dataset.target === id && active.closest('#toc-nav')) return;
    if (active) {
      active.classList.remove('active');
      active.removeAttribute('aria-current');
    }
    var next = getTocLinks().find(function (a) { return a.dataset.target === id; });
    if (!next) return;
    next.classList.add('active');
    next.setAttribute('aria-current', 'location');
    var scroller = sidebar.querySelector('.toc-scroll');
    if (next.offsetHeight && !scroller.matches(':hover, :focus-within')) {
      var rect = next.getBoundingClientRect();
      var view = scroller.getBoundingClientRect();
      if (rect.top < view.top) scroller.scrollTop += rect.top - view.top - 8;
      if (rect.bottom > view.bottom) scroller.scrollTop += rect.bottom - view.bottom + 8;
    }
  }

  function syncScroll() {
    if (app.updateProgress) app.updateProgress();
    var headings = getHeadings();
    if (Date.now() < clickLockUntil || !headings.length) return;
    var atBottom = window.scrollY > 4 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    if (atBottom) {
      var lastVisible = headings[headings.length - 1];
      for (var j = headings.length - 1; j >= 0; j--) {
        if (headings[j].getBoundingClientRect().top <= window.innerHeight * 0.72) {
          lastVisible = headings[j];
          break;
        }
      }
      setActiveToc(lastVisible.id);
      return;
    }
    var current = headings[0];
    for (var i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= 104) {
        current = headings[i];
      } else {
        break;
      }
    }
    setActiveToc(current.id);
  }
  app.syncScroll = syncScroll;

  var rafPending = false;
  window.addEventListener('scroll', function () {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () {
      rafPending = false;
      syncScroll();
    });
  }, { passive: true });
  syncScroll();

  // ---- Section-Level Hover & Keyboard-Focus Link Peek ----
  var peekEl = document.getElementById('link-peek');
  var peekTimer = null;
  var activePeekLink = null;

  function hidePeek() {
    clearTimeout(peekTimer);
    activePeekLink = null;
    if (peekEl) peekEl.hidden = true;
  }

  function extractTargetSlug(href) {
    if (!href) return '';
    var parts = href.split('#');
    var raw = isStandalone ? (parts.length >= 3 ? parts.slice(2).join('#') : '') : (parts.length >= 2 ? parts.slice(1).join('#') : '');
    if (!raw) return '';
    try { return decodeURIComponent(raw); } catch (_) { return raw; }
  }

  function showPeekFor(link, immediate) {
    if (!peekEl || totalPages <= 1) return;
    if (!link || link.closest('.backlinks-section')) return;
    var idx = Number(link.dataset.pageIdx);
    if (!Number.isInteger(idx) || idx === activePageIdx) return;
    var info = getDocInfo(idx);
    if (!info) return;

    clearTimeout(peekTimer);
    activePeekLink = link;
    var render = function () {
      if (activePeekLink !== link) return;
      var slug = extractTargetSlug(link.getAttribute('href') || '');
      var section = slug && info.sections ? info.sections[slug] : null;
      var excerpt = (section && section.excerpt) || info.excerpt || '';
      var headingsHtml = !section && info.headings && info.headings.length
        ? '<ul class="link-peek-headings">' + info.headings.slice(0, 4).map(function (h) {
            return '<li>' + escapeHtml(h) + '</li>';
          }).join('') + '</ul>'
        : '';

      peekEl.innerHTML =
        '<p class="link-peek-title">' + escapeHtml(info.title) + '</p>' +
        (section ? '<div class="link-peek-section">§ ' + escapeHtml(section.heading) + '</div>' : '') +
        (info.path ? '<div class="link-peek-path">' + escapeHtml(info.path) + '</div>' : '') +
        (excerpt ? '<p class="link-peek-excerpt">' + escapeHtml(excerpt) + '</p>' : '') +
        headingsHtml;

      peekEl.hidden = false;
      var r = link.getBoundingClientRect();
      var pw = peekEl.offsetWidth;
      var ph = peekEl.offsetHeight;
      var left = Math.max(12, Math.min(r.left, window.innerWidth - pw - 12));
      var top = r.bottom + 8 + ph < window.innerHeight ? r.bottom + 8 : Math.max(12, r.top - ph - 8);
      peekEl.style.left = left + 'px';
      peekEl.style.top = top + 'px';
    };

    if (immediate) render();
    else peekTimer = setTimeout(function () { if (link.matches(':hover')) render(); }, 220);
  }

  if (peekEl && totalPages > 1) {
    paper.addEventListener('pointerover', function (e) {
      var link = e.target.closest('a[data-page-idx]');
      if (link) showPeekFor(link, false);
    });
    paper.addEventListener('pointerout', function (e) {
      if (e.target.closest('a[data-page-idx]')) hidePeek();
    });
    paper.addEventListener('focusin', function (e) {
      var link = e.target.closest('a[data-page-idx]');
      if (link) showPeekFor(link, true);
    });
    paper.addEventListener('focusout', function (e) {
      if (e.target.closest('a[data-page-idx]')) hidePeek();
    });
    window.addEventListener('scroll', function () {
      if (!peekEl.hidden) hidePeek();
    }, { passive: true });
    paper.addEventListener('click', hidePeek);
  }

  // ---- Document Picker ----
  var picker = document.getElementById('doc-picker');
  var pickerTrigger = document.getElementById('doc-picker-trigger');
  var pickerPanel = document.getElementById('doc-picker-panel');
  var pickerQuery = document.getElementById('doc-picker-query');
  var pickerLinks = picker ? Array.from(picker.querySelectorAll('[data-picker-key]')) : [];

  function filterDocs() {
    var words = pickerQuery.value.trim().toLowerCase().split(/\s+/);
    pickerLinks.forEach(function (link) {
      link.hidden = !words.every(function (word) { return link.dataset.pickerKey.includes(word); });
    });
    picker.querySelector('.doc-picker-empty').hidden = pickerLinks.some(function (link) { return !link.hidden; });
  }
  function showPicker(open, restoreFocus) {
    pickerPanel.hidden = !open;
    pickerTrigger.setAttribute('aria-expanded', String(open));
    if (open) {
      if (isSmall()) document.body.classList.remove('toc-open-mobile');
      pickerQuery.value = '';
      filterDocs();
      pickerQuery.focus({ preventScroll: true });
    } else if (restoreFocus) {
      pickerTrigger.focus();
    }
  }
  if (picker) {
    pickerTrigger.addEventListener('click', function () { showPicker(pickerPanel.hidden); });
    pickerQuery.addEventListener('input', filterDocs);
    picker.addEventListener('keydown', function (event) {
      if (pickerPanel.hidden) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        showPicker(false, true);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        var visible = pickerLinks.filter(function (link) { return !link.hidden; });
        var index = visible.indexOf(document.activeElement);
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'ArrowDown') visible[Math.min(index + 1, visible.length - 1)]?.focus();
        else if (index > 0) visible[index - 1].focus();
        else pickerQuery.focus();
      } else if (event.key === 'Enter' && event.target === pickerQuery) {
        event.preventDefault();
        pickerLinks.find(function (link) { return !link.hidden; })?.click();
      }
    });
    picker.addEventListener('focusout', function (event) {
      if (event.relatedTarget && !picker.contains(event.relatedTarget)) showPicker(false);
    });
    document.addEventListener('click', function (event) {
      if (!picker.contains(event.target) && !pickerPanel.hidden) showPicker(false);
    });
    pickerPanel.addEventListener('click', function (event) {
      var link = event.target.closest('[data-picker-key]');
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      showPicker(false, true);
      if (link.hasAttribute('aria-current')) event.preventDefault();
    });
  }
  if (sidebar) {
    sidebar.addEventListener('click', function (event) {
      var button = event.target.closest('.tree-toggle');
      if (button) {
        expand(button, button.getAttribute('aria-expanded') !== 'true');
        if (button.classList.contains('doc-expand')) {
          saveFoldedDocs();
          syncCollapseAllBtn();
        }
        return;
      }
      var link = event.target.closest('a');
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (isSmall()) document.body.classList.remove('toc-open-mobile');
      if (link.matches('.doc-title[aria-current="page"]')) {
        event.preventDefault();
        expand(link.closest('.doc-row').querySelector('.doc-expand'), true);
        if (isStandalone) history.pushState(null, '', link.getAttribute('href'));
        else history.replaceState(null, '', location.pathname + location.search);
        clickLockUntil = 0;
        window.scrollTo(0, 0);
        return;
      }
      if (link.closest('#toc-nav')) {
        setActiveToc(link.dataset.target);
        clickLockUntil = Date.now() + 700;
        // A chapter in the active live document should not reload the entire page.
        if (!isStandalone && docsNav) {
          event.preventDefault();
          location.hash = link.hash;
          scrollToAnchor(link.hash);
        }
      }
    });
    sidebar.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      var row = event.target.closest('li');
      if (!row) return;
      var button = row.querySelector(':scope > div > .tree-toggle');
      var right = event.key === 'ArrowRight';
      event.preventDefault();
      if (button && (button.getAttribute('aria-expanded') === 'true') !== right) {
        expand(button, right);
        if (button.classList.contains('doc-expand')) {
          saveFoldedDocs();
          syncCollapseAllBtn();
        }
      } else if (right) {
        row.querySelector('ul a')?.focus();
      } else {
        row.parentElement.closest('li')?.querySelector('a')?.focus();
      }
    });
  }

  // ---- Multi-page Navigation + Post-Visual Anchor Stabilization ----
  var loadedVendorScripts = Object.create(null);
  function loadScriptOnce(src) {
    if (loadedVendorScripts[src]) return loadedVendorScripts[src];
    loadedVendorScripts[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = function () {
        delete loadedVendorScripts[src];
        reject(new Error('Failed to load ' + src));
      };
      document.body.appendChild(s);
    });
    return loadedVendorScripts[src];
  }

  function ensureVendorScripts(needs) {
    if (!needs) return Promise.resolve();
    var tasks = [];
    if (needs.vue && typeof window.Vue === 'undefined') tasks.push(loadScriptOnce('/_preview-assets/vue.global.prod.js'));
    if (needs.katexJs && typeof window.katex === 'undefined') tasks.push(loadScriptOnce('/_preview-assets/katex/katex.min.js'));
    if (needs.mermaid && typeof window.mermaid === 'undefined') tasks.push(loadScriptOnce('/_preview-assets/mermaid.min.js'));
    if (needs.chart && typeof window.Chart === 'undefined') tasks.push(loadScriptOnce('/_preview-assets/chart.umd.min.js'));
    return tasks.length ? Promise.all(tasks) : Promise.resolve();
  }

  function scrollToAnchor(hash) {
    if (!hash) return;
    var target;
    try { target = document.getElementById(decodeURIComponent(hash.slice(1))); } catch (_) { return; }
    if (!target) return;
    var clearance = 72;
    var top = target.getBoundingClientRect().top + window.scrollY - clearance;
    window.scrollTo(0, Math.max(0, top));
  }

  function syncChromeForPage(idx, title, hrefFor) {
    if (title) {
      document.title = title;
      var titleEl = document.getElementById('topbar-title');
      if (titleEl) titleEl.textContent = title;
      if (pickerTrigger) pickerTrigger.setAttribute('aria-label', '切换文档：' + title);
    }
    pickerLinks.forEach(function (link) {
      if (Number(link.dataset.pageIdx) === idx) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    var indicator = document.getElementById('page-indicator');
    if (indicator) indicator.textContent = (idx + 1) + '/' + totalPages;
    document.querySelectorAll('.page-step').forEach(function (link) {
      var target = idx + Number(link.dataset.step);
      var targetInfo = getDocInfo(target);
      if (target >= 0 && target < totalPages) {
        link.href = hrefFor(target);
        link.title = (targetInfo && targetInfo.title) || link.getAttribute('aria-label');
        link.removeAttribute('aria-disabled');
        link.removeAttribute('role');
      } else {
        link.removeAttribute('href');
        link.setAttribute('aria-disabled', 'true');
        link.setAttribute('role', 'link');
        link.title = link.getAttribute('aria-label');
      }
    });
    if (pickerPanel && !pickerPanel.hidden) showPicker(false);
  }

  function triggerPageFade(mdContent) {
    if (!mdContent) return;
    mdContent.classList.remove('md-page-enter');
    void mdContent.offsetWidth;
    mdContent.classList.add('md-page-enter');
  }

  var navigationId = 0;
  var pageController = null;
  function navigatePage(idx, hash, restoring) {
    if (idx < 0 || idx >= totalPages) return;
    if (app.confirmSourceDiscard && !app.confirmSourceDiscard()) return;

    if (window.__MD_PAGES__) {
      var tpl = document.querySelector('template[data-page-tpl="' + idx + '"]');
      var blTpl = document.querySelector('template[data-backlinks-tpl="' + idx + '"]');
      var mdContent = document.getElementById('md-content');
      var blContainer = document.getElementById('backlinks-container');
      if (!tpl || !mdContent) return;
      var currentNavigation = ++navigationId;
      if (!restoring) history.pushState(null, '', '#p=' + idx + (hash || ''));
      if (idx === activePageIdx) {
        if (hash) scrollToAnchor(hash);
        else window.scrollTo(0, 0);
        return;
      }
      hidePeek();
      if (app.closeLightbox) app.closeLightbox();
      // Vue unmount operates on the shared root. Dispose before inserting the next page.
      if (app.disposeVisuals) app.disposeVisuals();
      activePageIdx = idx;
      var meta = window.__MD_PAGES__[idx];
      paper.classList.toggle('paper-html-page', Boolean(meta && meta.isHtmlPage));
      if (app.computeLogicalWidth) app.computeLogicalWidth();
      mdContent.innerHTML = tpl.innerHTML;
      triggerPageFade(mdContent);
      if (blContainer && blTpl) blContainer.innerHTML = blTpl.innerHTML;
      clickLockUntil = 0;
      activateDocument(idx);
      if (isSmall()) document.body.classList.remove('toc-open-mobile');
      syncChromeForPage(idx, meta && meta.title, function (target) { return '#p=' + target; });
      var ready = app.renderVisuals ? app.renderVisuals(mdContent, true) : Promise.resolve();
      if (hash) {
        scrollToAnchor(hash);
        ready.then(function () {
          if (navigationId !== currentNavigation) return;
          scrollToAnchor(hash);
          syncScroll();
        });
      } else {
        window.scrollTo(0, 0);
        ready.then(syncScroll);
      }
      return;
    }

    // A return to the current page also supersedes a pending navigation.
    var liveNavId = ++navigationId;
    if (pageController) pageController.abort();
    pageController = null;
    if (idx === activePageIdx) {
      if (!restoring && hash !== location.hash) {
        history.pushState({ pageIdx: idx }, '', '/?p=' + idx + (hash || ''));
      }
      if (hash) scrollToAnchor(hash);
      else window.scrollTo(0, 0);
      syncScroll();
      return;
    }

    var controller = pageController = new AbortController();
    var editVersion = app.getSourceEditVersion?.();
    function canCommit() {
      if (navigationId !== liveNavId) return false;
      if (app.isSourceSaving?.() || app.getSourceEditVersion?.() !== editVersion) {
        return !app.confirmSourceDiscard || app.confirmSourceDiscard();
      }
      return true;
    }
    var fallbackUrl = '/?p=' + idx + (hash || '');
    fetch('/_page?p=' + idx, { signal: controller.signal })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (navigationId !== liveNavId) return null;
        if (!data || data.totalPages !== totalPages || (data.reviewData && !document.getElementById('workspace-rail'))) {
          if (canCommit()) window.location.href = fallbackUrl;
          return null;
        }
        return ensureVendorScripts(data.needs).then(function () { return data; });
      })
      .then(function (data) {
        if (!data || !canCommit()) return;
        var mdContent = document.getElementById('md-content');
        var blContainer = document.getElementById('backlinks-container');
        if (!mdContent) {
          window.location.href = fallbackUrl;
          return;
        }
        if (!restoring) history.pushState({ pageIdx: idx }, '', fallbackUrl);
        hidePeek();
        if (app.closeLightbox) app.closeLightbox();
        if (app.disposeVisuals) app.disposeVisuals();

        activePageIdx = idx;
        boot.activeIndex = idx;
        boot.doc = data.doc || '';
        boot.revision = data.revision || '';
        window.__MD_CURRENT__ = data.meta;
        if (window.__MD_DOCS__ && data.links) {
          window.__MD_DOCS__.forEach(function (d, i) { d.links = data.links[i] || []; });
        }

        paper.classList.toggle('paper-html-page', Boolean(data.meta && data.meta.isHtmlPage));
        if (app.computeLogicalWidth) app.computeLogicalWidth();
        mdContent.innerHTML = data.html;
        triggerPageFade(mdContent);
        if (blContainer) blContainer.innerHTML = data.backlinksHtml || '';

        clickLockUntil = 0;
        activateDocument(idx, data.links);
        if (isSmall()) document.body.classList.remove('toc-open-mobile');
        syncChromeForPage(idx, data.title, function (target) { return '/?p=' + target; });

        if (app.rebindReview) app.rebindReview(data.reviewData);
        if (app.rebindSourceEditor) app.rebindSourceEditor(data.doc || '');

        var ready = app.renderVisuals ? app.renderVisuals(mdContent, true) : Promise.resolve();
        if (hash) {
          scrollToAnchor(hash);
          ready.then(function () {
            if (navigationId !== liveNavId) return;
            scrollToAnchor(hash);
            if (app.syncCanvasStage) app.syncCanvasStage();
            syncScroll();
          });
        } else {
          window.scrollTo(0, 0);
          ready.then(function () {
            if (navigationId !== liveNavId) return;
            if (app.syncCanvasStage) app.syncCanvasStage();
            syncScroll();
          });
        }
      })
      .catch(function (err) {
        if (err?.name === 'AbortError') return;
        if (canCommit()) window.location.href = fallbackUrl;
      })
      .finally(function () {
        if (pageController === controller) pageController = null;
      });
  }

  if (totalPages > 1) {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest('a[href]');
      if (!a) return;
      if (a.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
      var href = a.getAttribute('href');
      if (!window.__MD_PAGES__) {
        var liveMatch = /^\/\?p=(\d+)(#.*)?$/.exec(href);
        if (liveMatch) {
          e.preventDefault();
          navigatePage(Number(liveMatch[1]), liveMatch[2] || '');
          return;
        }
        if (a.hasAttribute('data-page-idx') && app.confirmSourceDiscard && !app.confirmSourceDiscard()) {
          e.preventDefault();
        }
        return;
      }
      var match = /^#p=(\d+)(#.*)?$/.exec(href);
      if (match) {
        e.preventDefault();
        navigatePage(Number(match[1]), match[2] || '');
      } else if (href.startsWith('#') && href.length > 1) {
        e.preventDefault();
        navigatePage(activePageIdx, href);
      }
    });
    if (window.__MD_PAGES__) {
      var restorePage = function () {
        var match = /^#p=(\d+)(#.*)?$/.exec(location.hash);
        navigatePage(match ? Number(match[1]) : 0, match ? match[2] || '' : location.hash, true);
      };
      window.addEventListener('hashchange', restorePage);
      window.addEventListener('popstate', restorePage);
      if (location.hash) restorePage();
    } else {
      window.addEventListener('popstate', function () {
        var p = Number(new URLSearchParams(location.search).get('p') || 0);
        if (Number.isInteger(p) && p >= 0 && p < totalPages) {
          navigatePage(p, location.hash || '', true);
        }
      });
    }
  }

  // ---- Print & Help Popover ----
  var helpBtn = document.getElementById('help-btn');
  var popover = document.getElementById('shortcuts-popover');
  var printBtn = document.getElementById('print-btn');
  var editSourceBtn = document.getElementById('edit-source-btn');

  function toggleHelp(force) {
    if (!popover) return;
    var next = typeof force === 'boolean' ? force : !popover.classList.contains('open');
    popover.classList.toggle('open', next);
    helpBtn.setAttribute('aria-expanded', String(next));
    if (next) (editSourceBtn || printBtn).focus({ preventScroll: true });
  }
  app.toggleHelp = toggleHelp;

  if (printBtn) {
    printBtn.addEventListener('click', function () {
      toggleHelp(false);
      helpBtn.focus();
      window.print();
    });
  }
  helpBtn.addEventListener('click', function () { toggleHelp(); });
  popover.addEventListener('focusout', function (e) {
    if (e.relatedTarget && !popover.contains(e.relatedTarget) && e.relatedTarget !== helpBtn) toggleHelp(false);
  });
  document.addEventListener('click', function (e) {
    if (popover && popover.classList.contains('open') && !popover.contains(e.target) && e.target !== helpBtn) {
      toggleHelp(false);
    }
  });

  // ---- Global Keyboard Shortcuts ----
  document.addEventListener('keydown', function (e) {
    if (app.isLightboxOpen && app.isLightboxOpen()) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e' &&
        app.openSourceDrawer && !document.body.classList.contains('reading-mode')) {
      e.preventDefault();
      var drawer = document.getElementById('source-drawer');
      if (drawer && drawer.hidden) app.openSourceDrawer();
      else if (app.closeSourceDrawer) app.closeSourceDrawer();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.defaultPrevented || e.isComposing || (app.isTypingTarget && app.isTypingTarget(document.activeElement))) return;

    if (e.key === 'Escape') {
      if (peekEl && !peekEl.hidden) { hidePeek(); return; }
      if (popover.classList.contains('open')) {
        toggleHelp(false);
        helpBtn.focus();
      }
      return;
    }
    if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
      e.preventDefault();
      toggleHelp();
      return;
    }
    if (e.key === 'r' && readingBtn && !e.repeat) {
      readingBtn.click();
    } else if (e.key === 'd' && !e.repeat && app.toggleTheme) {
      app.toggleTheme();
    } else if (e.key === 't') {
      if (toggleBtn && !document.body.classList.contains('reading-mode')) toggleBtn.click();
    } else if (e.key === 'j') {
      window.scrollBy({ top: 240, behavior: 'smooth' });
    } else if (e.key === 'k') {
      window.scrollBy({ top: -240, behavior: 'smooth' });
    } else if (e.key === 'g') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (e.key === 'G') {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    } else if (e.key === '[' && totalPages > 1 && activePageIdx > 0) {
      e.preventDefault();
      navigatePage(activePageIdx - 1, '');
    } else if (e.key === ']' && totalPages > 1 && activePageIdx < totalPages - 1) {
      e.preventDefault();
      navigatePage(activePageIdx + 1, '');
    } else if (e.key === '-' || e.key === '_') {
      if (app.zoomTo) app.zoomTo(app.getZoom() - 10, null, true);
    } else if (e.key === '=' || e.key === '+') {
      if (app.zoomTo) app.zoomTo(app.getZoom() + 10, null, true);
    } else if (e.key === '0') {
      if (app.zoomTo) app.zoomTo(100, null, true);
    }
  });

  // ---- Initial Render + Live Anchor Stabilization ----
  // A deep link to a different offline page has already mounted its visuals.
  if (activePageIdx !== Number(boot.activeIndex || 0)) return;
  var initialHash = isStandalone && window.__MD_PAGES__ ? location.hash.replace(/^#p=0(?=#|$)/, '') : location.hash;
  var initialNavigation = navigationId;
  var initReady = app.renderVisuals ? app.renderVisuals(document.getElementById('md-content'), false) : Promise.resolve();
  if (initialHash) {
    initReady.then(function () {
      if (initialNavigation !== navigationId) return;
      scrollToAnchor(initialHash);
      syncScroll();
    });
  }
})();
