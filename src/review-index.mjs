import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Keep this protocol identical in both preview skills, which can be installed separately.
// A nonempty directory is published atomically: there is never a live lock without an
// owner marker. Only the owner's unique filenames are removed during stale recovery.
const lockName = '.index.json.lock';
const ownerPattern = /^owner-([1-9]\d*)-[a-f0-9-]+$/;

// Check the local owner rather than expiring locks by age: a live writer may be slow.
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function removeEmptyLock(lock) {
  await rmdir(lock).catch((error) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  });
}

async function release(lock, owner) {
  await rm(join(lock, owner + '.tmp'), { force: true });
  await rm(join(lock, owner), { force: true });
  // Another writer may already own this path. Its marker prevents rmdir from
  // removing its lock even if several waiters are cleaning up the same dead owner.
  await removeEmptyLock(lock);
}

async function recover(lock) {
  const files = await readdir(lock).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!files) return;
  if (!files.length) return removeEmptyLock(lock);
  const owner = files.find((file) => ownerPattern.test(file));
  if (owner && !isAlive(Number(owner.match(ownerPattern)[1]))) await release(lock, owner);
}

export async function mergeReviewIndex(revDir, id, record) {
  const file = join(revDir, 'index.json');
  const lock = join(revDir, lockName);
  const stage = await mkdtemp(join(revDir, lockName + '-'));
  const owner = 'owner-' + process.pid + '-' + randomUUID();
  let acquired = false;
  try {
    await writeFile(join(stage, owner), '', { flag: 'wx', mode: 0o600 });
    const deadline = performance.now() + 30_000;
    for (;;) {
      try {
        await rename(stage, lock);
        acquired = true;
        break;
      } catch (error) {
        // On Windows an existing destination can report a permissions error.
        if (!['ENOTEMPTY', 'EEXIST'].includes(error.code) &&
            !(process.platform === 'win32' && ['EACCES', 'EPERM'].includes(error.code))) throw error;
      }
      await recover(lock);
      if (performance.now() >= deadline) throw new Error('Timed out waiting for review index lock: ' + lock);
      await delay(10 + Math.random() * 20);
    }

    let current;
    try {
      current = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const entries = current && typeof current.entries === 'object' && current.entries ? { ...current.entries } : {};
    const now = new Date().toISOString();
    entries[id] = { ...record, updatedAt: now };
    const temporary = join(lock, owner + '.tmp');
    await writeFile(temporary, JSON.stringify({ version: 1, updatedAt: now, entries }) + '\n',
      { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally {
    if (acquired) await release(lock, owner);
    else await rm(stage, { recursive: true, force: true });
  }
}
