// Optional real browser: MARKDOWN_PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/browser-islands.mjs
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportStandaloneHtml, startPreviewServer } from '../src/preview.mjs';

const modulePath = process.env.MARKDOWN_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
const root = await mkdtemp(join(tmpdir(), 'md-islands-browser-'));
let browser, server;
try {
  const notes = join(root, 'notes');
  await mkdir(notes);
  const paragraphs = Array.from({ length: 40 }, (_, i) => `## Section ${i + 1}\n\nAn example paragraph whose glyphs respond to paper zoom.`);
  await writeFile(join(notes, 'README.md'), '# Long Markdown title for a compact viewport\n\n' + paragraphs.join('\n\n'));
  await writeFile(join(notes, 'other.md'), '# Another note\n\nA different document.');
  server = await startPreviewServer(notes, { annotationsDir: join(root, 'review') });
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.url);

  const left = page.locator('.preview-island-left');
  const right = page.locator('.preview-island-right');
  const paper = page.locator('.paper');
  const heading = paper.locator('h1');
  const more = page.getByRole('button', { name: '更多操作' });
  const query = page.getByRole('searchbox');
  const percentage = page.locator('#preview-zoom-reset');
  const drawing = page.locator('#review-pen');
  const rail = page.locator('#workspace-rail');
  const read = page.getByRole('button', { name: '阅读', exact: true });
  const bounds = async () => {
    const [l, r] = await Promise.all([left.boundingBox(), right.boundingBox()]);
    const width = await page.evaluate(() => document.documentElement.clientWidth);
    assert.ok(l.x >= 0 && r.x + r.width <= width, 'both islands fit in the viewport');
    assert.ok(l.x + l.width + 4 <= r.x && l.y === r.y, 'islands share a row with a clear gap');
    return [l, r];
  };
  const zoomIs = (value) => page.waitForFunction((value) =>
    Math.abs((Number(document.querySelector('.paper').dataset.zoom) / 100) - Number(value)) < 0.015, value);
  const wheel = async (modifier, delta) => {
    await page.keyboard.down(modifier);
    try { await page.mouse.wheel(0, delta); } finally { await page.keyboard.up(modifier); }
  };

  // Compare resolved styles, including menus supplied by the drawing module.
  await page.locator('.stylus-drawing-menu').waitFor({ state: 'attached' });
  for (const [token, selectors] of [
    ['--radius-panel', ['.paper', '.toc-sidebar', '.workspace-rail', '.preview-island', '.doc-picker-panel', '.shortcuts-popover', '.stylus-drawing-menu']],
    ['--radius-control', ['.icon-btn', '.toc-link', '.doc-picker-trigger', '.doc-picker-list a', '.stylus-drawing-menu button']],
  ]) {
    const expected = await page.evaluate(t => getComputedStyle(document.documentElement).getPropertyValue(t).trim(), token);
    assert.ok(parseFloat(expected) > 0);
    for (const selector of selectors) {
      assert.equal(await page.locator(selector).first().evaluate(el => getComputedStyle(el).borderTopLeftRadius), expected, selector);
    }
  }
  assert.equal(await page.locator('.preview-island').count(), 2);
  assert.equal(await page.locator('.topbar, .workspace-topbar').count(), 0);
  for (const id of ['toc-toggle-btn', 'doc-picker-trigger', 'preview-zoom-reset', 'print-btn', 'rail-toggle', 'reading-mode', 'review-pen']) {
    assert.equal(await page.locator('#' + id).count(), 1, `only one #${id}`);
  }
  const [l, r] = await bounds();
  const gap = { x: (l.x + l.width + r.x) / 2, y: l.y + l.height / 2 };
  assert.ok((await paper.boundingBox()).y < l.y, 'paper starts beneath, not below, the islands');
  assert.ok((await heading.boundingBox()).y > l.y + l.height, 'first line starts clear of the controls');
  assert.ok(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).closest('.paper') !== null, gap));
  await paper.evaluate((node) => node.addEventListener('click', () => { node.dataset.clicked = 'yes'; }, { once: true }));
  await page.mouse.click(gap.x, gap.y);
  assert.equal(await paper.getAttribute('data-clicked'), 'yes');

  const browserScale = () => page.evaluate(() => [devicePixelRatio, visualViewport.scale]);
  const nativeScale = await browserScale();
  const glyphHeight = (await heading.boundingBox()).height;
  await wheel('Control', -100);
  await zoomIs(1.25);
  assert.ok((await heading.boundingBox()).height > glyphHeight);
  assert.deepEqual(await bounds(), [l, r]);
  assert.deepEqual(await browserScale(), nativeScale);
  await wheel('Meta', 100);
  await zoomIs(1);
  await page.mouse.wheel(0, 340);
  await page.waitForFunction(() => scrollY > 200);
  await zoomIs(1);
  assert.deepEqual(await bounds(), [l, r], 'islands stay fixed while the paper scrolls');

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.synthesizePinchGesture', {
    x: Math.round(gap.x), y: 280, scaleFactor: 1.2, gestureSourceType: 'mouse',
  });
  await page.waitForFunction(() => Number(document.querySelector('.paper').dataset.zoom) > 100);
  assert.deepEqual(await bounds(), [l, r]);
  assert.deepEqual(await browserScale(), nativeScale);
  await page.keyboard.press('0');
  await zoomIs(1);

  // Exercise WebKit's alternate path with a cancelable GestureEvent shape.
  assert.ok(await paper.evaluate((node) => ['gesturestart', 'gesturechange', 'gestureend'].every((type) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, { scale: 1.2, clientX: innerWidth / 2, clientY: 200 });
    return !node.dispatchEvent(e);
  })));
  await zoomIs(1.2);
  await page.keyboard.press('0');
  await zoomIs(1);

  await page.locator('#doc-picker-trigger').click();
  await query.pressSequentially('rte=0');
  assert.equal(await query.inputValue(), 'rte=0');
  assert.equal(await read.getAttribute('aria-pressed'), 'false');
  await zoomIs(1);
  await query.press('Escape');
  assert.ok(await page.locator('#doc-picker-trigger').evaluate((node) => document.activeElement === node));

  await page.setViewportSize({ width: 320, height: 720 });
  await bounds();
  await page.locator('#toc-toggle-btn').click();
  await page.locator('#toc-sidebar').waitFor();
  await page.locator('#doc-picker-trigger').click();
  await query.fill('Another');
  await page.locator('.doc-picker-list a:visible').click();
  await heading.getByText('Another note').waitFor();
  await drawing.click();
  await page.getByRole('menu', { name: '绘图工具' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '批注', exact: true }).click();
  await rail.waitFor();
  await read.click();
  assert.equal(await rail.isVisible(), false);
  assert.equal(await drawing.isVisible(), false);
  await read.click();
  await drawing.waitFor();

  await page.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes'; }; });
  await more.click();
  await page.getByRole('button', { name: '放大', exact: true }).click();
  assert.equal(await percentage.innerText(), '110%');
  await page.getByRole('button', { name: '打印 / PDF' }).click();
  assert.equal(await page.locator('body').getAttribute('data-printed'), 'yes');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await left.isVisible(), false);
  assert.equal(await right.isVisible(), false);
  assert.equal(await rail.isVisible(), false);
  assert.equal(await paper.evaluate((node) => getComputedStyle(node).paddingTop), '0px');
  assert.equal(await paper.evaluate((node) => getComputedStyle(node).transform), 'none');
  await page.emulateMedia({ media: 'screen' });
  await zoomIs(1.1);

  const html = join(root, 'offline.html');
  await exportStandaloneHtml(notes, html);
  await page.goto(pathToFileURL(html).href);
  await bounds();
  assert.equal(await rail.count(), 0);
  assert.equal(await drawing.count(), 0);
  await page.mouse.move(160, 100);
  const offlineZoom = await percentage.textContent();
  await wheel('Control', -100);
  await page.waitForFunction((before) => document.querySelector('#preview-zoom-reset').textContent !== before, offlineZoom);
  await more.click();
  await percentage.click();
  await zoomIs(1);
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: '下一篇' }).click();
  await heading.getByText('Another note').waitFor();
  assert.deepEqual(errors, []);
  console.log('Browser islands passed: underlay hit testing, fixed controls, Ctrl/Cmd-wheel and gesture input, mobile, print, offline.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
