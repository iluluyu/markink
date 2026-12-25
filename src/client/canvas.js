(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var zoomKey = 'md-preview-zoom';
  var zoom = 100;
  var wheelScale;
  var gestureScale;
  var logicalWidth = 900;
  var frozenForModal = false;

  var layoutEl = document.querySelector('.layout');
  var stageEl = document.getElementById('canvas-stage');
  var paper = document.querySelector('.paper');
  var progressBar = document.getElementById('reading-progress-bar');
  var zoomOut = document.getElementById('preview-zoom-out');
  var zoomIn = document.getElementById('preview-zoom-in');
  var zoomReset = document.getElementById('preview-zoom-reset');

  function clampZoom(value) {
    return Math.min(250, Math.max(60, value));
  }

  function isTypingTarget(el) {
    if (!el) return false;
    var t = el.tagName;
    return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || Boolean(el.isContentEditable);
  }

  function updateProgress() {
    if (!progressBar) return;
    var scrollable = document.documentElement.scrollHeight - window.innerHeight;
    var ratio = scrollable > 20 ? Math.max(0, Math.min(1, window.scrollY / scrollable)) : 0;
    progressBar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
  }

  function computeLogicalWidth() {
    var meta = app.getCurrentPageMeta ? app.getCurrentPageMeta() : null;
    var maxW = meta && meta.isHtmlPage ? 1200 : 900;
    var pad = window.innerWidth <= 1240 ? 24 : 32;
    logicalWidth = Math.min(maxW, Math.max(280, layoutEl.clientWidth - pad));
    paper.style.setProperty('--paper-logical-width', logicalWidth + 'px');
    paper.style.width = logicalWidth + 'px';
    if (app.syncDesktopLayout) app.syncDesktopLayout();
  }

  function syncSidebarTuck() {
    var scale = zoom / 100;
    if (scale <= 1 || window.innerWidth <= 1240) {
      document.body.classList.remove('canvas-zoom-tuck-left', 'canvas-zoom-tuck-right');
      return;
    }
    var paperRect = paper.getBoundingClientRect();
    var measure = paper.querySelector('.md-content > .wide-block, .md-content > :has(> .wide-block), .md-content > .html-page-stage') ||
      paper.querySelector('.md-content > h1');
    var inset = (measure ? (logicalWidth - measure.offsetWidth) / 2 : parseFloat(getComputedStyle(paper).paddingLeft)) * scale;
    var contentLeft = paperRect.left + inset;
    var contentRight = paperRect.right - inset;
    var toc = document.getElementById('toc-sidebar');
    var rail = document.getElementById('workspace-rail');
    // Computed widths remain available even when a zoom-tucked panel is hidden.
    var tocRight = toc ? parseFloat(getComputedStyle(toc).width) + 18 : 0;
    var railLeft = layoutEl.clientWidth - (rail ? parseFloat(getComputedStyle(rail).width) + 18 : 0);
    document.body.classList.toggle('canvas-zoom-tuck-left', Boolean(toc) && contentLeft < tocRight);
    document.body.classList.toggle('canvas-zoom-tuck-right', Boolean(rail) && contentRight > railLeft);
  }

  function notifyGeometry() {
    if (app.syncDesktopLayout) app.syncDesktopLayout();
    syncSidebarTuck();
    if (app.syncScroll) app.syncScroll(); // Also updates progress.
    else updateProgress();
    document.dispatchEvent(new Event('preview:zoom'));
    document.dispatchEvent(new Event('preview:geometry'));
  }

  function syncCanvasStage() {
    if (frozenForModal) return;
    var scale = zoom / 100;
    var h = paper.offsetHeight;
    stageEl.style.width = Math.round(logicalWidth * scale) + 'px';
    stageEl.style.height = Math.round(h * scale) + 'px';
    syncSidebarTuck();
  }

  function setScaleRaw(value, persist) {
    if (persist) wheelScale = undefined;
    zoom = Math.round(clampZoom(value));
    var scale = zoom / 100;
    document.documentElement.style.setProperty('--paper-scale', String(scale));
    paper.dataset.zoom = String(zoom);
    if (zoom === 100) paper.removeAttribute('data-scaled');
    else paper.setAttribute('data-scaled', 'true');
    syncCanvasStage();
    if (zoomReset) zoomReset.textContent = zoom + '%';
    if (zoomOut) zoomOut.disabled = zoom <= 60;
    if (zoomIn) zoomIn.disabled = zoom >= 250;
    if (persist) {
      try { localStorage.setItem(zoomKey, String(zoom)); } catch (_) {}
    }
  }

  // Unified zoom entry point: wheel anchors at pointer, keyboard/menu anchors at viewport reading line.
  function zoomTo(value, anchor, persist) {
    var nextZoom = Math.round(clampZoom(value));
    if (nextZoom === zoom) return;
    var oldScale = zoom / 100;
    var pt = anchor || {
      x: Math.round(window.innerWidth / 2),
      y: Math.round(window.innerHeight * 0.28),
    };
    var before = paper.getBoundingClientRect();
    var localX = (pt.x - before.left) / oldScale;
    var localY = (pt.y - before.top) / oldScale;

    setScaleRaw(value, persist !== false);

    var newScale = zoom / 100;
    var after = paper.getBoundingClientRect();
    var dx = after.left + localX * newScale - pt.x;
    var dy = after.top + localY * newScale - pt.y;
    if (Math.abs(dx) > 0.5) layoutEl.scrollLeft += dx;
    if (Math.abs(dy) > 0.5) window.scrollBy(0, dy);

    notifyGeometry();
  }

  computeLogicalWidth();
  try {
    zoom = Number(localStorage.getItem(zoomKey)) || 100;
    var savedPx = Number(localStorage.getItem('md-preview-font-px'));
    if (localStorage.getItem(zoomKey) === null && savedPx >= 10 && savedPx <= 18) {
      zoom = (savedPx / 14) * 100;
    }
  } catch (_) {}
  setScaleRaw(Number.isFinite(zoom) ? zoom : 100, false);

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(function () {
      syncCanvasStage();
      updateProgress();
    }).observe(paper);
  }
  window.addEventListener('resize', function () {
    computeLogicalWidth();
    syncCanvasStage();
    notifyGeometry();
  });

  if (zoomOut) zoomOut.addEventListener('click', function () { zoomTo(zoom - 10, null, true); });
  if (zoomIn) zoomIn.addEventListener('click', function () { zoomTo(zoom + 10, null, true); });
  if (zoomReset) zoomReset.addEventListener('click', function () { zoomTo(100, null, true); });

  function overReader(target) {
    return target instanceof Element && layoutEl.contains(target) &&
      !target.closest('.toc-sidebar, .workspace-rail, .source-drawer, .visual-lightbox, input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])');
  }

  layoutEl.addEventListener('wheel', function (event) {
    if (document.body.classList.contains('lightbox-open')) return;
    if (event.defaultPrevented || !event.cancelable || !(event.ctrlKey || event.metaKey) || !overReader(event.target)) return;
    event.preventDefault();
    if (gestureScale !== undefined || !event.deltaY) return;
    var unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    var delta = Math.max(-0.22, Math.min(0.22, -event.deltaY * unit * 0.01));
    var next = clampZoom((wheelScale != null ? wheelScale : zoom) * Math.exp(delta));
    zoomTo(next, { x: event.clientX, y: event.clientY }, true);
    wheelScale = next;
  }, { passive: false });

  document.addEventListener('gesturestart', function (event) {
    if (document.body.classList.contains('lightbox-open')) return;
    if (event.defaultPrevented || !event.cancelable || !overReader(event.target)) return;
    event.preventDefault();
    wheelScale = undefined;
    gestureScale = zoom;
  }, { passive: false });
  document.addEventListener('gesturechange', function (event) {
    if (gestureScale === undefined) return;
    event.preventDefault();
    if (Number.isFinite(event.scale) && event.scale > 0) {
      zoomTo(gestureScale * event.scale, { x: event.clientX, y: event.clientY }, true);
    }
  }, { passive: false });
  document.addEventListener('gestureend', function (event) {
    if (gestureScale === undefined) return;
    event.preventDefault();
    gestureScale = undefined;
  }, { passive: false });
  window.addEventListener('blur', function () { gestureScale = undefined; });

  // Horizontal scroll syncs selection bar / carets / ink geometry
  layoutEl.addEventListener('scroll', function () {
    document.dispatchEvent(new Event('preview:geometry'));
  }, { passive: true });

  // Space-drag canvas panning
  var spacePan = false;
  var panDrag = null;
  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space' && !e.repeat && !isTypingTarget(document.activeElement) &&
        !document.body.classList.contains('lightbox-open') && !document.body.classList.contains('review-inking')) {
      spacePan = true;
      document.body.classList.add('canvas-pan-ready');
      e.preventDefault();
    }
  });
  document.addEventListener('keyup', function (e) {
    if (e.code === 'Space' && spacePan) {
      spacePan = false;
      panDrag = null;
      document.body.classList.remove('canvas-pan-ready', 'canvas-panning');
    }
  });
  window.addEventListener('pointerdown', function (e) {
    if (!spacePan || e.button !== 0) return;
    panDrag = { x: e.clientX, y: e.clientY, sx: layoutEl.scrollLeft, sy: window.scrollY };
    document.body.classList.add('canvas-panning');
    e.preventDefault();
  });
  window.addEventListener('pointermove', function (e) {
    if (!panDrag) return;
    layoutEl.scrollLeft = panDrag.sx - (e.clientX - panDrag.x);
    window.scrollTo(window.scrollX, panDrag.sy - (e.clientY - panDrag.y));
    document.dispatchEvent(new Event('preview:geometry'));
  });
  window.addEventListener('pointerup', function () {
    if (!panDrag) return;
    panDrag = null;
    document.body.classList.remove('canvas-panning');
  });

  app.isTypingTarget = isTypingTarget;
  app.layoutEl = layoutEl;
  app.stageEl = stageEl;
  app.paper = paper;
  app.getZoom = function () { return zoom; };
  app.zoomTo = zoomTo;
  app.computeLogicalWidth = computeLogicalWidth;
  app.syncCanvasStage = syncCanvasStage;
  app.updateProgress = updateProgress;
  app.notifyGeometry = notifyGeometry;
  app.setModalFreeze = function (on) { frozenForModal = Boolean(on); };
})();
