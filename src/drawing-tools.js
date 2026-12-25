// Keep this file identical in TeX and Markdown preview. The sibling eraser
// is iluluyu's local Design ink helper, copied verbatim from
// skills/design/scripts/editor/assets/ink-eraser.js (see skills/design/PROVENANCE.md).
export { beginInkEraser, isPenEraser, inkEraserCursor } from './ink-eraser.js';

const tools = [
  ['pencil', '铅笔', 'P'],
  ['pen', '钢笔', 'Shift+P'],
  ['eraser', '橡皮擦', 'E'],
];
const styledDocuments = new WeakSet();
let menuId = 0;

const menuCss = `
.stylus-drawing-menu {
  box-sizing: border-box; position: fixed; inset: auto; margin: 0;
  min-width: min(156px, calc(100vw - 16px)); max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px); overflow: auto; padding: 4px;
  border: 1px solid var(--hairline, var(--border-light, #d6d8db)); border-radius: var(--radius-panel, 9px);
  background: var(--bg-surface, var(--bg-paper, Canvas));
  color: var(--text-main, CanvasText); font: 13px/1.35 system-ui, sans-serif;
  box-shadow: var(--shadow-float, 0 6px 24px #14202326);
}
.stylus-drawing-menu > button {
  box-sizing: border-box; display: grid; grid-template-columns: 1em 1fr auto;
  align-items: center; gap: 7px; text-align: start; min-height: 32px; width: 100%;
  padding: 3px 7px; border: 0; border-radius: var(--radius-control, 5px); color: inherit;
  background: transparent; font: inherit; cursor: pointer;
}
.stylus-drawing-menu > button:hover { background: var(--bg-hover, var(--bg-subtle, #8080801c)); }
.stylus-drawing-menu > button:focus-visible { outline: 2px solid var(--accent, Highlight); outline-offset: -2px; }
.stylus-drawing-menu > button[aria-checked="true"] { font-weight: 650; }
.stylus-drawing-menu > button[aria-checked="true"] > span:first-child::before { content: '✓'; }
.stylus-drawing-menu kbd { color: inherit; opacity: .75; font: 11px ui-monospace, monospace; }
@media print { .stylus-drawing-menu { display: none !important; } }
`;

// Selection requests are passed back to the caller. Only setActive reflects
// a change in state, so a caller may toggle, reject, or defer any request.
export function installDrawingMenu(button, choose) {
  const doc = button.ownerDocument;
  const view = doc.defaultView;
  if (!styledDocuments.has(doc)) {
    const style = doc.createElement('style');
    style.textContent = menuCss;
    doc.head.append(style);
    styledDocuments.add(doc);
  }
  const menu = doc.createElement('div');
  do { menu.id = `stylus-drawing-menu-${++menuId}`; } while (doc.getElementById(menu.id));
  menu.className = 'stylus-drawing-menu';
  menu.setAttribute('popover', 'auto');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '绘图工具');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-controls', menu.id);
  button.setAttribute('aria-expanded', 'false');

  const visibleLabel = button.querySelector('[data-drawing-tool-label], .btn-label') ??
    (button.childElementCount === 0 ? button : null);
  const originalText = visibleLabel?.textContent;
  const originalTitle = button.getAttribute('title');
  const label = button.getAttribute('aria-label') || originalText?.trim() || '绘图工具';
  const items = tools.map(([tool, text, shortcut]) => {
    const item = doc.createElement('button');
    const mark = doc.createElement('span');
    const name = doc.createElement('span');
    const key = doc.createElement('kbd');
    item.type = 'button';
    item.tabIndex = -1;
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-keyshortcuts', shortcut);
    mark.setAttribute('aria-hidden', 'true');
    name.textContent = text;
    key.setAttribute('aria-hidden', 'true');
    key.textContent = shortcut;
    item.append(mark, name, key);
    item.addEventListener('click', () => select(tool));
    menu.append(item);
    return item;
  });
  doc.body.append(menu);

  let active;
  const isOpen = () => menu.matches(':popover-open');
  const visible = (el) => el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ??
    (el.getClientRects().length > 0 && view.getComputedStyle(el).visibility === 'visible');
  const canUse = () => button.isConnected && !button.matches(':disabled') &&
    !button.closest('[inert], [hidden], [aria-hidden="true"], [aria-disabled="true"]') && visible(button) &&
    !doc.querySelector('dialog:modal') && !Array.from(doc.querySelectorAll('[aria-modal="true"]')).some(visible);
  const focusItem = (index) => items[index].focus({ preventScroll: true });

  function setActive(toolOrNull) {
    active = tools.findIndex(([tool]) => tool === toolOrNull);
    const text = tools[active]?.[1];
    items.forEach((item, index) => item.setAttribute('aria-checked', String(index === active)));
    button.setAttribute('aria-label', text ? `${label} · ${text}` : label);
    // Both preview toolbars use the existing pressed style for armed tools.
    if (button.hasAttribute('aria-pressed')) button.setAttribute('aria-pressed', String(active >= 0));
    if (visibleLabel) visibleLabel.textContent = text ?? originalText;
    if (text) button.title = `${label} · ${text} (${tools[active][2]})`;
    else if (originalTitle === null) button.removeAttribute('title');
    else button.title = originalTitle;
    if (isOpen() && !canUse()) close(false);
  }
  setActive(null);

  function position() {
    if (!isOpen()) return;
    if (!canUse()) { close(false); return; }
    const anchor = button.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const right = doc.documentElement.clientWidth, bottom = doc.documentElement.clientHeight;
    const gap = 6, margin = 8;
    const above = anchor.bottom + gap + height > bottom - margin && anchor.top > bottom - anchor.bottom;
    const top = above ? anchor.top - gap - height : anchor.bottom + gap;
    menu.style.left = `${Math.max(margin, Math.min(anchor.right - width, right - width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(top, bottom - height - margin))}px`;
  }
  function open(index = Math.max(active, 0)) {
    if (!canUse()) return;
    if (!isOpen()) menu.showPopover({ source: button });
    position();
    focusItem(index);
  }
  function close(restoreFocus = true) {
    if (!isOpen()) return;
    menu.hidePopover();
    if (restoreFocus) button.focus({ preventScroll: true });
  }
  function select(tool) {
    if (!canUse()) return;
    close();
    choose(tool);
  }

  button.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (isOpen()) close();
    else open();
  });
  function dismissOnEscape(event) {
    if (event.key !== 'Escape' || !isOpen()) return false;
    event.preventDefault();
    event.stopPropagation();
    close();
    return true;
  }
  button.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || dismissOnEscape(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open(event.key === 'ArrowUp' ? items.length - 1 : 0);
    }
  });
  menu.addEventListener('beforetoggle', (event) => {
    button.setAttribute('aria-expanded', String(event.newState === 'open'));
  });
  menu.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || dismissOnEscape(event)) return;
    const current = items.indexOf(doc.activeElement);
    let next;
    switch (event.key) {
      case 'Tab':
        close(); // Resume the normal tab order from the trigger.
        return;
      case 'ArrowDown': next = (current + 1) % items.length; break;
      case 'ArrowUp': next = (current - 1 + items.length) % items.length; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    focusItem(next);
  });
  view.addEventListener('resize', position);
  view.addEventListener('scroll', position, true);
  view.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.composedPath().some((node) => node.isContentEditable ||
        node.matches?.('input, textarea, select, [role="textbox"], [role="combobox"]'))) return;
    const key = event.key.toLowerCase();
    const tool = key === 'p' ? (event.shiftKey ? 'pen' : 'pencil') : key === 'e' && !event.shiftKey ? 'eraser' : null;
    if (!tool || !canUse()) return;
    event.preventDefault();
    select(tool);
  });
  return { setActive };
}

