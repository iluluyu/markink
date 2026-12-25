import { createHash, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createHistory } from "./review-history.mjs";
import { mergeReviewIndex } from "./review-index.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const newId = () => randomBytes(5).toString("hex");
const idPattern = /^(?:[\da-f]{8,16}|[\da-f-]{36})$/;
const jsonPattern = /^(?:[\da-f]{8,16}|[\da-f-]{36})\.json$/;
const text = (value, max) => typeof value === "string" && value.trim() && value.length <= max;
const validId = (value) => typeof value === "string" && idPattern.test(value);
const failure = (message, status) => Object.assign(new Error(message), { status });
const unit = (value) => Number.isFinite(value) && value >= 0 && value <= 1;
const dimension = (value) => Number.isSafeInteger(value) && value > 0 && value <= 100000;
const inkKinds = ["image", "diagram", "chart"];

function parseInk(ink) {
  const points = ink?.points;
  const visual = ink?.visual;
  if (!Array.isArray(points) || points.length < 1 || points.length > 1024 ||
      !points.every((p) => Array.isArray(p) && p.length === 2 && p.every(unit)) ||
      !dimension(ink.width) || !dimension(ink.height) ||
      (ink.tool !== undefined && !['pencil', 'pen'].includes(ink.tool)) ||
      (visual !== undefined && (!inkKinds.includes(visual?.kind) || !Number.isSafeInteger(visual.index) ||
        visual.index < 0 || visual.index >= 10000))) return null;
  return { points, width: ink.width, height: ink.height,
    ...(ink.tool && { tool: ink.tool }), ...(visual && { visual: { kind: visual.kind, index: visual.index } }) };
}

function inkBundle({ points, width, height, visual, tool }) {
  const coords = points.map(([x, y]) => `${(x * width).toFixed(2)} ${(y * height).toFixed(2)}`);
  const path = `M${coords[0]} L${coords.slice(1).join(' L') || coords[0]}`;
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  const bounds = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  const mark = tool === 'pen' ? ' data-stylus-vector=""' : ' data-stylus-ink=""';
  return { width, height, ...(tool && { tool }), ...(visual && { visual }), points, bounds, pointBasis: "normalized-anchor-box",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"${mark}><path d="${path}" fill="none" stroke="#c2410c" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>` };
}
const isDir = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const shortKey = (label, identity, fallback = "doc") => {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 12).replace(/-+$/, "") || fallback;
  return `${slug}-${hash(identity).slice(0, 8)}`;
};
const byCreation = (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const absentLegacy = (err) => {
  if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
  throw err;
};
const legacyStat = (path) => lstat(path, { bigint: true }).catch(absentLegacy);
const stamp = ({ dev, ino, mtimeNs, ctimeNs, size }) => `${dev}:${ino}:${mtimeNs}:${ctimeNs}:${size}`;

async function legacyFiles(folder) {
  // Legacy document and thread directories are ordinary directories, not links.
  if (!(await legacyStat(folder))?.isDirectory()) return [];
  const names = await readdir(folder).catch(absentLegacy) ?? [];
  return names.filter((name) => jsonPattern.test(name));
}

async function legacyFile(folder, filename) {
  const path = join(folder, filename);
  const info = await legacyStat(path);
  if (!info?.isFile()) return null;
  const raw = await readFile(path, "utf8").catch(absentLegacy);
  if (raw === null) return null;
  let record;
  try { record = JSON.parse(raw); } catch { return null; }
  if (record?.id !== filename.slice(0, -5) || typeof record.createdAt !== "string" || typeof record.body !== "string") return null;
  return { path, raw, stamp: stamp(info), record };
}

async function removeEmptyLegacyDir(path) {
  // Never recursively remove a legacy directory: it can contain unrelated files.
  await rmdir(path).catch((err) => {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(err.code)) throw err;
  });
}

