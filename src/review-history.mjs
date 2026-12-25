import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import { devNull } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

// Keep the backend identical in both independently installed preview skills.
const keyPattern = /^(?:tex|md)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const oidPattern = /^[a-f0-9]{40}$/;
const zero = '0'.repeat(40);
const filename = 'annotations.json';
const empty = () => ({ version: 1, notes: [], deleted: [] });
const missing = (error) => { if (error.code === 'ENOENT') return null; throw error; };
const gitOptions = [
  '-c', `core.hooksPath=${devNull}`,
  '-c', 'core.logAllRefUpdates=false',
  '-c', 'commit.gpgSign=false',
  '-c', 'core.filesRefLockTimeout=1000',
  '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false',
];

function git(directory, args, input) {
  // In particular, ignore GIT_DIR/INDEX_FILE, object alternates, templates,
  // user identity and every way of injecting system/global/command config.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, {
    LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull,
    GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Stylus', GIT_AUTHOR_EMAIL: 'stylus@localhost',
    GIT_COMMITTER_NAME: 'Stylus', GIT_COMMITTER_EMAIL: 'stylus@localhost',
  });
  return new Promise((fulfill, reject) => {
    const child = spawn('git', [`--git-dir=${directory}`, ...gitOptions, ...args],
      { cwd: directory, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const output = [], errors = [];
    let inputError;
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => errors.push(chunk));
    child.stdin.on('error', (error) => { inputError = error; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code !== 0) {
        const stderr = Buffer.concat(errors).toString('utf8').trim();
        reject(Object.assign(new Error(`git ${args[0]} failed: ${stderr || signal || code}`), { stderr }));
      } else if (inputError) reject(inputError);
      else fulfill(Buffer.concat(output).toString('utf8'));
    });
    child.stdin.end(input);
  });
}

async function initialize(root, directory) {
  if (await lstat(directory).catch(missing)) return;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(root, '.history-init-'));
  try {
    await git(stage, ['-c', 'init.defaultObjectFormat=sha1', '-c', 'init.defaultRefFormat=files',
      'init', '--bare', '--template=']);
    // Publish a complete repository. A concurrent winner is nonempty, so
    // rename cannot replace it. Never run git init over an existing store.
    try { await rename(stage, directory); } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EACCES', 'EPERM'].includes(error.code) ||
          !(await lstat(directory).catch(missing))?.isDirectory()) throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

function checkedState(state) {
  if (state?.version !== 1 || !Array.isArray(state.notes) || !Array.isArray(state.deleted) ||
      Object.keys(state).length !== 3) throw new Error('Invalid review history state');
  return state;
}

function stateJSON(state) {
  const { notes, deleted } = checkedState(state);
  return JSON.stringify({ version: 1, notes, deleted }, null, 2) + '\n';
}

const parseState = (json) => checkedState(JSON.parse(json));

