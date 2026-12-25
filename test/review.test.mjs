import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startPreviewServer } from "../src/preview.mjs";
import { renderMarkdown } from "../src/render.mjs";

const cli = fileURLToPath(new URL("../src/preview.mjs", import.meta.url));
const runAsync = promisify(execFile);
function git(root, ...args) {
  const result = spawnSync("git", [`--git-dir=${join(root, "history.git")}`, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const slug = (doc) => `test-${createHash("sha256").update(doc).digest("hex").slice(0, 8)}`;
const ref = (doc) => `refs/heads/md/${slug(doc)}`;
function run(file, ...args) {
  const result = spawnSync(process.execPath, [file, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("ink API validates anchor and bounded geometry, exports Agent context, and deletes threads by document", async () => {
  const root = await mkdtemp(join(tmpdir(), "md-ink-api-"));
  const file = join(root, "test.md");
  const other = join(root, "other.md");
  const source = "# Results\n\n![Energy](./plot.svg)\n";
  let server;
  try {
    await mkdir(join(root, ".git"));
    await writeFile(file, source);
    await writeFile(other, "# Other\n");
    server = await startPreviewServer([file, other]);
    const html = await (await fetch(server.url)).text();
    const meta = JSON.parse(html.match(/id="review-data">([^<]+)/)[1]);
    const endpoint = `${server.url}/_annotations?doc=${meta.doc}`;
    const request = (method, data, { origin = server.url, target = endpoint, type = "application/json" } = {}) => fetch(target, {
      method, headers: { Origin: origin, "Content-Type": type }, body: JSON.stringify(data),
    });
    const list = async () => (await fetch(endpoint)).json();
    const conditional = (tag) => fetch(endpoint, { headers: { "If-None-Match": tag } });
    const originalTag = (await fetch(endpoint)).headers.get("etag");
    const empty = await conditional(originalTag);
    assert.equal(empty.status, 304);
    assert.equal(await empty.text(), "");
    const indexRecord = async () => {
      const { entries } = JSON.parse(await readFile(join(root, "designs/rev/index.json"), "utf8"));
      return Object.values(entries).find((entry) => entry.entry === "test.md");
    };
    const ink = { points: [[0.1, 0.2], [0.5, 0.7], [1, 1]], width: 200, height: 100, visual: { kind: "image", index: 0 } };
    const payload = { body: "Inspect energy dip", kind: "ink", block: meta.blocks[1].id, revision: meta.revision, ink };
    for (const invalidInk of [null, { ...ink, tool: "eraser" }, { ...ink, width: 0 }, { ...ink, points: [] }, { ...ink, points: [[0, -0.1]] },
      { ...ink, points: [["0", 0]] }, { ...ink, points: Array(1025).fill([0, 0]) },
      { ...ink, visual: { kind: "video", index: 0 } }, { ...ink, visual: { kind: "image", index: -1 } }]) {
      assert.equal((await request("POST", { ...payload, ink: invalidInk })).status, 400);
    }
    for (const body of ['', '   ']) {
      const nonInk = { block: payload.block, revision: payload.revision, body };
      assert.equal((await request("POST", { ...nonInk, kind: 'point' })).status, 400);
      assert.equal((await request("POST", { ...nonInk, kind: 'quote', quote: 'Energy', start: 0, end: 6 })).status, 400);
    }
    const blank = await request("POST", { ...payload, body: '   ', ink: { ...ink, tool: 'pencil' } });
    assert.equal(blank.status, 201);
    const bare = await blank.json();
    assert.equal(bare.body, '');
    assert.equal((await request("DELETE", { id: bare.id, eraserReplies: [] })).status, 200);
    assert.equal((await request("POST", { ...payload, revision: "old" })).status, 409);
    assert.equal((await request("POST", payload, { origin: "https://elsewhere.invalid" })).status, 403);
    const added = await request("POST", payload);
    assert.equal(added.status, 201);
    const { id } = await added.json();
    const changed = await conditional(originalTag);
    assert.equal(changed.status, 200);
    const addedTag = changed.headers.get("etag");
    assert.deepEqual((await changed.json())[0].ink, ink);
    assert.equal((await conditional(addedTag)).status, 304);
    assert.equal((await indexRecord()).openCount, 1);
    assert.equal((await request("DELETE", { id, eraserReplies: [] })).status, 409);

    const brief = JSON.parse(run(cli, file, "--annotations", "--brief")).annotations[0];
    assert.equal(brief.kind, "ink");
    assert.deepEqual(brief.target, ink.visual);
    assert.equal(brief.ink, undefined);
    const full = JSON.parse(run(cli, file, "--annotations")).annotations[0];
    assert.equal(full.source, source.split("\n")[2]);
    assert.deepEqual(full.location, { heading: "Results", from: 3, to: 3 });
    assert.equal(full.ink.pointBasis, "normalized-anchor-box");
    assert.deepEqual(full.ink.bounds, { left: 0.1, top: 0.2, right: 1, bottom: 1 });
    assert.match(full.ink.svg, /viewBox="0 0 200 100".*d="M20.00 20.00 L100.00 70.00 L200.00 100.00"/);
    run(cli, file, "--reply", id, "Clarified the axis.");
    const replyResponse = await conditional(addedTag);
    assert.equal(replyResponse.status, 200);
    assert.equal((await replyResponse.json())[0].replies.length, 1);
    const repliedTag = replyResponse.headers.get("etag");
    assert.equal((await conditional(repliedTag)).status, 304);
    run(cli, file, "--reply", id, "Second reply advances the document ref.");
    const secondReply = await conditional(repliedTag);
    assert.equal(secondReply.status, 200);
    const [{ replies }] = await secondReply.json();
    assert.equal(replies.length, 2);
    assert.equal((await indexRecord()).openCount, 0);
    assert.equal((await request("DELETE", { id, eraserReplies: [] })).status, 409);
    assert.equal((await request("DELETE", { id, eraserReplies: [replies[0].id], eraserConfirmed: true })).status, 409);
    assert.equal((await request("DELETE", { id, eraserReplies: replies.map((reply) => reply.id) })).status, 409);

    const vector = await request("POST", { ...payload, body: "Look at the curve", ink: { ...ink, tool: "pen" } });
    assert.equal(vector.status, 201);
    const { id: vectorId } = await vector.json();
    assert.equal((await list()).find((note) => note.id === vectorId).ink.tool, "pen");
    const vectorReport = JSON.parse(run(cli, file, "--annotations")).annotations.find((note) => note.id === vectorId);
    assert.equal(vectorReport.ink.tool, "pen");
    assert.match(vectorReport.ink.svg, /data-stylus-vector/);
    assert.equal((await request("DELETE", { id: vectorId, eraserReplies: [] })).status, 400);
    assert.equal((await request("DELETE", { id: vectorId })).status, 200);

    await writeFile(file, source.replace("![Energy]", "Intro.\n\n![Energy]"));
    assert.equal(JSON.parse(run(cli, file, "--annotations")).annotations[0].location.from, 5);
    await writeFile(file, "# Results\n\nUpdated chart.\n");
    const stale = JSON.parse(run(cli, file, "--annotations")).annotations[0];
    assert.equal(stale.location, null);
    assert.equal(stale.source, full.source);

    assert.equal((await request("DELETE", { id }, { origin: "https://elsewhere.invalid" })).status, 403);
    assert.equal((await request("DELETE", { id }, { type: "text/plain" })).status, 403);
    assert.equal((await request("DELETE", { id: "../../test.md" })).status, 400);
    assert.equal((await request("DELETE", { id }, { target: `${server.url}/_annotations?doc=other.md` })).status, 404);
    assert.equal((await list()).length, 1);
    const deleted = await request("DELETE", { id, eraserReplies: replies.map((reply) => reply.id), eraserConfirmed: true });
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { id });
    assert.equal((await request("DELETE", { id })).status, 404);
    const removed = await conditional(repliedTag);
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), []);
    assert.deepEqual(JSON.parse(run(cli, file, "--annotations")).annotations, []);
    assert.equal((await indexRecord()).totalCount, 0);
    const head = ref("test.md");
    assert.deepEqual(git(server.annotationsDir, "ls-tree", "--name-only", head), "annotations.json");
    assert.deepEqual(JSON.parse(git(server.annotationsDir, "show", `${head}:annotations.json`)), {
      version: 1, notes: [], deleted: [bare.id, vectorId, id],
    });
    const beforeDelete = JSON.parse(git(server.annotationsDir, "show", `${head}^:annotations.json`));
    assert.deepEqual(beforeDelete.notes[0].replies, replies);
    await server.close();
    server = await startPreviewServer(file);
    assert.deepEqual(await (await fetch(`${server.url}/_annotations?doc=test.md`)).json(), []);
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("legacy Markdown threads migrate once and cleanup leaves unrelated and later records alone", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "md-legacy-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = "# Legacy\n\n![Plot](./plot.svg)\n";
  const file = join(root, "test.md");
  const { blocks, revision } = renderMarkdown(source, { annotate: true });
  const first = { id: "abcdef1234", doc: "test.md", kind: "ink", body: "Legacy note", revision,
    anchor: { ...blocks[1], ambiguous: false }, source: "![Plot](./plot.svg)", createdAt: "2025-01-01T00:00:00.000Z",
    ink: { points: [[0.2, 0.3]], width: 80, height: 40, tool: "pencil", visual: { kind: "image", index: 0 } } };
  const reply = { id: "abcdef2345", body: "Legacy reply", createdAt: "2025-01-01T01:00:00.000Z" };
  const revDir = join(root, "designs", "rev");
  const folder = join(revDir, "md", slug(first.doc));
  const thread = join(folder, first.id);
  await mkdir(thread, { recursive: true });
  await writeFile(file, source);
  await writeFile(join(folder, `${first.id}.json`), JSON.stringify(first));
  await writeFile(join(thread, `${reply.id}.json`), JSON.stringify(reply));
  const untouched = new Map([
    [join(revDir, "user.txt"), "user info"],
    [join(folder, "abcd1234.json"), JSON.stringify({ ...first, id: "abcd1234", doc: "elsewhere.md" })],
    [join(folder, "abcd1235.json"), "not valid JSON"],
    [join(thread, "abcd1236.json"), JSON.stringify({ id: "abcd1236", custom: true })],
    [join(thread, "user.txt"), "user file"],
  ]);
  await Promise.all([...untouched].map(([path, data]) => writeFile(path, data)));
  await symlink(join(folder, "abcd1234.json"), join(folder, "abcd1237.json"));
  const server = await startPreviewServer(file);
  t.after(() => server.close());
  const endpoint = `${server.url}/_annotations?doc=test.md`;
  const report = JSON.parse(run(cli, file, "--annotations"));
  assert.equal(report.annotationsDir, revDir);
  assert.equal(report.annotations[0].status, "replied");
  assert.equal(report.annotations[0].ink.tool, "pencil");
  const original = await fetch(endpoint);
  assert.deepEqual(await original.json(), [{ ...first, replies: [reply] }]);
  const head = ref(first.doc);
  assert.equal(git(revDir, "rev-list", "--count", head), "1");
  assert.equal(original.headers.get("etag"), `W/"${git(revDir, "rev-parse", head)}"`);
  for (const path of [join(folder, `${first.id}.json`), join(thread, `${reply.id}.json`)]) {
    await assert.rejects(readFile(path), { code: "ENOENT" });
  }
  for (const [path, data] of untouched) assert.equal(await readFile(path, "utf8"), data);
  assert.equal(await readFile(join(folder, "abcd1237.json"), "utf8"), untouched.get(join(folder, "abcd1234.json")));

  const late = { ...first, id: "abcdef9999", body: "Added by an old install" };
  const latePath = join(folder, `${late.id}.json`);
  await writeFile(latePath, JSON.stringify(late));
  assert.equal((await fetch(endpoint, { headers: { "If-None-Match": original.headers.get("etag") } })).status, 304);
  assert.deepEqual(JSON.parse(run(cli, file, "--annotations")).annotations.map(({ id }) => id), [first.id]);
  assert.deepEqual(JSON.parse(await readFile(latePath, "utf8")), late);
  assert.equal(git(revDir, "rev-list", "--count", head), "1");
});

test("custom history persists and packed data cannot be served, including through aliases", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "md-custom-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "test.md");
  const other = join(root, "other", "test.md");
  const store = join(root, "review");
  await mkdir(join(root, "other"));
  await writeFile(file, "# First\n");
  await writeFile(other, "# Second\n");
  const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const hostHead = await readFile(join(root, ".git", "HEAD"), "utf8");
  const open = () => startPreviewServer([file, other], { annotationsDir: store, root });
  let server = await open();
  t.after(() => server?.close());
  assert.equal(server.annotationsDir, store);
  // The formerly flat override is also a legacy source for the same document key.
  const { blocks, revision } = renderMarkdown("# First\n", { annotate: true });
  const legacy = { id: "abcd9876", doc: "test.md", kind: "point", body: "Private note", revision,
    anchor: blocks[0], createdAt: "2025-01-01T00:00:00.000Z" };
  const legacyFolder = join(store, slug("test.md"));
  await mkdir(legacyFolder, { recursive: true });
  await writeFile(join(legacyFolder, `${legacy.id}.json`), JSON.stringify(legacy));
  const endpoint = (doc) => `${server.url}/_annotations?doc=${encodeURIComponent(doc)}`;
  const reply = JSON.parse(run(cli, file, "--root", root, "--annotations-dir", store, "--reply", legacy.id, "Private reply"));
  await assert.rejects(readdir(legacyFolder), { code: 'ENOENT' });
  assert.deepEqual(await (await fetch(endpoint("other/test.md"))).json(), []);
  await server.close();
  server = null;
  git(store, "gc", "--prune=now");
  const packDir = join(store, "history.git", "objects", "pack");
  const pack = (await readdir(packDir)).find((name) => name.endsWith(".pack"));
  assert.ok(pack);
  const packPath = join(packDir, pack);
  await symlink(packPath, join(root, "alias.pack"));
  server = await open();
  for (const path of [relative(root, packPath), "review/history.git/packed-refs", "alias.pack"]) {
    for (const prefix of ["/_file/", "/"]) assert.equal((await fetch(server.url + prefix + path)).status, 403, path);
  }
  const result = await fetch(endpoint("test.md"));
  assert.deepEqual(await result.json(), [{ ...legacy, replies: [reply] }]);
  assert.equal(result.headers.get("etag"), `W/"${git(store, "rev-parse", ref("test.md"))}"`);
  assert.equal((await fetch(server.url + "/_file/test.md")).status, 200);
  assert.equal(await readFile(join(root, ".git", "HEAD"), "utf8"), hostHead);
  for (const path of [join(root, "designs"), join(root, ".git", "index"), join(store, ".gitignore")]) {
    await assert.rejects(readdir(path), { code: "ENOENT" });
  }
});

test("separate Markdown preview and CLI writers advance the same ref without lost changes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "md-concurrent-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "test.md");
  await writeFile(file, "# Concurrent\n");
  const servers = await Promise.all([startPreviewServer(file), startPreviewServer(file)]);
  t.after(() => Promise.all(servers.map((server) => server.close())));
  const endpoint = (server) => `${server.url}/_annotations?doc=test.md`;
  const { blocks, revision } = renderMarkdown("# Concurrent\n", { annotate: true });
  const write = async (server, index) => {
    const response = await fetch(endpoint(server), { method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ kind: "point", block: blocks[0].id, revision, body: `Note ${index}` }),
    });
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const saved = await Promise.all(servers.map(write));
  const id = saved[0].id;
  await Promise.all([1, 2, 3, 4].map((n) => runAsync(process.execPath, [cli, file, "--reply", id, `Reply ${n}`])));
  const [notesA, notesB] = await Promise.all(servers.map(async (server) => (await fetch(endpoint(server))).json()));
  assert.deepEqual(notesA, notesB);
  assert.equal(notesA.length, 2);
  assert.deepEqual(notesA.find((note) => note.id === id).replies.map(({ body }) => body).sort(),
    ["Reply 1", "Reply 2", "Reply 3", "Reply 4"]);
  const { entries: [entry] } = JSON.parse(run(cli, "--list", root));
  assert.equal(entry.openCount, 1);
  assert.equal(entry.totalCount, 2);
  assert.equal(git(servers[0].annotationsDir, "rev-list", "--count", ref("test.md")), "6");
});

test("standalone CLI runs through a symlinked skill install", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "md-preview-link-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const linked = join(dir, "markdown-preview");
  await symlink(fileURLToPath(new URL("..", import.meta.url)), linked, "dir");
  const md = join(dir, "note.md");
  const out = join(dir, "note.html");
  await writeFile(md, "# Local paper\n");
  assert.deepEqual(JSON.parse(run(join(linked, "src/preview.mjs"), md, "--out", out)), { out });
  assert.match(await readFile(out, "utf8"), /<title>Local paper<\/title>/);
});
