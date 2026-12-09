import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { request } from 'node:http';
import { isAbsolute, normalize } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeCommandExit, decodeData, isRepositoryPath, isSensitiveNewPath, limits, workerExit } from './solver-container-worker.js';

const result = (diagnostic, exitCode = null) => ({ exitCode, diagnostic });

function validInput({ socket, image, files, command, mode, timeoutMs, signal, editPaths = [] }) {
  if (typeof socket !== 'string' || !isAbsolute(socket) || normalize(socket) !== socket || socket.includes('\0')
    || typeof image !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(image)
    || !['develop', 'verify'].includes(mode) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2 ** 31 - 1
    || typeof command !== 'string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command) > limits.commandBytes
    || (signal != null && !(signal instanceof AbortSignal))
    || !Array.isArray(files) || files.length > limits.entries
    || !Array.isArray(editPaths) || editPaths.length > limits.entries || (mode === 'verify' && editPaths.length !== 0)) return false;
  let bytes = 0;
  const paths = new Set();
  for (const file of files) {
    if (!file || !isRepositoryPath(file.path) || !Buffer.isBuffer(file.data) || typeof file.executable !== 'boolean'
      || paths.has(file.path) || (bytes += file.data.length) > limits.snapshotBytes) return false;
    paths.add(file.path);
  }
  const declared = new Set();
  for (const path of editPaths) {
    if (!isRepositoryPath(path) || declared.has(path) || (!paths.has(path) && isSensitiveNewPath(path))) return false;
    declared.add(path);
  }
  for (const path of paths) {
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      if (paths.has(path.slice(0, slash))) return false;
    }
  }
  return true;
}

async function isPhysicalSocket(socket) {
  try {
    return await realpath(socket) === socket && (await lstat(socket)).isSocket();
  } catch {
    return false;
  }
}

const apiVersion = '/v1.44'; // Docker Engine 25; use only fixed local API endpoints.
const controlBytes = 1024 * 1024;

function dockerJson(socket, method, path, { body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path: `${apiVersion}${path}`, method, agent: false, signal,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : undefined,
    }, async (res) => {
      try {
        let bytes = 0;
        const chunks = [];
        for await (const chunk of res) {
          if ((bytes += chunk.length) > controlBytes) throw new Error('response-limit');
          chunks.push(chunk);
        }
        const value = bytes ? JSON.parse(Buffer.concat(chunks, bytes)) : null;
        resolve({ status: res.statusCode, value });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(body);
  });
}

// These Docker control-plane budgets are independent of the command deadline.
const createMs = 8_000;
const cleanupAttemptMs = 1_500;
const cleanupAttempts = 3;
const runnerUser = '1000:1000';
const localPath = 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

function containerConfig(image, imageConfig, worker) {
  // Docker interprets a bare environment name as removal of that image default, not Host inheritance.
  const unsetImageEnv = (imageConfig.Env ?? []).map((entry) => entry.split('=', 1)[0]).filter((key) => key !== 'PATH');
  return {
    Image: image,
    Entrypoint: ['/usr/local/bin/node'],
    Cmd: ['--input-type=module', '--eval', `${worker}\nawait runWorker();`],
    User: runnerUser,
    Env: [...unsetImageEnv, localPath],
    WorkingDir: '/',
    Healthcheck: { Test: ['NONE'] },
    OpenStdin: true,
    StdinOnce: false,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: false,
    Tty: false,
    HostConfig: {
      NetworkMode: 'none',
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      ReadonlyRootfs: true,
      Runtime: 'runc',
      Init: false,
      CgroupnsMode: 'private',
      IpcMode: 'private',
      ShmSize: 16 * 1024 * 1024,
      Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=256m,mode=1777', '/workspace': 'rw,nosuid,nodev,size=256m,mode=1777' },
      PidsLimit: 128,
      Memory: 768 * 1024 * 1024,
      MemorySwap: 768 * 1024 * 1024,
      NanoCpus: 2_000_000_000,
      LogConfig: { Type: 'none' },
      RestartPolicy: { Name: 'no' },
    },
  };
}

function snapshotWire({ files, command, mode, editPaths = [] }) {
  const wire = Buffer.from(JSON.stringify({ command, mode, editPaths,
    files: files.map(({ path, data, executable }) => ({ path, executable, data: data.toString('base64') })),
  }));
  if (wire.length > limits.inputWireBytes) return null;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(wire.length);
  return { length, wire };
}

