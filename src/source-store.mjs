import { createHash, randomUUID } from "node:crypto";
import { open, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

const queues = new Map(); // Shared by all previews in this process, including symlink aliases.
const revisionOf = content => createHash("sha256").update(content).digest("hex");

async function serialized(key, operation) {
  const previous = queues.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  queues.set(key, next);
  try { return await next; }
  finally { if (queues.get(key) === next) queues.delete(key); }
}

async function replaceFile(path, content, mode) {
  const tmp = join(dirname(path), `.md-preview-${randomUUID()}.tmp`);
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content, "utf8");
      await handle.chmod(mode & 0o777);
      await handle.sync();
    } finally { await handle.close(); }
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

// A textarea normalizes CRLF to LF. Keep the on-disk convention, including
// individual line endings for mixed files when their lines still correspond.
function preserveFormat(current, submitted) {
  const bom = current.startsWith("\uFEFF") ? "\uFEFF" : "";
  const endings = current.match(/\r\n|\r|\n/g) || [];
  let i = 0;
  return bom + submitted.replace(/^\uFEFF/, "").replace(/\r\n|\r|\n/g,
    eol => endings[i++] ?? endings[0] ?? eol);
}

export function createSourceStore(policy) {
  async function read(file) {
    const content = await readFile(await policy.file(file), "utf8");
    return { content, revision: revisionOf(content) };
  }
  async function save(file, { revision, content }) {
    if (typeof revision !== "string" || !revision.trim() || typeof content !== "string") {
      throw Object.assign(new Error("请提供有效的源码版本和内容。"), { status: 400 });
    }
    const path = await policy.file(file);
    return serialized(path, async () => {
      if (await policy.file(file) !== path) throw Object.assign(new Error("文件目标已改变。"), { status: 403 });
      const current = await readFile(path, "utf8");
      const currentRevision = revisionOf(current);
      if (revision !== currentRevision) {
        return { error: "磁盘上的源文件已被外部修改，请重新读取或确认覆盖。", revision: currentRevision, content: current };
      }
      const next = preserveFormat(current, content);
      if (next !== current) await replaceFile(path, next, (await stat(path)).mode);
      return { revision: revisionOf(next) };
    });
  }
  return { read, save };
}
