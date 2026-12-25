import { babelParse, compileScript, compileTemplate, MagicString, parse } from "@vue/compiler-sfc";

const filename = "markdown-widget.vue";
function descriptorOf(source) {
  const { descriptor, errors } = parse(source, { filename });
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

const MAX_CACHE = 512;
const setupCache = new Map();
const templateCache = new Map();
const sfcCache = new Map();

function memo(cache, key, compute) {
  if (cache.has(key)) return cache.get(key);
  const value = compute();
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

export function compileVueSetup(rawCode) {
  if (!rawCode.trim()) return { code: "", bindings: [] };
  return memo(setupCache, rawCode, () => compileSetup(descriptorOf(`<script setup>${rawCode}</script>`)));
}

export function compileVueTemplate(source) {
  return memo(templateCache, source, () => {
    const { code, errors } = compileTemplate({ source, filename, id: "md", transformAssetUrls: false,
      compilerOptions: { mode: "function" } });
    if (errors.length) throw errors[0];
    return code;
  });
}

export function compileVueSfc(raw) {
  return memo(sfcCache, raw, () => {
    // A template-only fence still owns an island; it must not opt prose into Vue.
    const descriptor = descriptorOf(/^\s*<(?:template|script|style)\b/i.test(raw) ? raw : `<template>${raw}</template>`);
    if (descriptor.script) throw new Error("离线组件请使用 <script setup>。");
    const template = descriptor.template?.content;
    if (!template) throw new Error("Vue 组件缺少 <template>。");
    return { ...compileSetup(descriptor), template, render: compileVueTemplate(template),
      styles: descriptor.styles.map(s => ({ scoped: Boolean(s.scoped), css: s.content.trim() })) };
  });
}
