import { createRequire } from "node:module";
import MagicString from "magic-string";

const require = createRequire(import.meta.url);
let sfc;
function getSfc() {
  return sfc ??= require("@vue/compiler-sfc");
}

const filename = "markdown-widget.vue";
function descriptorOf(source) {
  const { descriptor, errors } = getSfc().parse(source, { filename });
  if (errors.length) throw errors[0];
  return descriptor;
}

// Keep Vue's own binding analysis and setup transform. Only link the generated
// module to the offline Vue global; no user code executes in the Node process.
function compileSetup(descriptor) {
  if (!descriptor.scriptSetup) return { code: "", bindings: [] };
  if (descriptor.scriptSetup.lang && descriptor.scriptSetup.lang !== "js") {
    throw new Error("离线组件仅支持 JavaScript <script setup>。");
  }
  const { compileScript, babelParse } = getSfc();
  const compiled = compileScript(descriptor, { id: "md", genDefaultAs: "__mdComponent" });
  const body = new MagicString(compiled.content);
  const { program } = babelParse(compiled.content, { sourceType: "module" });
  for (const node of program.body) {
    if (node.type !== "ImportDeclaration") continue;
    if (node.source.value !== "vue") throw new Error(`离线组件无法导入 ${node.source.value}，仅支持 vue。`);
    const declarations = node.specifiers.map(spec => {
      const key = spec.imported?.name ?? spec.imported?.value;
      const value = key ? `__v[${JSON.stringify(key)}]` : "__v";
      return `const ${spec.local.name} = ${value};`;
    });
    body.overwrite(node.start, node.end, declarations.join("\n"));
  }
  const bindings = Object.keys(compiled.bindings).filter(key => !Object.hasOwn(compiled.imports, key));
  return { code: body.toString(), bindings };
}

// Charge UTF-8 payload bytes without serializing large compilation results.
export function createLru(maxEntries, maxBytes, valueBytes = Buffer.byteLength) {
  const entries = new Map();
  let bytes = 0;
  return (key, compute) => {
    const hit = entries.get(key);
    if (hit) {
      entries.delete(key);
      entries.set(key, hit);
      return hit.value;
    }
    const value = compute();
    const size = Buffer.byteLength(key) + valueBytes(value);
    if (size > maxBytes) return value;
    entries.set(key, { value, size });
    bytes += size;
    while (entries.size > maxEntries || bytes > maxBytes) {
      const oldest = entries.keys().next().value;
      bytes -= entries.get(oldest).size;
      entries.delete(oldest);
    }
    return value;
  };
}

function setupBytes({ code, bindings }) {
  return bindings.reduce((size, name) => size + Buffer.byteLength(name), Buffer.byteLength(code));
}

const setupCache = createLru(32, 512 * 1024, setupBytes);
const templateCache = createLru(64, 1024 * 1024);
const sfcCache = createLru(32, 2 * 1024 * 1024, value =>
  setupBytes(value) + Buffer.byteLength(value.template) + Buffer.byteLength(value.render) +
  value.styles.reduce((size, style) => size + Buffer.byteLength(style.css) + 1, 0));

export function compileVueSetup(rawCode) {
  if (!rawCode.trim()) return { code: "", bindings: [] };
  return setupCache(rawCode, () => compileSetup(descriptorOf(`<script setup>${rawCode}</script>`)));
}

export function compileVueTemplate(source) {
  return templateCache(source, () => {
    const { code, errors } = getSfc().compileTemplate({ source, filename, id: "md", transformAssetUrls: false,
      compilerOptions: { mode: "function" } });
    if (errors.length) throw errors[0];
    return code;
  });
}

export function compileVueSfc(raw) {
  return sfcCache(raw, () => {
    // A template-only fence still owns an island; it must not opt prose into Vue.
    const descriptor = descriptorOf(/^\s*<(?:template|script|style)\b/i.test(raw) ? raw : `<template>${raw}</template>`);
    if (descriptor.script) throw new Error("离线组件请使用 <script setup>。");
    const template = descriptor.template?.content;
    if (!template) throw new Error("Vue 组件缺少 <template>。");
    return { ...compileSetup(descriptor), template, render: compileVueTemplate(template),
      styles: descriptor.styles.map(s => ({ scoped: Boolean(s.scoped), css: s.content.trim() })) };
  });
}