export function createHistory(root, key, { loadLegacy, cleanupLegacy } = {}) {
  // Do not pass arbitrary revision expressions or ref paths to fs or Git.
  if (typeof key !== 'string' || key.length > 250 || !keyPattern.test(key) || /\s/.test(key)) {
    throw new Error('Invalid review history key');
  }
  root = resolve(root);
  const directory = join(root, 'history.git');
  const ref = `refs/heads/${key}`;
  const loosePath = join(directory, ...ref.split('/'));
  const packedPath = join(directory, 'packed-refs');
  let packedStamp, packedOid = '';
  let cached, ready, migration;
  let pending = Promise.resolve();

  async function verifyRepository() {
    const dir = await lstat(directory).catch(missing);
    const objects = dir?.isDirectory() ? await lstat(join(directory, 'objects')).catch(missing) : null;
    if (!objects?.isDirectory() || await lstat(join(directory, 'commondir')).catch(missing) ||
        (await git(directory, ['rev-parse', '--is-bare-repository'])).trim() !== 'true') {
      throw new Error(`Not a standalone bare review history: ${directory}`);
    }
  }

  function validated() {
    return ready ??= verifyRepository().catch((error) => { ready = undefined; throw error; });
  }

  async function tip() {
    // These repositories use Git's files ref backend. A loose ref is replaced
    // atomically and shadows a packed one. No Git process on an unchanged poll.
    const loose = await readFile(loosePath, 'utf8').catch(missing);
    if (loose !== null) {
      const oid = loose.trim();
      if (!oidPattern.test(oid)) throw new Error(`Invalid review history ref: ${ref}`);
      return oid;
    }
    const m = await stat(packedPath, { bigint: true }).catch(missing);
    const stamp = m ? `${m.ino}:${m.size}:${m.mtimeNs}:${m.ctimeNs}` : '';
    if (stamp !== packedStamp) {
      const lines = m ? (await readFile(packedPath, 'utf8').catch(missing))?.split('\n') : [];
      packedOid = '';
      for (const line of lines ?? []) {
        const [oid, name] = line.trim().split(' ');
        if (name !== ref) continue;
        if (!oidPattern.test(oid)) throw new Error(`Invalid packed review history ref: ${ref}`);
        packedOid = oid;
        break;
      }
      packedStamp = stamp;
    }
    return packedOid;
  }

  async function stored(revision) {
    if (!revision) return { state: empty(), revision };
    if (cached?.revision === revision) return cached;
    await validated();
    const json = await git(directory, ['cat-file', 'blob', `${revision}:${filename}`]);
    return cached = { state: parseState(json), revision };
  }

  async function publish(json, previous, message) {
    if (!previous) await initialize(root, directory);
    await validated();
    const blob = (await git(directory, ['hash-object', '-w', '--stdin'], json)).trim();
    const tree = (await git(directory, ['mktree'], `100644 blob ${blob}\t${filename}\n`)).trim();
    const revision = (await git(directory, ['commit-tree', tree, ...(previous ? ['-p', previous] : [])],
      message + '\n')).trim();
    try {
      await git(directory, ['update-ref', '--no-deref', ref, revision, previous || zero]);
    } catch (error) {
      // Retry CAS mismatches (including unborn refs) and transient ref locks,
      // but don't mask errors such as permissions, disk failures or corruption.
      if (error.stderr?.includes('cannot lock ref') &&
          /\b(?:is at .* but expected|reference already exists|unable to resolve reference|File exists)\b/.test(error.stderr)) return '';
      throw error;
    }
    return revision;
  }

  async function pack() {
    // Git takes its own repository-wide maintenance lock. These tasks pack
    // loose objects (including losing CAS candidates) and compact packs, never
    // prune objects by reachability while another writer may be publishing.
    // A packing failure must not turn a published mutation into a failed one.
    await git(directory, ['-c', 'maintenance.loose-objects.auto=128',
      '-c', 'maintenance.incremental-repack.auto=2', '-c', 'pack.threads=1',
      '-c', 'pack.windowMemory=32m', 'maintenance', 'run', '--auto',
      '--task=loose-objects', '--task=incremental-repack']).catch(() => {});
  }

  async function importLegacy() {
    // Reload only if a racing writer hasn't published during the legacy read.
    let legacy;
    try { legacy = await loadLegacy(); } catch (error) {
      if (!await tip()) throw error;
      return;
    }
    if (legacy == null || await tip()) return;
    const json = stateJSON(legacy);
    const deadline = performance.now() + 30_000;
    while (!await tip()) {
      const revision = await publish(json, '', 'Import legacy annotations');
      if (revision) {
        if (cleanupLegacy) {
          // Only the CAS winner cleans up, with the actual committed snapshot.
          // An interrupted/partial cleanup can leave legacy files alongside
          // history; it must not cause that snapshot to be imported again.
          const committed = await stored(revision);
          if (stateJSON(committed.state) === json) {
            try { await cleanupLegacy(structuredClone(committed.state)); } catch (error) {
              process.emitWarning(`Could not clean up legacy review records: ${error?.message ?? error}`);
            }
          }
        }
        await pack();
        return;
      }
      if (performance.now() >= deadline) throw new Error(`Timed out importing review history: ${key}`);
      await delay(8 + Math.random() * 16);
    }
  }

  async function snapshot() {
    let revision = await tip();
    if (!revision && loadLegacy) {
      await (migration ??= importLegacy().finally(() => { migration = undefined; }));
      revision = await tip();
    }
    return stored(revision);
  }

  async function update(message, mutate) {
    const deadline = performance.now() + 30_000;
    for (;;) {
      const current = await snapshot();
      const state = structuredClone(current.state);
      const value = mutate(state, current.revision);
      if (value && typeof value.then === 'function') {
        // Give a rejected async callback a handler without letting it publish.
        Promise.resolve(value).catch(() => {});
        throw new TypeError('Review history update requires a synchronous callback');
      }
      const json = stateJSON(state);
      const next = parseState(json);
      if (isDeepStrictEqual(next, current.state)) {
        if (await tip() === current.revision) return value;
      } else {
        const revision = await publish(json, current.revision, message);
        if (revision) {
          cached = { state: next, revision };
          await pack();
          return value;
        }
      }
      if (performance.now() >= deadline) throw new Error(`Timed out updating review history: ${key}`);
      await delay(8 + Math.random() * 16);
    }
  }

  return {
    async read() {
      const { state, revision } = await snapshot();
      // Revision-only polls need not clone every thread and ink point.
      let copy;
      return { get state() { return copy ??= structuredClone(state); }, revision };
    },
    update(message, mutate) {
      const result = pending.then(() => update(message, mutate));
      pending = result.catch(() => {});
      return result;
    },
  };
}
