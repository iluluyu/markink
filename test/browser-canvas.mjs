// Comprehensive real-browser acceptance test for Apple hybrid canvas:
// Covers all P0/P1 guarantees: Vue/MDX, isolated SFC prose safety, HTML sandbox iframe auto-height
// & Lightbox state preservation, plain image Lightbox (no toolbar SVG hijack), modal Lightbox
// shortcut isolation, non-reflow anchored zoom (<= 3px drift), prose-aligned visuals & opt-in breakout, Mermaid
// content-bounds unclipping, partial KaTeX & wiki-link smart Markdown copy, section-level link
// peek + contextual backlinks, in-flight typing & reading-mode edit protection, and zero-source
// offline standalone export with Chart disposal.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exportStandaloneHtml, startPreviewServer } from '../src/preview.mjs';

const skillRoot = fileURLToPath(new URL('../', import.meta.url));
const modulePath = process.env.MARKDOWN_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const saveScreenshotsDir = process.env.SAVE_SCREENSHOTS_DIR || '';

const temp = await mkdtemp(join(tmpdir(), 'md-canvas-browser-'));
let browser, server;
const errors = [];

try {
  const examplesDir = join(temp, 'examples');
  await cp(join(skillRoot, 'examples'), examplesDir, { recursive: true });
  const explainer = join(examplesDir, 'interactive-explainer.md');
  const wave = join(examplesDir, 'wave-interference.md');
  const report = join(examplesDir, 'research-report.md');
  const isolatedDoc = join(examplesDir, 'isolated-vue-check.md');
  const longBlock = '**' + 'long paragraph '.repeat(150).trim() + '**';
  await writeFile(
    join(examplesDir, 'sample-fig.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" viewBox="0 0 320 160"><rect width="320" height="160" rx="12" fill="#eef5ff" stroke="#0071e3"/><text x="160" y="86" text-anchor="middle" font-size="16">Sample Figure</text></svg>'
  );
  await writeFile(
    isolatedDoc,
    [
      '# Isolated Vue & Image Check',
      '',
      'Prose literal {{ user.name }} must stay literal with math $a^2 + b^2$.',
      '',
      String.raw`\begin{equation} x=1 \end{equation}`,
      '',
      String.raw`$$f(x) = x + 2 \tag{A.24}$$`,
      '',
      String.raw`\begin{align} a &= b+c \\ d &= e \end{align}`,
      '',
      '![Sample Fig](./sample-fig.svg)',
      '',
      '```vue',
      '<template><button id="iso-btn" @click="n++">Count {{ n }}</button></template>',
      '<script setup>import { ref as r } from "vue"; const n = r(1);</script>',
      '```',
      '',
      '```html-live',
      '<div id="live-counter">0</div><script>window.__LIVE_RUNS__=(window.__LIVE_RUNS__||0)+1;document.getElementById("live-counter").textContent=String(window.__LIVE_RUNS__);</script>',
      '```',
      '',
      longBlock,
    ].join('\n')
  );

  const htmlPage = join(examplesDir, 'widgets/wave-embed.html');
  server = await startPreviewServer([explainer, wave, report, isolatedDoc, htmlPage], {
    root: examplesDir,
    annotationsDir: join(temp, 'review'),
  });
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('request', (req) => {
    if (/^https?:/.test(req.url()) && (!server || !req.url().startsWith(server.url + '/'))) {
      errors.push('external: ' + req.url());
    }
  });

  await page.goto(server.url);
  const paper = page.locator('.paper');
  await paper.locator('h1').waitFor();

  // 1. Default reading column; only explicitly wide figures may break out.
  assert.equal(await page.locator('#workspace-rail').isVisible(), false, 'Empty review rail should be tucked by default');
  const [proseBox, widgetBox] = await Promise.all([
    paper.locator('.md-content > p').first().boundingBox(),
    paper.locator('.widget-frame').first().boundingBox(),
  ]);
  assert.equal(widgetBox.width, proseBox.width);
  const aligned = async (selector) => {
    const boxes = await paper.locator(selector).evaluateAll(nodes =>
      nodes.map(n => [n.getBoundingClientRect().left, n.getBoundingClientRect().width]));
    assert.ok(boxes.length > 0);
    for (const [x, width] of boxes) {
      assert.ok(Math.abs(x - proseBox.x) < 1 && Math.abs(width - proseBox.width) < 1, selector);
    }
  };
  await aligned('.figure-block, .callout');
  assert.ok(await paper.locator('.callout-summary').evaluate(el => {
    const css = getComputedStyle(el);
    return css.borderLeftWidth === '0px' && css.boxShadow !== 'none';
  }));
  const wide = await paper.locator('.widget-frame').first().evaluate(el => {
    el.classList.add('wide-block');
    const width = el.offsetWidth;
    el.classList.remove('wide-block');
    return width;
  });
  assert.ok(wide > proseBox.width && wide < (await paper.boundingBox()).width);

  // 2. Honest 2D Vue/MDX model: slider drives prose, SVG trajectory, AND zoomable reactive <katex-math>
  const slider = paper.locator('input[type="range"]').first();
  const initialPoly = await paper.locator('polyline').first().getAttribute('points');
  await slider.fill('0.21');
  await slider.dispatchEvent('input');
  await page.waitForFunction(() => document.querySelector('.paper').textContent.includes('0.21'));
  assert.notEqual(await paper.locator('polyline').first().getAttribute('points'), initialPoly);
  const dynamicMath = paper.locator('.math-display[data-tex*="0.21"]').first();
  await dynamicMath.waitFor();
  assert.equal(await dynamicMath.getAttribute('data-zoomable'), 'true', 'Dynamic <katex-math display> must be zoomable');
  assert.equal(await dynamicMath.locator('.visual-zoom-btn').count(), 1, 'Dynamic <katex-math display> must have Lightbox button');

  const displayCopy = await dynamicMath.evaluate((box) => {
    const range = new Range();
    range.selectNodeContents(box.querySelector('.katex-html .mord'));
    return [window.__MDP__.rangeToMarkdown(range), box.dataset.tex];
  });
  assert.equal(displayCopy[0], `$$\n${displayCopy[1]}\n$$`);

  // The steep coordinate of plain GD grows as (1 - 10η)^t. Do not clamp the loss to the plot.
  const gdLoss = 0.5 * ((2.8 * 0.79 ** 28) ** 2 + 10 * (0.9 * (-1.1) ** 28) ** 2);
  assert.ok((await paper.textContent()).includes(`终值 ${gdLoss.toFixed(3)}`));

  // 3. Isolated ```vue SFC island works cleanly
  const islandBtns = paper.locator('.vue-island .vue-island-mount button');
  assert.equal(await islandBtns.count(), 3);
  await islandBtns.nth(1).click();
  assert.match(await paper.locator('.vue-island .vue-island-mount').textContent(), /块对角近似/);

  if (saveScreenshotsDir) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(saveScreenshotsDir, '01-explainer-desktop.png'), fullPage: false });
  }

  // 4. Non-reflow + Anchored Zoom: place heading 2 at reading line (28% viewport height),
  //    zoom via keyboard '=' to 140% -> zero line reflow & reading anchor drift <= 3px!
  const beforeZ = await page.evaluate(() => {
    const h2 = document.querySelectorAll('.paper h2')[1];
    const targetY = Math.round(window.innerHeight * 0.28);
    window.scrollTo(0, Math.max(0, h2.getBoundingClientRect().top + window.scrollY - targetY));
    const p = document.querySelector('.paper p');
    return {
      targetY,
      beforeTop: h2.getBoundingClientRect().top,
      proseW: p.offsetWidth,
      proseH: p.offsetHeight,
      paperW: document.querySelector('.paper').offsetWidth,
    };
  });
  for (let i = 0; i < 4; i++) await page.keyboard.press('Equal');
  await page.waitForFunction(() => document.querySelector('.paper').dataset.zoom === '140');
  const afterZ = await page.evaluate(({ beforeTop }) => {
    const h2 = document.querySelectorAll('.paper h2')[1];
    const p = document.querySelector('.paper p');
    return {
      drift: Math.abs(h2.getBoundingClientRect().top - beforeTop),
      proseW: p.offsetWidth,
      proseH: p.offsetHeight,
      paperW: document.querySelector('.paper').offsetWidth,
    };
  }, beforeZ);
  assert.equal(afterZ.proseW, beforeZ.proseW, 'Zoom must NOT reflow prose width');
  assert.equal(afterZ.proseH, beforeZ.proseH, 'Zoom must NOT reflow prose line height');
  assert.equal(afterZ.paperW, beforeZ.paperW, 'Zoom must NOT alter logical paper width');
  assert.ok(afterZ.drift <= 3, `Reading line anchor drifted ${afterZ.drift}px (expected <= 3px)`);
  await page.keyboard.press('0');
  await page.waitForFunction(() => document.querySelector('.paper').dataset.zoom === '100');

  // 5. Lightbox modal shortcut isolation + SVG inspection
  const svgBlock = paper.locator('.svg-wrap').first();
  await svgBlock.hover();
  const scrollBeforeLb = await page.evaluate(() => window.scrollY);
  await svgBlock.locator('.visual-zoom-btn').click();
  const lightbox = page.locator('#visual-lightbox');
  await lightbox.waitFor({ state: 'visible' });
  const lbZoomBefore = await page.locator('#lightbox-zoom-label').textContent();
  await page.keyboard.press('Equal');
  const lbZoomAfter = await page.locator('#lightbox-zoom-label').textContent();
  assert.notEqual(lbZoomAfter, lbZoomBefore, 'Pressing = inside Lightbox must zoom Lightbox');
  assert.equal(await paper.getAttribute('data-zoom'), '100', 'Main page zoom must NOT change while Lightbox is open');
  assert.equal(await page.evaluate(() => window.scrollY), scrollBeforeLb, 'Main page scroll must NOT change');
  if (saveScreenshotsDir) {
    await page.screenshot({ path: join(saveScreenshotsDir, '02-lightbox-svg.png') });
  }
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'hidden' });

  // 6. Copy raw Markdown button
  await page.locator('#copy-md-btn').click();
  await page.waitForFunction(() => document.querySelector('#copy-md-btn').classList.contains('copied'));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await readFile(explainer, 'utf8'));

  // 7. Section-level hover peek on [[research-report#3. 主要指标对比（三线表）|...]] + wiki-link copy restoration
  const reportLink = paper.locator('a.wiki-link[href*="p=2"]').first();
  const copiedWiki = await page.evaluate(() => {
    const a = document.querySelector('.paper a.wiki-link[href*="p=2"]');
    const r = document.createRange();
    r.selectNode(a);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    const dt = new DataTransfer();
    a.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return dt.getData('text/plain');
  });
  assert.match(copiedWiki, /^\[\[research-report#3\. 主要指标对比（三线表）\|/);

  await reportLink.hover();
  const peek = page.locator('#link-peek');
  await peek.waitFor({ state: 'visible' });
  const peekText = await peek.textContent();
  assert.match(peekText, /§\s*3\. 主要指标对比（三线表）/, 'Hover peek should show targeted section heading');
  assert.match(peekText, /12-qubit TFIM/, 'Hover peek should show targeted section excerpt');

  // 8. Navigate to wave-interference.md -> test sandboxed iframe auto-height + Lightbox ZERO-RELOAD state preservation!
  await page.goto(server.url + '/?p=1');
  const iframe = page.locator('iframe.html-embed-frame').first();
  await iframe.waitFor();
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts', 'External HTML embed must be sandboxed without allow-same-origin');
  const frameHandle = await iframe.elementHandle();
  const childFrame = await frameHandle.contentFrame();
  await childFrame.locator('#phi').waitFor();
  await childFrame.evaluate(() => { Object.assign(document.body.style, { boxSizing: 'border-box', minHeight: '530px' }); });
  await page.waitForFunction(() => document.querySelector('.html-embed-frame').offsetHeight === 530);
  await childFrame.evaluate(() => { document.body.style.minHeight = '310px'; });
  await page.waitForFunction(() => document.querySelector('.html-embed-frame').offsetHeight === 310);
  await childFrame.locator('#phi').fill('1.25');
  await childFrame.locator('#phi').dispatchEvent('input');
  assert.equal(await childFrame.locator('#phi-val').textContent(), '1.25 π');

  const embedBox = page.locator('.html-embed').first();
  await aligned('.html-embed');
  assert.equal(await embedBox.locator('.visual-zoom-btn').textContent(), '');
  await childFrame.locator('canvas').first().dblclick();
  await lightbox.waitFor({ state: 'visible', timeout: 3000 });
  await page.locator('#lightbox-close').click();
  await embedBox.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.html-embed .visual-toolbar')).opacity === '1', null, { timeout: 3000 });
  await embedBox.locator('.visual-zoom-btn').click();
  await lightbox.waitFor({ state: 'visible' });
  assert.equal(await paper.locator('h1 a').first().evaluate((a) => {
    a.focus({ preventScroll: true });
    return a === document.activeElement;
  }), false, 'Background links must not receive focus under a promoted popover');
  // State inside sandboxed iframe must survive Lightbox open with ZERO reload!
  assert.equal(await childFrame.locator('#phi-val').textContent(), '1.25 π', 'Sandboxed iframe slider state must survive Lightbox open');
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'hidden' });
  assert.equal(await childFrame.locator('#phi-val').textContent(), '1.25 π', 'Sandboxed iframe slider state must survive Lightbox close');

  // 9. Navigate to isolated-vue-check.md -> verify isolated Vue leaves prose {{ user.name }} literal,
  //    html-live runs ONCE, plain image Lightbox shows <img> (NOT toolbar SVG!), and partial KaTeX copy restores $a^2 + b^2$!
  await page.goto(server.url + '/?p=4');
  const fullFrame = page.frameLocator('.html-page-iframe');
  await fullFrame.locator('canvas').first().dblclick({ timeout: 3000 });
  await page.locator('.html-page-stage.lightbox-promoted-widget').waitFor({ timeout: 3000 });
  await page.locator('#lightbox-close').click();
  await page.goto(server.url + '/?p=3');
  await paper.locator('#iso-btn').waitFor();
  assert.match(await paper.textContent(), /Prose literal \{\{ user\.name \}\}/, 'Isolated Vue fence must NOT compile prose {{ }}');
  await paper.locator('#iso-btn').click();
  assert.equal(await paper.locator('#iso-btn').textContent(), 'Count 2');
  assert.equal(await paper.locator('#live-counter').textContent(), '1', 'html-live script must run exactly once');

  const copyLongBlock = () => paper.locator('#md-content > p').last().evaluate((p) => {
    const range = new Range();
    range.selectNodeContents(p);
    return window.__MDP__.rangeToMarkdown(range);
  });
  assert.equal(await copyLongBlock(), longBlock, 'Raw block copy must not use 1600-character annotation excerpts');

  // Plain image Lightbox check (regression for toolbar SVG hijack)
  const imgContainer = paper.locator('[data-visual="image"]').first();
  await imgContainer.hover();
  await imgContainer.locator('.visual-zoom-btn').click();
  await lightbox.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#lightbox-content img').count(), 1, 'Image Lightbox must display the actual <img>');
  assert.equal(await page.locator('#lightbox-content svg').count(), 0, 'Image Lightbox must NEVER hijack the toolbar SVG icon');
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'hidden' });

  // The modal clone must keep the original numbering, not continue after the page.
  const numbered = paper.locator('.math-display:has(.tag)');
  assert.equal(await numbered.count(), 3);
  const mathFits = () => page.waitForFunction(() => {
    const box = document.querySelector('#lightbox-content').getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= document.documentElement.clientWidth;
  }, null, { timeout: 2500 });
  const checkTag = async (root) => {
    const gap = await root.locator('.katex-html:has(> .tag)').evaluate(el => {
      const tag = el.querySelector(':scope > .tag');
      const range = document.createRange();
      range.selectNodeContents(tag);
      return range.getBoundingClientRect().left - tag.previousElementSibling.getBoundingClientRect().right;
    });
    assert.ok(gap > 3, 'Equation number must clear the last term, gap: ' + gap);
  };
  for (const index of [0, 1, 2]) {
    const source = numbered.nth(index);
    await source.hover();
    await checkTag(source);
    const toolbar = await source.locator('.visual-toolbar').boundingBox();
    const tag = await source.locator('.tag').boundingBox();
    assert.ok(toolbar.y + toolbar.height <= tag.y);
    await source.locator('.visual-zoom-btn').click();
    await lightbox.waitFor({ state: 'visible' });
    await checkTag(lightbox);
    if (index === 1) {
      assert.equal(await lightbox.locator('.tag').textContent(), '(A.24)');
    } else {
      const counter = await lightbox.locator('.katex-display').evaluate(el => getComputedStyle(el).counterReset);
      assert.equal(counter, index === 0 ? 'katexEqnNo 0 mmlEqnNo 0' : 'katexEqnNo 1 mmlEqnNo 1');
    }
    if (index === 2) {
      await page.keyboard.press('Equal');
      await checkTag(lightbox);
      await page.setViewportSize({ width: 390, height: 844 });
      await mathFits();
      await checkTag(lightbox);
      await page.keyboard.press('0');
      await mathFits();
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await page.keyboard.press('Escape');
  }

  // Partial KaTeX selection copy (selecting ONLY inside .katex-html)
  const partialMathCopy = await page.evaluate(() => {
    const inner = document.querySelector('.paper .math-inline .katex-html .mord');
    const r = document.createRange();
    r.selectNodeContents(inner);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    const dt = new DataTransfer();
    inner.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return dt.getData('text/plain');
  });
  assert.equal(partialMathCopy, '$a^2 + b^2$', 'Partial KaTeX selection must expand atomically to raw LaTeX');

  // 10. Research report: Mermaid content-bounds unclip check, Chart height, contextual Backlinks, and in-flight typing protection!
  await page.goto(server.url + '/?p=2');
  await page.locator('.mermaid svg').waitFor({ state: 'visible' });
  const mermaidClipCheck = await page.locator('.mermaid svg').evaluate((svg) => {
    const bb = svg.getBBox();
    const vb = svg.viewBox.baseVal;
    return {
      leftOk: vb.x <= bb.x - 4,
      topOk: vb.y <= bb.y - 4,
      rightOk: vb.x + vb.width >= bb.x + bb.width + 4,
      bottomOk: vb.y + vb.height >= bb.y + bb.height + 4,
    };
  });
  assert.deepEqual(mermaidClipCheck, { leftOk: true, topOk: true, rightOk: true, bottomOk: true }, 'Mermaid viewBox must strictly contain rendered bbox with padding');
  assert.ok((await page.locator('canvas.md-chart').boundingBox()).height >= 320);
  await page.locator('.backlinks-section').waitFor({ state: 'visible' });
  assert.match(await page.locator('.backlinks-section').textContent(), /自然梯度一定更快吗/);

  if (saveScreenshotsDir) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(saveScreenshotsDir, '03-report-desktop.png'), fullPage: true });
  }

  const bounds = await page.locator('.mermaid svg').evaluate(async (svg) => {
    const figure = svg.closest('.mermaid-wrap');
    const details = document.createElement('details');
    figure.before(details);
    details.append(figure);
    const read = () => svg.getAttribute('viewBox');
    const original = read();
    for (const open of [true, false, true]) {
      await new Promise((done) => {
        details.addEventListener('toggle', done, { once: true });
        details.open = open;
      });
    }
    details.replaceWith(figure);
    return [original, read()];
  });
  assert.equal(bounds[0], bounds[1], 'Reopening details must not accumulate Mermaid padding');

  // The first/last column must clear floating panels without shifting when toggled.
  await aligned('.table-wrap, .chart-wrap, .mermaid-wrap');
  const chapter = page.locator('#toc-nav .section-expand').first();
  const subsection = page.locator('#toc-nav .outline-tree ul a').first();
  await chapter.click();
  assert.equal(await subsection.isVisible(), false);
  await chapter.press('ArrowRight');
  assert.equal(await subsection.isVisible(), true);
  assert.equal(await page.locator('#doc-preview-0 .toc-link').first().isVisible(), true);
  await page.locator('.doc-expand').first().click();
  assert.equal(await page.locator('#doc-preview-0 .toc-link').first().isVisible(), false);
  await page.locator('.doc-expand').first().click();
  assert.equal(await page.locator('#doc-preview-0 .toc-link').first().isVisible(), true);
  const table = paper.locator('.table-wrap').first();
  await page.setViewportSize({ width: 1280, height: 820 });
  await table.scrollIntoViewIfNeeded();
  const beforeRail = await table.boundingBox();
  await page.locator('#rail-toggle').click();
  const [toc, rail, wrap] = await Promise.all([
    page.locator('#toc-sidebar').boundingBox(),
    page.locator('#workspace-rail').boundingBox(),
    table.boundingBox(),
  ]);
  assert.ok(wrap.x > toc.x + toc.width && wrap.x + wrap.width < rail.x);
  assert.equal(wrap.width, beforeRail.width);
  await page.locator('#rail-close').click();
  for (const width of [390, 340]) {
    await page.setViewportSize({ width, height: 810 });
    await page.waitForFunction(() => document.querySelector('.paper').offsetWidth <= innerWidth - 24);
    assert.ok(await table.evaluate(el => {
      const box = el.getBoundingClientRect();
      const layout = el.closest('.layout');
      return box.left >= 0 && box.right <= layout.clientWidth &&
        layout.scrollWidth === layout.clientWidth &&
        (el.scrollWidth <= el.clientWidth || getComputedStyle(el).overflowX === 'auto');
    }), 'Narrow tables scroll locally, never across the canvas');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => document.querySelector('.paper').offsetWidth === 900);

  // A failed read must never authorize PUT of an empty or stale buffer.
  const drawer = page.locator('#source-drawer');
  const editor = page.locator('#source-editor-input');
  let attemptedWrite = false;
  await page.route('**/_source*', (route) => {
    if (route.request().method() === 'PUT') attemptedWrite = true;
    return route.fulfill({ status: 503, json: { error: 'test read failure' } });
  });
  await page.keyboard.press('Control+e');
  await page.locator('#source-drawer-status').filter({ hasText: '读取失败' }).waitFor();
  assert.equal(await editor.isEditable(), false);
  assert.equal(await page.locator('#source-save-btn').isEnabled(), false);
  await editor.press('Control+s');
  await page.locator('#source-close-btn').click();
  await page.unroute('**/_source*');
  assert.equal(attemptedWrite, false);

  // Source editor in-flight typing protection + Reading mode unsaved guard
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.locator('#edit-source-btn').click();
  await drawer.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('source-editor-input').value.includes('变分量子优化'));
  if (saveScreenshotsDir) {
    await page.screenshot({ path: join(saveScreenshotsDir, '04-source-drawer.png') });
  }
  const [previewBox, editorBox] = await Promise.all([paper.boundingBox(), drawer.boundingBox()]);
  assert.ok(previewBox.x + previewBox.width <= editorBox.x, 'Editor must not cover the desktop preview');
  assert.equal(await page.locator('#source-save-btn').isEnabled(), false);
  const origText = await editor.inputValue();

  // Delay PUT /_source by 200ms, type A, save, then immediately type B while save is in flight!
  await page.route('**/_source*', async (route) => {
    if (route.request().method() === 'PUT') {
      await new Promise((r) => setTimeout(r, 200));
    }
    await route.continue();
  });
  await editor.fill(origText + '\n\n<!-- PART-A -->\n');
  await page.locator('#source-save-btn').click();
  await editor.fill(origText + '\n\n<!-- PART-A -->\n<!-- PART-B -->\n');
  await page.waitForFunction(() => document.getElementById('source-drawer-status').textContent.includes('仍有新输入未保存'));
  assert.equal(await page.locator('#source-dirty-dot').isVisible(), true, 'Mid-flight typing must stay marked dirty');
  assert.match(await editor.inputValue(), /PART-B/, 'Mid-flight typing must NOT be wiped');
  assert.match(await readFile(report, 'utf8'), /PART-A/);

  // Attempting to switch to Reading Mode while dirty must prompt confirm and cancel cleanly when dismissed!
  let prompted = false;
  page.once('dialog', async (dialog) => { prompted = true; await dialog.dismiss(); });
  await page.locator('#reading-mode').click();
  assert.equal(prompted, true, 'Switching to Reading Mode while dirty must prompt confirmation');
  assert.equal(await drawer.isVisible(), true, 'Declining discard must keep source drawer open');
  assert.match(await editor.inputValue(), /PART-B/);
  await page.unroute('**/_source*');

  // Now save PART-B cleanly and wait for reload!
  await Promise.all([page.waitForEvent('load'), page.locator('#source-save-btn').click()]);
  await page.waitForFunction(() => !document.body.classList.contains('source-editor-dirty') && document.getElementById('source-editor-input').value.includes('PART-B'));
  assert.match(await readFile(report, 'utf8'), /PART-B/);

  // 11. Standalone 100% offline export: delete original source directory & close server, then verify everything works + zero Chart leak!
  const standaloneOut = join(temp, 'offline-bundle.html');
  const warnings = [];
  await exportStandaloneHtml([wave, explainer, report, isolatedDoc], standaloneOut, { root: examplesDir, warnings });
  assert.deepEqual(warnings, []);
  await page.goto('about:blank'); // End live SSE and polling before checking for offline requests.
  await server.close();
  server = null;
  await rm(examplesDir, { recursive: true, force: true });

  // Cold-start a non-first Vue page: a second render would unmount and blank its root.
  await page.goto(pathToFileURL(standaloneOut).href + '#p=1');
  await paper.locator('h1').waitFor();
  const offSlider = paper.locator('input[type="range"]').first();
  await offSlider.fill('0.24');
  await offSlider.dispatchEvent('input');
  await page.waitForFunction(() => document.querySelector('.paper').textContent.includes('0.24'));

  // Navigate to report -> back -> report and verify Chart instances don't leak AND anchor doesn't drift offscreen!
  await paper.locator('a.wiki-link[href*="#p=2"]').first().click();
  await page.locator('.mermaid svg').waitFor({ state: 'visible' });
  await page.waitForTimeout(150);
  const headingTop = await page.locator('[id="3-主要指标对比三线表"]').evaluate((el) => el.getBoundingClientRect().top);
  assert.ok(headingTop >= 30 && headingTop < 260, `Target anchor should be cleanly visible after Mermaid settles (got ${headingTop}px)`);
  assert.equal(await page.evaluate(() => Object.keys(window.Chart.instances).length), 1);

  await page.locator('a.page-step[data-step="-1"]').click(); // Vue page
  assert.equal(await page.evaluate(() => Object.keys(window.Chart.instances).length), 0, 'Chart instances must be destroyed on leaving page');
  await page.locator('a.page-step[data-step="1"]').click(); // back to report
  await page.locator('canvas.md-chart').waitFor();
  assert.equal(await page.evaluate(() => Object.keys(window.Chart.instances).length), 1, 'No Chart leak after repeated page switches');

  await page.locator('a.page-step[data-step="1"]').click(); // isolated-vue-check
  await page.locator('#iso-btn').waitFor();
  assert.equal(await page.locator('#live-counter').textContent(), '1', 'Standalone swapped html-live script runs exactly once');

  assert.equal(await copyLongBlock(), longBlock);
  await page.locator('a.doc-title[data-page-idx="0"]').click();
  const offlineFrame = page.frameLocator('iframe.html-embed-frame');
  await offlineFrame.locator('#phi').fill('1.25');
  assert.equal(await offlineFrame.locator('#phi-val').textContent(), '1.25 π');
  assert.deepEqual(errors, []);
  console.log('Browser canvas passed ALL 11 acceptance gates cleanly.');
} finally {
  await browser?.close();
  await server?.close().catch(() => {});
  await rm(temp, { recursive: true, force: true });
}
