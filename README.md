# MarkInk

[![npm version](https://img.shields.io/npm/v/markink.svg)](https://www.npmjs.com/package/markink)
[![node](https://img.shields.io/node/v/markink.svg)](https://nodejs.org/)
[![license](https://img.shields.io/npm/l/markink.svg)](LICENSE)

Offline-first interactive visual reading & human-AI review canvas for **Markdown, Vue 3, SVG, HTML, KaTeX, Mermaid, and Chart.js** — with calm Apple-minimal light & dark modes.

Think of MarkInk as **Slidev for deep technical reading, visual explainers, and human-agent annotation workflows**: turn dense research reports, architecture specs, and linked notes into clear, fast, calm interactive documents.

## Highlights

- **Content-first Apple-minimal canvas**: centered readable typography, non-reflow anchored zoom (`-`/`=`/`0`, pinch, `Space`+drag pan), Top-Layer modal visual lightbox (`10%–800%`), and quiet frosted-glass floating islands.
- **Adaptive Light & Dark Mode**: zero-FOUC `auto` (system), `light`, and `dark` appearances (`D` shortcut or toolbar toggle), dual-themed syntax highlighting, live re-themed Mermaid diagrams & Chart.js charts, and clean ink-on-white print output.
- **Interactive Vue 3 / MDX without CDN**: offline `@vue/compiler-sfc` support for isolated ```` ```vue ```` islands and document-wide `<script setup>` reactive prose + `<katex-math :tex="..." />`.
- **Rich technical primitives**: build-time KaTeX math, booktabs three-line tables, callouts (`[!SUMMARY]`, `[!TIP]`, `[!NOTE]`, `[!WARNING]`, ...), progressive `<details>`, inline SVGs, sandboxed `![[demo.html]]` embeds, Mermaid, Chart.js, and bi-directional `[[wiki-links]]` with hover peek cards & backlinks.
- **Human-AI review & restrained editing**: text-quote annotations, caret insertion notes, Pencil/Pen/Eraser ink strokes, Git-backed review history (`designs/rev/history.git`), Agent CLI handoff, smart Markdown copy, and split-screen source editing with optimistic revision locking.
- **Fast local engine**: per-file content-hash incremental render cache, KaTeX & Vue compilation caches, parallel directory scanning, memory-cached gzipped assets with `ETag` (`304`), and single-file offline HTML export (`markink build`).

## Installation

Requires **Node.js 22.18+** (Git is required for persistent review history).

```bash
# Install globally from npm
npm install -g markink

# Or run directly without installing
npx -y markink notes/ --open
```

For local development from source:

```bash
git clone https://github.com/iluluyu/markink.git && cd markink
npm ci && npm link
```

## Quick Start

```bash
# Live preview (file, directory, HTML page, or image gallery)
markink examples/research-report.md
markink examples/study-notes/ --open
markink examples/interactive-explainer.md --theme dark

# Detached preview (prints JSON { url, pid, files, root, annotationsDir })
markink notes/ --detach

# Standalone offline single-file HTML export
markink build examples/research-report.md -o dist/report.html

# Human-AI annotation handoff
markink review list
markink review annotations notes/ --brief --status open
markink review reply notes/ <annotation-id> "Updated section 2 with the derivation."
```

## CLI Reference

```text
markink [dev] <file.md | file.html | image | dir>... [options]
markink build <inputs...> [-o <output.html>] [--root <dir>] [--theme auto|light|dark]
markink review list [dir]
markink review annotations <inputs...> [--brief] [--status open|replied] [--since <ISO>]
markink review reply <inputs...> <annotation-id> <text>
```

Common options:
- `-p, --port <n>`: server port (default `4321`; auto-selects a free port if occupied)
- `-d, --detach`: background preview server and output JSON metadata
- `--open`: open the preview URL in the default browser
- `--root <dir>`: explicit source root for relative links and local assets
- `--theme <auto|light|dark>`: initial appearance preference (default `auto`)
- `--annotations-dir <dir>`: custom review storage directory (default `designs/rev`)

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `d` | Toggle light / dark theme |
| `t` | Toggle outline / document sidebar |
| `r` | Toggle quiet reading mode |
| `⌘E` / `Ctrl+E` | Toggle split-screen source editor |
| `-` / `=` / `0` | Anchored non-reflow canvas zoom |
| `Space` + drag | Pan zoomed canvas |
| `[` / `]` | Previous / next document |
| `P` / `Shift+P` / `E` | Pencil / Pen / Eraser ink tools |
| `?` | Open controls & shortcuts popover |

## Companion Tools

- [**TeXInk**](https://github.com/iluluyu/texink) (`npm install -g texink`): local-first LaTeX & PDF SyncTeX review canvas that shares `designs/rev/` history with MarkInk and supports mixed TeX + Markdown multi-paper tabs.
- [**stylus**](https://github.com/iluluyu/stylus): Agent Skills collection including `markdown-preview` and `tex-preview` workflows.

## Testing

```bash
npm test
npm run test:browser
```

## License

[MIT](LICENSE)
