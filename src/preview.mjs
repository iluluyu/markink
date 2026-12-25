import http from "node:http";
import { once } from "node:events";
import { watch, existsSync, createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, stat, readdir, realpath } from "node:fs/promises";
import { resolve, dirname, extname, basename, relative, sep, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip, createGzip } from "node:zlib";
import { buildHtmlDocument, buildLivePagePayload, ASSET_PATHS, getCombinedHljsCss } from "./template.mjs";
import { reviewClient } from "./workspace.mjs";
import { annotationConfig, createAnnotationStore, collectAnnotations, readReviewIndex } from "./annotation-store.mjs";
import { createSourceStore } from "./source-store.mjs";

const gzipAsync = promisify(gzip);
const PKG_JSON_PATH = fileURLToPath(new URL("../package.json", import.meta.url));
let cachedVersion = null;
async function getPackageVersion() {
  if (cachedVersion) return cachedVersion;
  try {
    cachedVersion = JSON.parse(await readFile(PKG_JSON_PATH, "utf8")).version || "0.0.1";
  } catch {
    cachedVersion = "0.0.1";
  }
  return cachedVersion;
}

function acceptsGzip(req) {
  const encodings = (req.headers['accept-encoding'] || '').toLowerCase().split(',');
  const quality = coding => {
    const item = encodings.find(value => value.split(';', 1)[0].trim() === coding);
    if (!item) return undefined;
    const weight = item.match(/;\s*q\s*=\s*([^;]+)/);
    return weight ? Number(weight[1]) : 1;
  };
  return (quality('gzip') ?? quality('*') ?? 0) > 0;
}

function byteLru(maxBytes, maxEntries = Infinity) {
  const entries = new Map();
  let bytes = 0;
  function remove(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    bytes -= entry.size;
  }
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, size) {
      remove(key);
      if (size > maxBytes) return;
      while (entries.size >= maxEntries || bytes + size > maxBytes) {
        remove(entries.keys().next().value);
      }
      entries.set(key, { value, size });
      bytes += size;
    },
    clear() {
      entries.clear();
      bytes = 0;
    },
  };
}

const SMALL_ASSET_LIMIT = 128 * 1024;
const STATIC_ASSET_CACHE = byteLru(2 * 1024 * 1024);
const COMPRESSIBLE = /^(?:text\/|application\/(?:javascript|json|xml)|image\/svg\+xml)/i;
async function buildEncodedPayload(buf, contentType) {
  const etag = `W/"${createHash("sha1").update(buf).digest("base64url")}"`;
  const compressible = buf.length >= 1024 && COMPRESSIBLE.test(contentType);
  const compressed = compressible ? await gzipAsync(buf, { level: 6 }) : null;
  return { buf, gzip: compressed, etag, contentType };
}

async function loadStaticAsset(cacheKey, loader, contentType) {
  let entry = STATIC_ASSET_CACHE.get(cacheKey);
  if (!entry) {
    const raw = await loader();
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8");
    entry = await buildEncodedPayload(buf, contentType);
    if (buf.length <= SMALL_ASSET_LIMIT) {
      STATIC_ASSET_CACHE.set(cacheKey, entry, buf.length + (entry.gzip?.length || 0));
    }
  }
  return entry;
}

function staticHeaders(req, res, contentType, cacheControl, etag) {
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (req.headers['if-none-match']?.split(',').some(value => {
    const tag = value.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag.slice(2);
  })) {
    res.writeHead(304, headers).end();
    return null;
  }
  return headers;
}

async function serveStaticFile(req, res, filePath, contentType, cacheControl) {
  const { size, mtimeMs } = await stat(filePath);
  if (size <= SMALL_ASSET_LIMIT) {
    const payload = await loadStaticAsset(String(filePath), () => readFile(filePath), contentType);
    return sendEncoded(req, res, payload, cacheControl);
  }
  const headers = staticHeaders(req, res, contentType, cacheControl, `W/"${size}-${mtimeMs}"`);
  if (!headers) return;
  if (acceptsGzip(req) && COMPRESSIBLE.test(contentType)) {
    res.writeHead(200, { ...headers, "Content-Encoding": "gzip" });
    await pipeline(createReadStream(filePath), createGzip({ level: 4 }), res);
  } else {
    res.writeHead(200, { ...headers, "Content-Length": size });
    await pipeline(createReadStream(filePath), res);
  }
}

function sendEncoded(req, res, payload, cacheControl) {
  const headers = staticHeaders(req, res, payload.contentType, cacheControl, payload.etag);
  if (!headers) return;
  const acceptGzip = acceptsGzip(req);
  if (acceptGzip && payload.gzip) {
    res.writeHead(200, { ...headers, "Content-Encoding": "gzip", "Content-Length": payload.gzip.length });
    res.end(payload.gzip);
  } else {
    res.writeHead(200, { ...headers, "Content-Length": payload.buf.length });
    res.end(payload.buf);
  }
}

function pageIndex(url, pages) {
  const value = Number(url.searchParams.get("p"));
  return Number.isFinite(value) ? Math.max(0, Math.min(Math.floor(value), pages.length - 1)) : 0;
}

function cacheResponse(cache, index, value) {
  if (cache.size >= 4) cache.delete(cache.keys().next().value);
  cache.set(index, value);
}

async function sendHtml(req, res, payload) {
  const { buf } = payload;
  if (buf.length > 1024 && acceptsGzip(req)) {
    payload.gzip ??= gzipAsync(buf, { level: 4 }).catch(err => {
      payload.gzip = null;
      throw err;
    });
    const gz = await payload.gzip;
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Encoding": "gzip",
      "Content-Length": gz.length,
      Vary: "Accept-Encoding",
    });
    res.end(gz);
  } else {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": buf.length,
      Vary: "Accept-Encoding",
    });
    res.end(buf);
  }
}

const fileRenderCache = byteLru(8 * 1024 * 1024, 64);

function cloneCachedPage(base) {
  return {
    ...base,
    links: [],
    backlinks: [],
    linkContexts: base.linkContexts ? [...base.linkContexts] : [],
    pageStyles: base.pageStyles ? base.pageStyles.map((s) => ({ ...s })) : [],
  };
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "history.git", "artifacts", "dist", "__pycache__"]);
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const HTML_EXT_RE = /\.html?$/i;

