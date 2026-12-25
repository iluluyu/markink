import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { startPreviewServer } from "../src/preview.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Resolve Playwright from env or local node_modules
let chromium;
const envMod = process.env.MARKDOWN_PLAYWRIGHT_MODULE || process.env.MARKVU_PLAYWRIGHT_MODULE || process.env.MARKV_PLAYWRIGHT_MODULE;
if (envMod) {
  ({ chromium } = await import(pathToFileURL(resolve(envMod)).href));
} else {
  for (const base of [root, resolve(root, "../stylus/skills/design"), resolve(root, "../stylus/skills/slides/agents/gen-pptx")]) {
    try {
      ({ chromium } = createRequire(join(base, "package.json"))("playwright"));
      break;
    } catch {}
  }
}
if (!chromium) throw new Error("Playwright not found in local environment.");
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (existsSync("/usr/sbin/chromium") ? "/usr/sbin/chromium" : undefined);

const dir = await mkdtemp(join(tmpdir(), "markvu-theme-browser-"));
const outDir = resolve(root, "artifacts/theme-check");
await mkdir(outDir, { recursive: true });

try {
  const sampleMd = join(dir, "showcase.md");
  await writeFile(sampleMd, `# MarkVu Visual Canvas

> [!SUMMARY]
> Content-first Apple-minimal canvas with adaptive **Light & Dark Mode**, build-time KaTeX, live Vue 3 SFC widgets, Mermaid, and Chart.js.

## 1. Mathematics & Booktabs

Inline math $\\nabla \\mathcal{L}(\\theta) = \\frac{1}{N} \\sum_{i=1}^N g_i$ and display equation:

$$
\\mathcal{F}(x) = \\int_{-\\infty}^{\\infty} f(t) e^{-2\\pi i x t}\\,dt
$$

| Method | Latency (ms) | Memory (MB) | Notes |
|---|---:|---:|---|
| Baseline | 142.4 | 191.0 | Full rebuild |
| MarkVu Cache | 4.8 | 34.2 | Incremental + gzip |

## 2. Syntax Highlighting

\`\`\`ts
export function computeScale(zoom: number): number {
  return Math.max(0.6, Math.min(2.5, zoom / 100));
}
\`\`\`

## 3. Flowchart (Mermaid)

\`\`\`mermaid
graph LR
  A[Markdown + Vue] --> B[Incremental Cache]
  B --> C[Apple Light / Dark Canvas]
  C --> D[Git Review History]
\`\`\`

## 4. Chart (Chart.js)

\`\`\`chart
{
  "type": "bar",
  "options": { "scales": { "x": { "ticks": { "color": "#437cbc" } } } },
  "data": {
    "labels": ["Cold Start", "Incremental Edit", "Asset Reload"],
    "datasets": [{
      "label": "Latency (ms)",
      "data": [48, 5, 2],
      "backgroundColor": ["#409cff", "#34d399", "#a78bfa"]
    }]
  }
}
\`\`\`
`, "utf8");

  const server = await startPreviewServer([sampleMd], { port: 0, theme: "light" });
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(server.url, { waitUntil: "load" });
    await page.waitForSelector(".mermaid svg");

    // Verify light theme defaults
    const lightState = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      pref: document.documentElement.dataset.themePref,
      paperBg: getComputedStyle(document.querySelector(".paper")).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      textColor: getComputedStyle(document.body).color,
      mermaidSvgCount: document.querySelectorAll(".mermaid svg").length,
      chartCount: document.querySelectorAll("canvas.md-chart").length,
    }));
    assert.equal(lightState.theme, "light");
    assert.equal(lightState.paperBg, "rgb(255, 255, 255)");
    assert.equal(lightState.mermaidSvgCount, 1);
    assert.equal(lightState.chartCount, 1);

    await page.screenshot({ path: join(outDir, "markvu-light.png"), fullPage: false });

    // Click toolbar theme toggle -> switches to dark mode live
    await page.click("#theme-toggle-btn");
    await page.waitForFunction(() => /#233146|rgb\(35, 49, 70\)/.test(document.querySelector(".mermaid svg")?.outerHTML));

    const darkState = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      pref: document.documentElement.dataset.themePref,
      saved: localStorage.getItem("markvu-theme"),
      paperBg: getComputedStyle(document.querySelector(".paper")).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      textColor: getComputedStyle(document.body).color,
      codeBg: getComputedStyle(document.querySelector(".code-block")).backgroundColor,
      mermaidSvgCount: document.querySelectorAll(".mermaid svg").length,
      mermaidHtml: document.querySelector(".mermaid svg")?.outerHTML || "",
    }));
    assert.equal(darkState.theme, "dark");
    assert.equal(darkState.pref, "dark");
    assert.equal(darkState.saved, "dark");
    assert.equal(darkState.paperBg, "rgb(28, 28, 31)");
    assert.equal(darkState.bodyBg, "rgb(20, 20, 22)");
    assert.equal(darkState.mermaidSvgCount, 1);
    assert.ok(darkState.mermaidHtml.includes("#233146") || darkState.mermaidHtml.includes("rgb(35, 49, 70)"),
      "Expected Mermaid diagram to re-render with dark palette");

    await page.screenshot({ path: join(outDir, "markvu-dark.png"), fullPage: false });

    assert.equal(await page.evaluate(() => Chart.getChart(document.querySelector("canvas.md-chart")).options.scales.x.ticks.color), "#437cbc");
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.locator(".paper").first().evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    await page.emulateMedia({ media: "screen" });

    // Test keyboard shortcut 'd' switches back to light
    await page.keyboard.press("d");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");

    // Test segmented control in '...' popover sets dark and persists across reload
    await page.click("#help-btn");
    await page.click('[data-theme-choice="dark"]');
    await page.reload({ waitUntil: "load" });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");

    assert.deepEqual(errors, []);
    console.log("browser-theme PASS", { lightBg: lightState.paperBg, darkBg: darkState.paperBg });
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
