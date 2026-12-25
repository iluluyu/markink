import { existsSync, readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBacklinksSection,
  buildReviewRail,
  buildSourceDrawer,
  documentPicker,
  documentsContent,
  outlineTree,
  safeJson,
  workspaceCss,
} from "./workspace.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

// Resolve dependency package directories via Node's ESM resolver so assets work
// across nested (npm -g), hoisted (npx / local npm / yarn / bun), and pnpm layouts.
function resolvePackageDir(pkgName) {
  const entryPath = fileURLToPath(import.meta.resolve(pkgName));
  let dir = dirname(entryPath);
  while (true) {
    const pkgJson = resolve(dir, "package.json");
    if (existsSync(pkgJson)) {
      try {
        if (JSON.parse(readFileSync(pkgJson, "utf8")).name === pkgName) return dir;
      } catch {}
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`Cannot locate installed package directory for "${pkgName}".`);
    }
    dir = parent;
  }
}

const KATEX_DIR = resolvePackageDir("katex");
const HLJS_DIR = resolvePackageDir("highlight.js");
const MERMAID_DIR = resolvePackageDir("mermaid");
const CHARTJS_DIR = resolvePackageDir("chart.js");
const VUE_DIR = resolvePackageDir("vue");

const CLIENT_FILES = [
  "theme.js",
  "canvas.js",
  "clipboard.js",
  "lightbox.js",
  "visuals.js",
  "source-editor.js",
  "navigation.js",
];

export const ASSET_PATHS = {
  katexCss: resolve(KATEX_DIR, "dist/katex.min.css"),
  katexJs: resolve(KATEX_DIR, "dist/katex.min.js"),
  katexFontsDir: resolve(KATEX_DIR, "dist/fonts"),
  hljsCss: resolve(HLJS_DIR, "styles/github.min.css"),
  hljsDarkCss: resolve(HLJS_DIR, "styles/github-dark.min.css"),
  mermaidJs: resolve(MERMAID_DIR, "dist/mermaid.min.js"),
  chartJs: resolve(CHARTJS_DIR, "dist/chart.umd.min.js"),
  vueJs: resolve(VUE_DIR, "dist/vue.global.prod.js"),
  canvasCss: resolve(SCRIPTS_DIR, "canvas.css"),
  clientDir: resolve(SCRIPTS_DIR, "client"),
  clientFiles: CLIENT_FILES,
};

let cachedInlineKatexCss = null;
let cachedCombinedHljsCss = null;
let cachedCanvasCss = null;

export async function getCombinedHljsCss() {
  if (cachedCombinedHljsCss) return cachedCombinedHljsCss;
  const [light, dark] = await Promise.all([
    readFile(ASSET_PATHS.hljsCss, "utf8"),
    readFile(ASSET_PATHS.hljsDarkCss, "utf8"),
  ]);
  cachedCombinedHljsCss = `${light}\n@media screen {\nhtml[data-theme="dark"] {\n${dark}\n}\n}\n`;
  return cachedCombinedHljsCss;
}

async function getCanvasCss() {
  if (cachedCanvasCss) return cachedCanvasCss;
  cachedCanvasCss = await readFile(ASSET_PATHS.canvasCss, "utf8");
  return cachedCanvasCss;
}