function legacyCallbacks(folder, doc, gitignoreRoot) {
  let imported = [];
  return {
    async loadLegacy() {
      imported = [];
      for (const filename of await legacyFiles(folder)) {
        const file = await legacyFile(folder, filename);
        const note = file?.record;
        if (note?.doc !== doc || !["point", "quote", "ink"].includes(note.kind) || typeof note.revision !== "string" ||
            !Number.isSafeInteger(note.anchor?.id) || typeof note.anchor.fingerprint !== "string") continue;
        const thread = join(folder, note.id);
        const replies = (await Promise.all((await legacyFiles(thread)).map((name) => legacyFile(thread, name))))
          .filter(Boolean).sort((a, b) => byCreation(a.record, b.record));
        imported.push({ file, thread, replies });
      }
      if (!imported.length) return null;
      await ensureGitignore(gitignoreRoot);
      return { version: 1, deleted: [], notes: imported.map(({ file, replies }) => ({
        ...file.record, replies: replies.map(({ record }) => record),
      })).sort(byCreation) };
    },
    async cleanupLegacy(committed) {
      // Only touch exact files read by this migration. A mixed-version writer
      // can add or replace files while the history commit is being published.
      const pending = imported;
      imported = [];
      if (!(await legacyStat(folder))?.isDirectory()) return;
      const byId = new Map(committed.notes.map((note) => [note.id, note]));
      const unlinkIfUnchanged = async ({ path, raw, stamp: expected }) => {
        const info = await legacyStat(path);
        if (!info?.isFile() || stamp(info) !== expected || await readFile(path, "utf8").catch(absentLegacy) !== raw) return;
        const current = await legacyStat(path);
        if (current?.isFile() && stamp(current) === expected) await unlink(path).catch(absentLegacy);
      };
      for (const { file, thread, replies } of pending) {
        const saved = byId.get(file.record.id);
        if (!saved) continue;
        const { replies: savedReplies, ...note } = saved;
        if (!isDeepStrictEqual(note, file.record)) continue;
        if ((await legacyStat(thread))?.isDirectory()) {
          const represented = new Map(savedReplies.map((reply) => [reply.id, reply]));
          for (const reply of replies) {
            if (isDeepStrictEqual(represented.get(reply.record.id), reply.record)) await unlinkIfUnchanged(reply);
          }
          await removeEmptyLegacyDir(thread);
        }
        await unlinkIfUnchanged(file);
      }
      await removeEmptyLegacyDir(folder);
    },
  };
}

export function reviewRoot(root) {
  const home = homedir();
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (basename(dir) === "designs") return join(dir, "rev");
    if ((dir !== home || dir === resolve(root)) && isDir(join(dir, "designs"))) return join(dir, "designs", "rev");
    if (existsSync(join(dir, "project", "canvas.json"))) {
      return basename(dirname(dir)) === "designs" ? join(dirname(dir), "rev") : join(dir, "rev");
    }
    if (existsSync(join(dir, ".git"))) return join(dir, "designs", "rev");
    if (dirname(dir) === dir) return join(resolve(root), "designs", "rev");
  }
}

export function annotationConfig(root, override) {
  const resolved = resolve(root);
  const revDir = reviewRoot(resolved);
  if (override) {
    const dir = resolve(override);
    return { dir, legacyDir: dir, baseDir: null, revDir, gitignoreRoot: null };
  }
  const baseDir = basename(dirname(revDir)) === "designs" ? dirname(dirname(revDir)) : dirname(revDir);
  return { dir: revDir, legacyDir: join(revDir, "md"), baseDir, revDir, gitignoreRoot: revDir };
}

export function annotationDirectory(root, override) {
  return annotationConfig(root, override).dir;
}

async function ensureGitignore(dir) {
  if (!dir) return;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, ".gitignore"),
    "# Local preview cache and Git review history; keep separate from manuscript commits.\n*\n",
    { flag: "wx", mode: 0o600 }).catch((err) => { if (err.code !== "EEXIST") throw err; });
}

export async function updateReviewIndex(revDir, id, record) {
  if (!revDir) return;
  await ensureGitignore(revDir);
  await mergeReviewIndex(revDir, id, record);
}

