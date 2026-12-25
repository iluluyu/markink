import { readFile } from 'node:fs/promises';

export const workspaceCss = readFile(new URL('./workspace.css', import.meta.url), 'utf8');
export const reviewClient = new URL('./review-client.js', import.meta.url);
export const safeJson = (value) => JSON.stringify(value)
  .replaceAll('<', '\\u003c')
  .replaceAll('\u2028', '\\u2028')
  .replaceAll('\u2029', '\\u2029');
export const escapeHtml = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function documentPicker(pages, index, hrefFor) {
  const titles = new Set();
  const duplicates = new Set();
  for (const { title } of pages) {
    if (titles.has(title)) duplicates.add(title);
    titles.add(title);
  }
  return `<div class="doc-picker" id="doc-picker">
    <button class="doc-picker-trigger" id="doc-picker-trigger" type="button" aria-label="切换文档：${escapeHtml(pages[index].title)}" aria-expanded="false" aria-controls="doc-picker-panel">
      <span class="topbar-title" id="topbar-title">${escapeHtml(pages[index].title)}</span>
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg>
    </button>
    <section class="doc-picker-panel" id="doc-picker-panel" aria-label="切换文档" hidden>
      <label class="doc-picker-search"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="6.75" cy="6.75" r="4.25"/><path d="m10 10 3 3"/></svg>
        <input id="doc-picker-query" type="search" aria-label="搜索文档标题或路径" placeholder="搜索文档" autocomplete="off">
      </label>
      <nav class="doc-picker-list" aria-label="所有文档">
        ${pages.map((page, i) => `<a href="${hrefFor(i)}" data-page-idx="${i}" data-picker-key="${escapeHtml([page.title, page.path || ''].join(' ').toLowerCase())}"${i === index ? ' aria-current="page"' : ''} title="${escapeHtml(page.path || page.title)}">
          <span>${escapeHtml(page.title)}${duplicates.has(page.title) && page.path ? `<small>${escapeHtml(page.path)}</small>` : ''}</span>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m3.5 8 3 3 6-6"/></svg>
        </a>`).join('')}
      </nav>
      <p class="rail-hint doc-picker-empty" role="status" hidden>未找到匹配文档。</p>
    </section>
  </div>`;
}

function disclosure(id, label, open, kind) {
  return `<button class="tree-toggle ${kind}" type="button" aria-expanded="${open}" aria-controls="${id}" aria-label="${escapeHtml(label)}"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 2.5 3.5 3.5-3.5 3.5"/></svg></button>`;
}

// Use the nearest shallower heading as parent, even when the author skips levels.
export function outlineTree(toc, index = null, href = '') {
  const root = { level: 0, children: [] };
  const stack = [root];
  for (const [n, heading] of toc.entries()) {
    while (stack.length > 1 && stack.at(-1).level >= heading.level) stack.pop();
    const node = { ...heading, n, children: [] };
    stack.at(-1).children.push(node);
    stack.push(node);
  }
  const render = (nodes) => nodes.map(({ n, id, text, html, children }) => {
    const group = `outline-${index ?? 'single'}-${n}`;
    const branch = children.length > 0;
    return `<li><div class="tree-heading">
      ${branch ? disclosure(group, '子章节 ' + text, true, 'section-expand') : ''}
      <a class="toc-link" data-target="${escapeHtml(id)}" href="${href}#${encodeURIComponent(id)}"${index == null ? '' : ` data-page-idx="${index}"`}>${html || escapeHtml(text)}</a>
    </div>${branch ? `<ul id="${group}">${render(children)}</ul>` : ''}</li>`;
  }).join('');
  return `<ul class="outline-tree">${render(root.children)}</ul>`;
}

export function documentsContent(pages, index, hrefFor) {
  const out = new Set(pages[index].links);
  const renderRow = (page, i) => {
    const current = i === index;
    const outgoing = out.has(i);
    const incoming = page.links?.includes(index);
    const relation = outgoing && incoming ? ['双向', '两份文档互相链接'] : incoming ? ['反链', '这份文档链接到当前页'] : outgoing ? ['出链', '当前文档链接到这里'] : null;
    const outline = page.toc.filter((h, n) => n || h.level !== 1 || h.text !== page.title);
    const previewId = `doc-preview-${i}`;
    const href = hrefFor(i);
    return `<li class="doc-row">
      <div class="doc-row-main">
        ${disclosure(previewId, '预览 ' + page.title, current, 'doc-expand')}
        <a class="doc-title" href="${href}" data-page-idx="${i}"${current ? ' aria-current="page"' : ''} title="${escapeHtml(page.title)}">${escapeHtml(page.title)}</a>
        <span class="doc-relation"${relation ? ` title="${relation[1]}"` : ' hidden'}>${relation?.[0] || ''}</span>
      </div>
      <div class="doc-branch" id="${previewId}"${current ? '' : ' hidden'}>
        <div class="doc-outline toc-nav"${current ? ' id="toc-nav"' : ''}>
          ${outline.length ? outlineTree(outline, i, href) : '<span class="rail-hint">本篇无章节</span>'}
        </div>
        ${page.excerpt || page.path ? `<details class="doc-preview"${current ? ' hidden' : ''}><summary>摘要</summary>
          <span class="doc-path">${escapeHtml(page.path || '')}</span>
          <p class="doc-excerpt">${escapeHtml(page.excerpt || '')}</p>
        </details>` : ''}
      </div>
    </li>`;
  };
  return `<ul class="doc-list">${pages.map(renderRow).join('')}</ul>`;
}

