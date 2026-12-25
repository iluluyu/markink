import { createRequire } from "node:module";
import MagicString from "magic-string";
import { compileVueTemplate } from "./vue-compiler.mjs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";

const within = (dir, file) => file === dir || file.startsWith(dir.endsWith(sep) ? dir : dir + sep);
const privatePath = (file) => {
  const parts = file.split(sep);
  return parts.some((part, i) => part === "history.git" || part === ".git" ||
    (part === "designs" && parts[i + 1] === "rev"));
};
const denied = () => Object.assign(new Error("文件超出预览范围或位于私有目录。"), { status: 403 });

// Check both the requested name and the object it currently resolves to. Never
// cache a file's realpath across requests: editors replace files on save.
export async function createFilePolicy(root, { dir, revDir } = {}) {
  root = resolve(root);
  const canonicalRoot = await realpath(root);
  const excluded = new Set([dir, revDir].filter(Boolean).map(p => resolve(p)));
  for (const path of [...excluded]) {
    try { excluded.add(await realpath(path)); }
    catch (err) { if (err.code !== "ENOENT") throw err; }
  }
  const allowed = (base, file) => within(base, file) && !privatePath(file) &&
    ![...excluded].some(path => within(path, file));
  async function check(path) {
    const file = resolve(path);
    if (!allowed(root, file)) throw denied();
    const canonical = await realpath(file);
    if (!allowed(canonicalRoot, canonical)) throw denied();
    return canonical;
  }
  async function file(path) {
    const canonical = await check(path);
    if (!(await stat(canonical)).isFile()) throw Object.assign(new Error("文件不存在。"), { status: 404 });
    return canonical;
  }
  return { root, canonicalRoot, check, file };
}

export const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
};

const escapeAttr = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
  .replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// An opaque sandbox cannot expose contentDocument. Measure the body, NOT the
// viewport-sized root scrollHeight. No padding is added on each resize.
const resizeScript = `<script data-md-resize>(function(){
  if(parent===window)return;
  let last=0, frame=0, previousViewport=0, overshoot=false;
  function report(){
    frame=0;
    const body=document.body;
    if(!body)return;
    const box=body.getBoundingClientRect();
    const margin=parseFloat(getComputedStyle(body).marginBottom)||0;
    // In quirks mode body.scrollHeight can equal the frame viewport.
    const bottom=document.compatMode==='CSS1Compat'?Math.max(box.bottom,box.top+body.scrollHeight):box.bottom;
    const height=Math.ceil(bottom+margin);
    // A 100vh body plus margins would grow by the margins on every pass.
    const viewportDelta=innerHeight-previousViewport;
    previousViewport=innerHeight;
    // A larger jump may be content arriving during a resize. Permit it once,
    // but stop repeated overshoot (e.g. 110vh) as well as exact 100vh loops.
    const growing=last && viewportDelta>0 && height-last>=viewportDelta && height>innerHeight;
    if(growing && (height-last===viewportDelta || overshoot))return;
    overshoot=Boolean(growing);
    if(height>0 && height!==last){
      last=height;
      parent.postMessage({type:'md-preview-resize',height},'*');
    }
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(report)}
  function start(){
    if(window.ResizeObserver)new ResizeObserver(schedule).observe(document.body);
    document.fonts?.ready.then(schedule);
    schedule();
  }
  // Pointer events inside the sandbox do not bubble into the reader.
  let hovering=false;
  function reportHover(e,on){
    if(!e.isTrusted || e.pointerType==='touch' || hovering===on)return;
    hovering=on;
    parent.postMessage({type:'md-preview-hover',on},'*');
  }
  addEventListener('pointermove',e=>reportHover(e,true),{passive:true});
  addEventListener('pointerout',e=>{if(!e.relatedTarget)reportHover(e,false)});
  addEventListener('dblclick',e=>{
    if(!e.isTrusted || e.defaultPrevented || e.button!==0 ||
       e.target.closest('button,a,input,select,textarea,label,summary,[contenteditable],[role="button"],[role="slider"]'))return;
    parent.postMessage({type:'md-preview-enlarge'},'*');
  });
  addEventListener('keydown',e=>{
    if(e.isTrusted && !e.defaultPrevented && e.key==='Escape')parent.postMessage({type:'md-preview-dismiss'},'*');
  });
  addEventListener('load',schedule);
  addEventListener('resize',schedule);
  addEventListener('message',e=>{
    if(e.source!==parent || !e.data)return;
    if(e.data.type==='md-preview-measure'){last=0;schedule();}
    else if(e.data.type==='markink-theme' && (e.data.theme==='light' || e.data.theme==='dark')){
      document.documentElement.dataset.theme=e.data.theme;
      document.dispatchEvent(new CustomEvent('markink:theme',{detail:{theme:e.data.theme}}));
    }
  });
  parent.postMessage({type:'md-preview-theme-req'},'*');
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();</script>`;

