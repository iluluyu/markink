import { beginInkEraser, inkEraserCursor, installDrawingMenu, isPenEraser, makePenSession } from './drawing-tools.js';

(() => {
  let meta = JSON.parse(document.getElementById('review-data').textContent);
  let enabled = Boolean(meta && meta.doc);
  const $ = (id) => document.getElementById(id);
  const paper = document.querySelector('.paper');
  const rail = $('workspace-rail');
  const form = $('review-draft');
  const input = $('review-body');
  const save = $('review-save');
  const point = $('review-point');
  const drawingButton = $('review-pen');
  const railToggle = $('rail-toggle');
  const readingButton = $('reading-mode');
  const editSourceBtn = $('edit-source-btn');
  const shortcut = $('quote-shortcut');
  const selectionBar = $('selection-bar') || shortcut;
  const islands = [...document.querySelectorAll('.preview-island')];
  const touch = matchMedia('(pointer: coarse)');
  const status = $('review-status');
  const list = $('review-list');
  const toolbar = $('review-toolbar');
  const filterBar = $('review-filter-bar');
  const activeCountEl = $('review-active-count');
  const resolvedCountEl = $('review-resolved-count');
  const selectToggle = $('review-select-toggle');
  const batchBar = $('review-batch-bar');
  const batchAllBtn = $('review-batch-all');
  const batchCountEl = $('review-batch-count');
  const batchActions = $('review-batch-actions');
  const batchResolveBtn = $('review-batch-resolve');
  const batchDeleteBtn = $('review-batch-delete');
  const batchExitBtn = $('review-batch-exit');
  const batchConfirm = $('review-batch-confirm');
  const batchConfirmMsg = $('review-batch-confirm-msg');
  const batchConfirmYes = $('review-batch-confirm-yes');
  const batchConfirmNo = $('review-batch-confirm-no');
  let api = '/_annotations?doc=' + encodeURIComponent(meta.doc || '');
  let draftKey = 'preview-draft:' + (meta.doc || '');
  const blockSelector = '[data-review-block]';
  const blockEl = (id) => paper.querySelector(`${blockSelector}[data-review-block="${id}"]`);
  const parent = (node) => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const small = matchMedia('(max-width: 1240px)');
  const isReading = () => document.body.classList.contains('reading-mode');
  const visibleInk = new Map();
  const inkLayer = document.createElement('div');
  inkLayer.className = 'review-ink-layer';
  inkLayer.setAttribute('aria-hidden', 'true');
  paper.append(inkLayer);
  let tool = null;
  let stroke = null;
  let eraseCleanup = null;
  let erasing = false;
  let drawingClick = false;
  let lastPenTarget;
  const drawingMenu = installDrawingMenu(drawingButton, (choice) => {
    if (!isReading() && !submitting && !erasing) setTool(choice === tool ? null : choice);
  });
  drawingButton.disabled = isReading();
  let selected = null;
  let dragging = false;
  let draft = null;
  let editingNoteId = null;
  let replyingNoteId = null;
  let resolvingNoteId = null;
  let filterMode = 'active';
  let batchMode = false;
  let selectedIds = new Set();
  let pendingDeleteIds = null;
  let allNotes = [];
  let picking = false;
  let submitting = false;
  let snapshot = '';
  let etag = '';
  let reviewGeneration = 0;
  let refreshInFlight = null;
  let refreshPending = false;
  let lastFocus;
  let focusedNote;
  let focusedCaret;
  let markerFrame = 0;
  const marker = document.createElement('span');
  marker.className = 'review-caret';
  marker.setAttribute('aria-hidden', 'true');
  marker.hidden = true;
  document.body.append(marker);

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    check: '<circle cx="8" cy="8" r="5.75"/><path d="m5.4 8.1 1.8 1.8 3.4-3.6"/>',
    checkSolid: '<circle cx="8" cy="8" r="6" fill="currentColor" stroke="none"/><path d="m5.3 8.1 1.8 1.8 3.6-3.7" stroke="var(--bg-paper)" stroke-width="1.8"/>',
    reopen: '<path d="M3.5 6.5h6a3.5 3.5 0 1 1 0 7H6.5"/><path d="M5.8 4 3.3 6.5 5.8 9"/>',
    reply: '<path d="M6.5 4.2 3 7.5l3.5 3.3"/><path d="M3.4 7.5h5.8a3.8 3.8 0 0 1 3.8 3.8v.7"/>',
    edit: '<path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L6 12.2l-3 .8.8-3z"/>',
    trash: '<path d="M3 4.5h10M6 4.5V3.3a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8v1.2M4.5 4.5l.6 8.2a1 1 0 0 0 1 .8h3.8a1 1 0 0 0 1-.8l.6-8.2"/>',
    send: '<path d="M2.5 8 13.5 3l-2.6 10-3.1-3.1L2.5 8Z"/><path d="M7.8 9.9 13.5 3"/>',
    close: '<path d="m4 4 8 8M12 4l-8 8"/>',
    confirmCheck: '<path d="m3.5 8.2 3 3 6-6.2"/>',
    agent: '<path d="M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6z"/>',
    user: '<circle cx="8" cy="5.5" r="2.4"/><path d="M3.5 13c.7-2.2 2.4-3.3 4.5-3.3s3.8 1.1 4.5 3.3"/>',
    box: '<rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/>',
    boxChecked: '<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" fill="currentColor" stroke="currentColor"/><path d="m5.3 8.1 1.8 1.8 3.6-3.7" stroke="var(--bg-paper)" stroke-width="1.8"/>',
  };
  function svgIcon(name, size = 14) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] || '';
    return svg;
  }
  function iconButton(iconName, label, cls, title = label) {
    const btn = make('button', null, 'icon-btn ' + (cls || ''));
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    btn.title = title;
    btn.append(svgIcon(iconName, 14));
    return btn;
  }
  function isInteracting() {
    return Boolean(editingNoteId || replyingNoteId || resolvingNoteId);
  }
  function syncEditingClass() {
    document.body.classList.toggle('review-editing', isInteracting());
    if (!isInteracting() && refreshPending) {
      const generation = reviewGeneration;
      queueMicrotask(() => {
        if (generation === reviewGeneration && refreshPending && !refreshInFlight) refresh();
      });
    }
  }

  let statusTimer = 0;
  function flashStatus(msg, persist = false) {
    clearTimeout(statusTimer);
    status.textContent = msg;
    if (msg && !persist) {
      statusTimer = setTimeout(() => {
        if (status.textContent === msg) status.textContent = '';
      }, 2800);
    }
  }
  function make(tag, value, cls) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    if (cls) node.className = cls;
    return node;
  }
  function persist() {
    try {
      if (draft) sessionStorage.setItem(draftKey, JSON.stringify({ ...draft, body: input.value }));
      else sessionStorage.removeItem(draftKey);
    } catch { /* Retain the in-page draft even when browser storage is unavailable. */ }
    syncDraftUi();
  }
  function syncDraftUi() {
    document.body.classList.toggle('review-has-draft', Boolean(draft));
    input.required = !draft?.ink;
    save.textContent = draft?.ink && !input.value.trim() ? '保存笔迹' : '保存批注';
  }
  function pick(on) {
    picking = on;
    if (on) {
      eraseCleanup?.();
      selected = null;
      selectionBar.hidden = true;
    }
    point.setAttribute('aria-pressed', String(on));
    const pointSpan = point.querySelector('span');
    if (pointSpan) pointSpan.textContent = on ? '取消定位' : '添加插入点';
    point.setAttribute('aria-label', on ? '取消定位' : '添加插入点');
    point.title = on ? '取消定位' : '插入点批注';
    const label = on ? '取消定位' : '批注';
    railToggle.querySelector('.btn-label').textContent = label;
    railToggle.setAttribute('aria-label', label);
    railToggle.title = label;
    document.body.classList.toggle('review-picking', on);
    if (small.matches && on) rail.dispatchEvent(new Event('review:close'));
    status.textContent = on ? '在正文中点击光标位置。' : '';
    scheduleCarets();
  }
  function capture() {
    selected = null;
    if (!enabled) return;
    const selection = window.getSelection();
    if (isReading() || tool || eraseCleanup || picking || submitting || !selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const start = parent(range.startContainer).closest(blockSelector);
    const end = parent(range.endContainer).closest(blockSelector);
    if (!start || !end || !paper.contains(start) || !paper.contains(end)) return;
    const block = start === end ? start : parent(range.commonAncestorContainer).closest(blockSelector);
    const text = range.toString();
    if (!block || !text.trim() || text.length > 4000) return;
    const previous = document.createRange();
    previous.selectNodeContents(block);
    previous.setEnd(range.startContainer, range.startOffset);
    const offset = previous.toString().length;
    selected = { anchor: { kind: 'quote', block: Number(block.dataset.reviewBlock), quote: text, start: offset, end: offset + text.length },
      range: range.cloneRange() };
  }
  function hitRange(range, event) {
    const x = event.clientX;
    const y = event.clientY;
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rects.some((r) => x >= r.left - 14 && x <= r.right + 14 && y >= r.top - 12 && y <= r.bottom + 12)) {
      return true;
    }
    const box = range.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && x >= box.left - 12 && x <= box.right + 12 && y >= box.top - 12 && y <= box.bottom + 12) {
      return true;
    }
    try {
      return event.target instanceof Node && range.intersectsNode(event.target);
    } catch {
      return false;
    }
  }
  function placeShortcut(anchorPoint) {
    if (!selected || dragging) {
      selectionBar.hidden = true;
      return;
    }
    const bottomEdge = document.documentElement.clientHeight - 8;
    const bounds = islands.map((island) => island.getBoundingClientRect());
    const rects = [...selected.range.getClientRects()].filter((r) => r.width > 0 && r.bottom > 0 && r.top < bottomEdge &&
      !bounds.some((box) => r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom));
    if (!rects.length) {
      selectionBar.hidden = true;
      return;
    }
    selectionBar.hidden = false;
    const { offsetHeight: height, offsetWidth: width } = selectionBar;
    const maxLeft = document.documentElement.clientWidth - width - 8;
    let left;
    let top;
    if (anchorPoint) {
      left = Math.max(8, Math.min(anchorPoint.x - width / 2, maxLeft));
      const abovePtr = anchorPoint.y - height - 10;
      const belowPtr = anchorPoint.y + 12;
      const useAbovePtr = abovePtr >= 8 &&
        !bounds.some((box) => abovePtr < box.bottom && abovePtr + height > box.top && left < box.right && left + width > box.left);
      top = Math.max(8, Math.min(useAbovePtr ? abovePtr : belowPtr, bottomEdge - height));
    } else {
      const first = rects[0];
      const last = rects.at(-1);
      const leftFor = (rect) => Math.max(8, Math.min(rect.left, maxLeft));
      const above = first.top - height - 7;
      const below = last.bottom + 7;
      const useAbove = above >= 8 && (!touch.matches || below + height > bottomEdge) &&
        !bounds.some((box) => above < box.bottom && above + height > box.top && leftFor(first) < box.right && leftFor(first) + width > box.left);
      left = leftFor(useAbove ? first : last);
      top = Math.max(8, Math.min(useAbove ? above : below, bottomEdge - height));
    }
    for (const box of bounds) {
      if (top < box.bottom && top + height > box.top && left < box.right && left + width > box.left) top = box.bottom + 6;
    }
    selectionBar.style.left = Math.round(left) + 'px';
    selectionBar.style.top = Math.round(top) + 'px';
  }
  function updateSelection() {
    capture();
    placeShortcut();
  }
  document.addEventListener('selectionchange', updateSelection);
  selectionBar.addEventListener('contextmenu', (event) => {
    event.preventDefault();
  });
  // Capture-phase contextmenu prevents Edge/Chrome native right-click menu from overlapping
  // the custom selection bar; Shift+Right-Click preserves the native menu.
  paper.addEventListener('contextmenu', (event) => {
    if (event.shiftKey) return;
    const hadBar = !selectionBar.hidden;
    capture();
    if (!selected) return;
    const block = blockEl(selected.anchor.block);
    const inTarget = hitRange(selected.range, event) || (hadBar && block && block.contains(event.target));
    if (!inTarget) return;
    event.preventDefault();
    event.stopPropagation();
    placeShortcut({ x: event.clientX, y: event.clientY });
  }, true);
  paper.addEventListener('pointerdown', (event) => {
    if (!tool && !eraseCleanup && event.pointerType === 'mouse' && event.button === 0) {
      dragging = true;
      selectionBar.hidden = true;
    }
  });
  function finishDrag() {
    if (!dragging) return;
    dragging = false;
    updateSelection();
  }
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);
  window.addEventListener('scroll', placeShortcut, { passive: true });
  window.addEventListener('resize', placeShortcut);
  document.addEventListener('preview:geometry', () => { placeShortcut(); scheduleCarets(); });

  function caretAt(event) {
    const node = event.target.closest(blockSelector);
    if (!node) return null;
    const pos = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    const fallback = pos ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const text = pos?.offsetNode ?? fallback?.startContainer;
    const index = pos?.offset ?? fallback?.startOffset;
    if (!text || text.nodeType !== Node.TEXT_NODE || !node.contains(text)) return null;
    if (text.parentElement.closest('.heading-anchor, .katex, .mermaid, svg')) return null;
    const at = document.createRange();
    at.setStart(text, index);
    at.collapse(true);
    const rect = at.getBoundingClientRect();
    if (!rect.height || event.clientY < rect.top - 4 || event.clientY > rect.bottom + 4 || Math.abs(rect.left - event.clientX) > 18) return null;
    const prefix = document.createRange();
    prefix.selectNodeContents(node);
    prefix.setEnd(text, index);
    const offset = prefix.toString().length;
    const value = node.textContent;
    return { kind: 'point', block: Number(node.dataset.reviewBlock), caret: {
      offset, before: value.slice(Math.max(0, offset - 32), offset), after: value.slice(offset, offset + 32),
    } };
  }

  function caretRange(node, caret) {
    if (!node || !caret) return null;
    const { offset, before, after } = caret;
    const value = node.textContent;
    if (value.slice(Math.max(0, offset - 32), offset) !== before || value.slice(offset, offset + 32) !== after) return null;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let remaining = offset;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (remaining <= text.length && text.parentElement.closest('.heading-anchor, .katex, .mermaid, svg') === null) {
        const at = document.createRange();
        at.setStart(text, remaining);
        at.collapse(true);
        return at;
      }
      remaining -= text.length;
      if (remaining < 0) return null;
    }
    return null;
  }

  function drawCarets() {
    markerFrame = 0;
    layoutInk();
    marker.hidden = true;
    const entry = focusedCaret ?? (draft?.caret ? draft : undefined);
    if (!entry || isReading() || picking || tool || eraseCleanup) return;
    const node = blockEl(entry.block);
    const at = caretRange(node, entry.caret);
    if (!at) return;
    const rect = at.getBoundingClientRect();
    const top = Math.max(rect.top, 0);
    const bottom = Math.min(rect.bottom, window.innerHeight);
    if (bottom <= top) return;
    const scroller = node.closest('.table-wrap, pre');
    if (scroller) {
      const bounds = scroller.getBoundingClientRect();
      if (rect.left < bounds.left || rect.left > bounds.right) return;
    }
    marker.style.left = Math.round(rect.left) + 'px';
    marker.style.top = Math.ceil(top) + 'px';
    marker.style.height = Math.max(1, Math.floor(bottom - top)) + 'px';
    marker.hidden = false;
  }
  function scheduleCarets() {
    if (!markerFrame) markerFrame = requestAnimationFrame(drawCarets);
  }
  window.addEventListener('scroll', scheduleCarets, { passive: true, capture: true });
  window.addEventListener('resize', scheduleCarets);
  document.fonts.ready.then(scheduleCarets);
  const geometryObserver = new ResizeObserver(scheduleCarets);
  if (enabled) geometryObserver.observe(paper);
  paper.addEventListener('load', scheduleCarets, true);
  paper.addEventListener('toggle', scheduleCarets, true);
  document.addEventListener('preview:zoom', scheduleCarets);
  document.addEventListener('preview:visuals', scheduleCarets);

  // A stroke lives in one block (or in one image/diagram/chart inside it).
  // Store fractions of that anchor's box, never viewport or scroll coordinates.
  const visualSelector = 'img, .mermaid svg, .svg-wrap svg, canvas.md-chart';
  const kindOf = (node) => ({ img: 'image', svg: 'diagram', canvas: 'chart' })[node.localName];
  function visuals(block, kind) {
    return [...block.querySelectorAll(visualSelector)].filter((node) => kindOf(node) === kind);
  }
  function inkTarget(block, visual) {
    return block && (visual ? visuals(block, visual.kind)[visual.index] : block);
  }
  function pathInk(svg, { points, width, height }) {
    const coords = points.map(([x, y]) => `${(x * width).toFixed(2)} ${(y * height).toFixed(2)}`);
    svg.firstChild.setAttribute('d', `M${coords[0]} L${coords.slice(1).join(' L') || coords[0]}`);
  }
  function inkSvg(ink) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${ink.width} ${ink.height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute(ink.tool === 'pen' ? 'data-stylus-vector' : 'data-stylus-ink', '');
    svg.append(document.createElementNS(ns, 'path'));
    pathInk(svg, ink);
    return svg;
  }
  function layoutInk() {
    if ((!visibleInk.size && !stroke?.svg) || isReading()) return;
    const layer = inkLayer.getBoundingClientRect();
    const width = inkLayer.offsetWidth;
    const scale = (width && layer.width / width) || paper.currentCSSZoom || 1;
    const entries = [...visibleInk.values()];
    if (stroke?.svg) entries.push(stroke);
    const targets = new Map();
    const scrollers = new Map();
    for (const { target } of entries) {
      if (!target || targets.has(target)) continue;
      const rect = scrollers.get(target) || target.getBoundingClientRect();
      const scroller = target.closest('.table-wrap, pre');
      targets.set(target, { rect, scroller });
      if (scroller && !scrollers.has(scroller)) {
        scrollers.set(scroller, targets.get(scroller)?.rect || scroller.getBoundingClientRect());
      }
    }
    for (const { svg, target } of entries) {
      if (!target) continue;
      const { rect, scroller } = targets.get(target);
      const hidden = !rect.width || !rect.height;
      svg.toggleAttribute('hidden', hidden);
      if (hidden) continue;
      svg.style.left = (rect.left - layer.left) / scale + 'px';
      svg.style.top = (rect.top - layer.top) / scale + 'px';
      svg.style.width = rect.width / scale + 'px';
      svg.style.height = rect.height / scale + 'px';
      const bounds = scrollers.get(scroller);
      svg.style.clipPath = bounds ? 'inset(' + [bounds.top - rect.top, rect.right - bounds.right,
        rect.bottom - bounds.bottom, bounds.left - rect.left].map((px) => Math.max(0, px / scale) + 'px').join(' ') + ')' : '';
    }
  }
  let inkNotes = [];
  function renderInk() {
    if (!enabled) return;
    // Replacing the paths mid-sweep would invalidate hit targets and consent.
    eraseCleanup?.();
    geometryObserver.disconnect();
    geometryObserver.observe(paper);
    visibleInk.clear();
    const nodes = [];
    function add(id, block, ink, label) {
      const target = inkTarget(block, ink.visual);
      if (!target) return;
      const svg = inkSvg(ink);
      svg.setAttribute('hidden', ''); // Reveal only after the scheduled layout measures its anchor.
      if (id !== 'draft') {
        svg.classList.add('review-ink-note');
        svg.classList.toggle('review-ink-active', id === focusedNote);
        const title = document.createElementNS(svg.namespaceURI, 'title');
        title.textContent = label || inkLabel(ink);
        svg.append(title);
        svg.addEventListener('click', () => {
          rail.dispatchEvent(new Event('review:open'));
          const card = [...list.children].find((item) => item.dataset.annotationId === id);
          card?.scrollIntoView({ block: 'nearest' });
          card?.querySelector('.review-jump')?.focus({ preventScroll: true });
          clearFocus();
          focusedNote = id;
          svg.classList.add('review-ink-active');
        });
      } else svg.classList.add('review-ink-draft');
      visibleInk.set(id, { svg, target });
      geometryObserver.observe(target);
      nodes.push(svg);
    }
    for (const { note, block } of inkNotes) add(note.id, block && blockEl(block.id), note.ink, note.body);
    if (draft?.ink && draft.revision === meta.revision) add('draft', blockEl(draft.block), draft.ink);
    if (stroke?.svg) nodes.push(stroke.svg);
    inkLayer.replaceChildren(...nodes);
    scheduleCarets();
  }
  function detachStroke() {
    if (!stroke) return;
    const { id, svg } = stroke;
    stroke = null;
    svg?.remove();
    if (id != null && paper.hasPointerCapture(id)) paper.releasePointerCapture(id);
  }
  function cancelStroke() {
    stroke?.session?.cancel();
    detachStroke();
  }
  function syncDrawingSurface() {
    const eraser = tool === 'eraser' || eraseCleanup;
    document.body.classList.toggle('review-inking', Boolean(tool || eraser));
    if (eraser) paper.style.setProperty('--review-drawing-cursor', inkEraserCursor);
    else paper.style.removeProperty('--review-drawing-cursor');
    scheduleCarets();
  }
  const drawingHints = {
    pencil: '在正文块中画一笔，松开后添加说明。',
    pen: '点击添加节点，拖动设置曲线。Enter 或双击完成。',
    eraser: '划过铅笔笔迹即可删除批注。',
  };
  function setTool(next) {
    eraseCleanup?.();
    if (next === tool) {
      drawingMenu.setActive(tool);
      return;
    }
    cancelStroke();
    tool = next;
    if (tool) {
      pick(false);
      clearFocus();
      selected = null;
      selectionBar.hidden = true;
      window.getSelection().removeAllRanges();
      if (small.matches) rail.dispatchEvent(new Event('review:close'));
    }
    drawingMenu.setActive(tool);
    status.textContent = drawingHints[tool] || '';
    syncDrawingSurface();
  }
  const fraction = (value) => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;
  function sampleStroke({ clientX, clientY }) {
    const { rect, ink } = stroke;
    const x = fraction((clientX - rect.left) / rect.width);
    const y = fraction((clientY - rect.top) / rect.height);
    const last = ink.points.at(-1);
    if (last && Math.hypot((x - last[0]) * rect.width, (y - last[1]) * rect.height) < 1.5) return;
    if (ink.points.length >= 1024) ink.points = ink.points.filter((_, i) => i % 2 === 0);
    ink.points.push([x, y]);
  }
  function anchorAt(event) {
    const block = event.target.closest(blockSelector);
    if (!block) return null;
    const visual = event.target.closest(visualSelector);
    const target = visual && block.contains(visual) ? visual : block;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height || event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) return null;
    const ink = { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)), points: [], tool };
    if (target !== block) {
      const kind = kindOf(target);
      ink.visual = { kind, index: visuals(block, kind).indexOf(target) };
    }
    return { block: Number(block.dataset.reviewBlock), target, rect, ink };
  }
  function drawStroke() {
    if (!stroke.ink.points.length) {
      stroke.svg?.remove();
      stroke.svg = null;
    } else if (stroke.svg) pathInk(stroke.svg, stroke.ink);
    else {
      stroke.svg = inkSvg(stroke.ink);
      stroke.svg.classList.add('review-ink-draft');
      inkLayer.append(stroke.svg);
      layoutInk();
    }
  }
  function commitStroke() {
    const { ink, block } = stroke;
    detachStroke();
    setTool(null);
    openDraft({ kind: 'ink', block, ink });
  }
  function penPoint({ clientX, clientY }) {
    const { target, ink } = stroke;
    const rect = target.getBoundingClientRect();
    return rect.width && rect.height ? [
      (clientX - rect.left) * ink.width / rect.width,
      (clientY - rect.top) * ink.height / rect.height,
    ] : null;
  }
  function penPoints(ink, points) {
    const count = Math.min(points.length, 1024);
    return Array.from({ length: count }, (_, i) => {
      const [x, y] = points[Math.round(i * (points.length - 1) / Math.max(1, count - 1))];
      return [fraction(x / ink.width), fraction(y / ink.height)];
    });
  }
  async function eraseInk(ids) {
    const hit = new Set(ids);
    const notes = inkNotes.map(({ note }) => note).filter((note) => hit.has(note.id));
    const replied = notes.filter(({ replies }) => replies.length).length;
    const commented = notes.filter(({ body }) => body.trim()).length + Number(hit.has('draft') && Boolean(input.value.trim()));
    const confirmed = Boolean(commented || replied);
    const details = [commented && `${commented} 条有说明`, replied && `${replied} 条有回复`].filter(Boolean).join('、');
    // Cancel the whole sweep, including bare marks, on refusal.
    if (confirmed && !window.confirm(`划过的批注中，${details}。删除笔迹、批注及回复？`)) return;
    const generation = reviewGeneration;
    erasing = true;
    let error;
    try {
      if (hit.has('draft')) clearDraft();
      for (const note of notes) {
        const response = await fetch(api, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: note.id, eraserConfirmed: confirmed, eraserReplies: note.replies.map(({ id }) => id) }) });
        if (!response.ok && response.status !== 404) error = (await response.json()).error;
        if (generation !== reviewGeneration) return;
      }
    } catch (err) {
      error = err.message;
    }
    if (generation !== reviewGeneration) return;
    await refresh();
    if (generation !== reviewGeneration) return;
    status.textContent = error ? '删除失败：' + error : '已删除铅笔笔迹。';
    erasing = false;
  }
  function startEraser(event) {
    cancelStroke();
    const targets = [...visibleInk].filter(([, { svg }]) => svg.hasAttribute('data-stylus-ink'))
      .map(([id, { svg }]) => ({ id, path: svg.firstElementChild }));
    eraseCleanup = beginInkEraser(event, paper, targets, eraseInk, () => {
      eraseCleanup = null;
      syncDrawingSurface();
    });
    syncDrawingSurface();
  }
  paper.addEventListener('pointerdown', (event) => {
    const hardwareEraser = isPenEraser(event);
    const reading = isReading();
    drawingClick = !reading && Boolean(tool || hardwareEraser || eraseCleanup);
    lastPenTarget = null;
    if (reading || submitting || erasing || eraseCleanup || !event.isPrimary) return;
    if (hardwareEraser || (tool === 'eraser' && event.button === 0)) {
      startEraser(event);
      return;
    }
    if ((tool !== 'pencil' && tool !== 'pen') || event.button !== 0 || stroke?.id != null) return;
    event.preventDefault();
    const anchor = anchorAt(event);
    if (!anchor || (stroke && stroke.target !== anchor.target)) return;
    if (!stroke) {
      stroke = anchor;
      if (tool === 'pen') {
        stroke.session = makePenSession({
          preview(points) {
            stroke.ink.points = penPoints(stroke.ink, points);
            drawStroke();
          },
          commit(points) {
            stroke.ink.points = penPoints(stroke.ink, points);
            commitStroke();
          },
          cancel: detachStroke,
        });
      }
    }
    stroke.id = event.pointerId;
    if (stroke.session) {
      lastPenTarget = stroke.target;
      stroke.session.down(penPoint(event));
    } else {
      sampleStroke(event);
      drawStroke();
    }
    paper.setPointerCapture(event.pointerId);
  }, true);
  paper.addEventListener('pointermove', (event) => {
    if (stroke?.session) {
      if (!event.isPrimary || (stroke.id != null && stroke.id !== event.pointerId)) return;
      const position = penPoint(event);
      if (position) stroke.session.move(position);
    } else if (stroke?.id === event.pointerId) {
      for (const sample of event.getCoalescedEvents?.() ?? []) sampleStroke(sample);
      sampleStroke(event);
      drawStroke();
    }
  });
  paper.addEventListener('pointerup', (event) => {
    if (stroke?.id !== event.pointerId) return;
    if (stroke.session) {
      const position = penPoint(event);
      if (position) stroke.session.up(position);
      else cancelStroke();
      if (stroke) stroke.id = null;
    } else {
      sampleStroke(event);
      commitStroke();
    }
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    paper.addEventListener(type, (event) => { if (stroke?.id === event.pointerId) cancelStroke(); });
  }
  window.addEventListener('blur', cancelStroke);
  paper.addEventListener('dblclick', (event) => {
    if (stroke?.session && stroke.id == null && lastPenTarget === stroke.target) {
      event.preventDefault();
      stroke.session.finish();
    }
  });
  for (const type of ['click', 'dragstart', 'auxclick']) {
    paper.addEventListener(type, (event) => {
      if (tool || eraseCleanup || (drawingClick && event.detail)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);
  }
  document.addEventListener('preview:mode', () => {
    drawingButton.disabled = isReading();
    if (isReading()) {
      setTool(null);
      if (picking) pick(false);
      selected = null;
      selectionBar.hidden = true;
    } else {
      // Reading mode hides the layer; restore the anchor boxes before the
      // browser can paint unpositioned SVGs on a mode switch.
      layoutInk();
    }
    scheduleCarets();
  });

  function caretContext(caret) {
    const snippet = make('span', null, 'review-caret-context');
    const divider = make('span', '|', 'review-context-tick');
    divider.setAttribute('aria-hidden', 'true');
    snippet.append(document.createTextNode(caret.before.slice(-12)), divider,
      document.createTextNode(caret.after.slice(0, 12)));
    snippet.setAttribute('aria-label', `${caret.before.slice(-12)}，插入点，${caret.after.slice(0, 12)}`);
    return snippet;
  }

  function rangeFor(node, { quote, start, end }) {
    if (!node || !quote || node.textContent.slice(start, end) !== quote) return null;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let offset = 0;
    let began = false;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const next = offset + text.length;
      if (!began && start < next) {
        range.setStart(text, start - offset);
        began = true;
      }
      if (began && end <= next) {
        range.setEnd(text, end - offset);
        return range;
      }
      offset = next;
    }
    return null;
  }
  function highlight(name, ranges) {
    if (typeof Highlight === 'function') CSS.highlights.set(name, new Highlight(...ranges));
  }
  function clearFocus() {
    lastFocus?.classList.remove('review-focus');
    visibleInk.get(focusedNote)?.svg.classList.remove('review-ink-active');
    focusedNote = undefined;
    focusedCaret = undefined;
    highlight('preview-active-note', []);
  }
  function openDraft(anchor, body = input.value) {
    draft = { ...anchor, revision: meta.revision };
    clearFocus();
    save.disabled = false;
    input.value = body;
    input.placeholder = anchor.ink ? '添加说明（可选）…' : '写下你的想法…';
    $('review-draft-notice').hidden = true;
    const context = $('review-anchor-quote');
    context.replaceChildren(anchor.caret ? caretContext(anchor.caret) : (anchor.ink ? inkLabel(anchor.ink) : anchor.quote || ''));
    context.hidden = !anchor.quote && !anchor.caret && !anchor.ink;
    form.hidden = false;
    form.parentElement.scrollTop = 0;
    status.textContent = '';
    if (!isReading()) rail.dispatchEvent(new Event('review:open'));
    const node = blockEl(anchor.block);
    if (anchor.kind === 'point' && !anchor.caret && node) {
      node.classList.add('review-focus');
      lastFocus = node;
    }
    const range = rangeFor(node, anchor);
    highlight('preview-draft', range ? [range] : []);
    selected = null;
    window.getSelection().removeAllRanges();
    selectionBar.hidden = true;
    persist();
    renderInk();
    if (!isReading()) input.focus({ preventScroll: true });
    if (!isReading() && matchMedia('(max-width: 640px)').matches && node) {
      const position = anchor.caret ? caretRange(node, anchor.caret) : anchor.ink ? inkTarget(node, anchor.ink.visual) : range;
      const rect = (position || node).getBoundingClientRect();
      const room = rail.getBoundingClientRect().top - 16;
      if (rect.bottom > room) window.scrollBy(0, rect.bottom - room);
    }
  }
  // Keep the selection alive while clicking the floating action.
  selectionBar.addEventListener('mousedown', (event) => event.preventDefault());
  shortcut.addEventListener('click', () => {
    if (!selected || submitting) return;
    const { anchor } = selected;
    pick(false);
    openDraft(anchor);
  });
  point.addEventListener('click', () => {
    if (submitting) return;
    setTool(null);
    pick(!picking);
  });
  function cancelPicking() {
    pick(false);
    rail.dispatchEvent(new Event('review:open'));
    point.focus({ preventScroll: true });
  }
  railToggle.addEventListener('click', (event) => {
    if (!picking) return;
    event.stopImmediatePropagation();
    cancelPicking();
  }, { capture: true });
  paper.addEventListener('pointerdown', (event) => {
    if (picking && event.button === 0 && event.pointerType === 'mouse') event.preventDefault();
  });
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing &&
        !event.repeat && stroke?.session && stroke.id == null &&
        (event.target === drawingButton || !event.target.closest?.('input, textarea, select, button, a[href], [contenteditable]'))) {
      event.preventDefault();
      stroke.session.finish();
      return;
    }
    if (event.key !== 'Escape') return;
    if (tool) {
      event.preventDefault();
      setTool(null);
      drawingButton.focus({ preventScroll: true });
    } else if (picking) {
      cancelPicking();
    } else if (batchMode) {
      setBatchMode(false);
    } else if (!selectionBar.hidden) {
      selected = null;
      selectionBar.hidden = true;
    }
  });
  paper.addEventListener('click', (event) => {
    if (!picking) return;
    event.preventDefault();
    const anchor = caretAt(event);
    if (!anchor) return;
    pick(false);
    openDraft(anchor);
  });
  input.addEventListener('input', persist);
  function clearDraft(removeStored = true) {
    draft = null;
    input.value = '';
    form.hidden = true;
    clearFocus();
    highlight('preview-draft', []);
    if (removeStored) persist();
    else syncDraftUi();
    renderInk();
  }
  $('review-cancel').addEventListener('click', () => { if (!submitting) clearDraft(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || !draft || (!draft.ink && !input.value.trim())) return;
    const generation = reviewGeneration;
    const key = draftKey;
    const submitted = JSON.stringify({ ...draft, body: input.value });
    submitting = true;
    save.disabled = true;
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: submitted });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (generation !== reviewGeneration && key === draftKey) return;
      try {
        if (sessionStorage.getItem(key) === submitted) sessionStorage.removeItem(key);
      } catch { /* Storage may be unavailable. */ }
      if (generation !== reviewGeneration) return;
      if (draft && JSON.stringify({ ...draft, body: input.value }) === submitted) clearDraft(false);
      status.textContent = '';
      await refresh();
    } catch (err) {
      if (generation === reviewGeneration) status.textContent = '保存失败：' + err.message;
    } finally {
      if (generation === reviewGeneration) {
        submitting = false;
        save.disabled = false;
      }
    }
  });

  function currentBlock(note) {
    const same = note.revision === meta.revision;
    if (same) return meta.blocks.find((b) => b.id === note.anchor.id && b.fingerprint === note.anchor.fingerprint);
    if (note.anchor.ambiguous !== false) return null;
    const matches = meta.blocks.filter((b) => b.kind === note.anchor.kind && b.fingerprint === note.anchor.fingerprint);
    return matches.length === 1 && matches[0].section === note.anchor.section ? matches[0] : null;
  }
  function visibleNotes() {
    return allNotes.filter((note) => (filterMode === 'resolved' ? Boolean(note.resolved) : !note.resolved));
  }
  function dismissBatchDelete() {
    pendingDeleteIds = null;
    if (batchConfirm) batchConfirm.hidden = true;
    if (batchActions) batchActions.hidden = false;
  }
  function syncCardSelection(card) {
    const selected = selectedIds.has(card.dataset.annotationId);
    if (card.getAttribute('aria-checked') === String(selected)) return;
    card.classList.toggle('is-selected', selected);
    card.setAttribute('aria-checked', String(selected));
    card.querySelector('.review-batch-check').replaceChildren(svgIcon(selected ? 'boxChecked' : 'box', 15));
  }
  function syncBatchUi() {
    if (!batchBar) return;
    const notes = visibleNotes();
    const validIds = new Set(notes.map((n) => n.id));
    for (const id of [...selectedIds]) {
      if (!validIds.has(id)) selectedIds.delete(id);
    }
    const count = selectedIds.size;
    const allSelected = notes.length > 0 && count === notes.length;
    batchBar.hidden = !batchMode;
    if (selectToggle) {
      selectToggle.setAttribute('aria-pressed', String(batchMode));
      selectToggle.classList.toggle('is-active', batchMode);
      selectToggle.hidden = allNotes.length === 0;
    }
    if (batchCountEl) batchCountEl.textContent = count ? `${count}/${notes.length}` : `0/${notes.length}`;
    if (batchAllBtn) batchAllBtn.classList.toggle('all-selected', allSelected);
    if (batchResolveBtn) {
      batchResolveBtn.disabled = count === 0;
      const isReopen = filterMode === 'resolved';
      const label = isReopen ? '批量重新打开' : '批量完成';
      batchResolveBtn.setAttribute('aria-label', label);
      batchResolveBtn.title = label;
      batchResolveBtn.replaceChildren(svgIcon(isReopen ? 'reopen' : 'check', 15));
    }
    if (batchDeleteBtn) batchDeleteBtn.disabled = count === 0;
    if (pendingDeleteIds && (pendingDeleteIds.length !== count || pendingDeleteIds.some((id) => !selectedIds.has(id)))) {
      dismissBatchDelete();
    }
  }
  function setBatchMode(on) {
    batchMode = Boolean(on) && allNotes.length > 0;
    if (!batchMode) {
      selectedIds.clear();
      dismissBatchDelete();
    } else {
      closeInlineForms();
    }
    syncBatchUi();
    renderNotes();
  }
  function closeInlineForms() {
    list.querySelector('.review-edit-cancel')?.click();
    list.querySelector('.review-reply-cancel')?.click();
    list.querySelector('.review-res-cancel')?.click();
  }
  if (selectToggle) {
    selectToggle.addEventListener('click', () => setBatchMode(!batchMode));
  }
  if (batchExitBtn) {
    batchExitBtn.addEventListener('click', () => setBatchMode(false));
  }
  if (batchAllBtn) {
    batchAllBtn.addEventListener('click', () => {
      const notes = visibleNotes();
      if (selectedIds.size === notes.length) selectedIds.clear();
      else selectedIds = new Set(notes.map((n) => n.id));
      list.querySelectorAll('.review-card.is-batch').forEach(syncCardSelection);
      syncBatchUi();
    });
  }
  if (batchResolveBtn) {
    batchResolveBtn.addEventListener('click', async () => {
      const generation = reviewGeneration;
      const ids = [...selectedIds];
      if (!ids.length) return;
      const markResolved = filterMode !== 'resolved';
      batchResolveBtn.disabled = batchDeleteBtn.disabled = true;
      try {
        const response = await fetch(api, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, resolved: markResolved }),
        });
        if (!response.ok) throw new Error((await response.json()).error || '操作失败');
        if (generation !== reviewGeneration) return;
        selectedIds.clear();
        dismissBatchDelete();
        batchMode = false;
        snapshot = '';
        etag = '';
        status.textContent = '';
        flashStatus(markResolved ? `已完成 ${ids.length} 条批注。` : `已重新打开 ${ids.length} 条批注。`);
        await refresh();
      } catch (err) {
        if (generation !== reviewGeneration) return;
        status.textContent = '批量操作失败：' + err.message;
        syncBatchUi();
      }
    });
  }
  if (batchDeleteBtn && batchConfirm && batchActions) {
    batchDeleteBtn.addEventListener('click', () => {
      if (!selectedIds.size) return;
      pendingDeleteIds = [...selectedIds];
      batchConfirmMsg.textContent = `删 ${pendingDeleteIds.length} 条？`;
      batchActions.hidden = true;
      batchConfirm.hidden = false;
      batchConfirmNo.focus();
    });
    batchConfirmNo.addEventListener('click', () => {
      dismissBatchDelete();
      batchDeleteBtn.focus();
    });
    batchConfirmYes.addEventListener('click', async () => {
      const generation = reviewGeneration;
      const ids = pendingDeleteIds;
      if (!ids?.length) return;
      batchConfirmYes.disabled = batchConfirmNo.disabled = true;
      try {
        const response = await fetch(api, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        });
        if (!response.ok) throw new Error((await response.json()).error || '批量删除失败');
        if (generation !== reviewGeneration) return;
        selectedIds.clear();
        batchMode = false;
        dismissBatchDelete();
        snapshot = '';
        etag = '';
        flashStatus(`已删除 ${ids.length} 条批注。`);
        await refresh();
      } catch (err) {
        if (generation === reviewGeneration) status.textContent = '批量删除失败：' + err.message;
      } finally {
        if (generation === reviewGeneration) {
          batchConfirmYes.disabled = batchConfirmNo.disabled = false;
          syncBatchUi();
        }
      }
    });
  }
  if (filterBar) {
    filterBar.addEventListener('click', (event) => {
      const tab = event.target.closest('.review-tab');
      if (!tab) return;
      const next = tab.dataset.filter === 'resolved' ? 'resolved' : 'active';
      if (next === filterMode) return;
      closeInlineForms();
      filterMode = next;
      selectedIds.clear();
      dismissBatchDelete();
      filterBar.querySelectorAll('.review-tab').forEach((btn) => {
        const active = btn.dataset.filter === filterMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      renderNotes();
    });
  }

  function cardControls(note, card, { onToggleResolve, onReply, onEdit }) {
    const controls = make('div', null, 'review-delete-controls');
    const resolveBtn = iconButton(
      note.resolved ? 'checkSolid' : 'check',
      note.resolved ? '重新打开' : '标记完成',
      'card-icon-btn review-resolve' + (note.resolved ? ' is-resolved' : ''),
      note.resolved ? '重新打开批注' : '标记为已完成'
    );
    const replyBtn = iconButton('reply', '回复', 'card-icon-btn review-reply-btn', '回复 / 多轮讨论');
    const editBtn = iconButton('edit', '编辑', 'card-icon-btn review-edit', '编辑批注（也可双击）');
    const removeBtn = iconButton('trash', '删除', 'card-icon-btn review-delete', '删除批注');

    const confirm = make('div', null, 'review-delete-confirm');
    confirm.hidden = true;
    const confirmLabel = make('span', note.replies.length ? '含回复，删？' : '确认删除？', 'review-meta');
    const yes = iconButton('confirmCheck', '确认删除', 'card-icon-btn review-delete review-delete-confirm-yes', '确认删除');
    const cancel = iconButton('close', '取消', 'card-icon-btn', '取消');
    confirm.append(confirmLabel, yes, cancel);

    controls.append(resolveBtn, replyBtn, editBtn, removeBtn, confirm);
    controls.addEventListener('click', (event) => event.stopPropagation());
    controls.addEventListener('dblclick', (event) => event.stopPropagation());

    resolveBtn.addEventListener('click', () => { if (onToggleResolve) onToggleResolve(resolveBtn); });
    replyBtn.addEventListener('click', () => { if (onReply) onReply(); });
    editBtn.addEventListener('click', () => { if (onEdit) onEdit(); });
    removeBtn.addEventListener('click', () => {
      resolveBtn.hidden = replyBtn.hidden = editBtn.hidden = removeBtn.hidden = true;
      confirm.hidden = false;
      cancel.focus();
    });
    function dismiss() {
      confirm.hidden = true;
      resolveBtn.hidden = replyBtn.hidden = editBtn.hidden = removeBtn.hidden = false;
      removeBtn.focus();
    }
    cancel.addEventListener('click', dismiss);
    confirm.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !yes.disabled) { event.stopPropagation(); dismiss(); }
    });
    yes.addEventListener('click', async () => {
      const generation = reviewGeneration;
      yes.disabled = cancel.disabled = true;
      try {
        const response = await fetch(api, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: note.id }) });
        if (!response.ok && response.status !== 404) throw new Error((await response.json()).error);
        if (generation !== reviewGeneration) return;
        const restoreFocus = card.contains(document.activeElement);
        const next = card.nextElementSibling?.dataset.annotationId || card.previousElementSibling?.dataset.annotationId;
        await refresh();
        if (generation !== reviewGeneration) return;
        flashStatus(response.ok ? '已删除批注。' : '批注已不存在。');
        if (restoreFocus && document.activeElement === document.body) {
          const nextCard = [...list.children].find((item) => item.dataset.annotationId === next);
          (nextCard?.querySelector('.review-delete') || railToggle).focus({ preventScroll: true });
        }
      } catch (err) {
        if (generation === reviewGeneration) status.textContent = '删除失败：' + err.message;
      } finally {
        if (generation === reviewGeneration) yes.disabled = cancel.disabled = false;
      }
    });
    return controls;
  }

  const inkLabel = (ink) => '笔迹 · ' + (ink.tool === 'pen' ? '钢笔' : '铅笔');
  function noteCard(note, block) {
    const generation = reviewGeneration;
    const card = make('article', null, 'review-card');
    card.dataset.annotationId = note.id;
    if (note.resolved) card.classList.add('is-resolved');
    const contentWrap = make('div', null, 'review-card-main');
    if (batchMode) {
      card.classList.add('is-batch');
      const checkWrap = make('span', null, 'review-batch-check');
      checkWrap.setAttribute('aria-hidden', 'true');
      card.append(checkWrap);
      card.setAttribute('role', 'checkbox');
      syncCardSelection(card);
      card.tabIndex = 0;
      const toggleSelect = () => {
        if (selectedIds.has(note.id)) selectedIds.delete(note.id);
        else selectedIds.add(note.id);
        syncCardSelection(card);
        syncBatchUi();
      };
      card.addEventListener('click', (event) => {
        event.preventDefault();
        toggleSelect();
      });
      card.addEventListener('keydown', (event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          toggleSelect();
        }
      });
    }

    const target = block && blockEl(block.id);
    const at = note.caret ? caretRange(target, note.caret) : rangeFor(target, note);
    const canJump = target && (!note.caret || at);
    let bodyEl;
    let controlsEl;
    if (canJump && !batchMode) {
      card.classList.add('review-card-jump');
      const label = note.body || '未添加说明';
      const jump = make('button', label, 'review-note-body review-jump');
      jump.type = 'button';
      jump.title = '单击定位正文 · 双击编辑';
      jump.setAttribute('aria-label', '定位批注：' + label);
      bodyEl = jump;
      contentWrap.append(jump);
      card.addEventListener('click', (event) => {
        if (card.classList.contains('is-editing') || event.target.closest('.review-reply-form, .review-resolution-form, .review-resolution')) return;
        const selection = window.getSelection();
        if (event.detail && !selection.isCollapsed && card.contains(selection.anchorNode)) return;
        clearFocus();
        focusedNote = note.id;
        focusedCaret = note.caret ? { block: block.id, caret: note.caret } : undefined;
        highlight('preview-active-note', at && note.quote ? [at] : []);
        if (small.matches) rail.dispatchEvent(new Event('review:close'));
        for (let details = target.closest('details'); details; details = details.parentElement.closest('details')) details.open = true;
        if (at) {
          window.scrollBy({ top: at.getBoundingClientRect().top - window.innerHeight / 2, behavior: 'smooth' });
        } else {
          const ink = note.ink && visibleInk.get(note.id);
          if (ink) {
            ink.svg.classList.add('review-ink-active');
            ink.target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
          } else {
            target.classList.add('review-focus');
            target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
            lastFocus = target;
          }
        }
        scheduleCarets();
      });
    } else {
      bodyEl = make('p', note.body || '未添加说明', 'review-note-body');
      if (!batchMode) bodyEl.title = '双击编辑';
      contentWrap.append(bodyEl);
      if (!canJump) contentWrap.append(make('span', '原文已改动，位置待确认', 'review-meta'));
    }

    async function toggleResolve(btn) {
      if (submitting || btn.disabled) return;
      btn.disabled = true;
      const nextResolved = !note.resolved;
      try {
        const response = await fetch(api, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: note.id, resolved: nextResolved }),
        });
        if (!response.ok) throw new Error((await response.json()).error || '更新失败');
        if (generation !== reviewGeneration) return;
        snapshot = '';
        etag = '';
        flashStatus(nextResolved ? '已标记完成。' : '已重新打开批注。');
        await refresh();
      } catch (err) {
        if (generation !== reviewGeneration) return;
        status.textContent = '状态更新失败：' + err.message;
        btn.disabled = false;
      }
    }

    function startEdit() {
      if (submitting || batchMode || card.classList.contains('is-editing')) return;
      closeInlineForms();
      editingNoteId = note.id;
      syncEditingClass();
      card.classList.add('is-editing');
      bodyEl.hidden = true;
      if (controlsEl) controlsEl.hidden = true;

      const editForm = make('form', null, 'review-edit-form');
      const textarea = make('textarea', null, 'review-edit-input');
      textarea.value = note.body || '';
      textarea.maxLength = 4000;
      textarea.required = !note.ink;
      textarea.placeholder = '修改批注内容…';
      textarea.setAttribute('aria-label', '编辑批注内容');

      const actions = make('div', null, 'review-actions review-edit-actions');
      const hint = make('span', '⌘↵', 'review-edit-hint');
      hint.title = '⌘/Ctrl + Enter 保存';
      const cancelBtn = iconButton('close', '取消', 'card-icon-btn review-edit-cancel', '取消 (Esc)');
      const saveBtn = iconButton('confirmCheck', '保存', 'card-icon-btn review-edit-save', '保存 (⌘/Ctrl+Enter)');
      saveBtn.type = 'submit';
      actions.append(hint, cancelBtn, saveBtn);
      editForm.append(textarea, actions);
      editForm.addEventListener('click', (event) => event.stopPropagation());
      editForm.addEventListener('dblclick', (event) => event.stopPropagation());

      function exitEdit(restoreFocus) {
        editForm.remove();
        bodyEl.hidden = false;
        if (controlsEl) controlsEl.hidden = false;
        card.classList.remove('is-editing');
        if (editingNoteId === note.id) {
          editingNoteId = null;
          syncEditingClass();
        }
        if (restoreFocus) bodyEl.focus?.({ preventScroll: true });
      }

      cancelBtn.addEventListener('click', () => { if (!saveBtn.disabled) exitEdit(true); });
      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !event.isComposing && !saveBtn.disabled) {
          event.preventDefault();
          event.stopPropagation();
          exitEdit(true);
        } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !saveBtn.disabled) {
          event.preventDefault();
          editForm.requestSubmit();
        }
      });

      editForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saveBtn.disabled) return;
        const nextText = textarea.value.trim();
        if (!note.ink && !nextText) {
          textarea.focus();
          return;
        }
        if (nextText === (note.body || '').trim()) {
          exitEdit(true);
          return;
        }
        saveBtn.disabled = cancelBtn.disabled = true;
        try {
          const response = await fetch(api, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: note.id, body: textarea.value }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '更新失败');
          if (generation !== reviewGeneration) return;
          exitEdit(false);
          snapshot = '';
          etag = '';
          flashStatus('已更新批注。');
          await refresh();
        } catch (err) {
          if (generation !== reviewGeneration) return;
          status.textContent = '更新失败：' + err.message;
          saveBtn.disabled = cancelBtn.disabled = false;
          textarea.focus();
        }
      });

      contentWrap.prepend(editForm);
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }

    function startReply() {
      if (submitting || batchMode) return;
      if (replyingNoteId === note.id) {
        contentWrap.querySelector('.review-reply-input')?.focus();
        return;
      }
      closeInlineForms();
      replyingNoteId = note.id;
      syncEditingClass();
      card.classList.add('is-editing');
      if (controlsEl) controlsEl.hidden = true;

      const replyForm = make('form', null, 'review-reply-form');
      const textarea = make('textarea', null, 'review-reply-input');
      textarea.maxLength = 4000;
      textarea.placeholder = '输入回复或完成说明…';
      textarea.setAttribute('aria-label', '回复批注');

      const actions = make('div', null, 'review-actions review-edit-actions');
      const hint = make('span', '⌘↵', 'review-edit-hint');
      hint.title = '⌘/Ctrl + Enter 发送';
      const cancelBtn = iconButton('close', '取消', 'card-icon-btn review-reply-cancel', '取消 (Esc)');
      const resolveSendBtn = iconButton('check', '回复并完成', 'card-icon-btn review-reply-resolve', '写入完成内容并标记完成');
      const sendBtn = iconButton('send', '发送回复', 'card-icon-btn review-edit-save', '发送回复 (⌘/Ctrl+Enter)');
      sendBtn.type = 'submit';
      actions.append(hint, cancelBtn, resolveSendBtn, sendBtn);
      replyForm.append(textarea, actions);
      replyForm.addEventListener('click', (event) => event.stopPropagation());
      replyForm.addEventListener('dblclick', (event) => event.stopPropagation());

      function exitReply(restoreFocus) {
        replyForm.remove();
        if (controlsEl) controlsEl.hidden = false;
        card.classList.remove('is-editing');
        if (replyingNoteId === note.id) {
          replyingNoteId = null;
          syncEditingClass();
        }
        if (restoreFocus) controlsEl?.querySelector('.review-reply-btn')?.focus?.({ preventScroll: true });
      }

      async function submitReply(andResolve) {
        if (sendBtn.disabled) return;
        const textVal = textarea.value.trim();
        if (!textVal && !andResolve) {
          textarea.focus();
          return;
        }
        sendBtn.disabled = resolveSendBtn.disabled = cancelBtn.disabled = true;
        try {
          const response = andResolve
            ? await fetch(api, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: note.id, resolved: true, ...(textVal && { resolution: textVal }) }),
              })
            : await fetch(api, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'reply', id: note.id, body: textVal }),
              });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '提交失败');
          if (generation !== reviewGeneration) return;
          exitReply(false);
          snapshot = '';
          etag = '';
          flashStatus(andResolve ? '已标记完成。' : '已发送回复。');
          await refresh();
        } catch (err) {
          if (generation !== reviewGeneration) return;
          flashStatus('提交失败：' + err.message, true);
          sendBtn.disabled = resolveSendBtn.disabled = cancelBtn.disabled = false;
          textarea.focus();
        }
      }

      cancelBtn.addEventListener('click', () => { if (!sendBtn.disabled) exitReply(true); });
      resolveSendBtn.addEventListener('click', () => submitReply(true));
      replyForm.addEventListener('submit', (event) => {
        event.preventDefault();
        submitReply(false);
      });
      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !event.isComposing && !sendBtn.disabled) {
          event.preventDefault();
          event.stopPropagation();
          exitReply(true);
        } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !sendBtn.disabled) {
          event.preventDefault();
          submitReply(false);
        }
      });

      contentWrap.append(replyForm);
      textarea.focus();
    }

    function startEditResolution(bannerEl) {
      if (submitting || batchMode) return;
      closeInlineForms();
      resolvingNoteId = note.id;
      syncEditingClass();
      bannerEl.hidden = true;

      const resForm = make('form', null, 'review-resolution-form');
      const textarea = make('textarea', null, 'review-reply-input');
      textarea.value = note.resolution || '';
      textarea.maxLength = 4000;
      textarea.placeholder = '记录完成内容 / 处理结果…';
      textarea.setAttribute('aria-label', '编辑完成内容');

      const actions = make('div', null, 'review-actions review-edit-actions');
      const hint = make('span', '⌘↵', 'review-edit-hint');
      const cancelBtn = iconButton('close', '取消', 'card-icon-btn review-res-cancel', '取消 (Esc)');
      const saveBtn = iconButton('confirmCheck', '保存完成内容', 'card-icon-btn review-edit-save', '保存 (⌘/Ctrl+Enter)');
      saveBtn.type = 'submit';
      actions.append(hint, cancelBtn, saveBtn);
      resForm.append(textarea, actions);
      resForm.addEventListener('click', (event) => event.stopPropagation());
      resForm.addEventListener('dblclick', (event) => event.stopPropagation());

      function exitRes() {
        resForm.remove();
        bannerEl.hidden = false;
        if (resolvingNoteId === note.id) {
          resolvingNoteId = null;
          syncEditingClass();
        }
      }
      cancelBtn.addEventListener('click', () => { if (!saveBtn.disabled) exitRes(); });
      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !event.isComposing && !saveBtn.disabled) {
          event.preventDefault();
          event.stopPropagation();
          exitRes();
        } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !saveBtn.disabled) {
          event.preventDefault();
          resForm.requestSubmit();
        }
      });
      resForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saveBtn.disabled) return;
        saveBtn.disabled = cancelBtn.disabled = true;
        try {
          const response = await fetch(api, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: note.id, resolved: true, resolution: textarea.value }),
          });
          if (!response.ok) throw new Error((await response.json()).error || '保存失败');
          if (generation !== reviewGeneration) return;
          exitRes();
          snapshot = '';
          etag = '';
          flashStatus('已更新完成内容。');
          await refresh();
        } catch (err) {
          if (generation !== reviewGeneration) return;
          status.textContent = '更新失败：' + err.message;
          saveBtn.disabled = cancelBtn.disabled = false;
        }
      });

      bannerEl.after(resForm);
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }

    if (!batchMode) {
      card.addEventListener('dblclick', (event) => {
        if (event.target.closest('.review-reply, .review-delete-controls, .review-edit-form, .review-reply-form, .review-resolution, .review-resolution-form')) return;
        event.preventDefault();
        event.stopPropagation();
        startEdit();
      });
    }
    if (note.ink) contentWrap.append(make('span', inkLabel(note.ink), 'review-meta'));
    if (note.quote) contentWrap.append(make('blockquote', note.quote));
    if (note.caret) contentWrap.append(caretContext(note.caret));

    for (const reply of note.replies) {
      const isUser = reply.author === 'user';
      const thread = make('div', null, 'review-reply ' + (isUser ? 'review-reply-user' : 'review-reply-agent'));
      const metaRow = make('span', null, 'review-meta review-reply-badge');
      metaRow.append(svgIcon(isUser ? 'user' : 'agent', 11), make('span', isUser ? '你' : 'Agent'));
      thread.append(metaRow, make('p', reply.body));
      contentWrap.append(thread);
    }

    if (note.resolved) {
      const lastReply = note.replies.at(-1);
      const dupLastReply = Boolean(note.resolution && lastReply && lastReply.body.trim() === note.resolution.trim());
      const banner = make('div', null, 'review-resolution');
      banner.title = batchMode ? '' : '点击编辑完成内容';
      const iconWrap = make('span', null, 'review-resolution-icon');
      iconWrap.append(svgIcon('checkSolid', 13));
      const textWrap = make('span', dupLastReply ? '已完成' : (note.resolution || '已完成'), 'review-resolution-text');
      banner.append(iconWrap, textWrap);
      if (!batchMode) {
        const editHint = make('span', null, 'review-resolution-edit');
        editHint.append(svgIcon('edit', 11));
        banner.append(editHint);
        banner.addEventListener('click', (event) => {
          event.stopPropagation();
          startEditResolution(banner);
        });
      }
      contentWrap.append(banner);
    }

    if (!batchMode) {
      controlsEl = cardControls(note, card, {
        onToggleResolve: toggleResolve,
        onReply: startReply,
        onEdit: startEdit,
      });
      contentWrap.append(controlsEl);
    }
    card.append(contentWrap);
    return card;
  }

  function renderNotes() {
    const activeNotes = allNotes.filter((n) => !n.resolved);
    const resolvedNotes = allNotes.filter((n) => Boolean(n.resolved));
    if (toolbar) toolbar.hidden = allNotes.length === 0;
    if (activeCountEl) activeCountEl.textContent = String(activeNotes.length);
    if (resolvedCountEl) resolvedCountEl.textContent = String(resolvedNotes.length);
    if (filterBar) {
      filterBar.querySelectorAll('.review-tab').forEach((btn) => {
        const active = btn.dataset.filter === filterMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
    }
    if (allNotes.length === 0) batchMode = false;
    syncBatchUi();

    const shown = visibleNotes();
    inkNotes = [];
    const ranges = [];
    paper.querySelectorAll('.review-point').forEach((node) => node.classList.remove('review-point'));
    const cards = shown.map((note) => {
      const block = currentBlock(note);
      const node = block && blockEl(block.id);
      if (note.ink) inkNotes.push({ note, block });
      if (note.kind === 'point' && !note.caret && node) node.classList.add('review-point');
      const range = rangeFor(node, note);
      if (range) ranges.push(range);
      return noteCard(note, block);
    });

    if (cards.length) {
      list.replaceChildren(...cards);
    } else if (allNotes.length === 0) {
      list.replaceChildren(make('p', '本篇还没有批注。', 'rail-hint review-empty'));
    } else if (filterMode === 'active') {
      const doneWrap = make('div', null, 'review-all-done');
      doneWrap.append(svgIcon('checkSolid', 18), make('p', '全部已完成', 'rail-hint'));
      const viewBtn = make('button', `查看已完成 (${resolvedNotes.length})`, 'icon-btn review-view-done');
      viewBtn.type = 'button';
      viewBtn.addEventListener('click', () => {
        filterMode = 'resolved';
        renderNotes();
      });
      doneWrap.append(viewBtn);
      list.replaceChildren(doneWrap);
    } else {
      list.replaceChildren(make('p', '暂无已完成批注。', 'rail-hint'));
    }

    highlight('preview-notes', ranges);
    renderInk();
    $('review-count').textContent = activeNotes.length ? ` ${activeNotes.length}` : '';
    rail.dispatchEvent(new CustomEvent('review:notes-loaded', { detail: { count: activeNotes.length, total: allNotes.length } }));
  }

  function refresh() {
    if (!enabled) return;
    if (refreshInFlight || isInteracting()) {
      refreshPending = true;
      return refreshInFlight;
    }
    refreshInFlight = drainRefreshes(reviewGeneration);
    return refreshInFlight;
  }
  async function drainRefreshes(generation) {
    try {
      do {
        refreshPending = false;
        await fetchNotes(generation);
      } while (generation === reviewGeneration && refreshPending && !isInteracting());
    } finally {
      if (generation === reviewGeneration) refreshInFlight = null;
    }
  }
  function canApplyRefresh(generation) {
    if (generation !== reviewGeneration) return false;
    if (!isInteracting()) return true;
    refreshPending = true;
    return false;
  }
  async function fetchNotes(generation) {
    try {
      const response = await fetch(api, { headers: etag ? { 'If-None-Match': etag } : {} });
      if (response.status === 304) return;
      if (!response.ok) throw new Error();
      const raw = await response.text();
      if (!canApplyRefresh(generation)) return;
      const notes = raw === snapshot ? null : JSON.parse(raw).filter((note) => note.doc === meta.doc);
      etag = response.headers.get('ETag');
      if (!notes) return;
      snapshot = raw;
      allNotes = notes;
      if (focusedNote && !notes.some((note) => note.id === focusedNote)) clearFocus();
      renderNotes();
    } catch {
      if (canApplyRefresh(generation) && !snapshot) list.replaceChildren(make('p', '批注暂时无法读取，稍后会重试。', 'rail-hint'));
    }
  }
  const mermaidObserver = new MutationObserver(renderInk);
  function observeMermaid() {
    mermaidObserver.disconnect();
    if (!enabled) return;
    paper.querySelectorAll('.mermaid').forEach((node) => mermaidObserver.observe(node, { childList: true }));
  }
  function restoreSavedDraft() {
    if (!enabled) return;
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(draftKey) || 'null'); } catch { /* Unavailable storage or invalid draft. */ }
    if (!saved) return;
    if (saved.revision === meta.revision && meta.blocks[saved.block]) openDraft(saved, saved.body);
    else {
      draft = saved;
      input.value = saved.body;
      form.hidden = false;
      const notice = $('review-draft-notice');
      notice.textContent = '草稿已保留，请重新选取位置。';
      notice.hidden = false;
      save.disabled = true;
      if (!isReading() && !small.matches) rail.dispatchEvent(new Event('review:open'));
      $('review-anchor-quote').hidden = true;
      persist();
    }
  }
  function rebindReview(nextMeta) {
    reviewGeneration++;
    refreshInFlight = null;
    refreshPending = false;
    submitting = erasing = false;
    clearTimeout(statusTimer);
    dismissBatchDelete();
    if (batchConfirmYes && batchConfirmNo) batchConfirmYes.disabled = batchConfirmNo.disabled = false;
    setTool(null);
    if (picking) pick(false);
    cancelStroke();
    eraseCleanup?.();
    selected = null;
    selectionBar.hidden = true;
    clearFocus();
    highlight('preview-notes', []);
    highlight('preview-draft', []);
    highlight('preview-active-note', []);
    draft = null;
    editingNoteId = null;
    replyingNoteId = null;
    resolvingNoteId = null;
    batchMode = false;
    selectedIds.clear();
    allNotes = [];
    filterMode = 'active';
    if (toolbar) toolbar.hidden = true;
    if (batchBar) batchBar.hidden = true;
    if (selectToggle) selectToggle.hidden = true;
    input.value = '';
    form.hidden = true;
    $('review-draft-notice').hidden = true;
    save.disabled = false;
    document.body.classList.remove('review-has-draft', 'review-editing');
    status.textContent = '';
    snapshot = '';
    etag = '';
    inkNotes = [];
    visibleInk.clear();
    inkLayer.replaceChildren();
    paper.querySelectorAll('.review-point').forEach((node) => node.classList.remove('review-point'));

    enabled = Boolean(nextMeta && nextMeta.doc);
    meta = enabled ? nextMeta : { doc: '', revision: '', blocks: [] };
    api = '/_annotations?doc=' + encodeURIComponent(meta.doc || '');
    draftKey = 'preview-draft:' + (meta.doc || '');
    const dataEl = $('review-data');
    if (dataEl) dataEl.textContent = JSON.stringify(meta);

    if (drawingButton) drawingButton.hidden = !enabled;
    if (railToggle) railToggle.hidden = !enabled;
    if (readingButton) readingButton.hidden = !enabled;
    if (editSourceBtn) editSourceBtn.hidden = !enabled;

    observeMermaid();
    geometryObserver.disconnect();
    scheduleFallbackPoll();
    if (!enabled) {
      $('review-count').textContent = '';
      const badge = $('rail-badge');
      if (badge) badge.textContent = '';
      list.replaceChildren();
      if (window.__MDP__?.showRail) window.__MDP__.showRail(false);
      return;
    }
    geometryObserver.observe(paper);
    list.replaceChildren(make('p', '正在读取批注…', 'rail-hint'));
    restoreSavedDraft();
    refresh();
  }
  window.__MDP__ = window.__MDP__ || {};
  window.__MDP__.rebindReview = rebindReview;

  observeMermaid();
  restoreSavedDraft();
  let fallbackTimer;
  function scheduleFallbackPoll() {
    clearTimeout(fallbackTimer);
    if (!enabled || document.hidden || !document.hasFocus()) return;
    fallbackTimer = setTimeout(() => {
      if (enabled && !document.hidden && document.hasFocus()) refresh();
      scheduleFallbackPoll();
    }, 30000);
  }
  function resumeReview() {
    if (!document.hidden) refresh();
    scheduleFallbackPoll();
  }
  document.addEventListener('preview:annotations', (ev) => {
    const targetDoc = ev.detail?.doc;
    if (enabled && (!targetDoc || targetDoc === meta.doc)) refresh();
  });
  document.addEventListener('preview:sse-open', () => { if (enabled) refresh(); });
  window.addEventListener('blur', () => clearTimeout(fallbackTimer));
  window.addEventListener('focus', resumeReview);
  window.addEventListener('pageshow', (event) => { if (event.persisted) resumeReview(); });
  document.addEventListener('visibilitychange', resumeReview);
  scheduleFallbackPoll();
  refresh();
})();
