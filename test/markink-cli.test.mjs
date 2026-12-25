import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportStandaloneHtml, renderFileToHtml, startPreviewServer } from "../src/preview.mjs";
import { renderMarkdown } from "../src/render.mjs";
import { noteStatusOf } from "../src/annotation-store.mjs";
import { ASSET_PATHS } from "../src/template.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = resolve(root, "bin/markink.mjs");

function runBin(...args) {
  return execFileSync(process.execPath, [bin, ...args], { encoding: "utf8" });
}

test("resolved offline vendor ASSET_PATHS all exist on disk", () => {
  for (const key of ["katexCss", "katexJs", "katexFontsDir", "hljsCss", "hljsDarkCss", "mermaidJs", "chartJs", "vueJs", "canvasCss", "clientDir"]) {
    assert.ok(existsSync(ASSET_PATHS[key]), `Expected ASSET_PATHS.${key} to exist: ${ASSET_PATHS[key]}`);
  }
});

test("cached Markdown rechecks missing assets and custom private directories", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "markink-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const md = join(dir, "doc.md");
  const asset = join(dir, "assets", "pic.png");
  await writeFile(md, "![pic](assets/pic.png)");
  const render = options => renderFileToHtml([md], { standalone: true, ...options });
  const warnings = [];
  await render({ warnings });
  assert.ok(warnings.length);
  await mkdir(join(dir, "assets"));
  const data = Buffer.from("unique image fixture");
  await writeFile(asset, data);
  assert.ok((await render()).includes(data.toString("base64")));
  assert.ok(!(await render({ annotationsDir: join(dir, "assets") })).includes(data.toString("base64")));
  await assert.rejects(exportStandaloneHtml([md], md), /overwrite/);
  assert.equal(await readFile(md, "utf8"), "![pic](assets/pic.png)");
});

