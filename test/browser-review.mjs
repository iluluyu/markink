// Optional real browser: MARKDOWN_PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/browser-review.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { exportStandaloneHtml, startPreviewServer } from '../src/preview.mjs';
import { createAnnotationStore } from '../src/annotation-store.mjs';

const modulePath = process.env.MARKDOWN_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
const root = await mkdtemp(join(tmpdir(), 'md-review-browser-'));
let server, browser;
const errors = [];
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const near = (a, b) => assert.ok(Math.abs(a - b) < 2, `${a} and ${b} differ by more than 2 px`);
const source = '# Experiment\n\n> Native reader\n\n## Energy\n\n[![Energy plot](plot.svg)](#energy)\n\nA separate paragraph supports selection.\n';
try {
  const doc = join(root, 'test.md');
  const annotationsDir = join(root, 'review');
  await writeFile(doc, source);
  await writeFile(join(root, 'plot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220"><rect width="360" height="220" fill="#e0f2fe"/></svg>');
  server = await startPreviewServer(doc, { annotationsDir });
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith(server.url + '/')) errors.push(request.url());
  });
  await page.goto(server.url);
  const paper = page.locator('.paper');
  const plot = paper.getByRole('img', { name: 'Energy plot' });
  const drawing = page.locator('#review-pen');
  const menu = page.getByRole('menu', { name: '绘图工具' });
  const pencilItem = menu.getByRole('menuitemradio', { name: '铅笔' });
  const penItem = menu.getByRole('menuitemradio', { name: '钢笔' });
  const eraserItem = menu.getByRole('menuitemradio', { name: '橡皮擦' });
  const mode = page.getByRole('button', { name: '阅读', exact: true });
  const rail = page.locator('#workspace-rail');
  const body = page.locator('#review-body');
  const drafts = paper.locator('svg.review-ink-draft');
  const strokes = paper.locator('svg.review-ink-note');
  const cards = page.locator('.review-card');
  const imageBox = async () => {
    await plot.waitFor();
    await plot.evaluate((image) => image.decode());
    return plot.boundingBox();
  };
  const plotPoint = (box, x, y) => [box.x + x * box.width, box.y + y * box.height];
  const checkOverlay = async () => {
    const [anchor, stroke] = await Promise.all([imageBox(), strokes.first().boundingBox()]);
    for (const prop of ['x', 'y', 'width', 'height']) near(anchor[prop], stroke[prop]);
  };
  await drawing.click();
  await pencilItem.click();
  assert.equal(await drawing.getAttribute('aria-pressed'), 'true');
  const box = await imageBox();
  await page.mouse.click(...plotPoint(box, .5, .5), { button: 'right' });
  assert.equal(await drafts.count(), 0);
  await page.mouse.move(...plotPoint(box, .15, .25));
  await page.mouse.down();
  await page.mouse.move(...plotPoint(box, .50, .75), { steps: 14 });
  await drafts.waitFor();
  await page.mouse.move(...plotPoint(box, .82, .27), { steps: 14 });
  await page.mouse.up();
  await body.waitFor();
  assert.equal(await body.evaluate((node) => node === document.activeElement), true);
  assert.equal(page.url(), server.url + '/'); // Drawing over an image link must not navigate.
  assert.equal(await page.locator('#review-save').innerText(), '保存笔迹');
  await body.fill('Check the dip');
  assert.equal(await page.locator('#review-save').innerText(), '保存批注');
  await page.reload();
  await drafts.waitFor();
  assert.equal(await body.inputValue(), 'Check the dip');
  await page.locator('#review-save').click();
  await strokes.waitFor();
  await checkOverlay();
  assert.match(await cards.first().innerText(), /Check the dip.*笔迹/s);
  assert.equal(await drafts.count(), 0);
  const id = await cards.first().getAttribute('data-annotation-id');

  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('button', { name: '放大', exact: true }).click();
  assert.equal(await page.locator('#preview-zoom-reset').innerText(), '110%');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.paper').dataset.zoom === '110');
  await checkOverlay();
  await page.emulateMedia({ media: 'print' });
  assert.equal(await paper.evaluate((node) => getComputedStyle(node).transform), 'none');
  await page.emulateMedia({ media: 'screen' });
  assert.equal(await paper.evaluate((node) => document.querySelector('.paper').dataset.zoom), '110');
  await mode.click();
  await rail.waitFor({ state: 'hidden' });
  await strokes.waitFor({ state: 'hidden' });
  await drawing.waitFor({ state: 'hidden' });
  await page.reload();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#preview-zoom-reset').textContent(), '110%');
  await mode.click();
  await strokes.waitFor();
  await checkOverlay();

  const moved = source.replace('## Energy\n\n', '## Energy\n\nA new paragraph before the figure.\n\n');
  const oldY = (await imageBox()).y;
  await writeFile(doc, moved);
  await paper.getByText('A new paragraph before the figure.').waitFor();
  await strokes.waitFor();
  assert.ok((await imageBox()).y > oldY);
  await checkOverlay();
  assert.equal(await cards.first().getAttribute('data-annotation-id'), id);

  // Chromium's pen device simulation exercises primary contact and cancel.
  const cdp = await page.context().newCDPSession(page);
  const penEvent = (type, xy, buttons) => cdp.send('Input.dispatchMouseEvent', {
    type, x: xy[0], y: xy[1], pointerType: 'pen', button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1,
  });
  await page.keyboard.press('p');
  const zoomedBox = await imageBox();
  await penEvent('mousePressed', plotPoint(zoomedBox, .22, .55), 1);
  await penEvent('mouseMoved', plotPoint(zoomedBox, .44, .55), 1);
  await drafts.waitFor();
  await page.keyboard.press('Escape');
  await penEvent('mouseReleased', plotPoint(zoomedBox, .44, .55), 0);
  assert.equal(await drafts.count(), 0);
  assert.equal(await body.isVisible(), false);

  await cards.first().getByRole('button', { name: '删除', exact: true }).click();
  await cards.first().getByRole('button', { name: '取消', exact: true }).press('Escape');
  assert.equal(await strokes.count(), 1);

  // Arm Pen with keyboard navigation through the popup, drag out a handle,
  // then click a second node. A different paragraph cannot join this curve.
  await drawing.press('ArrowDown');
  assert.equal(await pencilItem.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await penItem.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.mouse.move(...plotPoint(zoomedBox, .22, .46));
  await page.mouse.down();
  await page.mouse.move(...plotPoint(zoomedBox, .38, .15), { steps: 8 });
  await page.mouse.up();
  await page.mouse.click(...plotPoint(zoomedBox, .78, .46));
  await paper.getByText('A separate paragraph supports selection.').click();
  assert.equal(await body.isVisible(), false);
  await page.keyboard.press('Enter');
  await body.fill('Inspect the vector curve');
  const vectorDraft = drafts.locator('path');
  const savedPath = await vectorDraft.getAttribute('d');
  const coords = [...savedPath.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(([, x, y]) => [+x, +y]);
  assert.ok(coords.length > 3);
  near(coords[0][1], coords.at(-1)[1]);
  assert.ok(Math.min(...coords.map(([, y]) => y)) + 15 < coords[0][1], 'drag creates a bowed curve');
  await page.locator('#review-save').click();
  const vector = strokes.and(page.locator('[data-stylus-vector]'));
  await vector.waitFor();
  const pencil = strokes.and(page.locator('[data-stylus-ink]'));
  assert.equal(await pencil.count(), 1);
  await createAnnotationStore(annotationsDir).reply('test.md', id, 'Keep this reply unless explicitly confirmed.');
  await page.reload();
  await page.getByText('Keep this reply unless explicitly confirmed.').waitFor();
  assert.equal(await vector.locator('path').getAttribute('d'), savedPath);
  assert.equal(await pencil.count(), 1);

  // Eraser hits Pencil only, including when vectors share its image. Escape
  // cancels an in-progress drag; declining confirmation keeps the thread.
  await drawing.click();
  await eraserItem.click();
  const sweepBox = await imageBox();
  const vectorMid = await vector.locator('path').evaluate((path) => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return [x, y];
  });
  await page.mouse.click(...vectorMid);
  assert.equal(await vector.count(), 1);
  assert.equal(await pencil.count(), 1);
  const sweep = async () => {
    await page.mouse.move(...plotPoint(sweepBox, .50, .58));
    await page.mouse.down();
    await page.mouse.move(...plotPoint(sweepBox, .50, .87), { steps: 8 });
    await page.waitForFunction(() => document.querySelector('.review-ink-note[data-stylus-ink]').style.opacity === '0.25');
  };
  await sweep();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await pencil.evaluate((svg) => svg.style.opacity), '');
  assert.equal(await pencil.count(), 1);
  await sweep();
  let confirmation;
  page.once('dialog', async (dialog) => { confirmation = dialog.message(); await dialog.dismiss(); });
  await page.mouse.up();
  assert.match(confirmation, /有说明.*有回复/);
  assert.equal(await pencil.count(), 1);
  await sweep();
  page.once('dialog', (dialog) => dialog.accept());
  await page.mouse.up();
  await pencil.waitFor({ state: 'detached' });
  await page.reload();
  assert.equal(await vector.locator('path').getAttribute('d'), savedPath);
  assert.equal(await pencil.count(), 0);
  assert.equal(await page.getByText('Keep this reply unless explicitly confirmed.').count(), 0);
  assert.equal(page.url(), server.url + '/');
  const emptyMarkBox = await imageBox();
  await page.keyboard.press('p');
  await page.mouse.move(...plotPoint(emptyMarkBox, .20, .8));
  await page.mouse.down();
  await page.mouse.move(...plotPoint(emptyMarkBox, .36, .8), { steps: 8 });
  await page.mouse.up();
  assert.equal(await body.inputValue(), '');
  await page.getByRole('button', { name: '保存笔迹', exact: true }).click();
  await pencil.waitFor();
  await page.reload();
  await pencil.waitFor();
  const bareCard = cards.filter({ hasText: '未添加说明' });
  assert.equal(await bareCard.count(), 1);
  await page.keyboard.press('e');
  const bareMid = await pencil.locator('path').evaluate((path) => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return [x, y];
  });
  page.once('dialog', async (dialog) => { errors.push(dialog.message()); await dialog.dismiss(); });
  await page.mouse.click(...bareMid);
  await pencil.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');

  // The shortcut also works and a double-click commits the last node.
  await page.keyboard.press('Shift+p');
  await page.mouse.click(...plotPoint(sweepBox, .25, .65));
  await page.mouse.dblclick(...plotPoint(sweepBox, .7, .65));
  await body.waitFor();
  await page.locator('#review-cancel').click();
  const vectorCard = cards.filter({ hasText: 'Inspect the vector curve' });
  await vectorCard.getByRole('button', { name: '删除', exact: true }).click();
  await vectorCard.getByRole('button', { name: '确认删除', exact: true }).click();
  await vector.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByText('本篇还没有批注。').waitFor();

  // Touch draws on the figure; the labeling sheet opens only after lifting.
  const phone = await browser.newPage({ viewport: { width: 390, height: 810 }, hasTouch: true, isMobile: true });
  phone.on('pageerror', (error) => errors.push(error.message));
  await phone.goto(server.url);
  const mobilePlot = phone.getByRole('img', { name: 'Energy plot' });
  await mobilePlot.evaluate((image) => image.decode());
  await phone.locator('#review-pen').tap();
  await phone.getByRole('menuitemradio', { name: '铅笔' }).tap();
  const mobileBox = await mobilePlot.boundingBox();
  const mobileCdp = await phone.context().newCDPSession(phone);
  const touchEvent = (type, xy) => mobileCdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: xy ? [{ x: Math.round(xy[0]), y: Math.round(xy[1]) }] : [],
  });
  const mobileRail = phone.locator('#workspace-rail');
  // Simulate contact duration, not a zero-duration burst of CDP events:
  // Chromium can suppress the click for the next tap after such a drag.
  await touchEvent('touchStart', plotPoint(mobileBox, .25, .55));
  await pause(60);
  await touchEvent('touchMove', plotPoint(mobileBox, .55, .58));
  await pause(60);
  assert.equal(await mobileRail.isVisible(), false);
  await touchEvent('touchEnd');
  await mobileRail.waitFor();
  assert.equal(await phone.locator('.review-ink-draft').count(), 1);
  const cancelBox = await phone.locator('#review-cancel').boundingBox();
  await touchEvent('touchStart', plotPoint(cancelBox, .5, .5));
  await pause(50);
  await touchEvent('touchEnd');
  await phone.locator('.review-ink-draft').waitFor({ state: 'detached', timeout: 2500 });
  await phone.close();

  // Offline bundle remains a reader; zoom works without contacting any server.
  const out = join(root, 'reader.html');
  await exportStandaloneHtml(doc, out);
  await server.close();
  await page.goto(pathToFileURL(out).href);
  await plot.waitFor();
  assert.equal(await drawing.count(), 0);
  assert.equal(await menu.count(), 0);
  assert.equal(await mode.count(), 0);
  await page.keyboard.press('Equal');
  await page.waitForFunction(() => document.querySelector('.paper').dataset.zoom === '110');
  await page.reload();
  assert.equal(await page.locator('#preview-zoom-reset').textContent(), '110%');
  await page.keyboard.press('0');
  assert.equal(await page.locator('#preview-zoom-reset').textContent(), '100%');
  assert.deepEqual(errors, []);
  console.log('Browser review passed: menu, Pencil, Pen curves, eraser/confirmation, reload, touch, reading, offline.');
} finally {
  await browser?.close();
  await server?.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
