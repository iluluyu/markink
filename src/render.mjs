import MarkdownIt from "markdown-it";
import imageRule from "markdown-it/lib/rules_inline/image.mjs";
import { compileVueSetup, compileVueSfc, createLru } from "./vue-compiler.mjs";
import MagicString from "magic-string";
import { getCompilerDom, htmlElements } from "./assets.mjs";
import hljs from "highlight.js/lib/core";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";

export { compileVueSetup };
const require = createRequire(import.meta.url);
const digest = (text) => createHash("sha256").update(text).digest("hex");

const MATH_ENVS = new Set([
  "equation", "equation*",
  "align", "align*",
  "alignat", "alignat*",
  "gather", "gather*",
  "multline", "multline*",
  "flalign", "flalign*",
  "eqnarray", "eqnarray*",
  "cases", "dcases", "rcases",
  "split",
]);

const CALLOUT_TYPES = {
  note: { label: "笔记", icon: "M12 16v-4m0-4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" },
  tip: { label: "提示", icon: "M9 18h6m-5 3h4M12 2a7 7 0 0 0-4 12.75c.6.42 1 1.1 1 1.85V17h6v-.4c0-.75.4-1.43 1-1.85A7 7 0 0 0 12 2Z" },
  important: { label: "关键", icon: "M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" },
  warning: { label: "注意", icon: "M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" },
  caution: { label: "警告", icon: "M12 8v4m0 4h.01M7.86 2h8.28L22 7.86v8.28L16.14 22H7.86L2 16.14V7.86L7.86 2Z" },
  summary: { label: "要点", icon: "M4 6h16M4 12h16M4 18h10" },
  key: { label: "要点", icon: "M4 6h16M4 12h16M4 18h10" },
  example: { label: "示例", icon: "M9.5 3h5l1 3h3.5v15h-14V6H8.5l1-3Zm-1 9h7m-7 4h5" },
  question: { label: "思考", icon: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3m.08 4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" },
};

const VUE_DIRECTIVE_RE = /(?:\s(?:v-[\w-]+|[@:][\w-]+)(?:[.:][\w-]+)*(?=\s*=|\s|\/?>)|<(?:katex-math|math-expand)\b)/i;
const OPEN_TAG = /^<[a-z][\w:-]*(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/i;
const CONDITIONAL = /\sv-(?:if|else-if|else)(?=\s|=|>)/i;

const SCRIPT_SETUP_RE = /^\s*<script\b(?=[^>]*\ssetup(?=[\s=>]))[^>]*>([\s\S]*?)<\/script>\s*$/i;
const STYLE_BLOCK_RE = /^\s*<style\b([^>]*)>([\s\S]*?)<\/style>\s*$/i;
const HTML_EMBED_EXT_RE = /\.html?$/i;
const MEDIA_EMBED_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;

function hasVueDirective(html) {
  if (!VUE_DIRECTIVE_RE.test(html)) return false;
  const { NodeTypes } = getCompilerDom();
  for (const node of htmlElements(html)) {
    const tag = node.tag.toLowerCase();
    if (tag === "katex-math" || tag === "math-expand" || node.props.some(p => p.type === NodeTypes.DIRECTIVE)) return true;
  }
  return false;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replaceAll("'", "&#39;");
}

const hljsAliases = {
  __proto__: null,
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  py: "python", python3: "python", ipython: "python", gyp: "python", pycon: "python-repl",
  sh: "bash", zsh: "bash", shell: "bash", console: "shell", shellsession: "shell",
  yml: "yaml", md: "markdown", mkdown: "markdown", mkd: "markdown",
  html: "xml", htm: "xml", xhtml: "xml", svg: "xml", vue: "xml", rss: "xml", atom: "xml",
  "c++": "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp", "h++": "cpp", h: "c",
  cs: "csharp", "c#": "csharp", fs: "fsharp", "f#": "fsharp", rb: "ruby", rs: "rust",
  kt: "kotlin", kts: "kotlin", ktm: "kotlin", ktx: "kotlin", tex: "latex", docker: "dockerfile",
  objc: "objectivec", "objective-c": "objectivec", ps: "powershell", ps1: "powershell", pwsh: "powershell",
  pl: "perl", pm: "perl", hs: "haskell", ex: "elixir", exs: "elixir", erl: "erlang", jl: "julia",
  toml: "ini", txt: "plaintext", text: "plaintext", jsonc: "json", json5: "json",
  golang: "go", postgres: "pgsql", postgresql: "pgsql", gql: "graphql", proto: "protobuf",
  bat: "dos", batch: "dos", cmd: "dos", patch: "diff", coffee: "coffeescript", vb: "vbnet",
  adoc: "asciidoc", hbs: "handlebars", jinja: "django", make: "makefile", mk: "makefile",
};
const missingHljsLangs = new Set();

function ensureHljsLanguage(lang) {
  const name = lang.toLowerCase();
  const canonical = hljsAliases[name] ?? name;
  if (canonical.length > 64 || !/^[a-z0-9_-]+$/.test(canonical)) return null;
  if (hljs.getLanguage(canonical)) return canonical;
  if (missingHljsLangs.has(canonical)) return null;
  try {
    // The package export appends .js; an explicit suffix loads a deprecated .js.js shim.
    const mod = require(`highlight.js/lib/languages/${canonical}`);
    hljs.registerLanguage(canonical, mod);
    return canonical;
  } catch {
    if (missingHljsLangs.size >= 128) missingHljsLangs.delete(missingHljsLangs.values().next().value);
    missingHljsLangs.add(canonical);
    return null;
  }
}

// Core does not register the grammars used by embedded code automatically.
function ensureEmbeddedLanguages(language, code) {
  if (language === "dockerfile" || language === "shell") ensureHljsLanguage("bash");
  if (language === "python-repl") ensureHljsLanguage("python");
  if (language === "yaml" && code.includes("<%")) ensureHljsLanguage("ruby");
  if (language === "javascript" || language === "typescript") {
    if (code.includes("<") || code.includes("html`")) ensureHljsLanguage("xml");
    if (code.includes("css`")) ensureHljsLanguage("css");
    if (code.includes("gql`")) ensureHljsLanguage("graphql");
  }
  if (language === "markdown" && code.includes("<")) ensureHljsLanguage("xml");
  if (language === "xml" || language === "markdown") {
    if (/<script\b/i.test(code)) ensureHljsLanguage("javascript");
    if (/<style\b/i.test(code)) ensureHljsLanguage("css");
  }
}

const katexCache = createLru(256, 2 * 1024 * 1024);

function renderKatex(tex, displayMode) {
  const trimmed = tex.trim();
  const key = `${displayMode ? "1" : "0"}\0${trimmed}`;
  return katexCache(key, () => {
    const katex = require("katex");
    try {
      return katex.renderToString(trimmed, {
        displayMode,
        throwOnError: false,
        strict: false,
        trust: true,
      });
    } catch (err) {
      return `<span class="math-error" title="${escapeHtml(err.message)}">${escapeHtml(tex)}</span>`;
    }
  });
}

function isValidInlineMathOpen(src, pos) {
  const next = src.charCodeAt(pos + 1);
  if (Number.isNaN(next)) return false;
  if (next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d) return false;
  return true;
}

function isValidInlineMathClose(src, pos) {
  const prev = src.charCodeAt(pos - 1);
  if (prev === 0x20 || prev === 0x09 || prev === 0x0a || prev === 0x0d) return false;
  const next = src.charCodeAt(pos + 1);
  if (next >= 0x30 && next <= 0x39) return false;
  return true;
}

function mathPlugin(md) {
  md.inline.ruler.before("escape", "math_inline", (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    const ch = src.charCodeAt(pos);

    if (ch === 0x5c && src.charCodeAt(pos + 1) === 0x28) {
      let end = pos + 2;
      while (end < state.posMax) {
        if (src.charCodeAt(end) === 0x5c && src.charCodeAt(end + 1) === 0x29) {
          if (!silent) {
            const token = state.push("math_inline", "math", 0);
            token.markup = "\\(";
            token.content = src.slice(pos + 2, end);
          }
          state.pos = end + 2;
          return true;
        }
        if (src.charCodeAt(end) === 0x5c) end += 2;
        else end += 1;
      }
      return false;
    }

    if (ch !== 0x24) return false;

    if (src.charCodeAt(pos + 1) === 0x24) {
      let end = pos + 2;
      while (end < state.posMax - 1) {
        if (src.charCodeAt(end) === 0x5c) {
          end += 2;
          continue;
        }
        if (src.charCodeAt(end) === 0x24 && src.charCodeAt(end + 1) === 0x24) {
          if (!silent) {
            const token = state.push("math_inline", "math", 0);
            token.markup = "$$";
            token.content = src.slice(pos + 2, end);
          }
          state.pos = end + 2;
          return true;
        }
        end += 1;
      }
      return false;
    }

    if (!isValidInlineMathOpen(src, pos)) return false;

    let end = pos + 1;
    while (end < state.posMax) {
      const cur = src.charCodeAt(end);
      if (cur === 0x5c) {
        end += 2;
        continue;
      }
      if (cur === 0x0a) return false;
      if (cur === 0x24) {
        if (isValidInlineMathClose(src, end)) {
          if (!silent) {
            const token = state.push("math_inline", "math", 0);
            token.markup = "$";
            token.content = src.slice(pos + 1, end);
          }
          state.pos = end + 1;
          return true;
        }
        return false;
      }
      end += 1;
    }
    return false;
  });

  md.block.ruler.before("fence", "math_block", (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const maxPos = state.eMarks[startLine];
    if (startPos + 2 > maxPos) return false;

    const firstLine = state.src.slice(startPos, maxPos);
    const trimmed = firstLine.trim();

    let closeDelim = null;
    let openContent = "";
    let envName = null;

    if (trimmed.startsWith("$$")) {
      closeDelim = "$$";
      openContent = trimmed.slice(2);
    } else if (trimmed.startsWith("\\[")) {
      closeDelim = "\\]";
      openContent = trimmed.slice(2);
    } else {
      const m = trimmed.match(/^\\begin\{([a-zA-Z*]+)\}/);
      if (m && MATH_ENVS.has(m[1])) {
        envName = m[1];
        closeDelim = `\\end{${envName}}`;
      }
    }

    if (!closeDelim) return false;
    if (silent) return true;

    if (!envName && openContent.trimEnd().endsWith(closeDelim) && openContent.trim().length >= closeDelim.length) {
      const inner = openContent.slice(0, openContent.lastIndexOf(closeDelim));
      const token = state.push("math_block", "math", 0);
      token.block = true;
      token.content = inner.trim();
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }
    if (envName && trimmed.includes(closeDelim) && trimmed.indexOf(closeDelim) > 0) {
      const token = state.push("math_block", "math", 0);
      token.block = true;
      token.content = trimmed;
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }

    let nextLine = startLine;
    let found = false;
    const lines = [];
    if (envName) {
      lines.push(firstLine);
    } else if (openContent.trim()) {
      lines.push(openContent);
    }

    while (++nextLine < endLine) {
      const pos = state.bMarks[nextLine] + state.tShift[nextLine];
      const max = state.eMarks[nextLine];
      if (pos < max && state.sCount[nextLine] < state.blkIndent) break;
      const lineText = state.src.slice(pos, max);
      const lineTrim = lineText.trim();

      if (envName) {
        lines.push(lineText);
        if (lineTrim.includes(closeDelim)) {
          found = true;
          break;
        }
      } else if (lineTrim.endsWith(closeDelim)) {
        const beforeClose = lineTrim.slice(0, lineTrim.length - closeDelim.length);
        if (beforeClose.trim()) lines.push(beforeClose);
        found = true;
        break;
      } else {
        lines.push(lineText);
      }
    }

    if (!found) return false;

    state.line = nextLine + 1;
    const token = state.push("math_block", "math", 0);
    token.block = true;
    token.content = lines.join("\n").trim();
    token.map = [startLine, state.line];
    return true;
  }, { alt: ["paragraph", "reference", "blockquote", "list"] });

  md.renderer.rules.math_inline = (tokens, idx) =>
    `<span class="math-inline" v-pre data-tex="${escapeAttr(tokens[idx].content)}" data-math-display="false">${renderKatex(tokens[idx].content, false)}</span>`;
  md.renderer.rules.math_block = (tokens, idx) =>
    `<div class="math-display" data-visual="math" data-math-display="true" data-zoomable="true" data-tex="${escapeAttr(tokens[idx].content)}" v-pre>${renderKatex(tokens[idx].content, true)}</div>\n`;
}

function slugify(text, slugCounts, usedIds) {
  const base = text
    .toLowerCase()
    .trim()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "section";
  if (!slugCounts) return base;
  let count = slugCounts.get(base) || 0;
  let id = count === 0 ? base : `${base}-${count}`;
  while (usedIds.has(id)) id = `${base}-${++count}`;
  slugCounts.set(base, count + 1);
  usedIds.add(id);
  return id;
}

export function extractFrontmatter(source) {
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { meta: {}, body: normalized, lineOffset: 0 };
  const meta = {};
  for (const line of match[1].split("\n")) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
    if (kv) {
      meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return { meta, body: normalized.slice(match[0].length), lineOffset: match[0].split("\n").length - 1 };
}

function parseChartConfig(raw) {
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed.series) && !parsed.data) {
    const palette = ["#0071e3", "#e05a2b", "#0d9488", "#7c3aed", "#d97706", "#64748b"];
    const type = parsed.type || "line";
    return {
      type,
      data: {
        labels: parsed.labels || [],
        datasets: parsed.series.map((s, i) => {
          const color = s.color || palette[i % palette.length];
          return {
            label: s.name || `Series ${i + 1}`,
            data: s.data,
            borderColor: color,
            backgroundColor: type === "bar" ? `${color}cc` : `${color}1f`,
            borderWidth: 2,
            borderRadius: type === "bar" ? 5 : undefined,
            pointRadius: type === "line" ? 3.5 : undefined,
            pointHoverRadius: type === "line" ? 5.5 : undefined,
            tension: s.tension ?? 0.22,
            fill: s.fill ?? false,
          };
        }),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: {
          padding: { top: 8, right: 16, bottom: 8, left: 8 },
        },
        plugins: {
          title: parsed.title
            ? { display: true, text: parsed.title, font: { size: 14, weight: "600" }, padding: { bottom: 12 } }
            : { display: false },
          legend: {
            position: "top",
            labels: { usePointStyle: true, boxWidth: 8, padding: 14 },
          },
        },
        scales: {
          x: {
            ...(parsed.xLabel ? { title: { display: true, text: parsed.xLabel, padding: { top: 6 } } } : {}),
          },
          y: {
            ...(parsed.yLabel ? { title: { display: true, text: parsed.yLabel, padding: { bottom: 6 } } } : {}),
          },
        },
      },
      ...(parsed._height ? { _height: parsed._height } : {}),
    };
  }
  return parsed;
}

function renderHtmlEmbed(src, caption, attrs = "") {
  const title = caption || src;
  return `<figure class="figure-block widget-frame html-embed" data-visual="widget" data-zoomable="true" data-embed-src="${escapeAttr(src)}"${attrs} v-pre><iframe class="html-embed-frame" sandbox="allow-scripts" src="${escapeAttr(src)}" title="${escapeAttr(title)}" loading="lazy"></iframe>${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>\n`;
}

function renderMediaEmbed(src, caption, attrs = "") {
  return `<figure class="figure-block visual-block fig-card" data-visual="image" data-zoomable="true"${attrs} v-pre><img src="${escapeAttr(src)}" alt="${escapeAttr(caption || src)}">${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>\n`;
}

export function renderMarkdown(source, options = {}) {
  const { meta, body, lineOffset } = extractFrontmatter(source);
  const toc = [];
  const blocks = [];
  const blockSources = [];
  const vueSetupScripts = [];
  const pageStyles = [];
  let excerpt = "";
  const anchorAttrs = (token) => token.meta?.previewBlock != null ? ` data-review-block="${token.meta.previewBlock}"` : "";
  const slugCounts = new Map();
  const usedIds = new Set();
  let hasMermaid = false;
  let hasChart = false;
  let hasDocumentVue = meta.vue === "true";
  let hasVueIslands = false;
  const sections = Object.create(null);
  const linkContexts = [];
  let hasReactiveKatex = false;

  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: false,
  });

  md.use(mathPlugin);

  // Tokenize interpolation before emphasis/linkify, without opting a static
  // document into Vue. Code spans and math are already single tokens.
  md.inline.ruler.before("text", "vue_interpolation", (state, silent) => {
    if (!state.src.startsWith("{{", state.pos)) return false;
    const end = state.src.indexOf("}}", state.pos + 2);
    if (end < 0 || end + 2 > state.posMax) return false;
    if (!silent) state.push("vue_interpolation", "", 0).content = state.src.slice(state.pos, end + 2);
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.vue_interpolation = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
  // Markdown-it's HTML grammar excludes @click and directive modifiers.
  md.inline.ruler.before("html_inline", "vue_tag", (state, silent) => {
    if (state.src[state.pos] !== "<") return false;
    const tag = OPEN_TAG.exec(state.src.slice(state.pos, state.posMax))?.[0];
    if (!tag || !VUE_DIRECTIVE_RE.test(tag)) return false;
    if (!silent) {
      state.push("html_inline", "", 0).content = tag;
      if (/^<a\s/i.test(tag)) state.linkLevel++;
    }
    state.pos += tag.length;
    return true;
  });
  md.inline.ruler.at("image", (state, silent) => {
    const start = state.pos;
    if (!imageRule(state, silent)) return false;
    if (!silent) state.tokens.at(-1).attrSet("data-raw-md", state.src.slice(start, state.pos));
    return true;
  });

  // Adjacent conditional elements need to remain siblings even if their tag
  // (span/button) normally makes Markdown-it generate separate paragraphs.
  md.block.ruler.before("html_block", "vue_branch", (state, line, _end, silent) => {
    const src = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]).trim();
    const tag = OPEN_TAG.exec(src)?.[0];
    if (!tag || !CONDITIONAL.test(tag)) return false;
    const name = /^<([\w:-]+)/.exec(tag)[1];
    if (!src.endsWith(`</${name}>`) && !src.endsWith("/>")) return false;
    if (silent) return true;
    const token = state.push("html_block", "", 0);
    token.map = [line, line + 1];
    token.content = src + "\n";
    token.block = true;
    state.line = line + 1;
    return true;
  }, { alt: ["paragraph"] });

  // Block-level embeds: standalone `![[file.html|caption]]`, `![[img.svg|caption]]`, or `![caption](file.html)`
  md.block.ruler.before("paragraph", "media_embed_block", (state, startLine, _endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const maxPos = state.eMarks[startLine];
    const line = state.src.slice(startPos, maxPos).trim();

    let match = /^!\[\[([^\[\]\n|]+?)(?:\|([^\[\]\n]+))?\]\]$/.exec(line);
    if (match) {
      const target = match[1].trim();
      const caption = match[2]?.trim() || "";
      if (!HTML_EMBED_EXT_RE.test(target) && !MEDIA_EMBED_EXT_RE.test(target)) return false;
      if (silent) return true;
      const token = state.push("embed_block", "", 0);
      token.content = line;
      token.block = true;
      token.map = [startLine, startLine + 1];
      token.meta = { target, caption, kind: HTML_EMBED_EXT_RE.test(target) ? "html" : "media" };
      state.line = startLine + 1;
      return true;
    }

    match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/.exec(line);
    if (match && HTML_EMBED_EXT_RE.test(match[2].split(/[?#]/)[0])) {
      if (silent) return true;
      const token = state.push("embed_block", "", 0);
      token.content = line;
      token.block = true;
      token.map = [startLine, startLine + 1];
      token.meta = { target: match[2].trim(), caption: (match[1] || match[3] || "").trim(), kind: "html" };
      state.line = startLine + 1;
      return true;
    }
    return false;
  });

  md.renderer.rules.embed_block = (tokens, idx) => {
    const token = tokens[idx];
    const attrs = anchorAttrs(token) + ` data-raw-md="${escapeAttr(token.content)}"`;
    if (token.meta.kind === "html") return renderHtmlEmbed(token.meta.target, token.meta.caption, attrs);
    return renderMediaEmbed(token.meta.target, token.meta.caption, attrs);
  };

  // Inline image rule: upgrade `.html` targets to embedded frames
  const defaultImageRule = md.renderer.rules.image || ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  md.renderer.rules.image = (tokens, idx, opts, env, self) => {
    const token = tokens[idx];
    const src = token.attrGet("src") || "";
    if (HTML_EMBED_EXT_RE.test(src.split(/[?#]/)[0])) {
      const alt = token.content || self.renderInlineAsText(token.children || [], opts, env);
      return renderHtmlEmbed(src, alt);
    }
    return defaultImageRule(tokens, idx, opts, env, self);
  };

  // Protect inline code from Vue interpolation
  md.renderer.rules.code_inline = (tokens, idx) =>
    `<code v-pre>${escapeHtml(tokens[idx].content)}</code>`;

  // Wiki links: [[target#heading|label]]
  md.inline.ruler.before("link", "wiki_link", (state, silent) => {
    if (state.linkLevel || !state.src.startsWith("[[", state.pos)) return false;
    const end = state.src.indexOf("]]", state.pos + 2);
    if (end < 0 || end + 2 > state.posMax) return false;
    const match = /^([^\[\]\n|]+)(?:\|([^\[\]\n]+))?$/.exec(state.src.slice(state.pos + 2, end));
    if (!match || !match[1].trim()) return false;
    const target = match[1].trim();
    if (!silent) {
      const token = state.push("wiki_link", "", 0);
      token.content = match[2]?.trim() || target;
      token.meta = { target, raw: state.src.slice(state.pos, end + 2) };
    }
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.wiki_link = (tokens, idx) => {
    const token = tokens[idx];
    return `<a class="wiki-link" href="#" data-wiki-target="${escapeHtml(token.meta.target)}" data-raw-md="${escapeAttr(token.meta.raw)}" data-link-context="${token.meta.context}">${escapeHtml(token.content)}</a>`;
  };

  // Booktabs table wrapper
  const defaultTableOpen = md.renderer.rules.table_open || ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  const defaultTableClose = md.renderer.rules.table_close || ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  md.renderer.rules.table_open = (tokens, idx, opts, env, self) =>
    `<div class="table-wrap">\n${defaultTableOpen(tokens, idx, opts, env, self)}`;
  md.renderer.rules.table_close = (tokens, idx, opts, env, self) =>
    `${defaultTableClose(tokens, idx, opts, env, self)}</div>\n`;

  // Apple-style semantic callouts: > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION|SUMMARY|KEY|EXAMPLE|QUESTION] Title
  md.core.ruler.push("callouts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "blockquote_open") continue;
      const pOpen = tokens[i + 1];
      const inline = tokens[i + 2];
      if (pOpen?.type !== "paragraph_open" || inline?.type !== "inline" || !inline.children?.length) continue;
      const firstLine = inline.content.split("\n")[0];
      const m = /^\[!([A-Za-z]+)\](?:[ \t]+(.+))?$/.exec(firstLine.trim());
      if (!m) continue;
      const typeKey = m[1].toLowerCase();
      const spec = CALLOUT_TYPES[typeKey];
      if (!spec) continue;
      const titleText = m[2]?.trim() || spec.label;
      tokens[i].attrJoin("class", `callout callout-${typeKey === "key" ? "summary" : typeKey}`);
      tokens[i].meta = { ...tokens[i].meta, calloutTitle: titleText, calloutIcon: spec.icon };

      // Strip the `[!TYPE] Title` prefix from the first paragraph's inline tokens
      const breakIdx = inline.children.findIndex((t) => t.type === "softbreak" || t.type === "hardbreak");
      if (breakIdx >= 0) {
        inline.children.splice(0, breakIdx + 1);
        inline.content = inline.content.slice(inline.content.indexOf("\n") + 1);
      } else {
        // Entire first paragraph was only the callout header; remove that empty paragraph
        tokens.splice(i + 1, 3);
      }
    }
  });

  const defaultBlockquoteOpen = md.renderer.rules.blockquote_open || ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  md.renderer.rules.blockquote_open = (tokens, idx, opts, env, self) => {
    const token = tokens[idx];
    const open = defaultBlockquoteOpen(tokens, idx, opts, env, self);
    if (!token.meta?.calloutTitle) return open;
    const svg = `<svg class="callout-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${token.meta.calloutIcon}"/></svg>`;
    return `${open}<div class="callout-title">${svg}<span>${escapeHtml(token.meta.calloutTitle)}</span></div>\n`;
  };

  // Heading IDs, anchors, Vue setup/style extraction, and TOC collection
  md.core.ruler.push("collect_toc", (state) => {
    const tokens = state.tokens;
    const sourceLines = body.split("\n");
    let heading = "";
    let section = "";
    const plain = (token) => (token?.children || [])
      .filter((t) => !["html_inline", "image"].includes(t.type))
      .map((t) => t.type.endsWith("break") ? " " : t.content).join("").trim();

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const inline = tokens[i + 1];

      if (token.type === "html_block") {
        const setupMatch = SCRIPT_SETUP_RE.exec(token.content);
        if (setupMatch) {
          vueSetupScripts.push(setupMatch[1]);
          hasDocumentVue = true;
          token.meta = { ...token.meta, consumedMetaBlock: true };
          continue;
        }
        const styleMatch = STYLE_BLOCK_RE.exec(token.content);
        if (styleMatch) {
          const isScoped = /\bscoped\b/i.test(styleMatch[1]);
          const css = styleMatch[2].trim();
          if (css) pageStyles.push({ scoped: isScoped, css });
          token.meta = { ...token.meta, consumedMetaBlock: true };
          continue;
        }
        if (hasVueDirective(token.content)) hasDocumentVue = true;
        if (/<(?:katex-math|math-expand)\b/i.test(token.content)) {
          hasDocumentVue = true;
          hasReactiveKatex = true;
        }
      }

      if (token.type === "inline" && token.children) {
        for (const child of token.children) {
          if (child.type === "html_inline") {
            if (hasVueDirective(child.content)) hasDocumentVue = true;
            if (/<(?:katex-math|math-expand)\b/i.test(child.content)) {
              hasDocumentVue = true;
              hasReactiveKatex = true;
            }
          }
        }
      }

      if (token.type === "heading_open") {
        const level = Number(token.tag.slice(1));
        heading = plain(inline);
        section = slugify(heading, slugCounts, usedIds);
        token.attrSet("id", section);
        sections[section] = { heading, excerpt: "" };
        if (level <= 4) {
          const children = (inline.children || []).filter((t) => !["link_open", "link_close", "html_inline"].includes(t.type));
          const htmlLabel = md.renderer.renderInline(children.map((t) => t.type === "wiki_link" ? { ...t, type: "text" } : t), md.options, state.env);
          toc.push({ level, id: section, text: heading, html: htmlLabel });
        }
      }
      if (token.type === "paragraph_open") {
        const text = plain(inline).replace(/\s+/g, " ");
        if (!excerpt) excerpt = [...text].slice(0, 160).join("");
        if (section && text && !sections[section].excerpt) {
          const sentences = text.match(/.*?(?:[。！？]+|[.!?]+(?=\s|$)|$)/gu) || [];
          sections[section].excerpt = [...sentences.slice(0, 3).join("").trim()].slice(0, 260).join("");
        }
      }
      if (token.type === "inline") {
        const snippet = [...plain(token).replace(/\s+/g, " ")].slice(0, 220).join("");
        for (const child of token.children || []) {
          if (child.type !== "wiki_link" && child.type !== "link_open") continue;
          const context = linkContexts.push({ sourceSection: section, sourceHeading: heading, snippet }) - 1;
          if (child.type === "wiki_link") child.meta.context = context;
          else child.attrSet("data-link-context", String(context));
        }
      }
      if (!token.map || token.hidden) continue;
      if (token.type === "html_block" && /^\s*<\/?details(?=[\s/>])/i.test(token.content)) continue;
      const standard = ["heading_open", "paragraph_open", "list_item_open", "table_open"].includes(token.type);
      if (!standard && !["fence", "code_block", "math_block", "html_block", "embed_block"].includes(token.type)) continue;
      const [start, end] = token.map;
      const id = blocks.length;
      const snippet = sourceLines.slice(start, end).join("\n");
      if (options.annotate) {
        blocks.push({ id, start: start + lineOffset + 1, end: end + lineOffset, heading, section, kind: token.type,
          fingerprint: digest(snippet) });
        blockSources.push(snippet.length > 1600 ? snippet.slice(0, 1599) + "…" : snippet);
        if (standard) token.attrSet("data-review-block", String(id));
        else token.meta = { ...token.meta, previewBlock: id };
      }
    }
  });

  const defaultHeadingClose = md.renderer.rules.heading_close || ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  md.renderer.rules.heading_open = (tokens, idx, opts, _env, self) => {
    const id = tokens[idx].attrGet("id");
    const open = self.renderToken(tokens, idx, opts);
    return id ? `${open}<a class="heading-anchor" href="#${escapeHtml(id)}" aria-label="Anchor">#</a>` : open;
  };
  md.renderer.rules.heading_close = (tokens, idx, opts, env, self) =>
    defaultHeadingClose(tokens, idx, opts, env, self);

  for (const type of ["code_block", "math_block", "html_block"]) {
    const base = md.renderer.rules[type];
    md.renderer.rules[type] = (tokens, idx, ...args) => {
      const token = tokens[idx];
      if (token.meta?.consumedMetaBlock) return "";
      let html = base(tokens, idx, ...args);
      if (type === "html_block") {
        html = html
          .replace(/<katex-math\b([^>]*?)\s*\/>/gi, "<katex-math$1></katex-math>")
          .replace(/<math-expand\b([^>]*?)\s*\/>/gi, "<math-expand$1></math-expand>");
      }
      const attrs = anchorAttrs(token);
      if (type === "code_block") {
        return `<div class="code-block"${attrs} v-pre><button type="button" class="code-copy-btn" aria-label="复制代码" title="复制代码">复制</button>${html}</div>\n`;
      }
      // A wrapper between sibling branches makes v-else invalid. Put the
      // review anchor on the branch itself, not on an extra parent.
      if (attrs && type === "html_block" && CONDITIONAL.test(OPEN_TAG.exec(html.trimStart())?.[0] || "")) {
        return html.replace(/^(\s*<[\w:-]+)/, `$1${attrs}`);
      }
      return attrs ? `<div${attrs}>${html}</div>\n` : html;
    };
  }
  const baseHtmlInline = md.renderer.rules.html_inline || ((tokens, idx) => tokens[idx].content);
  md.renderer.rules.html_inline = (tokens, idx, ...args) =>
    baseHtmlInline(tokens, idx, ...args)
      .replace(/<katex-math\b([^>]*?)\s*\/>/gi, "<katex-math$1></katex-math>")
      .replace(/<math-expand\b([^>]*?)\s*\/>/gi, "<math-expand$1></math-expand>");

  // Code fences: mermaid, chart, svg, vue, html-live, and highlight.js
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const info = (token.info || "").trim();
    const parts = info.split(/\s+/).filter(Boolean);
    const lang = (parts[0] || "").toLowerCase();
    const flags = new Set(parts.slice(1).map((f) => f.toLowerCase()));
    const showAsCode = flags.has("code") || flags.has("raw") || flags.has("source");
    const code = token.content;
    const attrs = anchorAttrs(token);

    if (lang === "mermaid" && !showAsCode) {
      hasMermaid = true;
      return `<div class="figure-block visual-block mermaid-wrap" data-visual="mermaid" data-zoomable="true"${attrs} v-pre><pre class="mermaid">${escapeHtml(code)}</pre></div>\n`;
    }

    if (lang === "chart" && !showAsCode) {
      hasChart = true;
      try {
        const cfg = parseChartConfig(code);
        cfg.options = { animation: false, ...(cfg.options || {}) };
        const encoded = escapeHtml(JSON.stringify(cfg));
        const defaultHeight = cfg.type === "bar" && (cfg.data?.labels?.length || 0) > 8 ? 380 : 340;
        const height = Number(cfg._height) || defaultHeight;
        return `<div class="figure-block visual-block chart-wrap" data-visual="chart" data-zoomable="true"${attrs} v-pre><div class="chart-box" style="height:${height}px"><canvas class="md-chart" data-chart="${encoded}"></canvas></div></div>\n`;
      } catch (err) {
        return `<div class="figure-block chart-error"${attrs} v-pre><strong>Chart JSON error:</strong> ${escapeHtml(err.message)}<pre><code>${escapeHtml(code)}</code></pre></div>\n`;
      }
    }

    if (lang === "svg" && !showAsCode) {
      const directive = hasVueDirective(code);
      const dynamicSvg = directive || /\{\{[\s\S]+?\}\}/.test(code);
      if (directive) hasDocumentVue = true;
      return `<div class="figure-block visual-block svg-wrap" data-visual="svg" data-zoomable="true"${attrs}${dynamicSvg ? "" : " v-pre"}>${code}</div>\n`;
    }

    if (lang === "vue" && !showAsCode) {
      try {
        const cfg = escapeHtml(JSON.stringify(compileVueSfc(code)));
        hasVueIslands = true;
        if (/<(?:katex-math|math-expand)\b|\brenderKatex\b|\bkatexHtml\b/i.test(code)) hasReactiveKatex = true;
        return `<div class="figure-block widget-frame vue-island" data-visual="widget" data-zoomable="true" data-vue-island="${cfg}"${attrs} v-pre><div class="vue-island-mount"></div></div>\n`;
      } catch (err) {
        return `<div class="widget-error"${attrs} v-pre>Vue 组件错误：${escapeHtml(err.message)}</div>\n`;
      }
    }

    if ((lang === "math-expand" || lang === "derivation") && !showAsCode) {
      try {
        const parsed = JSON.parse(code);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Expected a JSON object with tex/steps.");
        }
        hasVueIslands = true;
        hasReactiveKatex = true;
        return `<div class="math-expand-host" data-math-expand="${escapeAttr(JSON.stringify(parsed))}"${attrs} v-pre></div>\n`;
      } catch (err) {
        return `<div class="widget-error"${attrs} v-pre><strong>MathExpand JSON error:</strong> ${escapeHtml(err.message)}<pre><code>${escapeHtml(code)}</code></pre></div>\n`;
      }
    }

    if ((lang === "html-live" || lang === "html-preview" || (lang === "html" && (flags.has("live") || flags.has("preview")))) && !showAsCode) {
      const isFullDoc = /^\s*(?:<!doctype\s+html|<html\b)/i.test(code) || flags.has("sandbox");
      if (isFullDoc) {
        return `<div class="figure-block widget-frame html-embed" data-visual="widget" data-zoomable="true"${attrs} v-pre><iframe class="html-embed-frame" sandbox="allow-scripts" srcdoc="${escapeAttr(code)}" title="Interactive HTML"></iframe></div>\n`;
      }
      return `<div class="figure-block widget-frame html-live-widget" data-visual="widget" data-zoomable="true" data-html-live="true"${attrs} v-pre>${code}</div>\n`;
    }

    const language = ensureHljsLanguage(lang);
    let highlighted;
    if (language) {
      ensureEmbeddedLanguages(language, code);
      highlighted = hljs.highlight(code, { language, ignoreIllegals: true }).value;
    } else {
      highlighted = escapeHtml(code);
    }
    const langBadge = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : "";
    return `<div class="code-block"${attrs} v-pre>${langBadge}<button type="button" class="code-copy-btn" aria-label="复制代码" title="复制代码">复制</button><pre><code class="hljs${lang ? ` language-${escapeHtml(lang)}` : ""}">${highlighted}</code></pre></div>\n`;
  };

  let html = md.render(body);
  const title = meta.title || toc.find((h) => h.level === 1)?.text || options.fallbackTitle || "Markdown Preview";

  let vueSetup = null;
  if (vueSetupScripts.length) {
    const joined = vueSetupScripts.join("\n");
    if (/\brenderKatex\b|\bkatexHtml\b/.test(joined)) hasReactiveKatex = true;
    try { vueSetup = compileVueSetup(joined); }
    catch (err) {
      hasDocumentVue = false;
      html = `<div class="widget-error">Vue 编译错误：${escapeHtml(err.message)}</div>\n` + html;
    }
  }

  return {
    title,
    meta,
    html,
    toc,
    hasMermaid,
    hasChart,
    needsVueRuntime: hasDocumentVue || hasVueIslands,
    hasVue: hasDocumentVue || hasVueIslands,
    hasDocumentVue,
    hasVueIslands,
    sections: { ...sections },
    linkContexts,
    hasReactiveKatex,
    vueSetup,
    pageStyles,
    excerpt,
    blocks,
    rawSource: source,
    ...(options.annotate && { revision: digest(source), blockSources }),
  };
}

export function rewritePageLinks(html, { file, pagesByPath, resolveWiki, hrefFor, addLink, linkContexts = [] }) {
  const linkAttrs = (index, anchor) => {
    const fragment = anchor ? `#${encodeURIComponent(anchor)}` : "";
    return `href="${escapeHtml(hrefFor(index) + fragment)}" data-page-idx="${index}"`;
  };
  if (!/<a\s/i.test(html)) return html;
  const { NodeTypes } = getCompilerDom();
  const out = new MagicString(html);
  for (const node of htmlElements(html)) {
    if (node.tag.toLowerCase() !== "a") continue;
    const attr = name => node.props.find(p => p.type === NodeTypes.ATTRIBUTE && p.name === name);
    const href = attr("href");
    const value = href?.value?.content;
    if (!value) continue;
    const contextId = attr("data-link-context");
    const context = contextId && linkContexts[Number(contextId.value?.content)];
    if (contextId) out.remove(contextId.loc.start.offset - 1, contextId.loc.end.offset);
    const wiki = attr("data-wiki-target");
    let target, anchor;
    if (wiki?.value) {
      const [name, ...fragment] = wiki.value.content.split("#");
      const heading = fragment.join("#").trim();
      target = resolveWiki(name.trim());
      out.remove(wiki.loc.start.offset - 1, wiki.loc.end.offset);
      if (!target) {
        const cls = attr("class");
        if (cls) out.overwrite(cls.loc.start.offset, cls.loc.end.offset, 'class="wiki-link unresolved"');
        out.overwrite(href.loc.start.offset, href.loc.end.offset,
          `aria-disabled="true" title="未找到唯一的笔记：${escapeHtml(name)}"`);
        continue;
      }
      anchor = target.page.toc.find(h => h.text === heading)?.id || (heading ? slugify(heading) : "");
    } else {
      if (!file || /^(?:[a-z][a-z\d+.-]*:|\/|[#?])/i.test(value)) continue;
      const [path, ...fragment] = value.split("#");
      try {
        target = pagesByPath.get(resolve(file, "..", decodeURIComponent(path.split("?")[0])));
        anchor = decodeURIComponent(fragment.join("#"));
      } catch { continue; }
      if (!target) continue;
    }
    addLink(target.index, context);
    out.overwrite(href.loc.start.offset, href.loc.end.offset, linkAttrs(target.index, anchor));
  }
  return out.toString();
}

export { inlineLocalImages, inlineLocalImages as inlineLocalEmbeds, inlineLocalImages as inlineHtmlDocumentAssets } from "./assets.mjs";