const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];
const validPoint = (p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const maxPoints = 1024; // Fits the smaller of the two preview persistence limits.

function anchor(point, handle = point) {
  return { point: [...point], out: [...handle], in: point.map((p, i) => p + (p - handle[i])) };
}

function samplePen(anchors) {
  if (anchors.length === 0) return [];
  const points = [[...anchors[0].point]];
  const steps = Math.min(16, Math.floor((maxPoints - 1) / Math.max(1, anchors.length - 1)));
  for (let i = 1; i < anchors.length; i++) {
    const { point: a, out: b } = anchors[i - 1];
    const { point: d, in: c } = anchors[i];
    // Click-only pairs describe a line; keep exact anchors and avoid redundant samples.
    if (!samePoint(a, b) || !samePoint(c, d)) {
      for (let j = 1; j < steps; j++) {
        const t = j / steps, s = 1 - t;
        points.push(a.map((p, k) => s ** 3 * p + 3 * s ** 2 * t * b[k] + 3 * s * t ** 2 * c[k] + t ** 3 * d[k]));
      }
    }
    if (!samePoint(points.at(-1), d)) points.push([...d]);
  }
  return points;
}

// Callers manage pointer capture, surface identity and keyboard gestures.
// A drag ends at the outgoing tangent; the incoming tangent is its reflection.
export function makePenSession({ preview, commit, cancel: onCancel }) {
  let anchors = [], pending = null;
  function render(extra) {
    preview(samplePen(extra ? [...anchors, extra] : anchors));
  }
  function withRoom() {
    if (anchors.length < maxPoints - 1) return;
    // Keep the first and most recent anchors if a very long gesture fills the budget.
    anchors = anchors.filter((_, index) => index % 2 === 0 || index === anchors.length - 1);
  }
  function reset() {
    anchors = [];
    pending = null;
  }
  return {
    down(point) {
      if (pending || !validPoint(point)) return;
      withRoom();
      pending = [...point];
      render(anchor(pending));
    },
    move(point) {
      if (!validPoint(point)) return;
      if (pending) render(anchor(pending, point));
      else if (anchors.length) render(anchor(point));
    },
    up(point) {
      if (!pending || !validPoint(point)) return;
      if (!anchors.length || !samePoint(anchors.at(-1).point, pending) || !samePoint(pending, point)) {
        anchors.push(anchor(pending, point));
      }
      pending = null;
      render();
    },
    finish() {
      if (!pending && anchors.length === 0) return;
      const points = samplePen(anchors);
      reset();
      if (points.length >= 2) commit(points);
      else onCancel();
    },
    cancel() {
      if (!pending && anchors.length === 0) return;
      reset();
      onCancel();
    },
  };
}
