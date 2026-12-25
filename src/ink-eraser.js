const cursorSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7" fill="none" stroke="white" stroke-width="3"/><circle cx="10" cy="10" r="7" fill="none" stroke="#222"/></svg>';
export const inkEraserCursor = `url("data:image/svg+xml,${encodeURIComponent(cursorSvg)}") 10 10, crosshair`;

export function isPenEraser(event) {
  return event.pointerType === 'pen' && (event.button === 5 || (event.buttons & 32) !== 0);
}

// Earlier Pencil and Pen SVGs can have identical markup. Only erase ink
// explicitly tagged by Pencil, never a guess based on path geometry or color.
export function isInkSvg(svg) {
  return svg?.localName === 'svg' && svg.hasAttribute('data-stylus-ink') &&
    !svg.hasAttribute('data-stylus-vector') && svg.children.length === 1 && svg.firstElementChild.localName === 'path';
}

// The artboard picker runs in an iframe. It gets this function's source along
// with the existing injected picker, so keep its dependencies within the body.
export function beginInkEraser(event, surface, targets, commit, finished) {
  const { pointerId } = event;
  const eraserBit = event.pointerType === 'pen' && (event.button === 5 || (event.buttons & 32) !== 0) ? 32 : 1;
  const doc = surface.ownerDocument;
  const view = doc.defaultView;
  const touched = new Map();
  const radius = 7; // CSS px, matching the cursors' ring
  const geometry = new WeakMap();
  let x = event.clientX, y = event.clientY;

  function screenPoints(path, matrix, scale) {
    const signature = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f, path.getAttribute('d')].join(';');
    const cached = geometry.get(path);
    if (cached?.signature === signature) return cached.points;
    const length = path.getTotalLength();
    const steps = Math.max(1, Math.min(8192, Math.ceil(length * scale / 2)));
    const points = [];
    for (let i = 0; i <= steps; i++) points.push(path.getPointAtLength(length * i / steps).matrixTransform(matrix));
    geometry.set(path, { signature, points });
    return points;
  }

  function hitVisibleStroke(path, points, computed) {
    if (points.length === 0 || Number.parseFloat(computed.strokeOpacity) === 0 ||
        /^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(computed.stroke)) return false;
    for (let node = path; node; node = node.parentElement) {
      const style = node === path ? computed : view.getComputedStyle(node);
      if (Number.parseFloat(style.opacity) === 0) return false;
    }
    // Use the browser's actual SVG stroke hit-test for ancestor clipping and
    // the viewport. Restore inline styles before observers or paint run.
    const inline = path.style;
    const pointerEvents = inline.getPropertyValue('pointer-events');
    const priority = inline.getPropertyPriority('pointer-events');
    inline.setProperty('pointer-events', 'visibleStroke', 'important');
    try {
      return points.some(({ x, y }) => doc.elementsFromPoint(x, y).includes(path));
    } finally {
      inline.setProperty('pointer-events', pointerEvents, priority);
    }
  }

  function sample({ clientX, clientY }) {
    const dx = clientX - x, dy = clientY - y, lengthSquared = dx * dx + dy * dy;
    for (const { id, path } of targets) {
      if (touched.has(id) || !path.isConnected) continue;
      const box = path.getBoundingClientRect();
      const matrix = path.getScreenCTM();
      if (!matrix) continue;
      const scale = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d));
      const style = view.getComputedStyle(path);
      if (style.visibility !== 'visible' || style.stroke === 'none') continue;
      const strokeRadius = (Number.parseFloat(style.strokeWidth) || 0) / 2;
      const hitRadius = radius + strokeRadius * (style.vectorEffect === 'non-scaling-stroke' ? 1 : scale);
      if (Math.max(x, clientX) < box.left - hitRadius || Math.min(x, clientX) > box.right + hitRadius ||
          Math.max(y, clientY) < box.top - hitRadius || Math.min(y, clientY) > box.bottom + hitRadius) continue;
      // Compare points on the painted stroke to the whole sweep. Do not join
      // path samples: an SVG may have separate, disconnected subpaths.
      const nearby = screenPoints(path, matrix, scale).filter(point => {
        const fraction = lengthSquared ? Math.min(1, Math.max(0, ((point.x - x) * dx + (point.y - y) * dy) / lengthSquared)) : 0;
        return (point.x - x - dx * fraction) ** 2 + (point.y - y - dy * fraction) ** 2 <= hitRadius ** 2;
      });
      if (hitVisibleStroke(path, nearby, style)) {
        const svg = path.ownerSVGElement;
        touched.set(id, [svg, svg.style.getPropertyValue('opacity'), svg.style.getPropertyPriority('opacity')]);
        svg.style.setProperty('opacity', '0.25', 'important');
      }
    }
    x = clientX;
    y = clientY;
  }

  function cleanup() {
    view.removeEventListener('pointermove', move, true);
    view.removeEventListener('pointerup', end, true);
    view.removeEventListener('pointercancel', cancelPointer, true);
    surface.removeEventListener('lostpointercapture', lostCapture);
    view.removeEventListener('blur', cleanup);
    view.removeEventListener('keydown', keydown, true);
    if (surface.hasPointerCapture(pointerId)) surface.releasePointerCapture(pointerId);
    for (const [svg, opacity, priority] of touched.values()) svg.style.setProperty('opacity', opacity, priority);
    finished();
  }
  function move(moveEvent) {
    if (moveEvent.pointerId !== pointerId) return;
    if ((moveEvent.buttons & eraserBit) === 0) {
      if (moveEvent.button === (eraserBit === 32 ? 5 : 0)) end(moveEvent);
      else cleanup();
      return;
    }
    for (const coalesced of moveEvent.getCoalescedEvents?.() ?? []) sample(coalesced);
    sample(moveEvent);
  }
  function end(upEvent) {
    if (upEvent.pointerId !== pointerId) return;
    sample(upEvent);
    const ids = [...touched.keys()];
    cleanup();
    if (ids.length) commit(ids);
  }
  function cancelPointer(cancelEvent) {
    if (cancelEvent.pointerId === pointerId) cleanup();
  }
  function lostCapture(lostEvent) {
    if (lostEvent.target === surface) cancelPointer(lostEvent);
  }
  function keydown(keyEvent) {
    if (keyEvent.key !== 'Escape') return;
    keyEvent.preventDefault();
    cleanup();
  }

  event.preventDefault();
  event.stopPropagation();
  try { surface.setPointerCapture(pointerId); } catch { /* synthetic or retired pointer */ }
  view.addEventListener('pointermove', move, true);
  view.addEventListener('pointerup', end, true);
  view.addEventListener('pointercancel', cancelPointer, true);
  surface.addEventListener('lostpointercapture', lostCapture);
  view.addEventListener('blur', cleanup);
  view.addEventListener('keydown', keydown, true);
  sample(event);
  return cleanup;
}