test("markink CLI supports --version, build subcommand, and --theme dark", async () => {
  const version = runBin("--version").trim();
  assert.match(version, /^\d+\.\d+\.\d+/);

  const dir = await mkdtemp(join(tmpdir(), "markink-cli-"));
  try {
    const md = join(dir, "doc.md");
    const out = join(dir, "out.html");
    await writeFile(md, "# MarkInk Dark Canvas\n\n```js\nconst x = 42;\n```\n\n$$E = mc^2$$\n", "utf8");

    const buildOut = JSON.parse(runBin("build", md, "-o", out, "--theme", "dark"));
    assert.equal(buildOut.out, out);

    const html = await readFile(out, "utf8");
    assert.match(html, /markink-theme/);
    assert.match(html, /defaultTheme":"dark"/);
    assert.match(html, /html\[data-theme="dark"\]/);
    assert.match(html, /id="theme-toggle-btn"/);
    assert.match(html, /data-theme-choice="auto"/);
    assert.match(html, /data-theme-choice="dark"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("math-expand fence and <math-expand> tag compile and bundle offline KaTeX + Vue runtime", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markink-math-expand-"));
  try {
    const md = join(dir, "derive.md");
    const out = join(dir, "derive.html");
    await writeFile(md, [
      "# Derivation",
      "",
      "```math-expand",
      JSON.stringify({
        title: "Euler Identity",
        tex: "e^{i\\pi} + 1 = 0",
        terms: [{ symbol: "e", name: "Euler number", desc: "Natural base" }],
        steps: [{ title: "Substitute x = pi", tex: "e^{i\\pi} = \\cos\\pi + i\\sin\\pi = -1", note: "Using $e^{ix}=\\cos x + i\\sin x$." }],
      }),
      "```",
      "",
    ].join("\n"), "utf8");

    const buildOut = JSON.parse(runBin("build", md, "-o", out));
    assert.equal(buildOut.out, out);
    const html = await readFile(out, "utf8");
    assert.match(html, /class="math-expand-host"/);
    assert.match(html, /data-asset="vue"/);
    assert.match(html, /data-asset="katex-js"/);
    assert.match(html, /MathExpandComponent/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("markink server serves gzipped HTML, cached ETag assets (304), dual hljs CSS, and incremental renders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markink-perf-"));
  try {
    await writeFile(join(dir, "a.md"), "# Page A\n\nLink to [[b]] and $a^2 + b^2 = c^2$.\n", "utf8");
    await writeFile(join(dir, "b.md"), "# Page B\n\n```ts\nexport const ok: boolean = true;\n```\n", "utf8");

    const server = await startPreviewServer([dir], { port: 0, theme: "dark" });
    try {
      const htmlRes = await fetch(server.url, { headers: { "Accept-Encoding": "gzip" } });
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /defaultTheme":"dark"/);
      assert.match(html, /Page A/);
      assert.match(html, /id="toc-collapse-all"/);
      assert.match(html, /id="doc-preview-1">\s*<div class="doc-outline/);

      const cssRes1 = await fetch(`${server.url}/_preview-assets/hljs.css`);
      assert.equal(cssRes1.status, 200);
      const etag = cssRes1.headers.get("etag");
      assert.ok(etag, "expected ETag header on static asset");
      const cssText = await cssRes1.text();
      assert.match(cssText, /html\[data-theme="dark"\]/);

      const cssRes2 = await fetch(`${server.url}/_preview-assets/hljs.css`, {
        headers: { "If-None-Match": etag },
      });
      assert.equal(cssRes2.status, 304);
      const identity = await fetch(server.url + "/_preview-assets/hljs.css", { headers: { "Accept-Encoding": "gzip;q=0, *;q=1" } });
      assert.equal(identity.headers.get("content-encoding"), null);
      await identity.arrayBuffer();
      const conditional = await fetch(server.url + "/_preview-assets/hljs.css", {
        headers: { "If-None-Match": '"other", ' + etag.replace(/^W\//, "") },
      });
      assert.equal(conditional.status, 304);
      assert.equal(htmlRes.headers.get("content-encoding"), "gzip");

      const themeJs = await fetch(`${server.url}/_preview-assets/client/theme.js`);
      assert.equal(themeJs.status, 200);
      assert.match(await themeJs.text(), /markink:theme/);

      await writeFile(join(dir, "a.md"), "# Page A Updated\n\nStill links [[b]].\n", "utf8");
      let updated = "";
      for (let i = 0; i < 30; i++) {
        updated = await (await fetch(server.url)).text();
        if (updated.includes("Page A Updated")) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.match(updated, /Page A Updated/);
      const pageB = await (await fetch(`${server.url}/?p=1`)).text();
      assert.match(pageB, /Page B/);

      const pageApi = await fetch(`${server.url}/_page?p=1`);
      assert.equal(pageApi.status, 200);
      const pageJson = await pageApi.json();
      assert.equal(pageJson.index, 1);
      assert.equal(pageJson.totalPages, 2);
      assert.equal(pageJson.title, "Page B");
      assert.match(pageJson.html, /Page B/);
      assert.equal(pageJson.doc, "b.md");
      assert.ok(Array.isArray(pageJson.links) && pageJson.links.length === 2);
    } finally {
      await server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("markink review subcommands work end-to-end", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markink-review-subcmd-"));
  try {
    const md = join(dir, "note.md");
    await writeFile(md, "# Review Doc\n\nParagraph to annotate.\n", "utf8");
    const server = await startPreviewServer([md], { port: 0 });
    let noteId;
    try {
      const html = await (await fetch(server.url)).text();
      const meta = JSON.parse(html.match(/id="review-data">([^<]+)/)[1]);
      const target = meta.blocks.find((b) => b.start === 3);
      assert.ok(target);
      const post = await fetch(`${server.url}/_annotations?doc=note.md`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: server.url },
        body: JSON.stringify({
          kind: "point",
          block: target.id,
          revision: meta.revision,
          body: "Clarify this sentence.",
        }),
      });
      assert.equal(post.status, 201);
      noteId = (await post.json()).id;

      const patch = await fetch(`${server.url}/_annotations?doc=note.md`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: server.url },
        body: JSON.stringify({ id: noteId, body: "Clarify this sentence with a concrete example." }),
      });
      assert.equal(patch.status, 200);
      assert.equal((await patch.json()).body, "Clarify this sentence with a concrete example.");
    } finally {
      await server.close();
    }

    const listRes = JSON.parse(runBin("review", "list", dir));
    assert.ok(Array.isArray(listRes.entries));
    assert.equal(listRes.entries.length, 1);
    assert.equal(listRes.entries[0].openCount, 1);

    const annRes = JSON.parse(runBin("review", "annotations", md, "--brief", "--status", "open"));
    assert.equal(annRes.annotations.length, 1);
    assert.equal(annRes.annotations[0].id, noteId);
    assert.match(annRes.annotations[0].preview, /concrete example/);

    const replyRes = JSON.parse(runBin("review", "reply", md, noteId, "Done, clarified."));
    assert.ok(replyRes.id);
    assert.equal(replyRes.body, "Done, clarified.");
    assert.equal(replyRes.author, "agent");

    const after = JSON.parse(runBin("review", "annotations", md, "--status", "open"));
    assert.equal(after.annotations.length, 0);

    // Multi-turn user follow-up reopens status to "open" for the next Agent round,
    // then Agent replies with --resolve, and batch complete/delete APIs work atomically.
    const server2 = await startPreviewServer([md], { port: 0 });
    let secondNoteId;
    try {
      const userFollowUp = await fetch(`${server2.url}/_annotations?doc=note.md`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: server2.url },
        body: JSON.stringify({ action: "reply", id: noteId, body: "Can we also add a formula?" }),
      });
      assert.equal(userFollowUp.status, 201);
      assert.equal((await userFollowUp.json()).author, "user");

      const reopenedForAgent = JSON.parse(runBin("review", "annotations", md, "--status", "open"));
      assert.equal(reopenedForAgent.annotations.length, 1);
      assert.equal(reopenedForAgent.annotations[0].replies.length, 2);

      const resolvedReply = JSON.parse(runBin("review", "reply", md, noteId, "Added Eq. (1) in section 2.", "--resolve"));
      assert.equal(resolvedReply.resolved, true);
      assert.equal(resolvedReply.resolution, "Added Eq. (1) in section 2.");

      const resolvedList = JSON.parse(runBin("review", "annotations", md, "--status", "resolved"));
      assert.equal(resolvedList.annotations.length, 1);
      assert.equal(resolvedList.annotations[0].resolution, "Added Eq. (1) in section 2.");

      runBin("review", "reopen", md, noteId);
      runBin("review", "resolve", md, noteId, "Verified final wording.");
      const customResolved = JSON.parse(runBin("review", "annotations", md, "--status", "resolved"));
      assert.equal(customResolved.annotations[0].resolution, "Verified final wording.");

      // Add a second note and test batch resolve + batch delete via HTTP API
      const html2 = await (await fetch(server2.url)).text();
      const meta2 = JSON.parse(html2.match(/id="review-data">([^<]+)/)[1]);
      const target2 = meta2.blocks.find((b) => b.start === 3);
      const post2 = await fetch(`${server2.url}/_annotations?doc=note.md`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: server2.url },
        body: JSON.stringify({ kind: "point", block: target2.id, revision: meta2.revision, body: "Second note." }),
      });
      assert.equal(post2.status, 201);
      secondNoteId = (await post2.json()).id;

      const batchResolve = await fetch(`${server2.url}/_annotations?doc=note.md`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: server2.url },
        body: JSON.stringify({ ids: [noteId, secondNoteId], resolved: true }),
      });
      assert.equal(batchResolve.status, 200);
      assert.equal((await batchResolve.json()).notes.length, 2);

      const batchDelete = await fetch(`${server2.url}/_annotations?doc=note.md`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Origin: server2.url },
        body: JSON.stringify({ ids: [noteId, secondNoteId] }),
      });
      assert.equal(batchDelete.status, 200);
      assert.equal((await batchDelete.json()).ids.length, 2);

      const finalNotes = await (await fetch(`${server2.url}/_annotations?doc=note.md`)).json();
      assert.equal(finalNotes.length, 0);
    } finally {
      await server2.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("heading slug reservation, concurrent reply status ordering, and referenced-asset export guard", async (t) => {
  // Duplicate headings cannot collide with natural suffixed headings
  const rendered = renderMarkdown("# Results\n\n# Results\n\n# Results-1\n");
  assert.deepEqual(rendered.toc.map((h) => h.id), ["results", "results-1", "results-1-1"]);

  // noteStatusOf picks latest reply by creation timestamp regardless of array commit order
  assert.equal(noteStatusOf({
    replies: [
      { id: "bbbbbbbb", author: "user", createdAt: "2026-12-25T12:00:05.000Z" },
      { id: "aaaaaaaa", author: "agent", createdAt: "2026-12-25T12:00:01.000Z" },
    ],
  }), "open");
  assert.equal(noteStatusOf({
    replies: [
      { id: "bbbbbbbb", author: "agent", createdAt: "2026-12-25T12:00:05.000Z" },
      { id: "aaaaaaaa", author: "user", createdAt: "2026-12-25T12:00:01.000Z" },
    ],
  }), "replied");

  // Standalone HTML export refuses to overwrite referenced embedded assets
  const dir = await mkdtemp(join(tmpdir(), "markink-export-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const md = join(dir, "report.md");
  const widget = join(dir, "widget.html");
  await writeFile(widget, "<div>preserve-widget</div>", "utf8");
  await writeFile(md, "# Report\n\n![[widget.html]]\n", "utf8");
  await assert.rejects(exportStandaloneHtml([md], widget), /overwrite/i);
  assert.equal(await readFile(widget, "utf8"), "<div>preserve-widget</div>");
});