function attachContainer(socket, id, signal, captureOutput) {
  return new Promise((resolve, reject) => {
    // HTTP upgrade keeps one raw connection for stdin and Docker's multiplexed stderr/stdout.
    const req = request({ socketPath: socket, method: 'POST', agent: false, signal,
      path: `${apiVersion}/containers/${id}/attach?stream=true&stdin=true&stdout=${captureOutput}`,
      headers: { Connection: 'Upgrade', Upgrade: 'tcp', 'Content-Length': 0 },
    });
    req.on('error', reject);
    req.on('response', (res) => {
      res.destroy();
      reject(new Error('attach unavailable'));
    });
    req.on('upgrade', (res, stream, head) => {
      if (res.statusCode !== 101) {
        stream.destroy();
        reject(new Error('attach unavailable'));
      } else {
        if (head.length) stream.unshift(head);
        // The upgraded socket is now ours, and can race cleanup after cancellation.
        stream.on('error', () => {});
        resolve(stream);
      }
    });
    req.end();
  });
}

function statusResult(status) {
  const code = Number.isInteger(status) ? decodeCommandExit(status) : null;
  if (code != null) return result(code === 0 ? 'ok' : 'command-failed', code);
  if (status === workerExit.unavailable || status === 126 || status === 127) return result('command-unavailable');
  if (status === workerExit.limit) return result('output-limit');
  if (status === workerExit.signalled || (status >= 128 && status <= 155)) return result('command-signalled');
  return result('worker-failed');
}

async function readOutput(stream) {
  const header = Buffer.alloc(8);
  let headerBytes = 0;
  let remaining = 0;
  let bytes = 0;
  const slabs = [];
  const slabBytes = 64 * 1024;
  for await (let chunk of stream) {
    while (chunk.length) {
      if (remaining === 0) {
        const length = Math.min(chunk.length, header.length - headerBytes);
        chunk.copy(header, headerBytes, 0, length);
        headerBytes += length;
        chunk = chunk.subarray(length);
        if (headerBytes < header.length) continue;
        if (header[0] !== 1 || header[1] || header[2] || header[3]) return { error: 'worker-failed' };
        remaining = header.readUInt32BE(4);
        if (remaining > limits.outputWireBytes - bytes) return { error: 'output-limit' };
        headerBytes = 0;
      }
      if (remaining === 0) continue;
      const offset = bytes % slabBytes;
      if (offset === 0) slabs.push(Buffer.allocUnsafe(slabBytes));
      const length = Math.min(remaining, chunk.length, slabBytes - offset);
      chunk.copy(slabs.at(-1), offset, 0, length);
      bytes += length;
      remaining -= length;
      chunk = chunk.subarray(length);
    }
  }
  if (remaining || headerBytes) return { error: 'worker-failed' };
  return { payload: Buffer.concat(slabs, bytes) };
}

function applyWorkerOutput(outcome, payload, { files, editPaths = [] }) {
  try {
    const { tail, changes } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
    if (typeof tail !== 'string' || tail.length > 4 * Math.ceil(limits.tailBytes / 3)
      || !Array.isArray(changes) || changes.length > editPaths.length || (outcome.exitCode !== 0 && changes.length)) {
      return result('worker-failed');
    }
    const tailData = decodeData(tail);
    if (tailData.length > limits.tailBytes) return result('output-limit');
    const original = new Map(files.map((file) => [file.path, file]));
    const allowed = new Set(editPaths);
    const checked = [];
    let bytes = 0;
    for (const item of changes) {
      if (!item || !isRepositoryPath(item.path) || !allowed.delete(item.path) || typeof item.executable !== 'boolean') {
        return result('worker-failed');
      }
      const before = original.get(item.path);
      if (item.data === null) {
        if (!before || item.executable) return result('worker-failed');
        checked.push({ path: item.path, data: null, executable: false });
      } else {
        if (!before && isSensitiveNewPath(item.path)) return result('worker-failed');
        const data = decodeData(item.data);
        if ((bytes += data.length) > limits.exportBytes) return result('output-limit');
        if (before?.executable !== item.executable || !before.data.equals(data)) {
          checked.push({ path: item.path, data, executable: item.executable });
        }
      }
    }
    if (tailData.length) {
      const text = tailData.toString('utf8');
      // Replacement characters from arbitrary byte output may grow when UTF-8 encoded again.
      const encoded = Buffer.from(text);
      let start = Math.max(0, encoded.length - limits.tailBytes);
      while (start < encoded.length && (encoded[start] & 0xc0) === 0x80) start++;
      outcome.diagnostic += `\n${encoded.subarray(start).toString('utf8')}`;
    }
    if (outcome.exitCode === 0) outcome.changes = checked;
    return outcome;
  } catch {
    return result('worker-failed');
  }
}

