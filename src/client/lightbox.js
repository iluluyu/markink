(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var lightbox = document.getElementById('visual-lightbox');
  var lbStage = document.getElementById('lightbox-stage');
  var lbContent = document.getElementById('lightbox-content');
  var lbBar = document.getElementById('lightbox-bar');
  var lbZoomLabel = document.getElementById('lightbox-zoom-label');
  var lbModeBtn = document.getElementById('lightbox-mode-btn');
  var lbShield = document.getElementById('lightbox-pan-shield');
  var paper = document.querySelector('.paper');
  var layoutEl = document.querySelector('.layout');

  var state = {
    open: false,
    scale: 1,
    x: 0,
    y: 0,
    dragging: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
    interactive: false,
    promoted: null,
    placeholder: null,
    chart: null,
    chartAuthored: null,
    prevFocus: null,
    savedScroll: null,
    inertNodes: [],
  };

  var supportsPopover = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

  function updateTransform() {
    if (state.promoted) {
      state.promoted.style.setProperty('--lb-x', state.x + 'px');
      state.promoted.style.setProperty('--lb-y', state.y + 'px');
      state.promoted.style.setProperty('--lb-scale', String(state.scale));
    } else {
      lbContent.style.transform = 'translate(' + state.x + 'px, ' + state.y + 'px) scale(' + state.scale + ')';
    }
    lbZoomLabel.textContent = Math.round(state.scale * 100) + '%';
  }

  function fitLightbox() {
    state.x = 0;
    state.y = 0;
    state.scale = 1;
    updateTransform();
    if (state.promoted) {
      if (state.promoted.classList.contains('html-page-stage')) return;
      requestAnimationFrame(function () {
        if (!state.open || !state.promoted) return;
        var el = state.promoted;
        var sw = Math.max(240, window.innerWidth - 64);
        var sh = Math.max(180, window.innerHeight - 136);
        var cw = el.offsetWidth;
        var ch = Math.min(el.scrollHeight || el.offsetHeight, sh);
        if (cw > 0 && ch > 0) {
          var fit = Math.min(sw / cw, sh / ch, 1.24);
          state.scale = Math.max(0.25, Math.min(1.24, fit < 1 ? fit : Math.min(fit, 1.24)));
          updateTransform();
        }
      });
      return;
    }
    requestAnimationFrame(function () {
      if (!state.open || state.promoted) return;
      var math = lbContent.querySelector('.katex-display');
      var sw = Math.max(160, lbStage.clientWidth - (math && lbStage.clientWidth < 600 ? 20 : 72));
      var sh = Math.max(120, lbStage.clientHeight - 130);
      var cw = lbContent.offsetWidth;
      var ch = lbContent.offsetHeight;
      if (cw > 0 && ch > 0) {
        var fit = Math.min(sw / cw, sh / ch, 2.2);
        state.scale = Math.max(0.1, Math.min(2.2, fit < 1 ? fit : Math.min(fit, 1.35)));
        updateTransform();
      }
    });
  }

  window.addEventListener('resize', function () {
    if (state.open && (state.promoted || lbContent.querySelector('.katex-display'))) fitLightbox();
  });

  document.addEventListener('markink:theme', function () {
    if (state.open && state.chart && app.applyChartTheme) {
      app.applyChartTheme(state.chart, state.chartAuthored || {});
      try { state.chart.update('none'); } catch (_) {}
    }
  });

  function syncShield() {
    if (!lbShield) return;
    var needShield = state.open && Boolean(state.promoted) && !state.interactive;
    if (needShield) {
      lbShield.hidden = false;
      if (supportsPopover && !lbShield.matches(':popover-open')) {
        try { lbShield.showPopover(); } catch (_) {}
      }
      // Re-promote bar above shield in top layer
      if (supportsPopover && lbBar.matches(':popover-open')) {
        try { lbBar.hidePopover(); lbBar.showPopover(); } catch (_) {}
      }
    } else {
      if (supportsPopover && lbShield.matches(':popover-open')) {
        try { lbShield.hidePopover(); } catch (_) {}
      }
      lbShield.hidden = true;
    }
  }

  function setInteractive(on) {
    state.interactive = Boolean(on);
    lbStage.classList.toggle('interactive-mode', state.interactive);
    if (lbModeBtn) {
      lbModeBtn.setAttribute('aria-pressed', String(state.interactive));
      lbModeBtn.textContent = state.interactive ? '交互中' : '画布缩放';
    }
    syncShield();
  }

  function setBackgroundInert(on) {
    if (on) {
      state.inertNodes = [];
      function isolate(child) {
        if (child === lightbox || child === lbBar || child === lbShield) return;
        if (child === state.promoted) return;
        // A popover is still a DOM descendant of the paper. Keep its path
        // active, not the other links and controls on that same paper.
        if (state.promoted && child.contains(state.promoted)) {
          Array.from(child.children).forEach(isolate);
          return;
        }
        if (!child.hasAttribute('inert')) {
          child.setAttribute('inert', '');
          state.inertNodes.push(child);
        }
      }
      Array.from(document.body.children).forEach(isolate);
    } else {
      state.inertNodes.forEach(function (n) { n.removeAttribute('inert'); });
      state.inertNodes = [];
    }
  }

  function closeLightbox() {
    if (!state.open) return;
    state.open = false;
    state.dragging = false;
    lbStage.classList.remove('dragging');
    if (lbShield) lbShield.classList.remove('dragging');

    if (state.chart) {
      try { state.chart.destroy(); } catch (_) {}
      state.chart = null;
      state.chartAuthored = null;
    }

    if (lbShield) {
      if (supportsPopover && lbShield.matches(':popover-open')) {
        try { lbShield.hidePopover(); } catch (_) {}
      }
      lbShield.hidden = true;
    }

    if (supportsPopover && lbBar.matches(':popover-open')) {
      try { lbBar.hidePopover(); } catch (_) {}
    }
    lbBar.hidden = true;

    if (state.promoted) {
      var el = state.promoted;
      el.dispatchEvent(new CustomEvent('markink:lightbox-leave'));
      if (supportsPopover && el.matches(':popover-open')) {
        try { el.hidePopover(); } catch (_) {}
      }
      if (el._mdHadPopover === false) el.removeAttribute('popover');
      el.classList.remove('lightbox-promoted-widget');
      delete el.dataset.lightboxPromoted;
      el.style.removeProperty('--lb-lock-width');
      el.style.removeProperty('--lb-x');
      el.style.removeProperty('--lb-y');
      el.style.removeProperty('--lb-scale');
      state.promoted = null;
    }
    if (state.placeholder) {
      state.placeholder.remove();
      state.placeholder = null;
    }

    if (supportsPopover && lightbox.matches(':popover-open')) {
      try { lightbox.hidePopover(); } catch (_) {}
    }
    lbContent.innerHTML = '';
    lightbox.hidden = true;
    setBackgroundInert(false);
    document.body.classList.remove('lightbox-open');
    if (app.setModalFreeze) app.setModalFreeze(false);

    if (state.savedScroll) {
      window.scrollTo(state.savedScroll.wx, state.savedScroll.wy);
      if (layoutEl) layoutEl.scrollLeft = state.savedScroll.lx;
      state.savedScroll = null;
    }
    if (app.syncCanvasStage) app.syncCanvasStage();

    var prev = state.prevFocus;
    state.prevFocus = null;
    if (prev && prev.isConnected && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function findMedia(target, visualType) {
    if (visualType === 'image') {
      return target.matches('img') ? target : target.querySelector('img');
    }
    if (visualType === 'mermaid') {
      return target.querySelector('.mermaid svg');
    }
    if (visualType === 'svg') {
      var direct = Array.from(target.children).find(function (c) { return c.tagName && c.tagName.toLowerCase() === 'svg'; });
      if (direct) return direct;
      return Array.from(target.querySelectorAll('svg')).find(function (s) { return !s.closest('.visual-toolbar'); }) || null;
    }
    return null;
  }

  function openLightbox(target) {
    if (!target) return;
    closeLightbox();
    state.prevFocus = document.activeElement;
    state.savedScroll = {
      wx: window.scrollX,
      wy: window.scrollY,
      lx: layoutEl ? layoutEl.scrollLeft : 0,
    };

    var visualType = target.dataset.visual || '';
    lbModeBtn.hidden = true;
    state.interactive = false;
    lbStage.classList.remove('interactive-mode');

    if (visualType === 'widget') {
      // Lock the widget's exact pre-open layout width so promoting into Top Layer NEVER reflows
      // its internal grid/flex controls, and insert a height placeholder to stop background jump.
      var isFullHtml = target.classList.contains('html-page-stage');
      var lockedWidth = Math.round(target.offsetWidth);
      var lockedHeight = Math.round(target.offsetHeight);
      if (!isFullHtml && lockedWidth > 0) {
        target.style.setProperty('--lb-lock-width', lockedWidth + 'px');
      }
      if (target.parentNode && lockedHeight > 0) {
        var ph = document.createElement('div');
        ph.className = 'lightbox-placeholder';
        ph.setAttribute('aria-hidden', 'true');
        var cs = getComputedStyle(target);
        ph.style.height = lockedHeight + 'px';
        ph.style.marginTop = cs.marginTop;
        ph.style.marginBottom = cs.marginBottom;
        target.parentNode.insertBefore(ph, target);
        state.placeholder = ph;
      }
      // Promote widget IN PLACE into the Top Layer so iframes NEVER reload and state stays 100% intact!
      state.promoted = target;
      target._mdHadPopover = target.hasAttribute('popover');
      if (supportsPopover) target.setAttribute('popover', 'manual');
      target.dataset.lightboxPromoted = 'true';
      target.classList.add('lightbox-promoted-widget');
      lbModeBtn.hidden = false;
      state.interactive = true;
      lbStage.classList.add('interactive-mode');
      lbModeBtn.setAttribute('aria-pressed', 'true');
      lbModeBtn.textContent = '交互中';
    } else if (visualType === 'chart') {
      var srcCanvas = target.querySelector('canvas.md-chart');
      if (srcCanvas && typeof Chart !== 'undefined' && srcCanvas.getAttribute('data-chart')) {
        var srcRect = srcCanvas.getBoundingClientRect();
        var ratio = (srcRect.width > 0 && srcRect.height > 0) ? (srcRect.width / srcRect.height) : (16 / 9);
        var maxW = Math.min(920, Math.round(window.innerWidth * 0.82));
        var maxH = Math.min(560, Math.round(window.innerHeight * 0.68));
        var boxW = Math.round(Math.min(maxW, maxH * ratio));
        var boxH = Math.round(boxW / ratio);
        var wrap = document.createElement('div');
        wrap.style.cssText = 'width:' + boxW + 'px;height:' + boxH + 'px;position:relative;';
        var bigCanvas = document.createElement('canvas');
        wrap.appendChild(bigCanvas);
        lbContent.appendChild(wrap);
        try {
          var cfg = JSON.parse(srcCanvas.getAttribute('data-chart'));
          var authoredOptions = JSON.parse(JSON.stringify(cfg.options || {}));
          state.chartAuthored = authoredOptions;
          state.chart = new Chart(bigCanvas.getContext('2d'), cfg);
          if (app.applyChartTheme) {
            app.applyChartTheme(state.chart, authoredOptions);
            state.chart.update('none');
          }
        } catch (_) {
          var fallbackImg = document.createElement('img');
          fallbackImg.src = srcCanvas.toDataURL('image/png');
          lbContent.replaceChildren(fallbackImg);
        }
      }
    } else if (visualType === 'math') {
      var katexEl = target.querySelector('.katex-display') || target.querySelector('.katex');
      if (katexEl) {
        var formula = katexEl.cloneNode(true);
        // KaTeX numbers rows with CSS counters. The clone comes after the
        // whole document, so seed it just before the original's first row.
        var firstNumber = katexEl.querySelector('.eqn-num');
        if (firstNumber) {
          var preceding = 0;
          for (var number of document.querySelectorAll('.katex .eqn-num')) {
            if (number === firstNumber) break;
            if (number.getClientRects().length) preceding++;
          }
          formula.style.counterReset = 'katexEqnNo ' + preceding + ' mmlEqnNo ' + preceding;
        }
        lbContent.appendChild(formula);
      } else {
        var cloneMath = target.cloneNode(true);
        cloneMath.querySelectorAll('.visual-toolbar').forEach(function (n) { n.remove(); });
        lbContent.appendChild(cloneMath);
      }
    } else if (visualType === 'image') {
      var imgEl = findMedia(target, 'image');
      if (!imgEl) return;
      var bigImg = document.createElement('img');
      bigImg.src = imgEl.currentSrc || imgEl.src;
      bigImg.alt = imgEl.alt || '';
      bigImg.style.maxWidth = '86vw';
      bigImg.style.maxHeight = '76vh';
      lbContent.appendChild(bigImg);
    } else {
      var svg = findMedia(target, visualType || 'svg');
      if (!svg) return;
      var cloned = svg.cloneNode(true);
      var rect = svg.getBoundingClientRect();
      var vb = svg.viewBox && svg.viewBox.baseVal;
      var w = (vb && vb.width > 0 ? vb.width : rect.width) || 640;
      cloned.style.width = Math.max(w, 480) + 'px';
      cloned.style.height = 'auto';
      cloned.style.maxWidth = 'none';
      lbContent.appendChild(cloned);
    }

    state.open = true;
    if (app.setModalFreeze) app.setModalFreeze(true);
    document.body.classList.add('lightbox-open');
    setBackgroundInert(true);

    lightbox.hidden = false;
    lbBar.hidden = false;
    if (supportsPopover) {
      try { lightbox.showPopover(); } catch (_) {}
      if (state.promoted) {
        try { state.promoted.showPopover(); } catch (_) {}
      }
      try { lbBar.showPopover(); } catch (_) {}
    }
    if (state.promoted) {
      state.promoted.dispatchEvent(new CustomEvent('markink:lightbox-enter'));
    }

    fitLightbox();
    syncShield();
    lbStage.focus({ preventScroll: true });
  }

  function handleWheel(e) {
    if (!state.open) return;
    if (state.interactive && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    var factor = Math.exp(-e.deltaY * 0.0022);
    var next = Math.max(0.1, Math.min(8, state.scale * factor));
    var stageRect = lbStage.getBoundingClientRect();
    var cx = e.clientX - (stageRect.left + stageRect.width / 2);
    var cy = e.clientY - (stageRect.top + stageRect.height / 2);
    var ratio = next / state.scale;
    state.x = cx - (cx - state.x) * ratio;
    state.y = cy - (cy - state.y) * ratio;
    state.scale = next;
    updateTransform();
  }

  function bindPanSurface(surface, closeOnBackdropClick) {
    if (!surface) return;
    surface.addEventListener('wheel', handleWheel, { passive: false });
    surface.addEventListener('pointerdown', function (e) {
      if (closeOnBackdropClick && e.target === surface) {
        closeLightbox();
        return;
      }
      if (state.interactive || e.button !== 0) return;
      state.dragging = true;
      state.sx = e.clientX;
      state.sy = e.clientY;
      state.px = state.x;
      state.py = state.y;
      surface.classList.add('dragging');
      surface.setPointerCapture(e.pointerId);
    });
    surface.addEventListener('pointermove', function (e) {
      if (!state.dragging) return;
      state.x = state.px + (e.clientX - state.sx);
      state.y = state.py + (e.clientY - state.sy);
      updateTransform();
    });
    surface.addEventListener('pointerup', function () {
      state.dragging = false;
      surface.classList.remove('dragging');
    });
  }

  bindPanSurface(lbStage, true);
  bindPanSurface(lbShield, false);

  document.getElementById('lightbox-zoom-out').addEventListener('click', function () {
    state.scale = Math.max(0.1, state.scale / 1.25);
    updateTransform();
  });
  document.getElementById('lightbox-zoom-in').addEventListener('click', function () {
    state.scale = Math.min(8, state.scale * 1.25);
    updateTransform();
  });
  document.getElementById('lightbox-fit').addEventListener('click', fitLightbox);
  document.getElementById('lightbox-close').addEventListener('click', closeLightbox);
  if (lbModeBtn) {
    lbModeBtn.addEventListener('click', function () {
      setInteractive(!state.interactive);
    });
  }

  // Modal keyboard capture: Lightbox exclusively owns shortcuts while open so main page NEVER moves!
  document.addEventListener('keydown', function (e) {
    if (!state.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeLightbox();
      return;
    }
    if (state.interactive && app.isTypingTarget && app.isTypingTarget(document.activeElement)) return;
    if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      e.stopImmediatePropagation();
      state.scale = Math.min(8, state.scale * 1.2);
      updateTransform();
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      e.stopImmediatePropagation();
      state.scale = Math.max(0.1, state.scale / 1.2);
      updateTransform();
    } else if (e.key === '0') {
      e.preventDefault();
      e.stopImmediatePropagation();
      fitLightbox();
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key !== 'Tab') {
      // Prevent single-key reader shortcuts (j/k/g/G/[/]/t/r/p/e/?) from leaking to the main page
      e.stopImmediatePropagation();
    }
  }, true);

  function canEnlarge() {
    return !state.open && !document.body.matches('.review-inking, .review-picking');
  }

  paper.addEventListener('dblclick', function (e) {
    if (!canEnlarge() || e.defaultPrevented || e.button !== 0 ||
        e.target.closest('button,a,input,select,textarea,label,summary,[contenteditable],[role="button"],[role="slider"]')) return;
    var box = e.target.closest('[data-zoomable="true"]');
    if (!box || box.dataset.visual === 'math') return;
    e.preventDefault();
    openLightbox(box);
  });

  window.addEventListener('message', function (e) {
    var type = e.data && e.data.type;
    if (type !== 'md-preview-enlarge' && type !== 'md-preview-dismiss') return;
    var frame = document.activeElement;
    if (!frame || !frame.matches('iframe.html-embed-frame') || !paper.contains(frame) || frame.contentWindow !== e.source) return;
    var box = frame.closest('[data-zoomable="true"]');
    if (type === 'md-preview-dismiss') {
      if (box && state.promoted === box) closeLightbox();
    } else if (box && canEnlarge() && (!navigator.userActivation || navigator.userActivation.isActive)) {
      openLightbox(box);
    }
  });

  app.openLightbox = openLightbox;
  app.closeLightbox = closeLightbox;
  app.fitLightbox = fitLightbox;
  app.isLightboxOpen = function () { return state.open; };
})();
