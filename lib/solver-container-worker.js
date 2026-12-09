import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, stat, symlink, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';

export const workerExit = Object.freeze({ unavailable: 192, failed: 193, signalled: 194, limit: 195 });

// Keep test exits distinct from Node's startup failures and Docker's runtime/signal exits.
function encodeCommandExit(code) {
  return code === 0 ? 0 : code <= 109 ? code + 15 : code + 46;
}

export function decodeCommandExit(status) {
  if (status === 0) return 0;
  if (status >= 16 && status <= 124) return status - 15;
  if (status >= 156 && status <= 171) return status - 46;
  return null;
}

// Raw snapshot and export data are capped independently; wire limits include base64 and JSON metadata.
export const limits = Object.freeze({
  snapshotBytes: 32 * 1024 * 1024,
  exportBytes: 32 * 1024 * 1024,
  inputWireBytes: 64 * 1024 * 1024,
  outputWireBytes: 64 * 1024 * 1024,
  entries: 10_000,
  pathBytes: 1024,
  commandBytes: 64 * 1024,
  tailBytes: 8 * 1024,
});

export function decodeData(value) {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(limits.exportBytes / 3)) throw new Error('invalid base64');
  const data = Buffer.from(value, 'base64');
  if (data.toString('base64') !== value) throw new Error('invalid base64');
  return data;
}

export function isRepositoryPath(path) {
  return typeof path === 'string' && path.length > 0 && Buffer.byteLength(path) <= limits.pathBytes
    && !/[\\\x00-\x1f\x7f]|[\uD800-\uDFFF]/u.test(path)
    && path.split('/').every((part) => part && part !== '.' && part !== '..'
      && Buffer.byteLength(part) <= 255 && !/^(?:\.git|node_modules)$/i.test(part));
}

export function isSensitiveNewPath(path) {
  return path.split('/').some((part) => /^(?:\.env(?:[._-].*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|(?:credentials|secrets?)(?:[._-].*)?)$/i.test(part)
    || /\.(?:pem|key|p12|pfx|jks|kdbx)$/i.test(part));
}

class OutputLimit extends Error {}

// Exactly one length-prefixed JSON document; the Docker attach connection need not close stdin.
async function readInput() {
  const prefix = Buffer.alloc(4);
  let prefixBytes = 0;
  let data;
  let bytes = 0;
  for await (let chunk of process.stdin) {
    if (!data) {
      const taken = chunk.copy(prefix, prefixBytes);
      prefixBytes += taken;
      if (prefixBytes < prefix.length) continue;
      const length = prefix.readUInt32BE();
      if (length === 0 || length > limits.inputWireBytes) throw new Error('invalid input length');
      data = Buffer.allocUnsafe(length);
      chunk = chunk.subarray(taken);
    }
    if (chunk.length > data.length - bytes) throw new Error('excess input');
    bytes += chunk.copy(data, bytes);
    if (bytes === data.length) return JSON.parse(data.toString('utf8'));
  }
  throw new Error('incomplete input');
}

async function setup(request) {
  const { files, mode, command, editPaths } = request;
  if (!Array.isArray(files) || files.length > limits.entries || !Array.isArray(editPaths) || editPaths.length > limits.entries
    || !['develop', 'verify'].includes(mode) || (mode === 'verify' && editPaths.length)
    || typeof command !== 'string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command) > limits.commandBytes) {
    throw new Error('invalid request');
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 19)) throw new Error('unsupported Node');
  const cwd = '/workspace/src';
  const home = await mkdtemp('/tmp/chronos-home-');
  const dsh = await mkdtemp('/tmp/chronos-dsh-');
  const tmp = await mkdtemp('/tmp/chronos-tmp-');
  await mkdir(cwd, { mode: 0o700 });
  const originals = new Map();
  let bytes = 0;
  for (const file of files) {
    if (!isRepositoryPath(file.path) || typeof file.executable !== 'boolean' || originals.has(file.path)) throw new Error('invalid file');
    const data = decodeData(file.data);
    if ((bytes += data.length) > limits.snapshotBytes) throw new Error('snapshot limit');
    originals.set(file.path, { data, executable: file.executable });
    const name = `${cwd}/${file.path}`;
    await mkdir(posix.dirname(name), { recursive: true, mode: 0o700 });
    await writeFile(name, data, { flag: 'wx', mode: file.executable ? 0o700 : 0o600 });
  }
  const declared = new Set();
  for (const path of editPaths) {
    if (!isRepositoryPath(path) || declared.has(path) || (!originals.has(path) && isSensitiveNewPath(path))) throw new Error('invalid edit path');
    declared.add(path);
  }
  const modules = '/opt/chronos/node_modules';
  if ((await stat(modules, { throwIfNoEntry: false }))?.isDirectory()) await symlink(modules, `${cwd}/node_modules`);
  return { cwd, originals, declared, env: {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: home, DSH_HOME: dsh, TMPDIR: tmp, LANG: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    npm_config_offline: 'true', npm_config_update_notifier: 'false',
  } };
}