export function buildBacklinksSection(backlinks, hrefFor) {
  if (!backlinks || !backlinks.length) return '';
  return `<section class="backlinks-section" aria-labelledby="backlinks-heading">
    <h2 class="backlinks-heading" id="backlinks-heading">被以下笔记引用 <span class="backlinks-count">${backlinks.length}</span></h2>
    <div class="backlinks-list">
      ${backlinks.map((item) => {
        const ctx = item.contexts && item.contexts[0];
        const anchor = ctx?.sourceSection ? `#${encodeURIComponent(ctx.sourceSection)}` : '';
        const snippet = ctx?.snippet || item.excerpt || '';
        return `<a class="backlink-item" href="${hrefFor(item.index)}${anchor}" data-page-idx="${item.index}">
          <div class="backlink-item-head">
            <span class="backlink-title">${escapeHtml(item.title)}</span>
            ${ctx?.sourceHeading ? `<span class="backlink-section">· ${escapeHtml(ctx.sourceHeading)}</span>` : ''}
            ${item.mutual ? '<span class="backlink-mutual">双向</span>' : ''}
          </div>
          ${snippet ? `<p class="backlink-excerpt">${escapeHtml(snippet)}${[...snippet].length >= 160 ? '…' : ''}</p>` : ''}
        </a>`;
      }).join('')}
    </div>
  </section>`;
}

export function buildReviewRail(current) {
  return `<aside class="workspace-rail" id="workspace-rail" aria-labelledby="review-title">
    <div class="rail-top">
      <h2 id="review-title">批注<span class="rail-badge" id="review-count"></span></h2>
      <button class="icon-btn" id="review-point" type="button" aria-pressed="false">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3 8h10M8 3v10"/></svg><span>添加插入点</span>
      </button>
      <button type="button" class="toc-close-btn" id="rail-close" aria-label="收起批注">✕</button>
    </div>
    <section id="review-panel" class="rail-content">
      <p class="rail-hint review-status" id="review-status" aria-live="polite"></p>
      <form id="review-draft" class="review-draft" hidden>
        <p class="review-meta" id="review-draft-notice" hidden></p>
        <blockquote id="review-anchor-quote" hidden></blockquote>
        <textarea id="review-body" aria-label="批注内容" placeholder="写下你的想法…" maxlength="4000" required></textarea>
        <div class="review-actions">
          <button class="icon-btn" type="button" id="review-cancel">取消</button>
          <button class="icon-btn" type="submit" id="review-save">保存批注</button>
        </div>
      </form>
      <div class="review-list" id="review-list"><p class="rail-hint">正在读取批注…</p></div>
      <p class="review-guide">选中正文后，点「批注」即可留言。</p>
    </section>
  </aside><script type="application/json" id="review-data">${safeJson({ doc: current.doc, revision: current.revision, blocks: current.blocks })}</script>`;
}

export function buildSourceDrawer(current) {
  const path = current.doc || current.title;
  return `<aside class="source-drawer" id="source-drawer" aria-labelledby="source-drawer-title" hidden>
    <div class="source-drawer-head">
      <div class="source-drawer-meta">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 6-4 4 4 4m10-8 4 4-4 4M12 3 8 17"/></svg>
        <span class="source-drawer-title" id="source-drawer-title" title="${escapeHtml(path)}">${escapeHtml(path.split('/').pop())}</span>
        <span class="source-dirty-dot" id="source-dirty-dot" title="有未保存修改" hidden>未保存</span>
      </div>
      <div class="source-drawer-actions">
        <button type="button" class="icon-btn source-save-btn" id="source-save-btn" title="保存到文件 (⌘S / Ctrl+S)">保存</button>
        <button type="button" class="toc-close-btn" id="source-close-btn" aria-label="关闭源码编辑" title="关闭 (Esc)">✕</button>
      </div>
    </div>
    <div class="source-drawer-banner" id="source-drawer-banner" hidden>
      <span id="source-banner-text"></span>
      <div class="source-banner-btns">
        <button type="button" class="icon-btn" id="source-reload-btn">载入磁盘版本</button>
        <button type="button" class="icon-btn" id="source-force-btn">覆盖保存</button>
      </div>
    </div>
    <textarea class="source-editor-textarea" id="source-editor-input" spellcheck="false" aria-label="原始 Markdown 源码"></textarea>
    <div class="source-drawer-foot">
      <span id="source-drawer-status" role="status"></span>
      <span class="source-shortcuts"><kbd>⌘ / Ctrl S</kbd> 保存　<kbd>Esc</kbd> 关闭</span>
      <span id="source-position"></span>
    </div>
  </aside>`;
}
