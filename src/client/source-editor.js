(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var drawer = document.getElementById('source-drawer');
  var openBtn = document.getElementById('edit-source-btn');
  if (!drawer || !openBtn) {
    app.getSourceEditVersion = function () { return 0; };
    app.isSourceSaving = function () { return false; };
    app.isSourceDirty = function () { return false; };
    app.isSourceBusy = function () { return false; };
    app.confirmSourceDiscard = function () { return true; };
    app.closeSourceDrawer = function () { return true; };
    return;
  }

  var input = document.getElementById('source-editor-input');
  var saveBtn = document.getElementById('source-save-btn');
  var closeBtn = document.getElementById('source-close-btn');
  var dirtyDot = document.getElementById('source-dirty-dot');
  var statusEl = document.getElementById('source-drawer-status');
  var positionEl = document.getElementById('source-position');
  var banner = document.getElementById('source-drawer-banner');
  var bannerText = document.getElementById('source-banner-text');
  var reloadBtn = document.getElementById('source-reload-btn');
  var forceBtn = document.getElementById('source-force-btn');

  var cfg = window.__MD_BOOT__ || {};
  var docId = cfg.doc || '';
  var reopenKey = 'md-preview-editor-open:' + docId;

  var state = {
    phase: 'idle', // idle | loading | saving | conflict
    baseline: '',
    loadedRevision: null, // Only a successful GET can authorize editing this buffer.
    loadId: 0,
    editVersion: 0,
    conflictRevision: null,
    dirty: false,
    pendingReload: false,
  };

  function normalizeForTextarea(s) {
    return String(s || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  }

  function updatePosition() {
    if (drawer.hidden) return;
    var end = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd;
    var prefix = input.value.slice(0, end);
    var line = prefix.split('\n').length;
    var column = Array.from(prefix.slice(prefix.lastIndexOf('\n') + 1)).length + 1;
    positionEl.textContent = '第 ' + line + ' 行 · 第 ' + column + ' 列';
  }

  function setEditorVisible(visible) {
    drawer.hidden = !visible;
    document.body.classList.toggle('source-editing', visible);
    document.body.classList.remove('toc-open-mobile');
    app.computeLogicalWidth();
    app.syncCanvasStage();
    app.notifyGeometry();
  }

  function syncUi() {
    state.dirty = !drawer.hidden && input.value !== state.baseline;
    var busy = state.phase === 'loading' || state.phase === 'saving';
    document.body.classList.toggle('source-editor-dirty', state.dirty);
    document.body.classList.toggle('source-editor-saving', state.phase === 'saving');
    if (dirtyDot) dirtyDot.hidden = !state.dirty;
    input.readOnly = state.phase === 'loading' || !state.loadedRevision;
    saveBtn.disabled = busy || !state.loadedRevision || !state.dirty;
    if (reloadBtn) reloadBtn.disabled = busy;
    if (forceBtn) forceBtn.disabled = busy || !state.conflictRevision;
    banner.hidden = state.phase !== 'conflict';
  }

  function loadFreshSource() {
    if (!docId || state.phase === 'saving') return Promise.resolve();
    var id = ++state.loadId;
    state.phase = 'loading';
    statusEl.textContent = '正在读取源码…';
    syncUi();
    return fetch('/_source?doc=' + encodeURIComponent(docId))
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (id !== state.loadId) return;
        if (!res.ok || typeof res.d.content !== 'string' || !res.d.revision) throw new Error(res.d.error || '读取失败');
        var normalized = normalizeForTextarea(res.d.content);
        state.baseline = normalized;
        state.loadedRevision = res.d.revision;
        state.conflictRevision = null;
        state.phase = 'idle';
        state.pendingReload = false;
        input.value = normalized;
        input.setSelectionRange(0, 0);
        input.scrollTop = 0;
        updatePosition();
        statusEl.textContent = '';
        syncUi();
      })
      .catch(function (err) {
        if (id !== state.loadId) return;
        state.phase = state.conflictRevision ? 'conflict' : 'idle';
        statusEl.textContent = '读取失败：' + err.message;
        syncUi();
      });
  }

  function openDrawer() {
    if (app.toggleHelp) app.toggleHelp(false);
    // Already open: just focus without overwriting any unsaved draft!
    if (!drawer.hidden) {
      input.focus({ preventScroll: true });
      return;
    }
    if (app.showRail) app.showRail(false);
    setEditorVisible(true);
    loadFreshSource().then(function () {
      if (!drawer.hidden) input.focus({ preventScroll: true });
    });
  }

  function confirmDiscard() {
    if (drawer.hidden) return true;
    if (state.phase === 'saving') return false;
    if (!state.dirty) return true;
    return window.confirm('源码有尚未保存的改动，确定放弃吗？');
  }

  function closeDrawer() {
    if (drawer.hidden) return true;
    if (!confirmDiscard()) return false;
    setEditorVisible(false);
    state.loadId++; // A late GET must not overwrite a newer session's draft.
    state.loadedRevision = null;
    input.value = state.baseline = '';
    state.phase = 'idle';
    state.conflictRevision = null;
    state.dirty = false;
    syncUi();
    try { sessionStorage.removeItem(reopenKey); } catch (_) {}
    if (state.pendingReload) {
      state.pendingReload = false;
      location.reload();
    }
    return true;
  }

  function saveSource(useConflictRev) {
    if (drawer.hidden || state.phase === 'saving' || state.phase === 'loading') return;
    var submittedRevision = useConflictRev ? state.conflictRevision : state.loadedRevision;
    if (!submittedRevision) return;
    var submittedText = input.value;
    var loadId = state.loadId;

    state.phase = 'saving';
    statusEl.textContent = '正在保存…';
    syncUi();

    fetch('/_source?doc=' + encodeURIComponent(docId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: submittedText, revision: submittedRevision }),
    })
      .then(function (r) { return r.json().then(function (d) { return { status: r.status, ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (loadId !== state.loadId) return;
        if (res.status === 409) {
          state.phase = 'conflict';
          state.conflictRevision = res.d.revision;
          bannerText.textContent = res.d.error || '磁盘源文件已被外部修改。';
          statusEl.textContent = '存在外部修改冲突，请选择载入或覆盖。';
          syncUi();
          return;
        }
        if (!res.ok) throw new Error(res.d.error || '保存失败');

        // Recompute dirty against the FROZEN submittedText, never overwriting keystrokes typed mid-flight!
        state.baseline = submittedText;
        state.loadedRevision = res.d.revision;
        state.conflictRevision = null;
        state.phase = 'idle';
        syncUi();

        if (state.dirty) {
          statusEl.textContent = '已保存上一版本，仍有新输入未保存。';
        } else {
          statusEl.textContent = '已保存，正在刷新预览…';
          try { sessionStorage.setItem(reopenKey, '1'); } catch (_) {}
          if (state.pendingReload) {
            state.pendingReload = false;
            location.reload();
          }
        }
      })
      .catch(function (err) {
        if (loadId !== state.loadId) return;
        state.phase = 'idle';
        statusEl.textContent = '保存失败：' + err.message;
        syncUi();
      });
  }

  openBtn.addEventListener('click', openDrawer);
  closeBtn.addEventListener('click', function () { closeDrawer(); });
  saveBtn.addEventListener('click', function () { saveSource(false); });
  reloadBtn.addEventListener('click', function () {
    if (!state.dirty || window.confirm('载入磁盘版本将放弃当前未保存改动，继续吗？')) loadFreshSource();
  });
  forceBtn.addEventListener('click', function () { saveSource(true); });

  input.addEventListener('selectionchange', updatePosition);
  input.addEventListener('input', function () {
    state.editVersion++;
    if (state.phase === 'conflict') statusEl.textContent = '可点击“覆盖保存”写入当前内容。';
    syncUi();
  });
  input.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!saveBtn.disabled) saveSource(false);
    } else if (e.key === 'Tab' && !input.readOnly) {
      e.preventDefault();
      var s = input.selectionStart;
      var end = input.selectionEnd;
      input.value = input.value.slice(0, s) + '  ' + input.value.slice(end);
      input.selectionStart = input.selectionEnd = s + 2;
      state.editVersion++;
      syncUi();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDrawer();
    }
  });

  window.addEventListener('beforeunload', function (e) {
    if (state.dirty || state.phase === 'saving') {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  try {
    if (sessionStorage.getItem(reopenKey) === '1') {
      sessionStorage.removeItem(reopenKey);
      openDrawer();
    }
  } catch (_) {}

  function rebindSourceEditor(nextDoc) {
    if (docId !== (nextDoc || '')) {
      docId = nextDoc || '';
      reopenKey = 'md-preview-editor-open:' + docId;
      state.loadId++;
      state.loadedRevision = state.conflictRevision = null;
      state.pendingReload = state.dirty = false;
      input.value = state.baseline = '';
      state.phase = 'idle';
      statusEl.textContent = '';
      syncUi();
      updatePosition();
    }
    var titleEl = document.getElementById('source-drawer-title');
    if (titleEl) {
      titleEl.textContent = (docId || '').split('/').pop() || '';
      titleEl.title = docId;
    }
    if (!drawer.hidden) {
      if (!docId) closeDrawer();
      else loadFreshSource();
    }
  }

  app.openSourceDrawer = openDrawer;
  app.closeSourceDrawer = closeDrawer;
  app.confirmSourceDiscard = confirmDiscard;
  app.rebindSourceEditor = rebindSourceEditor;
  app.getSourceEditVersion = function () { return state.editVersion; };
  app.isSourceSaving = function () { return state.phase === 'saving'; };
  app.isSourceDirty = function () { return state.dirty; };
  app.isSourceBusy = function () { return state.phase === 'saving' || state.dirty; };
  app.markSourcePendingReload = function () {
    state.pendingReload = true;
    statusEl.textContent = '磁盘文件已更新，当前未保存草稿已受保护。';
  };
})();