function escapeAttr(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function collectFiles(dir, extRe, prioritizeReadme, scannedDirs, policy, out = []) {
  if (policy?.beforeScan) await policy.beforeScan(dir);
  scannedDirs?.add(dir);
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => {
    const rank = (e) => {
      if (!e.isDirectory() && prioritizeReadme) {
        const lower = e.name.toLowerCase();
        if (lower === "readme.md" || lower === "index.md" || lower === "index.html") return 0;
      }
      return e.isDirectory() ? 2 : 1;
    };
    const r = rank(a) - rank(b);
    return r !== 0 ? r : a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
    if (entry.isDirectory() && entry.name === "rev" && basename(dir) === "designs") continue;
    const full = resolve(dir, entry.name);
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) continue;
    if (entry.isDirectory()) {
      if (policy) {
        try { await policy.check(full); }
        catch (err) { if (err.status === 403) continue; throw err; }
      }
      await collectFiles(full, extRe, prioritizeReadme, scannedDirs, policy, out);
    } else if (extRe.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function commonAncestorDir(paths) {
  if (!paths.length) return process.cwd();
  const dirs = paths.map(p => resolve(p).split(sep));
  const first = dirs[0];
  let len = first.length;
  for (const d of dirs.slice(1)) {
    let i = 0;
    while (i < len && i < d.length && first[i] === d[i]) i++;
    len = i;
  }
  return first.slice(0, len).join(sep) || sep;
}

export async function resolveInputPages(inputs, scannedDirs, policy) {
  const list = Array.isArray(inputs) ? inputs : [inputs];
  const entries = [];
  const seenFiles = new Set();
  const explicitImages = [];
  const seenImg = new Set();

  for (const item of list) {
    const abs = resolve(item);
    if (policy) await policy.check(abs);
    const info = await stat(abs);
    if (info.isDirectory()) {
      const mdFiles = await collectFiles(abs, /\.md$/i, true, scannedDirs, policy);
      if (mdFiles.length) {
        for (const f of mdFiles) {
          if (!seenFiles.has(f)) {
            seenFiles.add(f);
            entries.push({ type: "markdown", absPath: f });
          }
        }
      } else {
        const imgFiles = await collectFiles(abs, IMAGE_EXT_RE, false, scannedDirs, policy);
        if (imgFiles.length) {
          entries.push({
            type: "gallery",
            baseDir: abs,
            title: basename(abs) || "Figures Preview",
            imagePaths: imgFiles,
          });
        } else {
          const htmlFiles = await collectFiles(abs, HTML_EXT_RE, true, scannedDirs, policy);
          for (const f of htmlFiles) {
            if (!seenFiles.has(f)) {
              seenFiles.add(f);
              entries.push({ type: "html", absPath: f });
            }
          }
        }
      }
    } else if (IMAGE_EXT_RE.test(abs)) {
      if (!seenImg.has(abs)) {
        seenImg.add(abs);
        explicitImages.push(abs);
      }
    } else if (HTML_EXT_RE.test(abs)) {
      if (!seenFiles.has(abs)) {
        seenFiles.add(abs);
        entries.push({ type: "html", absPath: abs });
      }
    } else {
      if (!seenFiles.has(abs)) {
        seenFiles.add(abs);
        entries.push({ type: "markdown", absPath: abs });
      }
    }
  }

  if (explicitImages.length) {
    entries.push({
      type: "gallery",
      baseDir: commonAncestorDir(explicitImages.map(p => dirname(p))),
      title: explicitImages.length === 1 ? basename(explicitImages[0]) : "Figures Preview",
      imagePaths: explicitImages,
    });
  }

  if (!entries.length) {
    throw Object.assign(new Error(`No Markdown, HTML, or image files found in: ${list.join(", ")}`), { status: 404 });
  }
  return entries;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function buildGalleryMarkdown(entry, policy) {
  const lines = [`# ${entry.title}`, ""];
  for (const absImg of entry.imagePaths) {
    await policy.file(absImg);
    const rel = relative(entry.baseDir, absImg).split(sep).join("/");
    let meta = extname(absImg).slice(1).toUpperCase();
    try {
      const st = await stat(absImg);
      meta += ` · ${formatBytes(st.size)}`;
    } catch {
      // ignore stat failure
    }
    const encodedSrc = rel.split("/").map(encodeURIComponent).join("/");
    lines.push(`## ${rel}`, "");
    lines.push(`<div class="fig-meta">${meta}</div>`);
    lines.push(`<div class="fig-card visual-block" data-visual="image" data-zoomable="true"><img src="${encodedSrc}" alt="${escapeAttr(rel)}"></div>`, "");
  }
  return lines.join("\n");
}

async function renderHtmlEntry(entry, { serveRoot, assets, file }) {
  const rawHtml = await readFile(file, "utf8");
  const titleMatch = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : basename(entry.absPath, extname(entry.absPath));
  const relPath = relative(serveRoot, entry.absPath).split(sep).join("/") || basename(entry.absPath);
  const src = relPath.split("/").map(encodeURIComponent).join("/");
  const frameHtml = await assets.html(`<div class="html-page-stage" data-visual="widget" data-zoomable="true"><iframe class="html-embed-frame html-page-iframe" sandbox="allow-scripts" src="${escapeAttr(src)}" title="${escapeAttr(title)}"></iframe></div>`, serveRoot);
  return {
    title,
    meta: {},
    html: frameHtml,
    toc: [],
    hasMermaid: false,
    hasChart: false,
    needsVueRuntime: false,
    hasDocumentVue: false,
    hasVueIslands: false,
    hasVue: false,
    sections: {},
    linkContexts: [],
    hasReactiveKatex: false,
    vueSetup: null,
    pageStyles: [],
    excerpt: "HTML 交互页面",
    blocks: [],
    rawSource: rawHtml,
    isHtmlPage: true,
    path: relPath,
    links: [],
    backlinks: [],
  };
}

async function watchStamp(path) {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
    return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  } catch (err) {
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
  }
}

// Record the first version seen before reading a new source, asset or directory.
// Already watched paths are covered by the server's generation counter.
function trackingPolicy(policy, stamps, watchedFiles, scannedDirs) {
  async function remember(path, real = path) {
    if (stamps.has(path)) return;
    const stamp = await watchStamp(real);
    if (!stamps.has(path)) stamps.set(path, stamp);
    if (!stamps.has(real)) stamps.set(real, stamp);
  }
  return {
    ...policy,
    beforeScan(dir) {
      if (!scannedDirs.has(dir)) return remember(dir);
    },
    async file(path) {
      const real = await policy.file(path);
      if (!watchedFiles.has(path) || !watchedFiles.has(real)) await remember(path, real);
      return real;
    },
  };
}

async function renderPages(inputs, opts = {}, tracking) {
  // Keep --help, --list and CLI validation independent of the rendering stack.
  const [{ renderMarkdown, rewritePageLinks }, { createAssets, createFilePolicy }] = await Promise.all([
    import("./render.mjs"), import("./assets.mjs"),
  ]);
  const scannedDirs = new Set();
  const standalone = Boolean(opts.standalone);
  const items = (Array.isArray(inputs) ? inputs : [inputs]).map(item => resolve(item));
  const serveRoot = opts.root ? resolve(opts.root) : commonAncestorDir(await Promise.all(items.map(async item =>
    (await stat(item)).isDirectory() ? item : dirname(item))));
  const storeConfig = annotationConfig(await realpath(serveRoot), opts.annotationsDir);
  const basePolicy = opts.policy || await createFilePolicy(serveRoot, storeConfig);
  const policy = tracking
    ? trackingPolicy(basePolicy, tracking.stamps, tracking.watchedFiles, tracking.scannedDirs)
    : basePolicy;
  const entries = await resolveInputPages(inputs, scannedDirs, policy);

  const hrefFor = (index) => standalone ? `#p=${index}` : `/?p=${index}`;
  const pagesByPath = new Map();

  const watchedFiles = new Set();
  const renderedResults = await Promise.all(entries.map(async (entry) => {
    const entryWatched = new Set();
    const entryWarnings = [];
    const entryAssets = createAssets({ policy, standalone, watchedFiles: entryWatched, warnings: entryWarnings });
    const file = entry.absPath && await policy.file(entry.absPath);
    if (file) {
      entryWatched.add(entry.absPath);
      entryWatched.add(file);
    }
    if (entry.type === "html") {
      const rendered = await renderHtmlEntry(entry, { serveRoot, assets: entryAssets, file });
      return { entry, rendered, watched: entryWatched, warnings: entryWarnings };
    }

    if (entry.type === "markdown" && file) {
      const baseDir = dirname(entry.absPath);
      const source = await readFile(file, "utf8");
      const sourceHash = createHash("sha256").update(source).digest("hex");
      // Cache only the pure Markdown transform. Asset resolution depends on
      // current files, symlink targets, export mode and the caller's policy.
      const cacheKey = entry.absPath;
      const hit = fileRenderCache.get(cacheKey);
      let rendered;
      if (hit?.sourceHash === sourceHash) {
        rendered = cloneCachedPage(hit.base);
      } else {
        const fallbackTitle = basename(entry.absPath, extname(entry.absPath));
        rendered = renderMarkdown(source, { fallbackTitle, annotate: true });
        let bytes = Buffer.byteLength(rendered.rawSource) + Buffer.byteLength(rendered.html);
        for (const snippet of rendered.blockSources || []) bytes += Buffer.byteLength(snippet);
        fileRenderCache.set(cacheKey, { sourceHash, base: cloneCachedPage(rendered) }, bytes);
      }
      rendered.path = relative(serveRoot, entry.absPath).split(sep).join("/") || entry.title;
      rendered.doc = rendered.path;
      rendered.links = [];
      rendered.backlinks = [];
      rendered.html = await entryAssets.html(rendered.html, baseDir);
      for (const style of rendered.pageStyles) style.css = await entryAssets.css(style.css, baseDir);

      return { entry, rendered, watched: entryWatched, warnings: entryWarnings };
    }

    const baseDir = entry.baseDir;
    const source = await buildGalleryMarkdown(entry, policy);
    const rendered = renderMarkdown(source, { fallbackTitle: entry.title, annotate: false });
    rendered.path = relative(serveRoot, entry.baseDir).split(sep).join("/") || entry.title;
    rendered.links = [];
    rendered.backlinks = [];
    rendered.html = await entryAssets.html(rendered.html, baseDir);
    for (const style of rendered.pageStyles) style.css = await entryAssets.css(style.css, baseDir);
    return { entry, rendered, watched: entryWatched, warnings: entryWarnings };
  }));

  const pages = [];
  for (const item of renderedResults) {
    for (const w of item.watched) watchedFiles.add(w);
    if (opts.warnings) {
      for (const warn of item.warnings) {
        if (!opts.warnings.includes(warn)) opts.warnings.push(warn);
      }
    }
    const idx = pages.length;
    pages.push(item.rendered);
    if (item.entry.type === "html" || item.entry.type === "markdown") {
      pagesByPath.set(item.entry.absPath, { index: idx, page: item.rendered, file: item.entry.absPath });
    }
  }

  const aliases = new Map();
  for (const target of pagesByPath.values()) {
    for (const name of new Set([target.page.title, basename(target.file, extname(target.file))].map((s) => s.toLowerCase()))) {
      aliases.set(name, aliases.has(name) ? null : target);
    }
  }
  pages.forEach((page, index) => {
    const file = entries[index].absPath;
    if (!file || entries[index].type === "html") return;
    const resolveWiki = (name) => {
      if (!name) return pagesByPath.get(file);
      const hasExt = /\.(?:md|html?)$/i.test(name);
      const candidates = hasExt ? [name] : [`${name}.md`, `${name}.html`];
      for (const cand of candidates) {
        const relativeTarget = pagesByPath.get(resolve(dirname(file), cand));
        if (relativeTarget) return relativeTarget;
        const rootTarget = pagesByPath.get(resolve(serveRoot, cand));
        if (rootTarget) return rootTarget;
      }
      return aliases.get(name.replace(/\.(?:md|html?)$/i, "").toLowerCase());
    };
    const links = new Map();
    page.html = rewritePageLinks(page.html, { file, pagesByPath, resolveWiki, hrefFor, linkContexts: page.linkContexts,
      addLink(target, context) {
        if (target === index) return;
        if (!links.has(target)) links.set(target, []);
        if (context) links.get(target).push(context);
      } });
    page.links = [...links.keys()];
    page.linkContexts = Object.fromEntries(links);
  });

  // Compute reverse bi-directional backlinks across all pages
  pages.forEach((page, fromIndex) => {
    for (const toIndex of page.links) {
      const target = pages[toIndex];
      if (!target || toIndex === fromIndex) continue;
      target.backlinks.push({
        index: fromIndex,
        title: page.title,
        path: page.path,
        excerpt: page.excerpt,
        mutual: target.links.includes(fromIndex),
        contexts: page.linkContexts[toIndex],
      });
    }
  });

  return { entries, pages, serveRoot, watchedFiles, scannedDirs, policy: basePolicy, storeConfig };
}

export async function renderFileToHtml(inputs, opts = {}) {
  const { pages } = await renderPages(inputs, opts);
  return buildHtmlDocument({ pages }, opts);
}

export async function exportStandaloneHtml(inputs, outPath, opts = {}) {
  const absOut = resolve(outPath);
  const options = { ...opts, standalone: true, liveReload: false };
  const { pages, entries, watchedFiles } = await renderPages(inputs, options);
  const output = await stat(absOut).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (output) {
    const inputs = new Set(entries.flatMap(entry => entry.imagePaths || [entry.absPath]));
    for (const path of new Set([...inputs, ...watchedFiles])) {
      const input = await stat(path).catch(err => {
        if (inputs.has(path) || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err;
      });
      if (input && input.dev === output.dev && input.ino === output.ino) {
        throw new Error("Output would overwrite an input file. Choose another path with --out.");
      }
    }
  }
  const html = await buildHtmlDocument({ pages }, options);
  await mkdir(dirname(absOut), { recursive: true });
  await writeFile(absOut, html, "utf8");
  return absOut;
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req, maxBytes = 64 * 1024, label = "批注") {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw Object.assign(new Error(`${label}请求过大。`), { status: 413 });
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw Object.assign(new Error(`无效的${label}请求。`), { status: 400 }); }
}

export async function startPreviewServer(inputs, opts = {}) {
  const { MIME, withResizeReporter } = await import("./assets.mjs");
  let watchedFiles = new Set(), scannedDirs = new Set();
  const initialStamps = new Map();
  const initial = await renderPages(inputs, { ...opts, standalone: false }, {
    stamps: initialStamps, watchedFiles, scannedDirs,
  });
  const { serveRoot, policy, storeConfig } = initial;
  const { canonicalRoot } = policy;
  const sources = createSourceStore(policy);
  const annotationsDir = storeConfig.dir;
  const store = createAnnotationStore(annotationsDir, { ...storeConfig, serveRoot: canonicalRoot });
  const port = opts.port ?? 0;
  const clients = new Set();
  const dirWatchers = new Map();
  let generation = 0;
  let cached, pending;
  let closing = false;

  let idleTimer;
  function scheduleIdleTrim() {
    if (closing) return;
    if (idleTimer) return idleTimer.refresh();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      cached?.htmlCache.clear();
      cached?.pagePayloadCache.clear();
      STATIC_ASSET_CACHE.clear();
    }, 60_000).unref();
  }

  function broadcast(message) {
    for (const res of clients) {
      if (res.destroyed || res.closed || res.writableEnded) {
        clients.delete(res);
        continue;
      }
      try { res.write(message); } catch { clients.delete(res); }
    }
  }

  let lastHttpAnnotationAt = 0;
  function notifyAnnotations(doc) {
    if (doc) {
      lastHttpAnnotationAt = Date.now();
      clearTimeout(annotationTimer);
    }
    broadcast(`event: annotations\ndata: ${JSON.stringify({ doc: doc || "" })}\n\n`);
  }

  const historyDir = join(annotationsDir, "history.git");
  const refsDir = join(historyDir, "refs", "heads", "md");
  const annotationWatchers = new Map();
  let annotationTimer;
  function closeAnnotationWatchers() {
    clearTimeout(annotationTimer);
    for (const watcher of annotationWatchers.values()) watcher.close();
    annotationWatchers.clear();
  }
  function watchAnnotations() {
    if (closing || !clients.size) {
      closeAnnotationWatchers();
      return;
    }
    // Before the first commit, watch the nearest existing parent for creation.
    let dir = refsDir;
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    const dirs = new Set([dir]);
    if (existsSync(historyDir)) dirs.add(historyDir); // packed-refs
    for (const [path, watcher] of annotationWatchers) {
      if (dirs.has(path)) continue;
      watcher.close();
      annotationWatchers.delete(path);
    }
    for (const path of dirs) {
      if (annotationWatchers.has(path)) continue;
      const child = relative(path, refsDir).split(sep)[0];
      try {
        const watcher = watch(path, (_, filename) => {
          const name = filename?.toString();
          if (name && child && name !== child && !(path === historyDir && name === "packed-refs")) return;
          if (closing) return;
          clearTimeout(annotationTimer);
          annotationTimer = setTimeout(() => {
            watchAnnotations();
            if (Date.now() - lastHttpAnnotationAt < 350) return;
            notifyAnnotations();
          }, 150).unref();
        });
        watcher.on("error", () => {
          watcher.close();
          annotationWatchers.delete(path);
        });
        annotationWatchers.set(path, watcher);
      } catch {
        // Best effort; a later connection or mutation retries missing watches.
      }
    }
  }

  let debounceTimer = null;
  const invalidate = () => {
    if (closing) return;
    generation++;
    cached = null;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      broadcast("event: reload\ndata: 1\n\n");
    }, 80);
  };

  function disposeWatchers() {
    if (closing) return;
    closing = true;
    clearTimeout(idleTimer);
    clearTimeout(annotationTimer);
    for (const watcher of annotationWatchers.values()) watcher.close();
    annotationWatchers.clear();
    clearTimeout(debounceTimer);
    for (const watcher of dirWatchers.values()) watcher.close();
    dirWatchers.clear();
  }

  function installWatchers(result) {
    const previousFiles = watchedFiles;
    const previousDirs = scannedDirs;
    ({ watchedFiles, scannedDirs } = result);
    const dirs = new Set([...scannedDirs, ...[...watchedFiles].map((p) => dirname(p))]);
    for (const [dir, watcher] of dirWatchers) {
      if (dirs.has(dir)) continue;
      watcher.close();
      dirWatchers.delete(dir);
    }
    for (const dir of dirs) {
      if (closing || dirWatchers.has(dir)) continue;
      try {
        const watcher = watch(dir, (event, filename) => {
          const name = filename?.toString();
          const isRevDir = name === "rev" && basename(dir) === "designs";
          const membershipChange = event === "rename" && scannedDirs.has(dir) &&
            name && !name.startsWith(".") && !IGNORED_DIRS.has(name) && !isRevDir;
          if (!name || membershipChange || watchedFiles.has(resolve(dir, name))) invalidate();
        });
        watcher.on("error", () => {
          watcher.close();
          dirWatchers.delete(dir);
          invalidate();
        });
        dirWatchers.set(dir, watcher);
      } catch {
        // Best-effort watch
      }
    }
    return [
      ...[...watchedFiles].filter(path => !previousFiles.has(path)),
      ...[...scannedDirs].filter(dir => !previousDirs.has(dir)),
    ];
  }

  function publish(result) {
    const documents = new Map();
    result.pages.forEach((page, i) => {
      if (page.doc) documents.set(page.doc, { page, file: result.entries[i].absPath });
    });
    cached = { pages: result.pages, documents, htmlCache: new Map(), pagePayloadCache: new Map() };
    return cached;
  }

  async function rebuild(result, stamps) {
    for (;;) {
      const before = generation;
      if (!result) {
        stamps = new Map();
        result = await renderPages(inputs, { root: serveRoot, policy, annotationsDir }, {
          stamps, watchedFiles, scannedDirs,
        });
      }
      if (before === generation) {
        const added = installWatchers(result);
        // Missing assets have no stamp. Their creation also requires a rebuild.
        const changed = await Promise.all(added.map(async path => await watchStamp(path) !== stamps.get(path)));
        if (before === generation && !changed.some(Boolean)) return publish(result);
      }
      result = null;
    }
  }

  function snapshot() {
    if (cached) return cached;
    pending ??= rebuild().finally(() => { pending = null; });
    return pending;
  }

  const server = http.createServer(async (req, res) => {
    scheduleIdleTrim();
    try {
      res.setHeader("X-Content-Type-Options", "nosniff");
      const { port: localPort } = server.address();
      if (req.headers.host !== `127.0.0.1:${localPort}` && req.headers.host !== `localhost:${localPort}`) {
        return sendJson(res, 403, { error: "请使用本地预览地址。" });
      }
      const url = new URL(req.url, "http://localhost");
      const pathname = decodeURIComponent(url.pathname);

      if (opts.paperPicker && (pathname === "/api/papers" || pathname.startsWith("/open/"))) {
        return await opts.paperPicker.route(req, res, "http://" + req.headers.host);
      }
      if (pathname === "/favicon.ico") {
        res.writeHead(204).end();
        return;
      }

      if (pathname === "/" || pathname === "/index.html") {
        const { pages, htmlCache } = await snapshot();
        const activeIndex = pageIndex(url, pages);
        let payload = htmlCache.get(activeIndex);
        if (!payload) {
          payload = buildHtmlDocument({ pages }, {
            standalone: false,
            liveReload: true,
            paperPicker: opts.paperPicker,
            theme: opts.theme,
            activeIndex,
          }).then(html => ({ buf: Buffer.from(html, "utf8"), gzip: null })).catch(err => {
            if (htmlCache.get(activeIndex) === payload) htmlCache.delete(activeIndex);
            throw err;
          });
          cacheResponse(htmlCache, activeIndex, payload);
        }
        await sendHtml(req, res, await payload);
        return;
      }

      if (pathname === "/_page") {
        if ((req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) || req.headers["sec-fetch-site"] === "cross-site") {
          return sendJson(res, 403, { error: "禁止跨源访问。" });
        }
        const { pages, pagePayloadCache } = await snapshot();
        const activeIndex = pageIndex(url, pages);
        let buf = pagePayloadCache.get(activeIndex);
        if (!buf) {
          buf = Buffer.from(JSON.stringify(buildLivePagePayload(pages, activeIndex)), "utf8");
          cacheResponse(pagePayloadCache, activeIndex, buf);
        }
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Length": buf.length,
        });
        res.end(buf);
        return;
      }

      if ((pathname === "/_source" || pathname === "/_annotations") &&
          ((req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) || req.headers["sec-fetch-site"] === "cross-site")) {
        return sendJson(res, 403, { error: "禁止跨源访问。" });
      }
      if (pathname === "/_source") {
        const doc = url.searchParams.get("doc");
        try {
          const target = (await snapshot()).documents.get(doc);
          if (!target) return sendJson(res, 404, { error: "文档不在预览范围内。" });
          if (req.method === "GET") {
            return sendJson(res, 200, { doc, ...await sources.read(target.file) });
          }
          if (req.method !== "PUT") return sendJson(res, 405, { error: "不支持此方法。" });
          if (req.headers.origin !== `http://${req.headers.host}` || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
            return sendJson(res, 403, { error: "只允许预览页面保存源码。" });
          }
          const input = await readJson(req, 2 * 1024 * 1024, "源码");
          const result = await sources.save(target.file, input);
          if (result.error) return sendJson(res, 409, result);
          invalidate();
          return sendJson(res, 200, { doc, ...result });
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.status ? err.message : "无法读写本地源码文件。" });
        }
      }

      if (pathname === "/_annotations") {
        const doc = url.searchParams.get("doc");
        try {
          if (req.method === "GET") {
            if (!(await snapshot()).documents.has(doc)) return sendJson(res, 404, { error: "文档不在预览范围内。" });
            const { tag, notes } = await store.snapshot(doc, req.headers["if-none-match"]);
            if (!notes) {
              res.writeHead(304, { ETag: tag, "Cache-Control": "no-store" }).end();
              return;
            }
            return sendJson(res, 200, notes, { ETag: tag });
          }
          if (req.method !== "POST" && req.method !== "PATCH" && req.method !== "DELETE") return sendJson(res, 405, { error: "不支持此方法。" });
          if (req.headers.origin !== `http://${req.headers.host}` || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
            return sendJson(res, 403, { error: "只允许预览页面提交批注。" });
          }
          const input = await readJson(req);
          const target = (await snapshot()).documents.get(doc);
          if (!target) return sendJson(res, 404, { error: "文档不在预览范围内。" });
          function mutationResponse(status, body) {
            sendJson(res, status, body);
            notifyAnnotations(doc);
            watchAnnotations();
          }
          if (req.method === "PATCH") {
            if (Array.isArray(input.ids)) {
              const updated = await store.setResolved(doc, input.ids, {
                resolved: input.resolved !== false,
                resolution: input.resolution,
                by: "user",
              });
              return mutationResponse(200, { notes: updated });
            }
            if (typeof input.resolved === "boolean" || (input.resolution !== undefined && input.body === undefined)) {
              const updated = await store.setResolved(doc, input.id, {
                resolved: input.resolved !== false,
                resolution: input.resolution,
                by: "user",
              });
              return mutationResponse(200, updated);
            }
            const updated = await store.update(doc, input.id, input.body);
            return mutationResponse(200, updated);
          }
          if (req.method === "DELETE") {
            if (Array.isArray(input.ids)) {
              const result = await store.removeMany(doc, input.ids);
              return mutationResponse(200, result);
            }
            await store.remove(doc, input.id, { eraserReplies: input.eraserReplies, eraserConfirmed: input.eraserConfirmed });
            return mutationResponse(200, { id: input.id });
          }
          if (input.action === "reply") {
            const savedReply = await store.reply(doc, input.id, input.body, {
              author: "user",
              resolve: Boolean(input.resolve),
              resolution: input.resolution,
            });
            return mutationResponse(201, savedReply);
          }
          if (target.page.revision === input.revision) {
            const source = await readFile(await policy.file(target.file), "utf8").catch((err) => {
              if (err.code === "ENOENT") return null;
              throw err;
            });
            if (source === null || createHash("sha256").update(source).digest("hex") !== input.revision) {
              invalidate();
              return sendJson(res, 409, { error: "源文件已改变，请刷新后重新选取位置；草稿仍会保留。" });
            }
          }
          const saved = await store.add(target.page, input);
          return mutationResponse(201, saved);
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.status ? err.message : "无法读写本地批注，请检查存储路径和权限。" });
        }
      }

      if (pathname === "/_events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        clients.add(res);
        res.once("close", () => {
          clients.delete(res);
          if (!clients.size) closeAnnotationWatchers();
        });
        watchAnnotations();
        return;
      }

      if (pathname === "/_preview-assets/review-client.js" || pathname === "/_preview-assets/drawing-tools.js" ||
          pathname === "/_preview-assets/ink-eraser.js") {
        const fileUrl = new URL(basename(pathname), reviewClient);
        const payload = await loadStaticAsset(pathname, () => readFile(fileUrl), MIME[".js"]);
        sendEncoded(req, res, payload, "public, max-age=0, must-revalidate");
        return;
      }
      if (pathname === "/_preview-assets/katex/katex.min.css") {
        const payload = await loadStaticAsset(pathname, () => readFile(ASSET_PATHS.katexCss), "text/css; charset=utf-8");
        sendEncoded(req, res, payload, "public, max-age=86400");
        return;
      }
      if (pathname === "/_preview-assets/katex/katex.min.js") {
        return await serveStaticFile(req, res, ASSET_PATHS.katexJs, "text/javascript; charset=utf-8", "public, max-age=86400");
      }
      if (pathname.startsWith("/_preview-assets/katex/fonts/")) {
        const fontName = pathname.slice("/_preview-assets/katex/fonts/".length);
        const fontPath = resolve(ASSET_PATHS.katexFontsDir, fontName);
        if (!fontPath.startsWith(ASSET_PATHS.katexFontsDir + sep)) {
          res.writeHead(403).end("Forbidden");
          return;
        }
        return await serveStaticFile(req, res, fontPath, MIME[extname(fontPath)] || "application/octet-stream", "public, max-age=31536000, immutable");
      }
      if (pathname === "/_preview-assets/hljs.css") {
        const payload = await loadStaticAsset(pathname, () => getCombinedHljsCss(), "text/css; charset=utf-8");
        sendEncoded(req, res, payload, "public, max-age=86400");
        return;
      }
      if (pathname === "/_preview-assets/mermaid.min.js") {
        return await serveStaticFile(req, res, ASSET_PATHS.mermaidJs, "text/javascript; charset=utf-8", "public, max-age=86400");
      }
      if (pathname === "/_preview-assets/chart.umd.min.js") {
        return await serveStaticFile(req, res, ASSET_PATHS.chartJs, "text/javascript; charset=utf-8", "public, max-age=86400");
      }
      if (pathname === "/_preview-assets/vue.global.prod.js") {
        return await serveStaticFile(req, res, ASSET_PATHS.vueJs, "text/javascript; charset=utf-8", "public, max-age=86400");
      }
      if (pathname.startsWith("/_preview-assets/client/")) {
        const name = pathname.slice("/_preview-assets/client/".length);
        if (ASSET_PATHS.clientFiles.includes(name)) {
          const payload = await loadStaticAsset(pathname, () => readFile(resolve(ASSET_PATHS.clientDir, name)), MIME[".js"]);
          sendEncoded(req, res, payload, "public, max-age=0, must-revalidate");
          return;
        }
      }

      const rel = pathname.startsWith("/_file/") ? pathname.slice("/_file/".length) : pathname.replace(/^\/+/, "");
      const candidate = resolve(serveRoot, rel);
      const realCandidate = await policy.file(candidate);
      res.writeHead(200, {
        "Content-Type": MIME[extname(candidate).toLowerCase()] || "application/octet-stream",
        ...(/\.(?:html?|svg)$/i.test(candidate) && { "Content-Security-Policy": "sandbox allow-scripts" }),
        "Cache-Control": "no-store",
      });
      if (HTML_EXT_RE.test(candidate) && url.searchParams.has("_md_embed", "1")) {
        res.end(withResizeReporter(await readFile(realCandidate, "utf8")));
      } else res.end(await readFile(realCandidate));
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err.status === 403) return res.writeHead(403).end("Forbidden");
      res.writeHead(404).end("Not found");
    }
  });

  async function listen(requestedPort) {
    server.listen(requestedPort, "127.0.0.1");
    await once(server, "listening");
  }

  try {
    const first = await rebuild(initial, initialStamps);
    await store.syncIndex([...first.documents.keys()]);
    await listen(port).catch(err => {
      if (err.code !== "EADDRINUSE" || port === 0) throw err;
      return listen(0);
    });
  } catch (err) {
    disposeWatchers();
    throw err;
  }

  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    files: [...watchedFiles],
    root: serveRoot,
    annotationsDir,
    close: async () => {
      disposeWatchers();
      for (const client of clients) client.end();
      clients.clear();
      await new Promise((ok, fail) => server.close((err) => (err ? fail(err) : ok())));
    },
  };
}