async function executeContainer(socket, id, active, input, options) {
  const stream = await attachContainer(socket, id, active, options.mode === 'develop');
  const connection = new AbortController();
  const attached = AbortSignal.any([active, connection.signal]);
  const destroyStream = () => stream.destroy();
  active.addEventListener('abort', destroyStream, { once: true });
  try {
    active.throwIfAborted();
    const output = options.mode === 'develop' ? readOutput(stream).catch(() => ({ error: 'worker-failed' })) : null;
    if (!output) stream.resume();
    const started = await dockerJson(socket, 'POST', `/containers/${id}/start`, { signal: active });
    if (started.status !== 204) return result('unavailable');
    stream.write(input.length);
    stream.write(input.wire);
    const wait = dockerJson(socket, 'POST', `/containers/${id}/wait?condition=not-running`, { signal: attached });
    // A wire error can end the run even if the container never exits on its own.
    const race = await (output ? Promise.race([output, wait]) : wait);
    if (race.error) return result(race.error);
    const waited = await wait;
    if (waited.status !== 200 || waited.value?.Error?.Message) return result('worker-failed');
    const outcome = statusResult(waited.value?.StatusCode);
    if (!output || outcome.exitCode == null) return outcome;
    const wire = await output;
    return wire.error ? result(wire.error) : applyWorkerOutput(outcome, wire.payload, options);
  } finally {
    active.removeEventListener('abort', destroyStream);
    connection.abort();
    stream.destroy();
  }
}

async function removeContainer(socket, ref) {
  for (let attempt = 0; attempt < cleanupAttempts; attempt++) {
    const signal = AbortSignal.timeout(cleanupAttemptMs);
    const path = `/containers/${ref}`;
    try {
      const removal = await dockerJson(socket, 'DELETE', `${path}?force=true&v=true`, { signal });
      if (removal.status === 204 || removal.status === 404) {
        const inspection = await dockerJson(socket, 'GET', `${path}/json`, { signal });
        if (inspection.status === 404) return true;
      }
    } catch {
      // A broken connection does not prove the container stopped; retry with a fresh connection.
    }
    if (attempt + 1 < cleanupAttempts) await delay(100);
  }
  return false;
}

export async function runSolverContainer(options) {
  if (!options || !validInput(options)) return result('invalid-input');
  const { socket, image, timeoutMs, signal } = options;
  const deadline = AbortSignal.timeout(timeoutMs);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const interrupted = () => signal?.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : null;
  let containerId;
  let creating;
  let createSettled = false;
  async function run() {
    try {
      active.throwIfAborted();
      if (!await isPhysicalSocket(socket)) return result('unavailable');
      const inspection = await dockerJson(socket, 'GET', `/images/${image}/json`, { signal: active });
      const config = inspection.value?.Config;
      const volumes = config?.Volumes;
      if (inspection.status !== 200 || inspection.value?.Id !== image || !config || typeof config !== 'object'
        || (volumes != null && (typeof volumes !== 'object' || Object.keys(volumes).length))) return result('unavailable');
      const worker = await readFile(new URL('./solver-container-worker.js', import.meta.url), { encoding: 'utf8', signal: active });
      const body = JSON.stringify(containerConfig(image, config, worker));
      const input = snapshotWire(options);
      if (!input) return result('invalid-input');
      active.throwIfAborted();
      creating = `chronos-solver-${randomUUID()}`;
      // Do not abort create on caller cancellation: Docker could still create a named container after disconnect.
      const creation = await dockerJson(socket, 'POST', `/containers/create?name=${creating}`, { body, signal: AbortSignal.timeout(createMs) });
      createSettled = true;
      if (creation.status >= 400 && creation.status < 500) creating = undefined;
      if (creation.status !== 201 || typeof creation.value?.Id !== 'string' || !/^[a-f0-9]{64}$/u.test(creation.value.Id)) {
        return result('unavailable');
      }
      containerId = creation.value.Id;
      active.throwIfAborted();
      return await executeContainer(socket, containerId, active, input, options);
    } catch {
      return result('unavailable');
    }
  }
  const outcome = await run();
  // Freeze the execution deadline before cleanup, but do not deliver output if the caller cancels during cleanup.
  const stopped = interrupted();
  if (creating) {
    const removed = await removeContainer(socket, containerId ?? creating);
    // A 404 by name cannot settle a create request whose terminal response was never received.
    if (!removed || !createSettled) throw Object.assign(new Error('cleanup-unconfirmed'), { stopUnconfirmed: true });
  }
  return signal?.aborted ? result('cancelled') : stopped ? result(stopped) : outcome;
}
