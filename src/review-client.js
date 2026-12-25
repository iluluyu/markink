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
  let picking = false;
  let submitting = false;
  let snapshot = '';
  let etag = '';
  let refreshVersion = 0;
  let lastFocus;
  let focusedNote;
  let focusedCaret;
  let markerFrame = 0;
  const marker = document.createElement('span');
  marker.className = 'review-caret';
  marker.setAttribute('aria-hidden', 'true');
  marker.hidden = true;
  document.body.append(marker);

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
    point.querySelector('span').textContent = on ? '取消定位' : '添加插入点';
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
  function placeShortcut() {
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
    const first = rects[0];
    const last = rects.at(-1);
    const { offsetHeight: height, offsetWidth: width } = selectionBar;
    const maxLeft = document.documentElement.clientWidth - width - 8;
    const leftFor = (rect) => Math.max(8, Math.min(rect.left, maxLeft));
    const above = first.top - height - 7;
    const below = last.bottom + 7;
    const useAbove = above >= 8 && (!touch.matches || below + height > bottomEdge) &&
      !bounds.some((box) => above < box.bottom && above + height > box.top && leftFor(first) < box.right && leftFor(first) + width > box.left);
    const left = leftFor(useAbove ? first : last);
    let top = Math.max(8, Math.min(useAbove ? above : below, bottomEdge - height));
    for (const box of bounds) {
      if (top < box.bottom && top + height > box.top && left < box.right && left + width > box.left) top = box.bottom + 6;
    }
    selectionBar.style.left = left + 'px';
    selectionBar.style.top = top + 'px';
  }
  function updateSelection() {
    capture();
    placeShortcut();
  }
  document.addEventListener('selectionchange', updateSelection);
  paper.addEventListener('contextmenu', (event) => {
    capture();
    if (!selected || !blockEl(selected.anchor.block).contains(event.target)) return;
    const inSelection = [...selected.range.getClientRects()].some((r) =>
      event.clientX >= r.left - 2 && event.clientX <= r.right + 2 &&
      event.clientY >= r.top - 2 && event.clientY <= r.bottom + 2);
    if (!inSelection) return;
    // The annotation action owns this selection; leave native menus elsewhere alone.
    event.preventDefault();
    placeShortcut();
  });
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
  geometryObserver.observe(paper);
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
    if (isReading()) return;
    const layer = inkLayer.getBoundingClientRect();
    const scale = (inkLayer.offsetWidth ? layer.width / inkLayer.offsetWidth : 0) || paper.currentCSSZoom || 1;
    const entries = stroke?.svg ? [...visibleInk.values(), stroke] : visibleInk.values();
    for (const { svg, target } of entries) {
      if (!target) continue;
      const rect = target.getBoundingClientRect();
      svg.toggleAttribute('hidden', !rect.width || !rect.height);
      if (svg.hasAttribute('hidden')) continue;
      svg.style.left = (rect.left - layer.left) / scale + 'px';
      svg.style.top = (rect.top - layer.top) / scale + 'px';
      svg.style.width = rect.width / scale + 'px';
      svg.style.height = rect.height / scale + 'px';
      const scroller = target.closest('.table-wrap, pre');
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        svg.style.clipPath = 'inset(' + [bounds.top - rect.top, rect.right - bounds.right,
          rect.bottom - bounds.bottom, bounds.left - rect.left].map((px) => Math.max(0, px / scale) + 'px').join(' ') + ')';
      }
    }
  }
  let inkNotes = [];
  function renderInk() {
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
    layoutInk();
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
    erasing = true;
    let error;
    try {
      if (hit.has('draft')) clearDraft();
      for (const note of notes) {
        const response = await fetch(api, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: note.id, eraserConfirmed: confirmed, eraserReplies: note.replies.map(({ id }) => id) }) });
        if (!response.ok && response.status !== 404) error = (await response.json()).error;
      }
    } catch (err) {
      error = err.message;
    } finally {
      await refresh();
      status.textContent = error ? '删除失败：' + error : '已删除铅笔笔迹。';
      erasing = false;
    }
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
  function clearDraft() {
    draft = null;
    input.value = '';
    form.hidden = true;
    clearFocus();
    highlight('preview-draft', []);
    persist();
    renderInk();
  }
  $('review-cancel').addEventListener('click', () => { if (!submitting) clearDraft(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || !draft || (!draft.ink && !input.value.trim())) return;
    submitting = true;
    save.disabled = true;
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, body: input.value }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      clearDraft();
      status.textContent = '';
      await refresh();
    } catch (err) {
      status.textContent = '保存失败：' + err.message;
    } finally {
      submitting = false;
      save.disabled = false;
    }
  });

  function currentBlock(note) {
    const same = note.revision === meta.revision;
    if (same) return meta.blocks.find((b) => b.id === note.anchor.id && b.fingerprint === note.anchor.fingerprint);
    if (note.anchor.ambiguous !== false) return null;
    const matches = meta.blocks.filter((b) => b.kind === note.anchor.kind && b.fingerprint === note.anchor.fingerprint);
    return matches.length === 1 && matches[0].section === note.anchor.section ? matches[0] : null;
  }
  function deleteControls(note, card, onEdit) {
    const controls = make('div', null, 'review-delete-controls');
    const edit = make('button', '编辑', 'icon-btn review-edit');
    edit.type = 'button';
    edit.title = '编辑批注（也可双击批注内容）';
    const remove = make('button', '删除', 'icon-btn review-delete');
    remove.type = 'button';
    remove.title = '删除批注 / Delete annotation';
    const confirm = make('div', null, 'review-delete-confirm');
    confirm.hidden = true;
    const yes = make('button', '确认删除', 'icon-btn review-delete');
    const cancel = make('button', '取消', 'icon-btn');
    yes.type = cancel.type = 'button';
    confirm.append(make('span', note.replies.length ? '删除批注及其回复？' : '删除这条批注？', 'review-meta'), yes, cancel);
    controls.append(edit, remove, confirm);
    controls.addEventListener('click', (event) => event.stopPropagation());
    controls.addEventListener('dblclick', (event) => event.stopPropagation());
    edit.addEventListener('click', () => { if (onEdit) onEdit(); });
    remove.addEventListener('click', () => {
      edit.hidden = true;
      remove.hidden = true;
      confirm.hidden = false;
      // Focus the non-destructive action first.
      cancel.focus();
    });
    function dismiss() {
      confirm.hidden = true;
      edit.hidden = false;
      remove.hidden = false;
      remove.focus();
    }
    cancel.addEventListener('click', dismiss);
    confirm.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !yes.disabled) { event.stopPropagation(); dismiss(); }
    });
    yes.addEventListener('click', async () => {
      yes.disabled = cancel.disabled = true;
      try {
        const response = await fetch(api, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: note.id }) });
        if (!response.ok && response.status !== 404) throw new Error((await response.json()).error);
        const restoreFocus = card.contains(document.activeElement);
        const next = card.nextElementSibling?.dataset.annotationId || card.previousElementSibling?.dataset.annotationId;
        await refresh();
        status.textContent = response.ok ? '已删除批注。' : '批注已不存在。';
        if (restoreFocus && document.activeElement === document.body) {
          const nextCard = [...list.children].find((item) => item.dataset.annotationId === next);
          (nextCard?.querySelector('.review-delete') || railToggle).focus({ preventScroll: true });
        }
      } catch (err) {
        status.textContent = '删除失败：' + err.message;
      } finally {
        yes.disabled = cancel.disabled = false;
      }
    });
    return controls;
  }
  const inkLabel = (ink) => '笔迹 · ' + (ink.tool === 'pen' ? '钢笔' : '铅笔');
  function noteCard(note, block) {
    const card = make('article', null, 'review-card');
    card.dataset.annotationId = note.id;
    const target = block && blockEl(block.id);
    const at = note.caret ? caretRange(target, note.caret) : rangeFor(target, note);
    const canJump = target && (!note.caret || at);
    let bodyEl;
    let controlsEl;
    if (canJump) {
      card.classList.add('review-card-jump');
      const label = note.body || '未添加说明';
      const jump = make('button', label, 'review-note-body review-jump');
      jump.type = 'button';
      jump.title = '单击定位正文 · 双击编辑批注';
      jump.setAttribute('aria-label', '定位批注：' + label);
      bodyEl = jump;
      card.append(jump);
      card.addEventListener('click', (event) => {
        if (card.classList.contains('is-editing')) return;
        // Keep text copy available when the user drags across an excerpt or reply.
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
      bodyEl.title = '双击编辑批注';
      card.append(bodyEl, make('span', '原文已改动，位置待确认', 'review-meta'));
    }
    function startEdit() {
      if (submitting || card.classList.contains('is-editing')) return;
      // Close any other open inline edit before opening this one.
      list.querySelector('.review-edit-cancel')?.click();
      editingNoteId = note.id;
      document.body.classList.add('review-editing');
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
      const hint = make('span', '⌘/Ctrl+Enter 保存', 'review-edit-hint');
      const cancelBtn = make('button', '取消', 'icon-btn review-edit-cancel');
      cancelBtn.type = 'button';
      const saveBtn = make('button', '保存', 'icon-btn review-edit-save');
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
          document.body.classList.remove('review-editing');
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
        saveBtn.textContent = '保存中…';
        try {
          const response = await fetch(api, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: note.id, body: textarea.value }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '更新失败');
          exitEdit(false);
          snapshot = '';
          etag = '';
          status.textContent = '已更新批注。';
          await refresh();
        } catch (err) {
          status.textContent = '更新失败：' + err.message;
          saveBtn.disabled = cancelBtn.disabled = false;
          saveBtn.textContent = '保存';
          textarea.focus();
        }
      });

      card.prepend(editForm);
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }

    card.addEventListener('dblclick', (event) => {
      if (event.target.closest('.review-reply, .review-delete-controls, .review-edit-form')) return;
      event.preventDefault();
      event.stopPropagation();
      startEdit();
    });
    if (note.ink) card.append(make('span', inkLabel(note.ink), 'review-meta'));
    if (note.quote) card.append(make('blockquote', note.quote));
    if (note.caret) card.append(caretContext(note.caret));
    for (const reply of note.replies) {
      const thread = make('div', null, 'review-reply');
      thread.append(make('span', 'Agent 回复', 'review-meta'), make('p', reply.body));
      card.append(thread);
    }
    controlsEl = deleteControls(note, card, startEdit);
    card.append(controlsEl);
    return card;
  }
  async function refresh() {
    if (!enabled || editingNoteId) return;
    const version = ++refreshVersion;
    try {
      const response = await fetch(api, { headers: etag ? { 'If-None-Match': etag } : {} });
      if (response.status === 304) return;
      if (!response.ok) throw new Error();
      const raw = await response.text();
      if (version !== refreshVersion) return;
      etag = response.headers.get('ETag');
      if (raw === snapshot) return;
      const notes = JSON.parse(raw).filter((note) => note.doc === meta.doc);
      snapshot = raw;
      if (focusedNote && !notes.some((note) => note.id === focusedNote)) clearFocus();
      inkNotes = [];
      const ranges = [];
      paper.querySelectorAll('.review-point').forEach((node) => node.classList.remove('review-point'));
      const cards = notes.map((note) => {
        const block = currentBlock(note);
        const node = block && blockEl(block.id);
        if (note.ink) inkNotes.push({ note, block });
        if (note.kind === 'point' && !note.caret && node) node.classList.add('review-point');
        const range = rangeFor(node, note);
        if (range) ranges.push(range);
        return noteCard(note, block);
      });
      list.replaceChildren(...(cards.length ? cards : [make('p', '本篇还没有批注。', 'rail-hint review-empty')]));
      highlight('preview-notes', ranges);
      renderInk();
      $('review-count').textContent = notes.length ? ` ${notes.length}` : '';
      rail.dispatchEvent(new CustomEvent('review:notes-loaded', { detail: { count: notes.length } }));
    } catch {
      if (version === refreshVersion && !snapshot) list.replaceChildren(make('p', '批注暂时无法读取，稍后会重试。', 'rail-hint'));
    }
  }
  const mermaidObserver = new MutationObserver(renderInk);
  function observeMermaid() {
    mermaidObserver.disconnect();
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
    refreshVersion++;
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
    if (!enabled) {
      $('review-count').textContent = '';
      const badge = $('rail-badge');
      if (badge) badge.textContent = '';
      list.replaceChildren();
      if (window.__MDP__?.showRail) window.__MDP__.showRail(false);
      return;
    }
    list.replaceChildren(make('p', '正在读取批注…', 'rail-hint'));
    restoreSavedDraft();
    refresh();
  }
  window.__MDP__ = window.__MDP__ || {};
  window.__MDP__.rebindReview = rebindReview;

  observeMermaid();
  restoreSavedDraft();
  window.addEventListener('focus', refresh);
  window.addEventListener('pageshow', (event) => { if (event.persisted) refresh(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (enabled && !document.hidden && document.hasFocus()) refresh(); }, 3000);
  refresh();
})();
