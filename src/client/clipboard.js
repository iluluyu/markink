(function () {
  var app = (window.__MDP__ = window.__MDP__ || {});
  var paper = document.querySelector('.paper');

  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        ta.remove();
      }
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }

  function fenceFor(code) {
    var longest = 2;
    var matches = String(code).match(/`+/g) || [];
    matches.forEach(function (m) { if (m.length > longest) longest = m.length; });
    return '`'.repeat(longest + 1);
  }

  function serializeNodeToMd(node, listDepth) {
    var depth = listDepth || 0;
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    var el = node;

    if (el.matches('.heading-anchor, .code-copy-btn, .code-lang, .visual-toolbar, .callout-icon, .mermaid, .vue-island, .html-embed, .math-expand-head, .math-expand-body, script, style, template')) {
      return '';
    }

    // Atomic math restoration (works for both build-time KaTeX and reactive <katex-math>)
    if (el.hasAttribute('data-tex')) {
      var tex = (el.getAttribute('data-tex') || '').trim();
      var isDisplay = el.getAttribute('data-math-display') === 'true' || el.classList.contains('math-display');
      if (!tex) return '';
      return isDisplay ? '\n$$\n' + tex + '\n$$\n' : '$' + tex + '$';
    }
    if (el.classList.contains('katex-display')) {
      var dtex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '';
      return dtex ? '\n$$\n' + dtex.trim() + '\n$$\n' : '';
    }
    if (el.classList.contains('katex')) {
      var itex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '';
      return itex ? '$' + itex.trim() + '$' : '';
    }

    // Atomic original Markdown for wiki-links & images
    if (el.hasAttribute('data-raw-md')) {
      return el.getAttribute('data-raw-md') || '';
    }

    var tag = el.tagName.toLowerCase();
    if (tag === 'pre') {
      var codeEl = el.querySelector('code');
      var cls = codeEl ? (codeEl.className.match(/language-([a-z0-9_-]+)/i)?.[1] || '') : '';
      var body = (codeEl || el).textContent || '';
      var cleanBody = body.replace(/\n$/, '');
      var fence = fenceFor(cleanBody);
      return '\n' + fence + cls + '\n' + cleanBody + '\n' + fence + '\n';
    }
    if (tag === 'code') {
      var ctext = el.textContent || '';
      var tick = ctext.includes('`') ? '``' : '`';
      return tick + (tick.length > 1 ? ' ' + ctext + ' ' : ctext) + tick;
    }
    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n---\n';
    if (tag === 'img') {
      return '![' + (el.getAttribute('alt') || '') + '](' + (el.getAttribute('src') || '') + ')';
    }

    if (tag === 'blockquote' && el.classList.contains('callout')) {
      var typeMatch = el.className.match(/callout-([a-z]+)/i);
      var typeName = typeMatch ? typeMatch[1].toUpperCase() : 'NOTE';
      var titleNode = el.querySelector(':scope > .callout-title');
      var titleText = titleNode ? titleNode.textContent.trim() : '';
      var bodyParts = Array.from(el.childNodes)
        .filter(function (c) { return c !== titleNode; })
        .map(function (c) { return serializeNodeToMd(c, depth); })
        .join('')
        .trim();
      var header = '> [!' + typeName + ']' + (titleText ? ' ' + titleText : '');
      var quoted = bodyParts ? bodyParts.split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n') : '';
      return '\n' + header + (quoted ? '\n' + quoted : '') + '\n';
    }

    var children = Array.from(el.childNodes).map(function (c) {
      return serializeNodeToMd(c, tag === 'ul' || tag === 'ol' ? depth + 1 : depth);
    }).join('');

    if (/^h[1-6]$/.test(tag)) return '\n' + '#'.repeat(Number(tag[1])) + ' ' + children.trim() + '\n';
    if (tag === 'strong' || tag === 'b') return '**' + children + '**';
    if (tag === 'em' || tag === 'i') return '*' + children + '*';
    if (tag === 'del' || tag === 's') return '~~' + children + '~~';
    if (tag === 'a') {
      var href = el.getAttribute('href') || '';
      return href && href !== '#' ? '[' + children + '](' + href + ')' : children;
    }
    if (tag === 'p') return '\n' + children.trim() + '\n';
    if (tag === 'li') {
      var indent = '  '.repeat(Math.max(0, depth - 1));
      var parentTag = el.parentElement && el.parentElement.tagName.toLowerCase();
      var prefix = parentTag === 'ol' ? '1. ' : '- ';
      return indent + prefix + children.trim().replace(/\n/g, '\n' + indent + '  ') + '\n';
    }
    if (tag === 'ul' || tag === 'ol') return '\n' + children + '\n';
    if (tag === 'blockquote') {
      return '\n' + children.trim().split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n') + '\n';
    }
    if (tag === 'table') {
      var rows = Array.from(el.querySelectorAll('tr'));
      if (!rows.length) return children;
      var lines = [];
      rows.forEach(function (tr, idx) {
        var cells = Array.from(tr.children).map(function (c) {
          return Array.from(c.childNodes).map(function (n) { return serializeNodeToMd(n, 0); }).join('')
            .trim().replace(/\s+/g, ' ').replace(/\|/g, '\\|');
        });
        lines.push('| ' + cells.join(' | ') + ' |');
        if (idx === 0 && tr.parentElement && tr.parentElement.tagName.toLowerCase() === 'thead') {
          lines.push('| ' + cells.map(function () { return '---'; }).join(' | ') + ' |');
        }
      });
      return '\n' + lines.join('\n') + '\n';
    }
    return children;
  }

  function mathAtomOf(node) {
    var el = node && node.nodeType === 1 ? node : node && node.parentElement;
    return el ? el.closest('[data-tex], .math-inline, .math-display') || el.closest('.katex-display') || el.closest('.katex') : null;
  }

  function rawAtomOf(node) {
    var el = node && node.nodeType === 1 ? node : node && node.parentElement;
    return el ? el.closest('[data-raw-md]') : null;
  }

  // Layer 1: Exact raw Markdown slice if whole review blocks are selected.
  function tryBlockSourceSlice(range) {
    var meta = app.getCurrentPageMeta ? app.getCurrentPageMeta() : null;
    if (!meta || !meta.blockLines || !meta.blockLines.length) return null;
    var mdRoot = document.getElementById('md-content');
    if (!mdRoot || !mdRoot.contains(range.commonAncestorContainer)) return null;
    function boundaryBlock(node, offset, end) {
      var el = node.nodeType === 1 ? node : node.parentElement;
      if (el === mdRoot) el = el.childNodes[offset - Number(end)];
      return el && el.closest && el.closest('[data-review-block]');
    }
    var startBlock = boundaryBlock(range.startContainer, range.startOffset, false);
    var endBlock = boundaryBlock(range.endContainer, range.endOffset, true);
    if (!startBlock || !endBlock) return null;
    function checkFull(block) {
      var r = document.createRange();
      r.selectNodeContents(block);
      // Mouse selection commonly starts/ends in a text node rather than the parent.
      if (block.firstChild?.nodeType === 3) r.setStart(block.firstChild, 0);
      if (block.lastChild?.nodeType === 3) r.setEnd(block.lastChild, block.lastChild.length);
      return range.compareBoundaryPoints(Range.START_TO_START, r) <= 0 &&
        range.compareBoundaryPoints(Range.END_TO_END, r) >= 0;
    }
    if (!checkFull(startBlock) || !checkFull(endBlock)) return null;
    var fromId = Number(startBlock.dataset.reviewBlock);
    var toId = Number(endBlock.dataset.reviewBlock);
    if (!Number.isInteger(fromId) || !Number.isInteger(toId) || toId < fromId || toId >= meta.blockLines.length) return null;
    var lines = meta.rawSource.replace(/^\uFEFF/, '').split(/(?<=\n)/);
    var first = meta.blockLines[fromId][0];
    var last = meta.blockLines[toId][1];
    // Do not pick up hidden setup/style blocks or conditional branches between selections.
    if (fromId !== toId) {
      var cursor = first;
      for (var block of mdRoot.querySelectorAll('[data-review-block]')) {
        var id = Number(block.dataset.reviewBlock);
        if (id < fromId || id > toId || !range.intersectsNode(block)) continue;
        var bounds = meta.blockLines[id];
        if (!bounds || lines.slice(cursor, bounds[0]).some(function (line) { return line.trim(); })) return null;
        cursor = Math.max(cursor, bounds[1]);
      }
    }
    return lines.slice(first, last).join('').replace(/\r?\n$/, '');
  }

  // Layer 2 + 3: Expand partial math/link atoms on the ORIGINAL range before cloning, then serialize cleanly.
  function rangeToMarkdown(range) {
    if (!range || range.collapsed) return '';
    var exactBlocks = tryBlockSourceSlice(range);
    if (exactBlocks) return exactBlocks;

    var expanded = range.cloneRange();
    var startAtom = mathAtomOf(expanded.startContainer) || rawAtomOf(expanded.startContainer);
    if (startAtom) {
      try { expanded.setStartBefore(startAtom); } catch (_) {}
    }
    var endAtom = mathAtomOf(expanded.endContainer) || rawAtomOf(expanded.endContainer);
    if (endAtom) {
      try { expanded.setEndAfter(endAtom); } catch (_) {}
    }

    var holder = document.createElement('div');
    holder.appendChild(expanded.cloneContents());
    return serializeNodeToMd(holder, 0).replace(/\n{3,}/g, '\n\n').trim();
  }

  function selectionNeedsMarkdown(range) {
    if (mathAtomOf(range.startContainer) || mathAtomOf(range.endContainer) ||
        rawAtomOf(range.startContainer) || rawAtomOf(range.endContainer)) {
      return true;
    }
    var holder = document.createElement('div');
    holder.appendChild(range.cloneContents());
    return Boolean(holder.querySelector('[data-tex], [data-raw-md], .katex, .math-inline, .math-display, table, h1, h2, h3, h4, strong, em, code, ul, ol, blockquote, .heading-anchor, .visual-toolbar'));
  }

  paper.addEventListener('copy', function (event) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    var range = sel.getRangeAt(0);
    var mdRoot = document.getElementById('md-content');
    if (!mdRoot || !mdRoot.contains(range.commonAncestorContainer)) return;
    var ancestorEl = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    if (ancestorEl && ancestorEl.closest('pre, textarea, input')) return;
    if (ancestorEl?.closest('.widget-frame') && !mathAtomOf(ancestorEl)) return;
    var md = tryBlockSourceSlice(range);
    if (!md && selectionNeedsMarkdown(range)) md = rangeToMarkdown(range);
    if (md && event.clipboardData) {
      event.preventDefault();
      event.clipboardData.setData('text/plain', md);
    }
  });

  // Whole-document raw Markdown copy button
  var copyMdBtn = document.getElementById('copy-md-btn');
  if (copyMdBtn) {
    copyMdBtn.addEventListener('click', function () {
      var meta = app.getCurrentPageMeta ? app.getCurrentPageMeta() : null;
      var raw = meta ? meta.rawSource : '';
      copyText(raw).then(function () {
        var label = copyMdBtn.querySelector('.btn-label');
        var prev = label ? label.textContent : '';
        copyMdBtn.classList.add('copied');
        if (label) label.textContent = '已复制';
        setTimeout(function () {
          copyMdBtn.classList.remove('copied');
          if (label) label.textContent = prev || '复制 MD';
        }, 1600);
      });
    });
  }

  // Selection floating copy button (also works when review annotation bar is not showing!)
  var copySelBtn = document.getElementById('copy-selection-md');
  if (copySelBtn) {
    copySelBtn.addEventListener('click', function () {
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      var md = rangeToMarkdown(sel.getRangeAt(0));
      if (!md) return;
      copyText(md).then(function () {
        var prev = copySelBtn.textContent;
        copySelBtn.textContent = '已复制';
        setTimeout(function () { copySelBtn.textContent = prev; }, 1200);
      });
    });
  }

  // Independent copy-only floating pill for standalone / reading mode / cross-paragraph selections
  var copyFloat = document.getElementById('copy-float-bar');
  var selectionBar = document.getElementById('selection-bar');
  var draggingSel = false;
  function placeCopyFloat() {
    if (!copyFloat) return;
    if (draggingSel || document.body.classList.contains('review-inking') || document.body.classList.contains('review-picking') || document.body.classList.contains('lightbox-open')) {
      copyFloat.hidden = true;
      return;
    }
    if (selectionBar && !selectionBar.hidden) {
      copyFloat.hidden = true;
      return;
    }
    var sel = window.getSelection();
    var mdRoot = document.getElementById('md-content');
    if (!sel || !sel.rangeCount || sel.isCollapsed || !mdRoot) {
      copyFloat.hidden = true;
      return;
    }
    var range = sel.getRangeAt(0);
    if (!mdRoot.contains(range.commonAncestorContainer) || !range.toString().trim()) {
      copyFloat.hidden = true;
      return;
    }
    var anc = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    if (anc && anc.closest('input, textarea, .widget-frame')) {
      copyFloat.hidden = true;
      return;
    }
    var rects = Array.from(range.getClientRects()).filter(function (r) { return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight; });
    if (!rects.length) {
      copyFloat.hidden = true;
      return;
    }
    copyFloat.hidden = false;
    var first = rects[0];
    var w = copyFloat.offsetWidth;
    var h = copyFloat.offsetHeight;
    var left = Math.max(8, Math.min(first.left, document.documentElement.clientWidth - w - 8));
    var top = first.top - h - 8 >= 52 ? first.top - h - 8 : Math.min(rects[rects.length - 1].bottom + 8, window.innerHeight - h - 8);
    copyFloat.style.left = left + 'px';
    copyFloat.style.top = top + 'px';
  }
  if (copyFloat) {
    copyFloat.addEventListener('mousedown', function (e) { e.preventDefault(); });
    copyFloat.querySelector('button').addEventListener('click', function () {
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      var md = rangeToMarkdown(sel.getRangeAt(0));
      if (!md) return;
      var btn = copyFloat.querySelector('button');
      copyText(md).then(function () {
        btn.textContent = '已复制';
        setTimeout(function () { btn.textContent = '复制 MD'; copyFloat.hidden = true; }, 1100);
      });
    });
    paper.addEventListener('pointerdown', function (e) {
      if (e.button === 0) { draggingSel = true; copyFloat.hidden = true; }
    });
    window.addEventListener('pointerup', function () {
      if (!draggingSel) return;
      draggingSel = false;
      requestAnimationFrame(placeCopyFloat);
    });
    document.addEventListener('selectionchange', function () {
      if (!draggingSel) requestAnimationFrame(placeCopyFloat);
    });
    window.addEventListener('scroll', placeCopyFloat, { passive: true });
    document.addEventListener('preview:geometry', placeCopyFloat);
  }

  // Code block hover copy
  paper.addEventListener('click', function (event) {
    var btn = event.target.closest('.code-copy-btn');
    if (!btn) return;
    var codeEl = btn.closest('.code-block')?.querySelector('pre code, pre');
    if (!codeEl) return;
    copyText(codeEl.textContent || '').then(function () {
      btn.classList.add('copied');
      btn.textContent = '已复制';
      setTimeout(function () {
        btn.classList.remove('copied');
        btn.textContent = '复制';
      }, 1500);
    });
  });

  app.copyText = copyText;
  app.rangeToMarkdown = rangeToMarkdown;
})();