function openBrowser(url) {
  import("node:child_process").then(({ spawn }) => {
    const [cmd, args] = process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  }).catch(() => {});
}

function parseArgs(rawArgv) {
  const argv = [...rawArgv];
  let subcommand = null;
  let reviewAction = null;

  if (argv[0] === "dev" || argv[0] === "build" || argv[0] === "review") {
    subcommand = argv.shift();
    if (subcommand === "review" && argv[0] && !argv[0].startsWith("-")) {
      if (["list", "annotations", "reply", "resolve", "reopen"].includes(argv[0])) {
        reviewAction = argv.shift();
      } else {
        throw new Error(`Unknown review action: ${argv[0]}. Expected list, annotations, reply, resolve, or reopen.`);
      }
    }
  }

  const args = {
    subcommand,
    reviewAction,
    files: [],
    out: null,
    port: 4321,
    root: null,
    theme: "auto",
    open: false,
    serve: false,
    detach: false,
    help: false,
    version: false,
  };

  if (reviewAction === "list") args.list = true;
  if (reviewAction === "annotations") args.annotations = true;

  let i = 0;
  const take = (usage) => {
    const value = argv[++i];
    if (!value?.trim() || value.startsWith("--") || /^-[hdopv]$/.test(value)) {
      throw new Error(`Expected ${usage}.`);
    }
    return value;
  };
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      args.files.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "-v" || a === "--version") args.version = true;
    else if (a === "-o" || a === "--out") args.out = take(`${a} <output.html>`);
    else if (a === "-p" || a === "--port") {
      const value = take(`${a} <port>`);
      if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error(`${a} must be an integer from 0 to 65535.`);
      args.port = Number(value);
    } else if (a === "--root") args.root = take("--root <dir>");
    else if (a === "--annotations-dir") args.annotationsDir = take("--annotations-dir <dir>");
    else if (a === "--theme") {
      const value = take("--theme <auto|light|dark>");
      if (!["auto", "light", "dark"].includes(value)) throw new Error("--theme must be auto, light, or dark.");
      args.theme = value;
    } else if (a === "--open") args.open = true;
    else if (a === "--list") args.list = true;
    else if (a === "--annotations") args.annotations = true;
    else if (a === "--brief") args.brief = true;
    else if (a === "--status") {
      const value = take("--status <open|replied|resolved>");
      if (!["open", "replied", "resolved"].includes(value)) throw new Error("--status must be open, replied, or resolved.");
      args.status = value;
    } else if (a === "--since") {
      const date = new Date(take("--since <ISO date>"));
      if (!Number.isFinite(date.getTime())) throw new Error("--since must be a valid date (e.g. 2026-01-01T00:00:00Z).");
      args.since = date.toISOString();
    } else if (a === "--reply") {
      const usage = "--reply <annotation-id> <text>";
      const id = take(usage);
      const message = take(usage);
      if (message.length > 4000) throw new Error("--reply text must be at most 4000 characters.");
      args.reply = [id, message];
    } else if (a === "--resolve") {
      if (reviewAction === "reply" || args.reply) {
        args.resolveWithReply = true;
      } else {
        const id = take("--resolve <annotation-id> [resolution-text]");
        const next = argv[i + 1];
        let summary = "";
        if (next && !next.startsWith("-") && !existsSync(resolve(next))) {
          summary = argv[++i];
          if (summary.length > 4000) throw new Error("--resolve text must be at most 4000 characters.");
        }
        args.resolveNote = [id, summary];
      }
    } else if (a === "--reopen") {
      args.reopenNote = take("--reopen <annotation-id>");
    } else if (a === "--serve") args.serve = true;
    else if (a === "--detach" || a === "-d") args.detach = true;
    else if (a.startsWith("-")) throw new Error(`Unknown option: ${a}.`);
    else args.files.push(a);
  }

  if (args.help || args.version) return args;
  if (subcommand === "review" && !reviewAction) throw new Error("Expected review list, annotations, reply, resolve, or reopen.");
  if ([args.list, args.annotations, Boolean(args.reply) || reviewAction === "reply",
       Boolean(args.resolveNote) || reviewAction === "resolve",
       Boolean(args.reopenNote) || reviewAction === "reopen"].filter(Boolean).length > 1) {
    throw new Error("Choose a single review command.");
  }
  if (reviewAction === "reply" && !args.reply) {
    if (args.files.length < 3) {
      throw new Error("Expected: markink review reply <inputs...> <annotation-id> <text> [--resolve].");
    }
    const message = args.files.pop();
    const id = args.files.pop();
    if (message.length > 4000) throw new Error("Reply text must be at most 4000 characters.");
    args.reply = [id, message];
  }
  if (reviewAction === "resolve" && !args.resolveNote) {
    if (args.files.length < 2) {
      throw new Error("Expected: markink review resolve <inputs...> <annotation-id> [resolution-text].");
    }
    const idRe = /^(?:[\da-f]{8,16}|[\da-f-]{36})$/;
    let summary = "";
    let id;
    if (args.files.length >= 3 && idRe.test(args.files[args.files.length - 2]) && !idRe.test(args.files[args.files.length - 1])) {
      summary = args.files.pop();
      id = args.files.pop();
    } else {
      id = args.files.pop();
    }
    if (summary.length > 4000) throw new Error("Resolution text must be at most 4000 characters.");
    args.resolveNote = [id, summary];
  }
  if (reviewAction === "reopen" && !args.reopenNote) {
    if (args.files.length < 2) {
      throw new Error("Expected: markink review reopen <inputs...> <annotation-id>.");
    }
    args.reopenNote = args.files.pop();
  }

  if (subcommand === "build" && !args.out && args.files.length) {
    const first = resolve(args.files[0]);
    const stem = basename(first, extname(first)) || "markink-export";
    args.out = resolve(process.cwd(), `${stem}.html`);
    if (args.out === first) args.out = resolve(process.cwd(), `${stem}.markink.html`);
  }

  return args;
}