export function withResizeReporter(html) {
  if (html.includes("<script data-md-resize>")) return html;
  const end = html.search(/<\/body\s*>\s*(?:<\/html\s*>)?\s*$/i);
  return end < 0 ? html + resizeScript : html.slice(0, end) + resizeScript + html.slice(end);
}

const require = createRequire(import.meta.url);
let compilerDom;
export function getCompilerDom() {
  return compilerDom ??= require("@vue/compiler-dom");
}

function* elements(node, NodeTypes) {
  for (const child of node.children || []) {
    if (child.type !== NodeTypes.ELEMENT) continue;
    yield child;
    yield* elements(child, NodeTypes);
  }
}

// Operate on exact attribute ranges, not strings that happen to look like
// attributes in JS, :src, data-raw-md, comments or encoded srcdoc payloads.
export function htmlElements(source) {
  const { parse, NodeTypes } = getCompilerDom();
  return elements(parse(source, { parseMode: "html", delimiters: ["\0{", "}\0"], onError() {} }), NodeTypes);
}

export function createAssets({ policy, standalone = false, watchedFiles = new Set(), warnings = [] }) {
  const reported = new Set();
  function warn(dir, ref, why) {
    const text = `${relative(policy.root, dir) || "."}: ${ref} (${why})`;
    if (standalone && !reported.has(text)) { warnings.push(text); reported.add(text); }
  }

  async function locate(ref, dir, chain) {
    ref = ref.trim();
    if (!ref || /^(?:#|data:)/i.test(ref)) return { url: ref };
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(ref)) {
      warn(dir, ref, "远程或非本地资源，无法离线内联");
      return { url: !standalone && /^(?:https?:)?\/\//i.test(ref) ? ref : "about:blank" };
    }
    let file;
    try {
      const [path, tail = ""] = ref.split(/([?#].*)/s);
      file = resolve(path.startsWith("/") ? policy.root : dir, decodeURIComponent(path.replace(/^\/(?:_file\/)?/, "")));
      const real = await policy.file(file);
      if (chain.has(real)) { warn(dir, ref, "循环依赖"); return { url: "about:blank" }; }
      const ext = extname(file).toLowerCase();
      const mime = MIME[ext]?.split(";")[0];
      if (!mime) { warn(dir, ref, "不支持的资源类型"); return { url: standalone ? "about:blank" : ref }; }
      watchedFiles.add(file);
      watchedFiles.add(real);
      const url = "/_file/" + relative(policy.root, file).split(sep).map(encodeURIComponent).join("/") + tail;
      return { url, real, mime, dir: dirname(file), chain: new Set([...chain, real]) };
    } catch (err) {
      // New files in an existing, permitted directory can recover on reload.
      if (!standalone && err.code === "ENOENT" && file) {
        try { await policy.check(dirname(file)); watchedFiles.add(file); }
        catch { /* Never watch a missing or forbidden parent. */ }
      }
      warn(dir, ref, err.status === 403 ? "越界或私有资源" : "资源缺失或路径无效");
      return { url: "about:blank" };
    }
  }

  async function assetUrl(ref, dir, chain) {
    const item = await locate(ref, dir, chain);
    if (!item.real) return item.url;
    let bytes;
    if (item.mime === "image/svg+xml") {
      const svg = await html(await readFile(item.real, "utf8"), item.dir, item.chain);
      bytes = Buffer.from(svg);
    } else if (item.mime === "text/css") {
      bytes = Buffer.from(await css(await readFile(item.real, "utf8"), item.dir, item.chain));
    }
    if (!standalone) return item.url;
    bytes ??= await readFile(item.real);
    const hash = ref.includes("#") ? ref.slice(ref.indexOf("#")) : "";
    return `data:${item.mime};base64,${bytes.toString("base64")}${hash}`;
  }

  async function css(source, dir, chain = new Set()) {
    const out = new MagicString(source);
    // Skip comments and plain strings; resolve nested imports relative to the
    // stylesheet, not to the document containing its <link>.
    const refs = /\/\*[\s\S]*?\*\/|@import\s+(["'])(.*?)\1|url\(\s*(?:(["'])(.*?)\3|([^'"()]*?))\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;
    for (const match of source.matchAll(refs)) {
      const ref = match[2] ?? match[4] ?? match[5];
      if (!ref) continue;
      const url = await assetUrl(ref, dir, chain);
      if (url !== ref) out.overwrite(match.index, match.index + match[0].length,
        (match[1] ? "@import " : "") + `url(${JSON.stringify(url)})`);
    }
    return out.toString();
  }

  async function html(source, dir, chain = new Set()) {
    if (!/<(?:img|image|use|script|style|iframe|link|source|video|audio|input)\b|\s(?:style|data-vue-island)\s*=/i.test(source)) return source;
    const { NodeTypes } = getCompilerDom();
    const out = new MagicString(source);
    for (const node of htmlElements(source)) {
      const tag = node.tag.toLowerCase();
      const attrs = new Map(node.props.filter(p => p.type === NodeTypes.ATTRIBUTE).map(p => [p.name.toLowerCase(), p]));
      const get = key => attrs.get(key)?.value?.content;
      function set(key, value, name = key) {
        if (value === get(key) && key === name) return;
        const loc = attrs.get(key).loc;
        out.overwrite(loc.start.offset, loc.end.offset, `${name}="${escapeAttr(value)}"`);
      }
      const replaceNode = value => out.overwrite(node.loc.start.offset, node.loc.end.offset, value);
      if (tag === "iframe") {
        if (attrs.has("sandbox")) {
          // Never grant scripts to a caller's explicitly more restrictive sandbox.
          set("sandbox", /\ballow-scripts\b/i.test(get("sandbox") || "") ? "allow-scripts" : "");
        } else out.appendLeft(node.loc.start.offset + 7, ' sandbox="allow-scripts"');
        if (get("srcdoc") != null) {
          set("srcdoc", withResizeReporter(await html(get("srcdoc"), dir, chain)));
        } else if (get("src")) {
          const item = await locate(get("src"), dir, chain);
          if (item.mime === "text/html") {
            const body = await html(await readFile(item.real, "utf8"), item.dir, item.chain);
            if (standalone) set("src", withResizeReporter(body), "srcdoc");
            else {
              const [path, hash = ""] = item.url.split(/(#.*)/s);
              set("src", path + (path.includes("?") ? "&" : "?") + "_md_embed=1" + hash);
            }
          } else set("src", item.url);
        }
        continue;
      }
      if (tag === "link" && get("href") && /\bstylesheet\b/i.test(get("rel") || "")) {
        const item = await locate(get("href"), dir, chain);
        if (item.mime === "text/css") {
          const style = await css(await readFile(item.real, "utf8"), item.dir, item.chain);
          if (standalone) {
            const media = get("media") ? ` media="${escapeAttr(get("media"))}"` : "";
            replaceNode(`<style${media}>${style.replace(/<\/style/gi, "<\\/style")}</style>`);
            continue;
          }
        }
        set("href", item.url);
      }
      if (tag === "script" && !get("src") && get("type") === "module" && /\b(?:import|export)\b/.test(node.loc.source)) {
        warn(dir, "<script type=module>", "JS 模块依赖需要预打包");
      }
      if (tag === "script" && get("src")) {
        const item = await locate(get("src"), dir, chain);
        if (standalone && item.mime === "text/javascript") {
          const js = await readFile(item.real, "utf8");
          if (/\bimport\s*(?:\(|[\w{'"*])|\bexport\s+.*?\bfrom\s*['"]/.test(js)) {
            warn(dir, get("src"), "JS 模块依赖需要预打包");
          }
          const attributes = node.props.filter(p => p !== attrs.get("src")).map(p => " " + p.loc.source).join("");
          replaceNode(`<script${attributes}>${js.replace(/<\/script/gi, "<\\/script")}</script>`);
          continue;
        }
        set("src", item.url);
      }
      if (tag === "style" && node.children.length) {
        const { loc } = node.children[0];
        const style = await css(loc.source, dir, chain);
        if (style !== loc.source) out.overwrite(loc.start.offset, loc.end.offset, style);
      }
      if (/url\(/i.test(get("style") || "")) set("style", await css(get("style"), dir, chain));
      if (tag === "image" || tag === "use") {
        for (const key of ["href", "xlink:href"]) if (get(key)) set(key, await assetUrl(get(key), dir, chain));
      }
      if (["img", "source", "audio", "video", "input"].includes(tag) && get("src")) {
        set("src", await assetUrl(get("src"), dir, chain));
      }
      if (tag === "video" && get("poster")) set("poster", await assetUrl(get("poster"), dir, chain));
      if (get("srcset")) {
        const candidates = [];
        for (const m of get("srcset").matchAll(/(?:^|,\s*)(\S+?)(\s+[^,]+)?(?=,\s|$)/g)) {
          candidates.push(await assetUrl(m[1], dir, chain) + (m[2] || ""));
        }
        if (candidates.length) set("srcset", candidates.join(", "));
      }
      if (get("data-vue-island") && /\bvue-island\b/.test(get("class") || "")) {
        const cfg = JSON.parse(get("data-vue-island"));
        const template = await html(cfg.template, dir, chain);
        if (template !== cfg.template) cfg.render = compileVueTemplate(template);
        cfg.template = template;
        for (const style of cfg.styles) style.css = await css(style.css, dir, chain);
        set("data-vue-island", JSON.stringify(cfg));
      }
    }
    return out.toString();
  }
  return { html, css, warnings, watchedFiles };
}

export async function inlineLocalImages(source, baseDir, opts = {}) {
  const policy = opts.policy || await createFilePolicy(opts.root || baseDir, { dir: opts.annotationsDir });
  return createAssets({ ...opts, policy, standalone: true }).html(source, baseDir);
}