export async function readReviewIndex(dir = process.cwd()) {
  const resolved = await realpath(dir);
  const revDir = reviewRoot(resolved);
  let data = null;
  try {
    data = JSON.parse(await readFile(join(revDir, "index.json"), "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const entries = data && typeof data.entries === "object" && data.entries
    ? Object.values(data.entries).sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
    : [];
  return { revDir, entries };
}

export function noteStatusOf(note) {
  if (note?.resolved) return "resolved";
  if (!note?.replies?.length) return "open";
  const last = note.replies.reduce((latest, reply) => byCreation(latest, reply) < 0 ? reply : latest);
  return last?.author === "user" ? "open" : "replied";
}

// Never guess when an edited file has several identical candidate blocks.
export function locateBlock(page, revision, anchor) {
  if (revision === page.revision) {
    return page.blocks.find((b) => b.id === anchor.id && b.fingerprint === anchor.fingerprint) || null;
  }
  if (anchor.ambiguous !== false) return null;
  const matches = page.blocks.filter((b) => b.kind === anchor.kind && b.fingerprint === anchor.fingerprint);
  return matches.length === 1 && matches[0].section === anchor.section ? matches[0] : null;
}

export function createAnnotationStore(dir, { baseDir = null, serveRoot = null, gitignoreRoot = null, revDir = null, legacyDir = dir } = {}) {
  const canonicalDoc = (doc) => {
    if (!baseDir || !serveRoot) return doc;
    const rel = relative(baseDir, resolve(serveRoot, doc)).split(sep).join("/");
    return rel && rel !== ".." && !rel.startsWith("../") ? rel : doc;
  };
  const docKey = (canonical) => shortKey(basename(canonical, extname(canonical)), canonical, "doc");
  const histories = new Map();
  function history(canonical) {
    if (!histories.has(canonical)) {
      const slug = docKey(canonical);
      histories.set(canonical, createHistory(dir, `md/${slug}`, legacyCallbacks(join(legacyDir, slug), canonical, gitignoreRoot)));
    }
    return histories.get(canonical);
  }
  async function snapshot(doc, knownTag) {
    const key = canonicalDoc(doc);
    const current = await history(key).read();
    const tag = `W/"${current.revision || "empty"}"`;
    if (knownTag === tag) return { tag };
    const notes = current.state.notes.filter((note) => note.doc === key).sort(byCreation)
      .map((note) => ({ ...note, doc, replies: [...note.replies].sort(byCreation) }));
    return { tag, notes };
  }
  const list = async (doc) => (await snapshot(doc)).notes;
  async function syncDocIndex(doc) {
    if (!gitignoreRoot || !revDir) return;
    const key = canonicalDoc(doc);
    const slugKey = docKey(key);
    const rootRel = baseDir && serveRoot
      ? (relative(baseDir, serveRoot).split(sep).join("/") || ".")
      : ".";
    const branch = history(key);
    let current = await branch.read();
    for (;;) {
      const notes = current.state.notes.filter((note) => note.doc === key);
      await updateReviewIndex(revDir, `md:${slugKey}`, {
        kind: "md",
        key: slugKey,
        entry: key,
        root: rootRel,
        stateDir: "history.git",
        historyRef: `refs/heads/md/${slugKey}`,
        openCount: notes.filter((note) => noteStatusOf(note) === "open").length,
        resolvedCount: notes.filter((note) => Boolean(note.resolved)).length,
        totalCount: notes.length,
      });
      // A separate CLI/server writer may have advanced the branch while this
      // process was waiting for the discovery-index lock. Reconcile that race.
      const latest = await branch.read();
      if (latest.revision === current.revision) return;
      current = latest;
    }
  }
  const dirtyIndexDocs = new Set();
  async function syncAfterCommit(doc) {
    // History is authoritative. Retry failed index writes on the next mutation.
    dirtyIndexDocs.add(doc);
    for (const pendingDoc of dirtyIndexDocs) {
      try {
        await syncDocIndex(pendingDoc);
        dirtyIndexDocs.delete(pendingDoc);
      } catch (err) {
        process.emitWarning(`Review index sync failed for ${pendingDoc}: ${err.message}`);
      }
    }
  }
  // Keep concurrent HTTP mutations and their index updates in order.
  let pending = Promise.resolve();
  function mutate(run) {
    const result = pending.then(run);
    pending = result.catch(() => {});
    return result;
  }
  function noteIndex(state, key, id) {
    const index = state.notes.findIndex((note) => note.id === id && note.doc === key);
    if (index < 0) throw failure("找不到这条批注。", 404);
    return index;
  }
  return {
    list,
    snapshot,
    async version(doc) { return (await history(canonicalDoc(doc)).read()).revision || "empty"; },
    syncIndex(docs = []) {
      return mutate(async () => {
        for (const doc of docs) {
          await syncDocIndex(doc);
          dirtyIndexDocs.delete(doc);
        }
      });
    },
    add(page, input) { return mutate(async () => {
      const block = page?.blocks.find((b) => b.id === input.block);
      const quote = input.kind === "quote";
      const validSelection = text(input.quote, 4000) && Number.isSafeInteger(input.start) &&
        input.start >= 0 && input.start <= 1000000 && input.end === input.start + input.quote.length;
      const caret = input.caret;
      const validCaret = caret && Number.isSafeInteger(caret.offset) && caret.offset >= 0 && caret.offset <= 1000000 &&
        typeof caret.before === "string" && caret.before.length === Math.min(32, caret.offset) &&
        typeof caret.after === "string" && caret.after.length <= 32 && (caret.before.length || caret.after.length);
      const point = input.kind === "point";
      const drawing = input.kind === "ink";
      const ink = drawing ? parseInk(input.ink) : null;
      const validBody = drawing ? typeof input.body === 'string' && input.body.length <= 4000 : text(input.body, 4000);
      if (!validBody || (!point && !quote && !drawing) ||
        (quote && !validSelection) || (caret !== undefined && (!point || !validCaret)) ||
        (drawing ? !ink : input.ink !== undefined)) {
        throw failure("批注内容、选区或笔迹无效（文字最多 4000 字符）。", 400);
      }
      if (!block || page.revision !== input.revision) {
        throw failure("源文件已改变，请刷新后重新选取位置；草稿仍会保留。", 409);
      }
      const key = canonicalDoc(page.doc);
      const ambiguous = page.blocks.some((b) => b.id !== block.id && b.kind === block.kind && b.fingerprint === block.fingerprint);
      const record = { id: newId(), doc: key, kind: input.kind, body: input.body.trim(),
        createdAt: new Date().toISOString(), revision: page.revision, anchor: { ...block, ambiguous },
        source: page.blockSources?.[block.id],
        ...(quote && { quote: input.quote, start: input.start, end: input.end }),
        ...(point && validCaret && { caret: { offset: caret.offset, before: caret.before, after: caret.after } }),
        ...(ink && { ink }) };
      await ensureGitignore(gitignoreRoot);
      await history(key).update(`Add Markdown annotation ${record.id}`, (state) => {
        if (state.deleted.includes(record.id) || state.notes.some((note) => note.id === record.id)) {
          throw failure("批注 ID 已存在，请重新提交。", 409);
        }
        state.notes.push({ ...record, replies: [] });
      });
      await syncAfterCommit(page.doc);
      return { ...record, doc: page.doc };
    }); },
    remove(doc, id, { eraserReplies, eraserConfirmed = false } = {}) { return mutate(async () => {
      if (!validId(id)) throw failure("无效的批注 ID。", 400);
      const key = canonicalDoc(doc);
      await history(key).update(`Delete Markdown annotation ${id}`, (state) => {
        const index = noteIndex(state, key, id);
        const note = state.notes[index];
        // Recheck the thread after every CAS retry: consent for an old snapshot
        // never authorizes erasing replies another process just committed.
        if (eraserReplies !== undefined) {
          if (!Array.isArray(eraserReplies) || !eraserReplies.every(validId)) throw failure("无效的回复 ID。", 400);
          if (note.kind !== 'ink' || !note.ink || (note.ink.tool ?? 'pencil') !== 'pencil') {
            throw failure("橡皮擦只能删除铅笔批注。", 400);
          }
          if (note.replies.some((reply) => !eraserReplies.includes(reply.id))) throw failure("已有新回复，请重新确认删除。", 409);
          if ((note.body.trim() || note.replies.length) && eraserConfirmed !== true) throw failure("请确认删除批注说明及回复。", 409);
        }
        state.notes.splice(index, 1);
        state.deleted.push(id);
      });
      await syncAfterCommit(doc);
    }); },
    removeMany(doc, ids) { return mutate(async () => {
      if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(validId)) {
        throw failure("无效的批量批注 ID。", 400);
      }
      const wanted = new Set(ids);
      const key = canonicalDoc(doc);
      const removed = await history(key).update(`Batch delete ${wanted.size} Markdown annotations`, (state) => {
        const deletedIds = [];
        state.notes = state.notes.filter((note) => {
          if (note.doc === key && wanted.has(note.id)) {
            deletedIds.push(note.id);
            state.deleted.push(note.id);
            return false;
          }
          return true;
        });
        return deletedIds;
      });
      await syncAfterCommit(doc);
      return { ids: removed };
    }); },
    update(doc, id, body) { return mutate(async () => {
      if (!validId(id) || typeof body !== "string" || body.length > 4000) {
        throw failure("批注 ID 或内容无效（文字最多 4000 字符）。", 400);
      }
      const key = canonicalDoc(doc);
      const updated = await history(key).update(`Update Markdown annotation ${id}`, (state) => {
        const note = state.notes[noteIndex(state, key, id)];
        if (note.kind !== "ink" && !body.trim()) {
          throw failure("批注内容不能为空（最多 4000 字符）。", 400);
        }
        note.body = body.trim();
        note.updatedAt = new Date().toISOString();
        return { ...note, doc };
      });
      await syncAfterCommit(doc);
      return updated;
    }); },
    setResolved(doc, idOrIds, { resolved = true, resolution, by = "user" } = {}) { return mutate(async () => {
      const batch = Array.isArray(idOrIds);
      const rawIds = batch ? idOrIds : [idOrIds];
      if (!rawIds.length || rawIds.length > 500 || !rawIds.every(validId)) {
        throw failure("无效的批注 ID。", 400);
      }
      if (resolution !== undefined && (typeof resolution !== "string" || resolution.length > 4000)) {
        throw failure("完成内容最多 4000 字符。", 400);
      }
      const actor = by === "agent" ? "agent" : "user";
      const key = canonicalDoc(doc);
      const now = new Date().toISOString();
      const targetIds = [...new Set(rawIds)];
      const updatedList = await history(key).update(
        `${resolved ? "Resolve" : "Reopen"} ${targetIds.length} Markdown annotation${targetIds.length > 1 ? "s" : ""}`,
        (state) => {
          const results = [];
          for (const id of targetIds) {
            const idx = state.notes.findIndex((note) => note.id === id && note.doc === key);
            if (idx < 0) {
              if (!batch) throw failure("找不到这条批注。", 404);
              continue;
            }
            const note = state.notes[idx];
            if (resolved) {
              note.resolved = true;
              note.resolvedAt = now;
              note.resolvedBy = actor;
              if (resolution !== undefined) {
                const trimmed = resolution.trim();
                if (trimmed) note.resolution = trimmed;
                else delete note.resolution;
              }
            } else {
              delete note.resolved;
              delete note.resolvedAt;
              delete note.resolvedBy;
              delete note.resolution;
            }
            note.updatedAt = now;
            results.push({ ...note, doc });
          }
          return results;
        },
      );
      await syncAfterCommit(doc);
      return batch ? updatedList : updatedList[0];
    }); },
    reply(doc, annotationId, body, { author = "agent", resolve: shouldResolve = false, resolution } = {}) { return mutate(async () => {
      if (!validId(annotationId) || !text(body, 4000)) throw failure("批注 ID 或回复内容无效（最多 4000 字符）。", 400);
      if (resolution !== undefined && (typeof resolution !== "string" || resolution.length > 4000)) {
        throw failure("完成内容最多 4000 字符。", 400);
      }
      const key = canonicalDoc(doc);
      const actor = author === "user" ? "user" : "agent";
      const now = new Date().toISOString();
      const reply = { id: newId(), author: actor, body: body.trim(), createdAt: now };
      const saved = await history(key).update(
        `${shouldResolve ? "Reply and resolve" : "Reply to"} Markdown annotation ${annotationId}`,
        (state) => {
          const note = state.notes[noteIndex(state, key, annotationId)];
          note.replies.push(reply);
          if (shouldResolve) {
            note.resolved = true;
            note.resolvedAt = now;
            note.resolvedBy = actor;
            const summary = (resolution !== undefined ? resolution : body).trim();
            if (summary) note.resolution = summary;
          } else if (actor === "user" && note.resolved) {
            // A user follow-up on a resolved thread automatically reopens it for the next round.
            delete note.resolved;
            delete note.resolvedAt;
            delete note.resolvedBy;
          }
          return { ...reply, ...(note.resolved && { resolved: true, resolution: note.resolution }) };
        },
      );
      await syncAfterCommit(doc);
      return saved;
    }); },
  };
}

export async function collectAnnotations(pages, store, sinceOrOpts) {
  const opts = typeof sinceOrOpts === "string" ? { since: sinceOrOpts } : (sinceOrOpts || {});
  const { since, status, brief } = opts;
  const result = [];
  for (const page of pages.filter((p) => p.doc)) {
    for (const note of await store.list(page.doc)) {
      if (since && note.createdAt <= since && !(note.updatedAt && note.updatedAt > since) &&
          !(note.resolvedAt && note.resolvedAt > since) &&
          !note.replies.some((reply) => reply.createdAt > since)) continue;
      const noteStatus = noteStatusOf(note);
      if (status && noteStatus !== status) continue;
      const block = locateBlock(page, note.revision, note.anchor);
      const location = block ? { heading: block.heading, from: block.start, to: block.end,
        ...(note.kind === "point" && !note.caret && { insertAfterLine: block.end }) } : null;
      if (brief) {
        result.push({
          id: note.id,
          file: page.doc,
          kind: note.kind,
          status: noteStatus,
          resolved: Boolean(note.resolved),
          ...(note.resolution && { resolution: note.resolution }),
          replyCount: note.replies.length,
          createdAt: note.createdAt,
          preview: note.body.length > 120 ? note.body.slice(0, 119) + "…" : note.body,
          location,
          ...(note.ink && { target: note.ink.visual || { kind: "block" } }),
          ...(note.ink?.tool && { tool: note.ink.tool }),
          ...(!block && { original: { heading: note.anchor.heading, from: note.anchor.start, to: note.anchor.end } }),
        });
        continue;
      }
      result.push({ id: note.id, file: page.doc, kind: note.kind, status: noteStatus, createdAt: note.createdAt, body: note.body,
        ...(note.resolved && { resolved: true, resolvedAt: note.resolvedAt, resolvedBy: note.resolvedBy }),
        ...(note.resolution && { resolution: note.resolution }),
        ...(note.quote && { quote: note.quote }),
        ...(note.caret && { caret: { ...note.caret, offsetBasis: "rendered-block-utf16" } }),
        ...(note.ink && { ink: inkBundle(note.ink) }),
        source: note.source ?? (block ? page.blockSources?.[block.id] : undefined),
        location,
        ...(!block && { original: { heading: note.anchor.heading, from: note.anchor.start, to: note.anchor.end } }),
        ...(note.replies.length && { replies: note.replies }),
      });
    }
  }
  return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