async function spawnDetached(args) {
  const { fork } = await import("node:child_process");
  const childArgs = [...args.files.map((f) => resolve(f)), "--port", String(args.port), "--theme", args.theme];
  if (args.root) childArgs.push("--root", resolve(args.root));
  if (args.annotationsDir) childArgs.push("--annotations-dir", resolve(args.annotationsDir));
  if (args.out) childArgs.push("--out", resolve(args.out), "--serve");

  const child = fork(fileURLToPath(import.meta.url), childArgs, {
    detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const info = await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => fail(new Error(`Preview server exited early (${code}).`)));
    child.once("message", done);
  });
  if (child.connected) child.disconnect();
  child.unref();
  if (info.error) {
    child.kill();
    throw new Error(info.error);
  }
  return info;
}

const HELP_TEXT = `MarkInk — Offline-first interactive visual canvas for Markdown, Vue 3, SVG, HTML & reviews

Usage:
  markink [dev] <file.md | file.html | image | dir>... [options]
  markink build <inputs...> [-o <output.html>] [--root <dir>] [--theme auto|light|dark]
  markink review list [dir]
  markink review annotations <inputs...> [--brief] [--status open|replied|resolved] [--since <ISO>]
  markink review reply <inputs...> <annotation-id> <text> [--resolve]
  markink review resolve <inputs...> <annotation-id> [resolution-text]
  markink review reopen <inputs...> <annotation-id>

Options:
  -p, --port <n>            Server port (default: 4321, auto-picks free port if occupied)
  -d, --detach              Run preview server in background and print JSON metadata
  -o, --out <file.html>     Export standalone offline HTML file
      --serve               Keep serving live preview even when --out is provided
      --open                Open the preview URL in the default browser
      --root <dir>          Explicit root directory for relative links and assets
      --theme <mode>        Default theme: auto (default), light, or dark
      --annotations-dir <d> Custom directory for review state (default: designs/rev)
      --list                Shortcut for: markink review list [dir]
      --annotations         Shortcut for: markink review annotations
      --reply <id> <text>   Shortcut for: markink review reply
  -v, --version             Print MarkInk version
  -h, --help                Show this help message`;