export async function getInlinedKatexCss() {
  if (cachedInlineKatexCss) return cachedInlineKatexCss;
  let css = await readFile(ASSET_PATHS.katexCss, "utf8");
  const fontFiles = await readdir(ASSET_PATHS.katexFontsDir);
  const woff2Map = new Map();

  for (const name of fontFiles) {
    if (!name.endsWith(".woff2")) continue;
    const data = await readFile(resolve(ASSET_PATHS.katexFontsDir, name));
    woff2Map.set(name, `data:font/woff2;base64,${data.toString("base64")}`);
  }

  css = css.replace(/src:([^;}]+)([;}])/g, (_full, sources, endChar) => {
    const woff2Match = sources.match(/url\((?:fonts\/)?([^)]+\.woff2)\)\s*format\(["']woff2["']\)/);
    if (!woff2Match) return `src:${sources}${endChar}`;
    const fileName = woff2Match[1];
    const dataUri = woff2Map.get(fileName);
    if (!dataUri) return `src:${sources}${endChar}`;
    return `src:url("${dataUri}") format("woff2")${endChar}`;
  });

  cachedInlineKatexCss = css;
  return css;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function safeInlineScript(js) {
  return js.replace(/<\/script/gi, "<\\/script");
}

function islandIcon(path) {
  return `<svg class="island-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
}

function buildSidebar(toc, docs) {
  if (!docs && !toc.length) return "";
  return `<aside class="toc-sidebar" id="toc-sidebar" aria-label="文档导航">
    <div class="toc-header">
      <span class="toc-title">目录</span>
      <div class="toc-header-actions">
        ${docs ? `<button class="toc-close-btn" id="toc-collapse-all" type="button" aria-label="全部折叠" title="全部折叠"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5 8 3.5l3.5 3M4.5 9.5 8 12.5l3.5-3"/></svg></button>` : ""}
        <button class="toc-close-btn" id="toc-close-btn" type="button" aria-label="收起目录" title="收起目录 (t)">✕</button>
      </div>
    </div>
    <div class="toc-scroll">
      ${docs ? `<nav id="documents-list" aria-label="所有文档">${docs}</nav>`
        : `<nav class="toc-nav" id="toc-nav" aria-label="目录">${outlineTree(toc)}</nav>`}
    </div>
    <div class="toc-resize-handle" id="toc-resize-handle" role="separator" aria-orientation="vertical" aria-label="调整目录宽度" title="拖动调整目录宽度 · 双击重置" tabindex="0"></div>
  </aside>`;
}

function runtimePageEntry(p) {
  return {
    title: p.title,
    path: p.path || "",
    excerpt: p.excerpt || "",
    headings: (p.toc || []).slice(0, 5).map((h) => h.text),
    toc: (p.toc || []).map((h) => ({ level: h.level, id: h.id, text: h.text })),
    links: p.links || [],
    backlinks: p.backlinks || [],
    sections: p.sections || {},
    isHtmlPage: Boolean(p.isHtmlPage),
    needsVueRuntime: Boolean(p.needsVueRuntime ?? p.hasVue),
    hasDocumentVue: Boolean(p.hasDocumentVue),
    hasVueIslands: Boolean(p.hasVueIslands),
    hasVue: Boolean(p.needsVueRuntime ?? p.hasVue),
    hasReactiveKatex: Boolean(p.hasReactiveKatex),
    vueSetup: p.vueSetup || null,
    pageStyles: p.pageStyles || [],
    rawSource: p.rawSource ?? "",
    // Annotation snippets are capped at 1600 characters. Copy from the full source instead.
    blockLines: p.blocks?.map(({ start, end }) => [start - 1, end]),
  };
}

export function buildLivePagePayload(pages, activeIndex = 0) {
  const currentIdx = Math.max(0, Math.min(activeIndex, pages.length - 1));
  const current = pages[currentIdx];
  const hrefFor = (index) => `/?p=${index}`;
  return {
    index: currentIdx,
    totalPages: pages.length,
    title: current.title,
    doc: current.doc || "",
    revision: current.revision || "",
    html: current.html,
    backlinksHtml: buildBacklinksSection(current.backlinks, hrefFor),
    meta: runtimePageEntry(current),
    reviewData: current.doc ? { doc: current.doc, revision: current.revision, blocks: current.blocks } : null,
    needs: {
      vue: Boolean(current.needsVueRuntime ?? current.hasVue),
      katexJs: Boolean(current.hasReactiveKatex),
      mermaid: Boolean(current.hasMermaid),
      chart: Boolean(current.hasChart),
    },
    links: pages.map((p) => p.links || []),
  };
}

export async function buildHtmlDocument(input, opts = {}) {
  const { standalone = false, liveReload = false, activeIndex = 0 } = opts;
  const defaultTheme = ["auto", "light", "dark"].includes(opts.theme) ? opts.theme : "auto";

  const pages = Array.isArray(input.pages) ? input.pages : [input];
  const currentIdx = Math.max(0, Math.min(activeIndex, pages.length - 1));
  const current = pages[currentIdx];
  const isMulti = pages.length > 1;
  const anyMermaid = pages.some((p) => p.hasMermaid);
  const anyChart = pages.some((p) => p.hasChart);
  const anyVue = pages.some((p) => p.needsVueRuntime ?? p.hasVue);
  const anyReactiveKatex = pages.some((p) => p.hasReactiveKatex);
  const currentNeedsVue = Boolean(current.needsVueRuntime ?? current.hasVue);

  let headStyles = "";
  let bodyScripts = "";

  if (standalone) {
    const [katexCss, hljsCss] = await Promise.all([getInlinedKatexCss(), getCombinedHljsCss()]);
    headStyles += `<style data-asset="katex">\n${katexCss}\n</style>\n<style data-asset="hljs">\n${hljsCss}\n</style>\n`;

    if (anyVue) {
      const vueJs = await readFile(ASSET_PATHS.vueJs, "utf8");
      bodyScripts += `<script data-asset="vue">\n${safeInlineScript(vueJs)}\n</script>\n`;
    }
    if (anyReactiveKatex) {
      const katexJs = await readFile(ASSET_PATHS.katexJs, "utf8");
      bodyScripts += `<script data-asset="katex-js">\n${safeInlineScript(katexJs)}\n</script>\n`;
    }
    if (anyMermaid) {
      const mermaidJs = await readFile(ASSET_PATHS.mermaidJs, "utf8");
      bodyScripts += `<script data-asset="mermaid">\n${safeInlineScript(mermaidJs)}\n</script>\n`;
    }
    if (anyChart) {
      const chartJs = await readFile(ASSET_PATHS.chartJs, "utf8");
      bodyScripts += `<script data-asset="chartjs">\n${safeInlineScript(chartJs)}\n</script>\n`;
    }
  } else {
    headStyles += `<link rel="stylesheet" href="/_preview-assets/katex/katex.min.css">\n`;
    headStyles += `<link rel="stylesheet" href="/_preview-assets/hljs.css">\n`;
    if (currentNeedsVue) {
      bodyScripts += `<script src="/_preview-assets/vue.global.prod.js"></script>\n`;
    }
    if (current.hasReactiveKatex) {
      bodyScripts += `<script src="/_preview-assets/katex/katex.min.js"></script>\n`;
    }
    if (current.hasMermaid) {
      bodyScripts += `<script src="/_preview-assets/mermaid.min.js"></script>\n`;
    }
    if (current.hasChart) {
      bodyScripts += `<script src="/_preview-assets/chart.umd.min.js"></script>\n`;
    }
  }

  const hrefFor = (index) => (standalone ? `#p=${index}` : `/?p=${index}`);
  const sidebarHtml = buildSidebar(current.toc, isMulti ? documentsContent(pages, currentIdx, hrefFor) : "");
  const hasSidebar = Boolean(sidebarHtml);
  const reviewShell = !standalone && liveReload && pages.some((p) => Boolean(p.doc));
  const review = reviewShell && Boolean(current.doc);
  const railHtml = reviewShell ? buildReviewRail(current) : "";
  const sourceDrawerHtml = reviewShell ? buildSourceDrawer(current) : "";
  const workspace = isMulti || reviewShell;
  const backlinksHtml = buildBacklinksSection(current.backlinks, hrefFor);

  const titleHtml = isMulti
    ? documentPicker(pages, currentIdx, hrefFor)
    : `<span class="topbar-title" id="topbar-title">${escapeHtml(current.title)}</span>`;

  const pagerHtml = isMulti
    ? `<nav class="page-stepper" aria-label="顺序阅读">
    ${[-1, 1]
      .map((step) => {
        const target = currentIdx + step;
        const label = step < 0 ? "上一篇" : "下一篇";
        const enabled = Boolean(pages[target]);
        return `<a class="page-step" data-step="${step}"${enabled ? ` href="${hrefFor(target)}"` : ' role="link" aria-disabled="true"'} aria-label="${label}" title="${escapeHtml(enabled ? pages[target].title : label)}"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${step < 0 ? "m7.5 2.5-3.5 3.5 3.5 3.5" : "m4.5 2.5 3.5 3.5-3.5 3.5"}"/></svg></a>`;
      })
      .join(`<span id="page-indicator" aria-live="polite" aria-atomic="true">${currentIdx + 1}/${pages.length}</span>`)}
  </nav>`
    : "";

  // Note: No O(N^2) documents-tpl in standalone; client renders sidebar relations from single __MD_PAGES__ index!
  const standaloneTemplates =
    standalone && isMulti
      ? pages
          .map(
            (p, i) =>
              `<template data-page-tpl="${i}">${p.html}</template>\n<template data-backlinks-tpl="${i}">${buildBacklinksSection(p.backlinks, hrefFor)}</template>`
          )
          .join("\n")
      : "";

  const bootScript = `<script>window.__MD_BOOT__=${safeJson({
    activeIndex: currentIdx,
    totalPages: pages.length,
    standalone,
    doc: current.doc || "",
    revision: current.revision || "",
    defaultTheme,
  })};${
    standalone && isMulti
      ? `window.__MD_PAGES__=${safeJson(pages.map(runtimePageEntry))};`
      : `window.__MD_CURRENT__=${safeJson(runtimePageEntry(current))};${
          isMulti
            ? `window.__MD_DOCS__=${safeJson(
                pages.map((p) => ({
                  title: p.title,
                  path: p.path || "",
                  excerpt: p.excerpt || "",
                  headings: (p.toc || []).slice(0, 5).map((h) => h.text),
                  links: p.links || [],
                  sections: p.sections || {},
                }))
              )};`
            : ""
        }`
  }</script>\n`;

  const clientModules = standalone ? CLIENT_FILES.filter((f) => f !== "source-editor.js") : CLIENT_FILES;
  let clientScriptsHtml = "";
  if (standalone) {
    const sources = await Promise.all(clientModules.map((name) => readFile(resolve(ASSET_PATHS.clientDir, name), "utf8")));
    clientScriptsHtml = `<script data-asset="client">\n${safeInlineScript(sources.join("\n"))}\n</script>\n`;
  } else {
    clientScriptsHtml = clientModules.map((name) => `<script src="/_preview-assets/client/${name}"></script>`).join("\n") + "\n";
  }

  const liveReloadScript = liveReload
    ? `<script>
