import { test } from "node:test";
import * as Vue from "vue";
import { compileVueSfc } from "../src/vue-compiler.mjs";
import assert from "node:assert/strict";
import fs, { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { inlineLocalImages, renderMarkdown, compileVueSetup } from "../src/render.mjs";
import { exportStandaloneHtml, startPreviewServer } from "../src/preview.mjs";
import { annotationDirectory, createAnnotationStore, collectAnnotations } from "../src/annotation-store.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const exampleMd = resolve(root, "examples/research-report.md");
const cli = resolve(root, "src/preview.mjs");

test("protects math underscores, renders KaTeX, preserves currency and code blocks", () => {
  const md = [
    "# 标题 $O(n^2)$",
    "",
    "行内公式 $a_i + b_j = c_{i,j}$ 与价格 $5 和 $10。",
    "",
    "```bash",
    "echo $HOME $a_b",
    "```",
    "",
    "$$",
    "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}",
    "$$",
    "",
    "\\begin{align}",
    "x_1 &= y_1 \\\\",
    "x_2 &= y_2",
    "\\end{align}",
  ].join("\n");

  const res = renderMarkdown(md);
  assert.match(res.html, /class="katex"/);
  assert.match(res.html, /class="math-display"/);
  assert.doesNotMatch(res.html, /<em>i<\/em>/);
  assert.match(res.html, /价格 \$5 和 \$10/);
  assert.match(res.html, /\$HOME/);
  assert.match(res.html, /\$a_b/);
  assert.equal(res.toc.length, 1);
  assert.equal(res.toc[0].level, 1);
});

test("live review preserves native details around annotated Markdown", () => {
  const source = [
    "<details>",
    "<summary>展开手算</summary>",
    "",
    "答案是 $a_t$。",
    "",
    "</details>",
    "",
    "<aside>仍然可以批注。</aside>",
  ].join("\n");
  const { html, blocks } = renderMarkdown(source, { annotate: true });
  assert.match(html, /^<details>\s*<summary>展开手算<\/summary>\s*<p data-review-block="0">[^]*class="katex"[^]*<\/p>\s*<\/details>/);
  assert.match(html, /<div data-review-block="1"><aside>/);
  assert.deepEqual(blocks.map(({ start, kind }) => [start, kind]), [[4, "paragraph_open"], [8, "html_block"]]);
});

test("builds unique TOC slugs, booktabs tables, Mermaid blocks, and Chart configs", async () => {
  const source = await readFile(exampleMd, "utf8");
  const res = renderMarkdown(source);
  assert.ok(res.toc.length >= 5);
  assert.equal(res.hasMermaid, true);
  assert.equal(res.hasChart, true);
  assert.match(res.html, /<div class="table-wrap">\s*<table>/);
  assert.match(res.html, /<pre class="mermaid">[\s\S]*A\[&quot;初态制备 \|0⟩⊗n&quot;\] --&gt; B\[&quot;参数化线路 U\(θ\)&quot;\]/);
  assert.match(res.html, /<canvas class="md-chart" data-chart=/);
});

test("exports 100% offline standalone HTML with inlined fonts, scripts, and local images", async () => {
  const temp = await mkdtemp(join(tmpdir(), "md-preview-"));
  try {
    const svgPath = join(temp, "fig.svg");
    const mdPath = join(temp, "note.md");
    const outPath = join(temp, "note.html");
    await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>', "utf8");
    await writeFile(
      mdPath,
      [
        "# Offline Note",
        "",
        "Inline $x_1 + x_2$ and table:",
        "",
        "| A | B |",
        "|---|---|",
        "| 1 | 2 |",
        "",
        "![fig](./fig.svg)",
        "",
        "```mermaid",
        "flowchart LR",
        "  A --> B",
        "```",
        "",
        "```chart",
        '{"type":"line","labels":["0","1"],"series":[{"name":"Ours","data":[1,0.2]}]}',
        "```",
      ].join("\n"),
      "utf8"
    );

    await exportStandaloneHtml(mdPath, outPath);
    const html = await readFile(outPath, "utf8");

    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /border-top:\s*1\.6px solid var\(--border-rule\)/);
    assert.match(html, /data:font\/woff2;base64,/);
    assert.match(html, /data:image\/svg\+xml;base64,/);
    assert.match(html, /<script data-asset="mermaid">/);
    assert.match(html, /<script data-asset="chartjs">/);
    assert.match(html, /border-radius:\s*var\(--radius-panel\)/);
    assert.match(html, /border-radius:\s*var\(--radius-control\)/);
    assert.match(html, /shortcuts-popover/);
    // Zero external stylesheet/script links
    assert.doesNotMatch(html, /<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//i);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("preview server serves rendered HTML, local assets, and blocks path traversal", async (t) => {
  const store = await mkdtemp(join(tmpdir(), "md-preview-store-"));
  t.after(() => rm(store, { recursive: true, force: true }));
  const server = await startPreviewServer(exampleMd, { port: 0, annotationsDir: store });
  try {
    const page = await fetch(server.url + "/");
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.match(body, /变分量子优化收敛性实验简报/);
    assert.match(body, /\/_preview-assets\/katex\/katex\.min\.css/);

    for (const asset of [
      "/_preview-assets/katex/katex.min.css",
      "/_preview-assets/katex/fonts/KaTeX_Main-Regular.woff2",
      "/_preview-assets/hljs.css",
      "/_preview-assets/mermaid.min.js",
      "/_preview-assets/chart.umd.min.js",
    ]) {
      const r = await fetch(server.url + asset);
      assert.equal(r.status, 200, asset);
    }

    const forbidden = await fetch(server.url + "/%2e%2e%2fpackage.json");
    assert.equal(forbidden.status, 403);
  } finally {
    await server.close();
  }
});

test("--detach launches background preview server and returns reachable url + pid", async (t) => {
  const store = await mkdtemp(join(tmpdir(), "md-detached-store-"));
  t.after(() => rm(store, { recursive: true, force: true }));
  const cli = resolve(root, "src/preview.mjs");
  const result = spawnSync(process.execPath, [cli, exampleMd, "--detach", "--port", "0", "--annotations-dir", store], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const info = JSON.parse(result.stdout.trim());
  assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(typeof info.pid, "number");
  try {
    const res = await fetch(info.url + "/");
    assert.equal(res.status, 200);
    assert.match(await res.text(), /变分量子优化收敛性实验简报/);
  } finally {
    process.kill(info.pid);
  }
});

test("multi-page directory preview and standalone bundle support page switcher and cross-links", async () => {
  const temp = await mkdtemp(join(tmpdir(), "md-multipage-"));
  try {
    await mkdir(join(temp, "sub"));
    await writeFile(join(temp, "README.md"), "# Overview\n\nSee [Details](sub/02-details.md#results).\n", "utf8");
    await writeFile(join(temp, "01-method.md"), "# Method\n\nFormula $a_i$.\n", "utf8");
    await writeFile(join(temp, "sub/02-details.md"), "# Details\n\n## Results\n\n| A | B |\n|---|---|\n| 1 | 2 |\n", "utf8");

    const outPath = join(temp, "bundle.html");
    await exportStandaloneHtml(temp, outPath);
    const bundled = await readFile(outPath, "utf8");
    assert.match(bundled, /class="toc-title">目录</);
    assert.match(bundled, /class="doc-branch" id="doc-preview-0">\s*<div class="doc-outline toc-nav" id="toc-nav">/);
    assert.match(bundled, /class="doc-branch" id="doc-preview-2">/);
    assert.match(bundled, /id="documents-list"/);
    assert.match(bundled, /id="doc-picker-trigger"/);
    assert.doesNotMatch(bundled, /id="workspace-rail"/);
    assert.match(bundled, /id="page-indicator"[^>]*>1\/3</);
    assert.match(bundled, /href="#p=2#results"/);
    assert.match(bundled, /window\.__MD_PAGES__=/);
    assert.match(bundled, /data-page-tpl="0"/);
    assert.match(bundled, /data-page-tpl="2"/);
    assert.match(bundled, /data-page-idx="2"/);

    const server = await startPreviewServer(temp, { port: 0 });
    try {
      const p0 = await (await fetch(server.url + "/?p=0")).text();
      assert.match(p0, /Overview/);
      assert.match(p0, /aria-label="切换文档：Overview"/);
      const p2 = await (await fetch(server.url + "/?p=2")).text();
      assert.match(p2, /Details/);
      assert.match(p2, /aria-label="切换文档：Details"/);
      assert.match(p2, /id="page-indicator"[^>]*>3\/3</);
    } finally {
      await server.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("CLI export uses the explicit root for wiki links and document paths", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "md-root-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const docs = join(temp, "docs");
  await mkdir(docs);
  await writeFile(join(docs, "README.md"), "# A\n\n[[docs/target#Results|Root link]]\n");
  await writeFile(join(docs, "target.md"), "# B\n\n## Results\n");
  const out = join(temp, "export.html");
  const result = spawnSync(process.execPath, [cli, docs, "--root", temp, "--out", out], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const html = await readFile(out, "utf8");
  assert.match(html, /<a class="wiki-link" href="#p=1#results" data-page-idx="1" data-raw-md="\[\[docs\/target#Results\|Root link\]\]">Root link<\/a>/);
  assert.match(html, /title="docs\/target\.md"/);
  assert.match(html, /"path":"docs\/target\.md"/);
});

test("inlined images preserve dollar sequences in attributes", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "md-inline-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  await writeFile(join(temp, "figure.svg"), svg);
  const tag = '<img title="$$ $&" src="figure.svg" alt="$$ $& $\' $`">';
  const expected = tag.replace("figure.svg", `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
  assert.equal(await inlineLocalImages(`${tag}\n${tag}`, temp), `${expected}\n${expected}`);
});

test("CLI rejects invalid or missing option values with specific diagnostics", () => {
  for (const [flags, message] of [
    [["--annotations", "--since", "nope"], /--since must be a valid date/],
    [["--annotations", "--since"], /Expected --since/],
    [["--port", "NaN"], /--port must be an integer/],
    [["--port", "65536"], /--port must be an integer/],
    [["--port", "-1"], /--port must be an integer/],
    [["--port", "1.5"], /--port must be an integer/],
    [["--port", "--detach"], /Expected --port/],
    [["--reply", "some-id"], /Expected --reply <annotation-id> <text>/],
    [["--reply", "some-id", "   "], /Expected --reply <annotation-id> <text>/],
    [["--root"], /Expected --root/],
  ]) {
    const result = spawnSync(process.execPath, [cli, exampleMd, ...flags], { encoding: "utf8", timeout: 2000 });
    assert.equal(result.status, 1, flags.join(" "));
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /RangeError|\n\s+at /);
  }
});

test("live preview shares a render, invalidates on changes, and checks only the POST target", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "md-cache-"));
  const docs = join(temp, "notes");
  await mkdir(docs);
  const a = join(docs, "README.md");
  const b = join(docs, "other.md");
  await writeFile(a, "# First\n\nParagraph\n");
  await writeFile(b, "# Second\n");
  const reads = [];
  const original = fs.readFile;
  fs.readFile = (path, ...args) => {
    if (path === a || path === b) reads.push(path);
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  const controller = new AbortController();
  let server;
  t.after(async () => {
    controller.abort();
    fs.readFile = original;
    syncBuiltinESMExports();
    await server?.close();
    await rm(temp, { recursive: true, force: true });
  });
  server = await startPreviewServer(docs, { annotationsDir: join(temp, "review") });
  assert.deepEqual(reads.splice(0), [a, b]);
  const get = async (query = "") => {
    const response = await fetch(server.url + "/" + query);
    assert.equal(response.status, 200);
    return response.text();
  };
  const [first, second] = await Promise.all([get(), get("?p=1")]);
  assert.match(first, /<title>First<\/title>/);
  assert.match(second, /<title>Second<\/title>/);
  assert.deepEqual(reads, []);
  const meta = JSON.parse(first.match(/id="review-data">([^<]+)/)[1]);
  const post = () => fetch(server.url + "/_annotations?doc=README.md", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: server.url },
    body: JSON.stringify({ kind: "point", block: meta.blocks[0].id, revision: meta.revision, body: "Note" }),
  });
  assert.equal((await post()).status, 201);
  assert.deepEqual(reads.splice(0), [a]);

  const reader = (await fetch(server.url + "/_events", { signal: controller.signal })).body.getReader();
  await reader.read();
  async function waitForReload() {
    const timeout = setTimeout(() => controller.abort(new Error("Timed out waiting for cache invalidation")), 3000);
    try {
      let message = "";
      while (!message.includes("event: reload")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Unexpected end of event stream");
        message += Buffer.from(value).toString();
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  await writeFile(a, "# Edited\n\nParagraph\n");
  await waitForReload();
  const rebuilt = await Promise.all([get(), get("?p=1"), get()]);
  assert.match(rebuilt[0], /<title>Edited<\/title>/);
  assert.match(rebuilt[2], /<title>Edited<\/title>/);
  assert.deepEqual(reads.splice(0), [a, b]);
  assert.equal((await post()).status, 409);
  assert.deepEqual(reads, []);

  const added = join(docs, "third.md");
  await writeFile(added, "# Third\n");
  await waitForReload();
  assert.match(await get("?p=2"), /<title>Third<\/title>/);
  await rm(added);
  await waitForReload();
  assert.match(await get("?p=2"), /<title>Second<\/title>/);
});

test("project-local review uses designs/rev/history.git, shares notes across roots, and stays private", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "md-project-review-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const repo = join(temp, "repo");
  const project = join(repo, "subproject");
  const docs = join(project, "docs");
  const state = join(project, "designs", "rev");
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(docs, { recursive: true });
  await mkdir(join(docs, "rev"), { recursive: true });
  await writeFile(join(docs, "review.md"), "# Review\n\nA target.\n");
  await writeFile(join(docs, "rev", "user.md"), "# User rev doc\n");
  await mkdir(join(state, "tex"), { recursive: true });
  await writeFile(join(state, "tex", "sources.json"), "{}");

  const server = await startPreviewServer(docs, { root: project });
  try {
    assert.equal(server.annotationsDir, state);
    assert.equal((await fetch(server.url + "/_file/designs/rev/tex/sources.json")).status, 403);
    assert.equal((await fetch(server.url + "/_file/docs/review.md")).status, 200);
    assert.equal((await fetch(server.url + "/_file/docs/rev/user.md")).status, 200);

    const html = await (await fetch(server.url + "/")).text();
    const meta = JSON.parse(html.match(/id="review-data">([^<]+)/)[1]);
    const res = await fetch(server.url + "/_annotations?doc=" + encodeURIComponent(meta.doc), {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ kind: "point", block: meta.blocks[0].id, revision: meta.revision, body: "Shared note" }),
    });
    assert.equal(res.status, 201);
    const created = await res.json();
    assert.match(created.id, /^[\da-f]{10}$/);
    assert.match(await readFile(join(state, ".gitignore"), "utf8"), /^\*$/m);
    const branches = spawnSync("git", ["--git-dir", join(state, "history.git"), "for-each-ref", "--format=%(refname)", "refs/heads"], { encoding: "utf8" });
    assert.equal(branches.status, 0, branches.stderr);
    assert.match(branches.stdout.trim(), /^refs\/heads\/md\/review-[\da-f]{8}$/);
    await assert.rejects(readdir(join(state, "md")), { code: "ENOENT" });
  } finally {
    await server.close();
  }

  // Opening the single file without --root resolves to the same history ref.
  const single = await startPreviewServer(join(docs, "review.md"));
  try {
    assert.equal(single.annotationsDir, state);
    const notes = await (await fetch(single.url + "/_annotations?doc=review.md")).json();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].doc, "review.md");
    assert.equal(notes[0].body, "Shared note");
  } finally {
    await single.close();
  }

  const relocated = join(temp, "relocated");
  await rename(repo, relocated);
  const relocatedRoot = join(relocated, "subproject");
  assert.equal(annotationDirectory(relocatedRoot), server.annotationsDir.replace(repo, relocated));
  const moved = await startPreviewServer(join(relocatedRoot, "docs", "review.md"));
  try {
    const notes = await (await fetch(moved.url + "/_annotations?doc=review.md")).json();
    assert.deepEqual(notes.map((note) => note.body), ["Shared note"]);
  } finally {
    await moved.close();
  }
});

test("annotation API validates origin and revision; line anchors survive moved blocks and flag edits", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "md-review-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const file = join(temp, "test.md");
  const source = "---\ntitle: A note\n---\n# Heading\n\nTarget paragraph.\n";
  await writeFile(file, source);
  const storeDir = join(temp, "private");
  const server = await startPreviewServer(file, { annotationsDir: storeDir });
  t.after(() => server.close());
  const html = await (await fetch(server.url)).text();
  const meta = JSON.parse(html.match(/id="review-data">([^<]+)/)[1]);
  const target = meta.blocks.find((b) => b.start === 6);
  assert.equal(target.end, 6);
  const endpoint = server.url + "/_annotations?doc=test.md";
  const payload = { kind: "point", block: target.id, revision: meta.revision, body: "Add a figure" };
  const post = (origin, body) => fetch(endpoint, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) });
  assert.equal((await post("https://another-origin.invalid", payload)).status, 403);
  assert.equal((await post(server.url, { ...payload, revision: "stale" })).status, 409);
  assert.equal((await post(server.url, { ...payload, block: 9999 })).status, 409);
  assert.equal((await post(server.url, { ...payload, body: " " })).status, 400);
  assert.equal((await post(server.url, { ...payload, caret: { offset: -1, before: "", after: "x" } })).status, 400);
  const response = await post(server.url, payload);
  assert.equal(response.status, 201);
  const note = await response.json();
  const store = createAnnotationStore(storeDir);
  assert.equal((await store.list(meta.doc)).length, 1);
  await store.reply(meta.doc, note.id, "Added.");
  const moved = source.replace("Target", "New paragraph.\n\nTarget");
  await writeFile(file, moved);
  assert.equal((await post(server.url, payload)).status, 409);
  const indexed = async (text) => (await collectAnnotations([{ doc: meta.doc, ...renderMarkdown(text, { annotate: true }) }], store))[0];
  assert.equal((await indexed(moved)).location.insertAfterLine, 8);
  const rewritten = await indexed(moved.replace("Target paragraph.", "Rewritten."));
  assert.equal(rewritten.location, null);
  assert.equal(rewritten.original.from, 6);
  assert.equal(rewritten.replies[0].body, "Added.");
  assert.equal((await indexed(moved + "\nTarget paragraph.\n")).location, null);
  assert.equal((await indexed(source.replace("Target paragraph.", "Changed.\n\n## Another section\n\nTarget paragraph."))).location, null);

  const repeated = source + "\nTarget paragraph.\n";
  const page = { doc: "repeated.md", ...renderMarkdown(repeated, { annotate: true }) };
  const repeatedNote = await store.add(page, { ...payload, revision: page.revision });
  assert.equal(repeatedNote.anchor.ambiguous, true);
  const [remaining] = await collectAnnotations([{ doc: page.doc, ...renderMarkdown(source, { annotate: true }) }], store);
  assert.equal(remaining.location, null);
});

test("supports image directory preview and triggers SSE reload when referenced image updates", async () => {
  const temp = await mkdtemp(join(tmpdir(), "md-figures-"));
  try {
    const svgPath = join(temp, "fig1.svg");
    const mdPath = join(temp, "notes.md");
    await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="blue"/></svg>', "utf8");

    // 1. Direct image directory preview + standalone export
    const galleryOut = join(temp, "gallery.html");
    await exportStandaloneHtml(temp, galleryOut);
    const galleryHtml = await readFile(galleryOut, "utf8");
    assert.match(galleryHtml, /fig1\.svg/);
    assert.match(galleryHtml, /data:image\/svg\+xml;base64,/);

    // 2. Markdown referencing local image -> watches image + sends SSE reload + Cache-Control: no-store
    await writeFile(mdPath, "# Figures\n\n![fig1](./fig1.svg)\n", "utf8");
    const server = await startPreviewServer(mdPath, { port: 0 });
    try {
      const pageHtml = await (await fetch(server.url + "/")).text();
      assert.match(pageHtml, /\/_file\/fig1\.svg/);

      const imgRes = await fetch(server.url + "/_file/fig1.svg");
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get("cache-control"), "no-store");

      const controller = new AbortController();
      const sseRes = await fetch(server.url + "/_events", { signal: controller.signal });
      const reader = sseRes.body.getReader();
      await reader.read(); // initial ": connected"

      // Modify referenced SVG and expect reload event
      await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>', "utf8");
      const nextChunk = await Promise.race([
        reader.read().then(({ value }) => Buffer.from(value || []).toString("utf8")),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for image reload event")), 3000)),
      ]);
      assert.match(nextChunk, /event: reload/);
      controller.abort();
    } finally {
      await server.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("designs/rev/index.json tracks open counts and supports --list, --brief, and --status", async () => {
  const temp = await mkdtemp(join(tmpdir(), "md-preview-index-"));
  try {
    await mkdir(join(temp, ".git"), { recursive: true });
    const notesDir = join(temp, "notes");
    await mkdir(notesDir, { recursive: true });
    const docPath = join(notesDir, "report.md");
    await writeFile(docPath, "# Report\n\nAlpha paragraph.\n", "utf8");

    const runCli = (...cliArgs) => {
      const res = spawnSync(process.execPath, [cli, ...cliArgs], { encoding: "utf8" });
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };
    const server = await startPreviewServer(docPath, { port: 0 });
    try {
      const listBefore = runCli("--list", temp);
      assert.equal(listBefore.entries.length, 1);
      assert.equal(listBefore.entries[0].kind, "md");
      assert.equal(listBefore.entries[0].entry, "notes/report.md");
      assert.equal(listBefore.entries[0].stateDir, "history.git");
      assert.equal(listBefore.entries[0].historyRef, `refs/heads/md/${listBefore.entries[0].key}`);
      assert.equal(listBefore.entries[0].openCount, 0);

      const pageHtml = await (await fetch(server.url + "/")).text();
      const meta = JSON.parse(pageHtml.match(/id="review-data">([^<]+)/)[1]);
      const target = meta.blocks.find((b) => b.start === 3);
      assert.ok(target);

      const postRes = await fetch(`${server.url}/_annotations?doc=report.md`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: server.url },
        body: JSON.stringify({
          kind: "point",
          block: target.id,
          revision: meta.revision,
          body: "Check this figure later.",
        }),
      });
      assert.equal(postRes.status, 201);
      const saved = await postRes.json();

      const listAfterAdd = runCli("--list", temp);
      assert.equal(listAfterAdd.entries[0].openCount, 1);

      const briefOpen = runCli(docPath, "--annotations", "--brief", "--status", "open");
      assert.equal(briefOpen.annotations.length, 1);
      assert.equal(briefOpen.annotations[0].status, "open");
      assert.equal(briefOpen.annotations[0].preview, "Check this figure later.");

      runCli(docPath, "--reply", saved.id, "Updated figure.");
      const briefAfterReply = runCli(docPath, "--annotations", "--brief", "--status", "open");
      assert.equal(briefAfterReply.annotations.length, 0);

      const listAfterReply = runCli("--list", temp);
      assert.equal(listAfterReply.entries[0].openCount, 0);
      assert.equal(listAfterReply.entries[0].totalCount, 1);
    } finally {
      await server.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("supports Vue 3 MDX <script setup>, isolated ```vue / ```svg / ```html-live blocks, callouts, and v-pre protection", () => {
  const compiled = compileVueSetup([
    "import { ref, computed } from 'vue'",
    "const lr = ref(0.1), { a, b: aliasB } = reactive({ a: 1, b: 2 })",
    "const [x, y] = [10, 20]",
    "function reset() { const inner = 1; lr.value = 0.1 }",
    "class Helper {}",
  ].join("\n"));
  assert.doesNotMatch(compiled.code, /import\s+/);
  assert.deepEqual(compiled.bindings.sort(), ["Helper", "a", "aliasB", "lr", "reset", "x", "y"]);

  const md = [
    "<script setup>",
    "const count = ref(3)",
    "</script>",
    "",
    "<style scoped>",
    ".pill { color: blue; }",
    "</style>",
    "",
    "# Interactive Doc",
    "",
    "> [!SUMMARY] Key Takeaway",
    "> Value is {{ count }} with formula $a_{{i}} + b_j$.",
    "",
    "```svg",
    "<svg viewBox=\"0 0 100 40\"><rect width=\"100\" height=\"40\"/></svg>",
    "```",
    "",
    "```vue",
    "<template><button @click=\"n++\">{{ n }}</button></template>",
    "<script setup>const n = ref(0)</script>",
    "```",
    "",
    "```html-live",
    "<div class=\"demo\">Hi</div>",
    "```",
    "",
    "```svg code",
    "<svg></svg>",
    "```",
  ].join("\n");

  const res = renderMarkdown(md, { annotate: true });
  assert.equal(res.hasVue, true);
  assert.deepEqual(res.vueSetup.bindings, ["count"]);
  assert.equal(res.pageStyles.length, 1);
  assert.equal(res.pageStyles[0].scoped, true);
  assert.match(res.html, /class="callout callout-summary"/);
  assert.match(res.html, /Key Takeaway/);
  assert.match(res.html, /class="math-inline" v-pre/);
  assert.match(res.html, /class="figure-block visual-block svg-wrap"/);
  assert.match(res.html, /class="figure-block widget-frame vue-island"/);
  assert.match(res.html, /class="figure-block widget-frame html-live-widget"/);
  assert.match(res.html, /class="code-block"[^>]*v-pre/);
  assert.equal(res.rawSource, md);
});

test("supports HTML embeds, direct .html pages, offline standalone Vue/HTML export, backlinks, and restrained source editing API", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "md-canvas-full-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await writeFile(join(temp, "widget.html"), "<!doctype html><html><head><title>Wave</title></head><body><p>Hello Widget</p></body></html>");
  await writeFile(join(temp, "index.md"), [
    "# Home",
    "",
    "<script setup>",
    "const x = ref(1)",
    "</script>",
    "",
    "See [[detail|Detail Note]] and live {{ x }}.",
    "",
    "![[widget.html|Wave Demo]]",
  ].join("\n"));
  await writeFile(join(temp, "detail.md"), "# Detail Note\n\nReferenced from home.\n");

  // 1. Offline export inlines Vue and external HTML widget into srcdoc with zero external URLs
  const outHtml = join(temp, "bundle.html");
  await exportStandaloneHtml([join(temp, "index.md"), join(temp, "detail.md"), join(temp, "widget.html")], outHtml, { root: temp });
  const exported = await readFile(outHtml, "utf8");
  assert.match(exported, /<script data-asset="vue">/);
  assert.match(exported, /srcdoc="[^"]*Hello Widget/);
  assert.match(exported, /被以下笔记引用/);
  assert.doesNotMatch(exported, /<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//i);

  // 2. Live server serves Vue asset, direct HTML page, and revision-safe /_source editing
  const server = await startPreviewServer([join(temp, "index.md"), join(temp, "detail.md"), join(temp, "widget.html")], { root: temp });
  t.after(() => server.close());

  assert.equal((await fetch(server.url + "/_preview-assets/vue.global.prod.js")).status, 200);
  const detailPage = await (await fetch(server.url + "/?p=1")).text();
  assert.match(detailPage, /被以下笔记引用/);
  assert.match(detailPage, /Home/);
  const htmlPage = await (await fetch(server.url + "/?p=2")).text();
  assert.match(htmlPage, /paper-html-page/);
  assert.match(htmlPage, /\/_file\/widget\.html/);

  const srcRes = await fetch(server.url + "/_source?doc=detail.md");
  assert.equal(srcRes.status, 200);
  const srcData = await srcRes.json();
  assert.match(srcData.content, /Detail Note/);

  // Reject wrong origin
  assert.equal((await fetch(server.url + "/_source?doc=detail.md", {
    method: "PUT",
    headers: { "Content-Type": "application/json", Origin: "https://evil.invalid" },
    body: JSON.stringify({ content: "# Hacked", revision: srcData.revision }),
  })).status, 403);

  // Reject stale revision with 409
  assert.equal((await fetch(server.url + "/_source?doc=detail.md", {
    method: "PUT",
    headers: { "Content-Type": "application/json", Origin: server.url },
    body: JSON.stringify({ content: "# Edited", revision: "stale-rev" }),
  })).status, 409);

  // Save valid edit
  const saveRes = await fetch(server.url + "/_source?doc=detail.md", {
    method: "PUT",
    headers: { "Content-Type": "application/json", Origin: server.url },
    body: JSON.stringify({ content: "# Detail Updated\n\nSaved cleanly.\n", revision: srcData.revision }),
  });
  assert.equal(saveRes.status, 200);
  assert.match(await readFile(join(temp, "detail.md"), "utf8"), /Detail Updated/);
});


async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "md-contract-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function putSource(server, body, doc = "note.md") {
  return fetch(`${server.url}/_source?doc=${encodeURIComponent(doc)}`, {
    method: "PUT", headers: { Origin: server.url, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

test("source saves serialize identical revisions across previews and retain BOM, CRLF and file mode", async t => {
  const dir = await fixture(t);
  const file = join(dir, "note.md");
  await writeFile(file, "\uFEFF# Original\r\n\r\nText\r\n");
  await fs.chmod(file, 0o640);
  const opts = { annotationsDir: join(dir, "comments") };
  const server = await startPreviewServer(file, opts);
  t.after(() => server.close());
  const alias = join(dir, "alias.md");
  await fs.symlink(file, alias);
  const other = await startPreviewServer(alias, opts);
  t.after(() => other.close());
  const get = async () => (await fetch(server.url + "/_source?doc=note.md")).json();
  const { revision } = await get();
  for (const rev of [null, undefined, "", "  ", true, 123]) {
    assert.equal((await putSource(server, { content: "not written", revision: rev, force: true })).status, 400);
  }
  const pair = await Promise.all(["A", "B"].map(name => putSource(server, { revision, content: `# ${name}\n\nFirst\n` })));
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]);
  const saved = await pair.find(r => r.ok).json();
  const stale = await pair.find(r => !r.ok).json();
  assert.ok(stale.error);
  assert.equal(stale.revision, saved.revision);
  assert.equal(stale.content, await readFile(file, "utf8"));
  assert.match(stale.content, /^\uFEFF# [AB]\r\n\r\nFirst\r\n$/);
  assert.equal((await putSource(server, { revision, content: "stale", force: true })).status, 409);
  const retry = await Promise.all([
    putSource(server, { revision: stale.revision, content: "\uFEFF# Confirmed\n" }),
    putSource(other, { revision: stale.revision, content: "# Alias\n" }, "alias.md"),
  ]);
  assert.deepEqual(retry.map(r => r.status).sort(), [200, 409]);
  assert.ok((await fs.lstat(alias)).isSymbolicLink());
  assert.equal((await fs.stat(file)).mode & 0o777, 0o640);
  assert.match((await get()).content, /^\uFEFF# (?:Confirmed|Alias)\r\n$/);
  assert.ok(!(await readdir(dir)).some(name => name.endsWith(".tmp")));
});

test("Vue SFC compiler links aliases and exposes destructured, Unicode, function and class bindings", () => {
  const setup = `import { ref as r, computed as derive } from 'vue'
    const { nested: { x }, ...others } = { nested: { x: 4 }, a: 1 }
    const [汉字, , z = 3] = [r(x)]
    const pattern = /[{},]/g
    function twice(n) { return n * 2 }
    class Helper {}
    const total = derive(() => twice(汉字.value) + z + others.a)`;
  const result = compileVueSetup(setup);
  assert.deepEqual(result.bindings.sort(), ["Helper", "others", "pattern", "total", "twice", "x", "z", "汉字"]);
  const component = new Function("__v", result.code + "\nreturn __mdComponent;")(Vue);
  const exposed = component.setup({}, { expose() {} });
  assert.equal(exposed.total.value, 12);
  const sfc = compileVueSfc(`<template><strong>{{ total }}</strong></template><script setup>${setup}</script>`);
  const render = new Function("Vue", sfc.render)(Vue);
  assert.equal(render(Vue.proxyRefs(exposed), []).children, "12");
  assert.throws(() => compileVueSetup(`import x from './unbundled.js'`), /仅支持 vue/);
});

test("a Vue island never mounts prose; document expressions survive linkify and review anchors preserve branches", () => {
  const fence = "```vue\n<template><p>Widget</p></template>\n```";
  const island = renderMarkdown("Static {{ user.name }} and `{{ x }}`\n\n" + fence);
  assert.equal(island.hasDocumentVue, false);
  assert.equal(island.hasVueIslands, true);
  assert.equal(island.hasVue, true);
  assert.equal(island.needsVueRuntime, true);
  assert.match(island.html, /Static \{\{ user.name \}\}/);
  assert.doesNotMatch(island.html, /http:\/\/user.name/);
  assert.equal(renderMarkdown("{{ user.name }}").needsVueRuntime, false);
  assert.equal(renderMarkdown("---\nvue: true\n---\n{{ user.name }}").hasDocumentVue, true);
  const mixed = renderMarkdown([
    "<script setup>const user = reactive({name:'A'})</script>",
    'Name: **{{ user.name }}** <button @click="user.name = 1">Update</button>',
    '<div v-if="user.name">A</div>', '<div v-else>B</div>',
    '<span v-if="user.name">yes</span>', '<span v-else>no</span>', fence,
  ].join("\n\n"), { annotate: true });
  assert.ok(mixed.hasDocumentVue && mixed.hasVueIslands);
  assert.match(mixed.html, /<strong>\{\{ user.name \}\}<\/strong> <button @click=/);
  for (const tag of ["div", "span"]) {
    assert.match(mixed.html, new RegExp(`<${tag} data-review-block="\\d+" v-if="user.name">.*?</${tag}>\\s*<${tag} data-review-block="\\d+" v-else>`));
  }
  const broken = renderMarkdown("# Still visible\n\n```vue\n<template><div></template>\n```");
  assert.match(broken.html, /Still visible/);
  assert.match(broken.html, /widget-error/);
});

test("copy atoms retain exact Markdown, sections and contextual backlinks survive route rewriting", async t => {
  const dir = await fixture(t);
  const a = join(dir, "a.md"), b = join(dir, "b.md");
  const md = ['# A', '## One', 'First. Second! Third? Fourth.', 'See [[b#Target|B]] for details.',
    '## Two', 'Another [reference](b.md#target).', '![A *test*](./plot.svg "Caption")', '$a < b$', '$$x^2$$'].join('\n\n');
  const page = renderMarkdown(md);
  assert.deepEqual(page.sections.one, { heading: "One", excerpt: "First. Second! Third?" });
  assert.match(page.html, /data-tex="a &lt; b" data-math-display="false"/);
  assert.match(page.html, /data-math-display="true"[^>]*data-tex="x\^2"/);
  assert.match(page.html, /data-raw-md="!\[A \*test\*\]\(\.\/plot.svg &quot;Caption&quot;\)"/);
  await writeFile(a, md);
  await writeFile(b, '# B\n\n## Target\n\n第一句。第二句！第三句？第四句。\n\n[[a]]');
  const out = await exportStandaloneHtml([a,b], join(dir, "notes.html"));
  const html = await readFile(out, "utf8");
  const pages = JSON.parse(html.match(/window\.__MD_PAGES__=(.*?);<\/script>/)[1]);
  assert.equal(pages[1].sections.target.excerpt, "第一句。第二句！第三句？");
  assert.equal(pages[1].backlinks.length, 1);
  assert.equal(pages[1].backlinks[0].mutual, true);
  assert.deepEqual(pages[1].backlinks[0].contexts, [
    { sourceSection: 'one', sourceHeading: 'One', snippet: 'See B for details.' },
    { sourceSection: 'two', sourceHeading: 'Two', snippet: 'Another reference.' },
  ]);
  assert.ok(html.includes('href="#p=1#target" data-page-idx="1" data-raw-md="[[b#Target|B]]"'));
});

test("file policy protects private, out-of-root and aliased files across serving, watch, editing and export", async t => {
  const dir = await fixture(t), root = join(dir, "docs"), store = join(root, "private");
  const targets = [dir, store, join(root, "designs/rev"), join(root, "history.git")];
  for (const path of targets) {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "hidden.html"), "NEVER_INCLUDE_THIS");
    await writeFile(join(path, "hidden.md"), "NEVER_INCLUDE_THIS");
  }
  await fs.symlink(store, join(root, "alias"));
  await fs.symlink(join(dir, "hidden.html"), join(root, "external.html"));
  const refs = ["../hidden.html", "private/hidden.html", "alias/hidden.html", "designs/rev/hidden.html", "history.git/hidden.html", "external.html"];
  const file = join(root, "note.md");
  await writeFile(file, refs.map(ref => `![[${ref}]]`).join("\n\n"));
  const opts = { root, annotationsDir: store };
  const server = await startPreviewServer(root, opts);
  t.after(() => server.close());
  assert.deepEqual(server.files, [file]);
  for (const ref of refs.slice(1)) assert.equal((await fetch(`${server.url}/_file/${ref}?_md_embed=1`)).status, 403, ref);
  assert.equal((await fetch(server.url + "/_source?doc=private/hidden.md")).status, 404);
  await assert.rejects(startPreviewServer(join(root, "alias/hidden.md"), opts), { status: 403 });
  const warnings = [];
  const out = await exportStandaloneHtml(root, join(dir, "out.html"), { ...opts, warnings });
  assert.equal(warnings.length, refs.length);
  assert.ok(!(await readFile(out, "utf8")).includes("NEVER_INCLUDE_THIS"));
  await fs.unlink(file);
  await fs.symlink(join(store, "hidden.md"), file);
  const res = await putSource(server, { revision: "stale", content: "changed" });
  assert.ok([403, 404].includes(res.status));
  assert.equal(await readFile(join(store, "hidden.md"), "utf8"), "NEVER_INCLUDE_THIS");
});

test("sandboxed embeds report height and share recursive asset resolution, diagnostics and Vue-safe binding handling", async t => {
  const dir = await fixture(t);
  await mkdir(join(dir, "demo/css"), { recursive: true });
  const file = join(dir, "note.md");
  await writeFile(file, [
    '<script setup>const url = ref("foo")</script>', '<img :src="url">', '<img v-bind:src="url">',
    '![[demo/test.html]]', '```html-live sandbox\n<img src="demo/p.png">\n```',
    '```html-live\n<script>window.once = 1</script>\n```',
    '```svg\n<svg><image href="demo/p.png"/></svg>\n```',
    '![missing](missing.png)', '![remote](https://example.org/external.jpg)',
  ].join('\n\n'));
  await writeFile(join(dir, "demo/test.html"), '<!doctype html><link href="css/main.css" rel="stylesheet"><body><script src="app.js"></script><svg><image xlink:href="p.png"/></svg></body>');
  await writeFile(join(dir, "demo/css/main.css"), `@import "theme.css";body{background:url('../p.png')}`);
  await writeFile(join(dir, "demo/css/theme.css"), `@font-face{src:url(font.woff2)}`);
  await writeFile(join(dir, "demo/css/font.woff2"), "font");
  await writeFile(join(dir, "demo/app.js"), 'window.inlined = true;');
  await writeFile(join(dir, "demo/p.png"), "image");
  const server = await startPreviewServer(file, { annotationsDir: join(dir, "review") });
  t.after(() => server.close());
  for (const dep of ["test.html", "css/main.css", "css/theme.css", "css/font.woff2", "app.js", "p.png"]) {
    assert.ok(server.files.includes(join(dir, 'demo', dep)), dep);
  }
  const live = await (await fetch(server.url)).text();
  assert.ok(live.includes('sandbox="allow-scripts" src="/_file/demo/test.html?_md_embed=1"'));
  assert.ok(live.includes('<img :src="url">') && live.includes('<img v-bind:src="url">'));
  assert.ok(!live.includes('allow-same-origin'));
  const frame = await fetch(server.url + '/_file/demo/test.html?_md_embed=1');
  assert.equal(frame.headers.get('content-security-policy'), 'sandbox allow-scripts');
  assert.match(await frame.text(), /md-preview-resize/);
  assert.doesNotMatch(await (await fetch(server.url + '/_file/demo/test.html')).text(), /md-preview-resize/);
  for (const path of ['/_source', '/_annotations']) {
    assert.equal((await fetch(server.url + path + '?doc=note.md', {headers: {Origin:'null'}})).status, 403);
  }
  const out = join(dir, "out.html");
  const warnings = [];
  await exportStandaloneHtml(file, out, { warnings });
  assert.equal(warnings.length, 2, warnings.join('\n'));
  assert.ok(warnings.some(w => w.includes('missing.png')) && warnings.some(w => w.includes('external.jpg')));
  const html = await readFile(out, 'utf8');
  const frames = [...html.matchAll(/<iframe[^>]*sandbox="allow-scripts" srcdoc="([^"]+)"/g)];
  assert.equal(frames.length, 2);
  for (const [, content] of frames) {
    assert.match(content, /md-preview-resize/);
    assert.match(content, /data:image\/png;base64,aW1hZ2U=/);
  }
  assert.match(frames[0][1], /window.inlined = true/);
  assert.match(frames[0][1], /background:url\(&quot;data:image\/png;base64,/);
  const imported = frames[0][1].match(/data:text\/css;base64,([a-zA-Z0-9+/=]+)/);
  assert.match(Buffer.from(imported[1], 'base64').toString(), /data:font\/woff2;base64,/);
  assert.ok(html.includes('<image href="data:image/png;base64,aW1hZ2U="'));
  assert.ok(html.includes('<img :src="url">'));
  const cliResult = spawnSync(process.execPath, [cli, file, '--out', out], {encoding:'utf8'});
  assert.equal(cliResult.status, 0, cliResult.stderr);
  assert.deepEqual(JSON.parse(cliResult.stdout).warnings, warnings);
  assert.match(cliResult.stderr, /离线导出警告.*missing.png/);
});