export async function runCli(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`markink: ${err.message} See --help.`);
    process.exitCode = 1;
    return;
  }
  if (args.version) {
    console.log(await getPackageVersion());
    return;
  }
  if (args.help || (!args.list && !args.files.length)) {
    console.log(HELP_TEXT);
    if (!args.help) process.exitCode = 1;
    return;
  }

  if (args.list) {
    if (args.files.length > 1) {
      console.error("markink: Pass at most one directory with --list.");
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(await readReviewIndex(args.files[0] || process.cwd()), null, 2));
    return;
  }

  if (args.annotations || args.reply || args.resolveNote || args.reopenNote) {
    const { pages, serveRoot } = await renderPages(args.files, { root: args.root, annotationsDir: args.annotationsDir });
    const canonicalRoot = await realpath(serveRoot);
    const storeConfig = annotationConfig(canonicalRoot, args.annotationsDir);
    const dir = storeConfig.dir;
    const store = createAnnotationStore(dir, { ...storeConfig, serveRoot: canonicalRoot });
    const isRead = Boolean(args.annotations);
    const annotations = await collectAnnotations(pages, store, isRead ? {
      since: args.since,
      status: args.status,
      brief: args.brief,
    } : undefined);
    if (args.reply) {
      const [id, message] = args.reply;
      const note = annotations.find((item) => item.id === id);
      if (!note) throw new Error(`Annotation not found in supplied documents: ${id}`);
      console.log(JSON.stringify(await store.reply(note.file, id, message, {
        author: "agent",
        resolve: Boolean(args.resolveWithReply),
      })));
    } else if (args.resolveNote) {
      const [id, summary] = args.resolveNote;
      const note = annotations.find((item) => item.id === id);
      if (!note) throw new Error(`Annotation not found in supplied documents: ${id}`);
      console.log(JSON.stringify(await store.setResolved(note.file, id, {
        resolved: true,
        resolution: summary,
        by: "agent",
      })));
    } else if (args.reopenNote) {
      const id = args.reopenNote;
      const note = annotations.find((item) => item.id === id);
      if (!note) throw new Error(`Annotation not found in supplied documents: ${id}`);
      console.log(JSON.stringify(await store.setResolved(note.file, id, {
        resolved: false,
        by: "agent",
      })));
    } else {
      console.log(JSON.stringify({ root: serveRoot, annotationsDir: dir, annotations }, null, 2));
    }
    return;
  }

  if (args.detach) {
    const info = await spawnDetached(args);
    for (const warning of info.warnings || []) console.error("markink: 离线导出警告：" + warning);
    if (args.open && info.url) openBrowser(info.url);
    console.log(JSON.stringify(info));
    return;
  }

  const warnings = [];
  if (args.out) {
    const out = await exportStandaloneHtml(args.files, args.out, {
      root: args.root,
      annotationsDir: args.annotationsDir,
      theme: args.theme,
      warnings,
    });
    for (const warning of warnings) console.error("markink: 离线导出警告：" + warning);
    if (!args.serve) {
      console.log(JSON.stringify(warnings.length ? { out, warnings } : { out }));
    }
  }

  if (!args.out || args.serve) {
    const server = await startPreviewServer(args.files, {
      port: args.port,
      root: args.root,
      annotationsDir: args.annotationsDir,
      theme: args.theme,
    });
    const info = { url: server.url, pid: process.pid, files: server.files, root: server.root, annotationsDir: server.annotationsDir };
    if (warnings.length) info.warnings = warnings;
    if (args.open && server.url) openBrowser(server.url);
    if (process.send) process.send(info);
    else console.log(JSON.stringify(info));
  }
}

if (import.meta.main) runCli(process.argv.slice(2)).catch((err) => {
  if (process.send) process.send({ error: err.message });
  else console.error("markink:", err.message);
  process.exitCode = 1;
});