(function () {
  var scrollKey = function () { return "md-preview-scroll:" + location.pathname + location.search; };
  var initialKey = scrollKey();
  var saved = sessionStorage.getItem(initialKey);
  if (saved !== null) {
    window.scrollTo(0, Number(saved));
    sessionStorage.removeItem(initialKey);
  }
  var es = new EventSource("/_events");
  var opened = false;
  es.addEventListener("open", function () {
    if (opened) document.dispatchEvent(new CustomEvent("preview:sse-open"));
    opened = true;
  });
  es.addEventListener("annotations", function (ev) {
    var detail = {};
    try { detail = JSON.parse(ev.data || "{}"); } catch (_) {}
    document.dispatchEvent(new CustomEvent("preview:annotations", { detail: detail }));
  });
  es.addEventListener("reload", function () {
    if (window.__MDP__ && window.__MDP__.isSourceBusy && window.__MDP__.isSourceBusy()) {
      if (window.__MDP__.markSourcePendingReload) window.__MDP__.markSourcePendingReload();
      return;
    }
    if (document.body.matches('.review-has-draft, .review-editing, .review-picking, .review-inking')) {
      var status = document.getElementById('review-status');
      if (status) status.textContent = '源文已更新。可先保留草稿，刷新后重新选取位置。';
      return;
    }
    sessionStorage.setItem(scrollKey(), String(window.scrollY));
    location.reload();
  });
})();
</script>\n`
    : "";

  const canvasCss = await getCanvasCss();
  const themeBootScript = `<script>(function(){var d=${safeJson(defaultTheme)},k="markink-theme",p=d;try{var s=localStorage.getItem(k);if(s==="auto"||s==="light"||s==="dark")p=s;}catch(_){}var dark=p==="dark"||(p==="auto"&&window.matchMedia&&matchMedia("(prefers-color-scheme:dark)").matches);var r=document.documentElement;r.dataset.themePref=p;r.dataset.theme=dark?"dark":"light";})();</script>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(current.title)}</title>