function runCommand({ command, mode }, { cwd, env }) {
  return new Promise((resolve) => {
    const develop = mode === 'develop';
    const child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', develop ? `exec 2>&1\n${command}` : command], {
      cwd, env, detached: true, stdio: develop ? ['ignore', 'pipe', 'ignore'] : 'ignore',
    });
    let tail = Buffer.alloc(0);
    let spawnError = false;
    let drainTimer;
    child.stdout?.on('data', (chunk) => {
      const suffix = chunk.subarray(Math.max(0, chunk.length - limits.tailBytes));
      tail = Buffer.concat([tail.subarray(Math.max(0, tail.length + suffix.length - limits.tailBytes)), suffix]);
    });
    child.on('error', () => { spawnError = true; });
    child.on('exit', () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process group already gone */ }
      // Drain the tail, but do not wait indefinitely if an escaped descendant still owns the pipe.
      if (child.stdout) drainTimer = setTimeout(() => child.stdout.destroy(), 100);
    });
    child.on('close', (code, signal) => {
      clearTimeout(drainTimer);
      const status = spawnError || code === 126 || code === 127 ? workerExit.unavailable
        : signal || (code != null && code >= 128) ? workerExit.signalled
          : code == null ? workerExit.failed : encodeCommandExit(code);
      resolve({ status, tail });
    });
  });
}

async function readDeclared(path, budget) {
  // Pin each directory by fd with O_NOFOLLOW so a concurrent rename cannot swap an ancestor for a symlink.
  const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = constants;
  const dirs = [];
  let file;
  try {
    let name = '/workspace';
    for (const part of ['src', ...posix.dirname(path).split('/').filter((part) => part !== '.')]) {
      const dir = await open(`${name}/${part}`, O_RDONLY | O_NOFOLLOW | O_DIRECTORY);
      dirs.push(dir);
      name = `/proc/self/fd/${dir.fd}`;
    }
    file = await open(`${name}/${posix.basename(path)}`, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error('not an ordinary file');
    if (info.size > budget) throw new OutputLimit();
    const data = Buffer.allocUnsafe(info.size + 1);
    let bytes = 0;
    while (bytes < data.length) {
      const read = await file.read(data, bytes, data.length - bytes, bytes);
      if (read.bytesRead === 0) break;
      bytes += read.bytesRead;
    }
    if (bytes !== info.size) throw new Error('file changed during export');
    return { data: data.subarray(0, bytes), executable: Boolean(info.mode & 0o111) };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    if (file) await file.close();
    for (const dir of dirs.reverse()) await dir.close();
  }
}

async function collectChanges({ declared, originals }) {
  const changes = [];
  let bytes = 0;
  for (const path of declared) {
    const original = originals.get(path);
    const next = await readDeclared(path, limits.exportBytes - bytes);
    if (!next && !original) continue;
    if (next && original?.executable === next.executable && original.data.equals(next.data)) continue;
    bytes += next?.data.length ?? 0;
    changes.push({ path, data: next?.data.toString('base64') ?? null, executable: next?.executable ?? false });
  }
  return changes;
}

async function runWorker() {
  try {
    const request = await readInput();
    const workspace = await setup(request);
    const { status, tail } = await runCommand(request, workspace);
    if (request.mode === 'develop' && decodeCommandExit(status) != null) {
      const changes = status === 0 ? await collectChanges(workspace) : [];
      const payload = Buffer.from(JSON.stringify({ tail: tail.toString('base64'), changes }));
      if (payload.length > limits.outputWireBytes) throw new OutputLimit();
      await new Promise((resolve, reject) => process.stdout.write(payload, (error) => error ? reject(error) : resolve()));
    }
    process.exitCode = status;
  } catch (error) {
    process.exitCode = error instanceof OutputLimit ? workerExit.limit : workerExit.failed;
  }
}