${themeBootScript}
${headStyles}<style>
${canvasCss}
${workspace ? await workspaceCss : ""}
${opts.paperPicker?.css || ""}
</style>
</head>
<body>
  <div class="reading-progress" aria-hidden="true"><div class="reading-progress-bar" id="reading-progress-bar"></div></div>
  <header class="preview-islands">
    <div class="preview-island preview-island-left" role="group" aria-label="文档导航">
      ${opts.paperPicker?.html || ""}
      ${hasSidebar ? `<button class="icon-btn" id="toc-toggle-btn" type="button" title="切换导航 (t)" aria-label="目录" aria-controls="toc-sidebar">${islandIcon("M7 5h10M7 10h10M7 15h10M3 5h.5M3 10h.5M3 15h.5")}<span class="btn-label">目录</span></button>` : ""}
      ${titleHtml}
    </div>
    <div class="preview-island preview-island-right" role="group" aria-label="阅读与审阅工具">
      ${pagerHtml}
      <button type="button" class="icon-btn" id="copy-md-btn" title="复制原始 Markdown 文档" aria-label="复制 Markdown">${islandIcon("M7 7h8v10H7zM5 13H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v1")}<span class="btn-label">复制 MD</span></button>
      ${railHtml ? `<button type="button" class="icon-btn" id="review-pen" title="绘图工具 / Drawing tools" aria-label="绘图" aria-pressed="false"${review ? "" : " hidden"}>${islandIcon("m4 13 9-9 3 3-9 9-4 1 1-4Zm7-7 3 3")}<span class="btn-label">绘图</span></button>
      <button type="button" class="icon-btn" id="rail-toggle" aria-controls="workspace-rail" aria-label="批注" title="批注"${review ? "" : " hidden"}>${islandIcon("M16.5 13H8l-4.5 3V5h13zM7 8h6m-6 2.5h4")}<span class="btn-label">批注</span><span class="rail-badge" id="rail-badge" aria-hidden="true"></span></button>
      <button type="button" class="icon-btn" id="reading-mode" title="阅读 / 审阅模式 · Reading / Review (R)" aria-label="阅读" aria-pressed="false"${review ? "" : " hidden"}>${islandIcon("M10 5.5C8 4 5 4 2.5 4.5v10c2.5-.5 5.5-.5 7.5 1 2-1.5 5-1.5 7.5-1v-10C15 4 12 4 10 5.5v10")}<span class="btn-label">阅读</span></button>` : ""}
      <button type="button" class="icon-btn theme-icon-btn" id="theme-toggle-btn" title="切换深色外观 (D)" aria-label="切换深色外观" aria-pressed="false"><svg class="theme-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15.6 12.4A5.8 5.8 0 0 1 7.6 4.4a6 6 0 1 0 8 8Z"/></svg></button>
      <button class="icon-btn" id="help-btn" type="button" aria-label="更多操作" title="更多操作" aria-expanded="false" aria-controls="shortcuts-popover">···</button>
      <div class="shortcuts-popover" id="shortcuts-popover">
        ${reviewShell ? `<button class="icon-btn menu-action-btn" id="edit-source-btn" type="button"${review ? "" : " hidden"}><span>编辑源码</span><kbd>⌘E</kbd></button>` : ""}
        <button class="icon-btn menu-action-btn" id="print-btn" type="button"><span>打印 / PDF</span></button>
        <div class="theme-switcher" role="group" aria-label="外观主题">
          <button class="icon-btn" type="button" data-theme-choice="auto" aria-pressed="false">自动</button>
          <button class="icon-btn" type="button" data-theme-choice="light" aria-pressed="false">浅色</button>
          <button class="icon-btn" type="button" data-theme-choice="dark" aria-pressed="false">深色</button>
        </div>
        <div class="preview-zoom" role="group" aria-label="正文缩放">
          <button class="icon-btn" id="preview-zoom-out" type="button" aria-label="缩小">−</button>
          <button class="icon-btn" id="preview-zoom-reset" type="button" title="重置缩放 (0)" aria-live="polite">100%</button>
          <button class="icon-btn" id="preview-zoom-in" type="button" aria-label="放大">+</button>
        </div>
        <div class="shortcuts-title">快捷键</div>
        <div class="shortcuts-list">
          ${hasSidebar ? "<kbd>t</kbd><span>展开 / 收起目录</span>" : ""}
          <span><kbd>j</kbd> / <kbd>k</kbd></span><span>向下 / 向上滚动</span>
          <span><kbd>g</kbd> / <kbd>G</kbd></span><span>回到顶部 / 跳到底部</span>
          ${isMulti ? "<span><kbd>[</kbd> / <kbd>]</kbd></span><span>上一页 / 下一页</span>" : ""}
          <span><kbd>-</kbd> / <kbd>=</kbd> / <kbd>0</kbd></span><span>画布缩放（锁宽锁锚点）</span>
          <span><kbd>Space</kbd>+拖动</span><span>平移画布</span>
          <kbd>d</kbd><span>切换深色 / 浅色外观</span>
          ${review ? "<kbd>⌘E</kbd><span>源码编辑抽屉</span><kbd>r</kbd><span>切换阅读 / 审阅</span><kbd>P</kbd><span>铅笔</span><kbd>Shift+P</kbd><span>钢笔 · Enter 完成</span><kbd>E</kbd><span>橡皮擦</span>" : ""}
          <kbd>?</kbd><span>显示 / 关闭此面板</span>
        </div>
      </div>
    </div>
  </header>
  ${sidebarHtml}
  ${railHtml}
  ${sourceDrawerHtml}
  <main class="layout${workspace ? " workspace-layout" : ""}${reviewShell ? " workspace-live" : ""}">
    <div class="canvas-stage" id="canvas-stage">
      <article class="paper${current.isHtmlPage ? " paper-html-page" : ""}">
        <div class="md-content" id="md-content">${current.html}</div>
        <div id="backlinks-container">${backlinksHtml}</div>
      </article>
    </div>
  </main>
  <div class="visual-lightbox" id="visual-lightbox" popover="manual" role="dialog" aria-modal="true" aria-label="独立画布检视" hidden>
    <div class="lightbox-stage" id="lightbox-stage" tabindex="-1">
      <div class="lightbox-content" id="lightbox-content"></div>
    </div>
  </div>
  <div class="lightbox-pan-shield" id="lightbox-pan-shield" popover="manual" hidden></div>
  <div class="lightbox-bar" id="lightbox-bar" popover="manual" role="toolbar" aria-label="画布缩放控制" hidden>
    <button type="button" class="icon-btn" id="lightbox-zoom-out" aria-label="缩小">−</button>
    <span id="lightbox-zoom-label">100%</span>
    <button type="button" class="icon-btn" id="lightbox-zoom-in" aria-label="放大">+</button>
    <button type="button" class="icon-btn" id="lightbox-fit">适应</button>
    <button type="button" class="icon-btn" id="lightbox-mode-btn" aria-pressed="false" hidden>交互中</button>
    <span class="lightbox-sep" aria-hidden="true"></span>
    <button type="button" class="icon-btn" id="lightbox-close" title="关闭 (Esc)">关闭</button>
  </div>
  <div class="link-peek" id="link-peek" role="tooltip" hidden></div>
  <div class="selection-bar" id="copy-float-bar" hidden><button type="button" id="copy-float-md" aria-label="复制所选 Markdown" title="复制为 Markdown"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="2.5" width="8.5" height="10" rx="1.5"/><path d="M3 5.5v7.5a1 1 0 0 0 1 1h6.5"/></svg><span>MD</span></button><span class="selection-bar-sep" aria-hidden="true"></span><button type="button" id="copy-float-text" aria-label="复制纯文本" title="复制纯文本"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M3 8h8M3 11.5h6"/></svg><span>复制</span></button></div>
  ${reviewShell ? `<div class="selection-bar" id="selection-bar" hidden><button type="button" id="quote-shortcut" aria-label="批注选区" aria-controls="review-draft" title="批注选区"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" aria-hidden="true"><path d="M2.5 2.5h11v8h-6l-3 3v-3h-2z"/></svg><span>批注</span></button><span class="selection-bar-sep" aria-hidden="true"></span><button type="button" id="copy-selection-md" aria-label="复制所选 Markdown" title="复制为 Markdown"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="2.5" width="8.5" height="10" rx="1.5"/><path d="M3 5.5v7.5a1 1 0 0 0 1 1h6.5"/></svg><span>MD</span></button><span class="selection-bar-sep" aria-hidden="true"></span><button type="button" id="copy-selection-text" aria-label="复制纯文本" title="复制纯文本"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M3 8h8M3 11.5h6"/></svg><span>复制</span></button></div>` : ""}
${standaloneTemplates}${bootScript}${bodyScripts}${clientScriptsHtml}${reviewShell ? '<script type="module" src="/_preview-assets/review-client.js"></script>\n' : ""}${liveReloadScript}
</body>
</html>
`;
}
