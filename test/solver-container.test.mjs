import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runSolverContainer } from '../lib/solver-container.js';

const image = `sha256:${'a'.repeat(64)}`;
const inputFile = (path, data = 'fixture', executable = false) => ({ path, data: Buffer.from(data), executable });
const options = {
  socket: '/invalid/chronos.sock', image, files: [], command: 'true', mode: 'verify', timeoutMs: 10_000,
};

// Small/spec: Chronos offline runner task — reject malformed snapshots before reaching Docker.
test('runner rejects invalid input without requiring a Docker daemon', async () => {
  for (const invalid of [
    { image: 'node:latest' }, { socket: 'unix:///var/run/docker.sock' }, { mode: 'unknown' },
    { timeoutMs: 0 }, { command: 'true\0false' }, { files: [inputFile('../outside')] },
    { files: [inputFile('.git/config')] }, { files: [inputFile('pkg/node_modules/tool')] },
    { files: [inputFile('a'), inputFile('a/b')] }, { files: [inputFile('a'), inputFile('a')] },
    { files: [inputFile('a', Buffer.alloc(33 * 1024 * 1024))] },
    { mode: 'develop', editPaths: ['.env.local'] }, { editPaths: ['x'] },
  ]) {
    assert.deepEqual(await runSolverContainer({ ...options, ...invalid }), { exitCode: null, diagnostic: 'invalid-input' });
  }
  assert.deepEqual(await runSolverContainer(options), { exitCode: null, diagnostic: 'unavailable' });
});

// This synthetic Unix endpoint substitutes for the Docker Engine, not any internal runner function.
async function engine(t, handler, upgraded) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chronos-docker-')));
  const socket = join(dir, 'd.sock');
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => handler(req, res, Buffer.concat(chunks)));
  });
  if (upgraded) server.on('upgrade', (_req, connection) => {
    connection.on('error', () => {});
    t.after(() => connection.destroy());
    upgraded(connection);
  });
  await new Promise((resolve, reject) => server.listen(socket, resolve).once('error', reject));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  return socket;
}

function json(res, code, value) {
  res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}

const id = 'b'.repeat(64);
const imageInfo = { Id: image, Config: { Volumes: null, Env: ['BAD_IMAGE_ENV=do-not-inherit'] } };

// Small/spec: Chronos offline runner task — only locally inspected, volume-free image IDs can create containers.
test('runner refuses images with automatic volume mounts', async (t) => {
  const requests = [];
  const socket = await engine(t, (req, res) => {
    requests.push(req.url);
    json(res, 200, { Id: image, Config: { Volumes: { '/data': {} } } });
  });
  assert.deepEqual(await runSolverContainer({ ...options, socket }), { exitCode: null, diagnostic: 'unavailable' });
  assert.deepEqual(requests.map((path) => path.replace(/^\/v[\d.]+/u, '')), [`/images/${image}/json`]);
  const alias = `${socket}.link`;
  await symlink(socket, alias);
  assert.deepEqual(await runSolverContainer({ ...options, socket: alias }), { exitCode: null, diagnostic: 'unavailable' });
  assert.equal(requests.length, 1);
});

// Small/spec: Chronos offline runner task — cancel while Docker is in create, then confirm forced removal.
test('cancellation waits for an in-flight Docker create before confirming cleanup', async (t) => {
  const controller = new AbortController();
  let createDone = false;
  let removed = false;
  const socket = await engine(t, async (req, res, body) => {
    const path = req.url.replace(/^\/v[\d.]+/u, '');
    if (path.startsWith('/images/')) return json(res, 200, imageInfo);
    if (path.startsWith('/containers/create?')) {
      const config = JSON.parse(body);
      assert.equal(config.Image, image);
      assert.match(config.User, /^[1-9]\d*:[1-9]\d*$/u);
      assert.equal(config.HostConfig.NetworkMode, 'none');
      assert.equal(config.HostConfig.ReadonlyRootfs, true);
      assert.deepEqual(config.HostConfig.CapDrop, ['ALL']);
      assert.ok(config.HostConfig.SecurityOpt.includes('no-new-privileges'));
      assert.ok(config.HostConfig.Tmpfs['/tmp'] && config.HostConfig.Tmpfs['/workspace']);
      assert.equal(config.HostConfig.Binds?.length ?? 0, 0);
      assert.equal(config.HostConfig.Mounts?.length ?? 0, 0);
      assert.equal(config.Healthcheck.Test[0], 'NONE');
      assert.ok(config.Env.includes('BAD_IMAGE_ENV'));
      assert.ok(!config.Env.includes('BAD_IMAGE_ENV=do-not-inherit'));
      controller.abort();
      await delay(50);
      createDone = true;
      return json(res, 201, { Id: id });
    }
    if (req.method === 'DELETE' && path === `/containers/${id}?force=true&v=true`) {
      assert.equal(createDone, true);
      removed = true;
      return res.writeHead(204).end();
    }
    if (req.method === 'GET' && path === `/containers/${id}/json`) return json(res, removed ? 404 : 200, {});
    assert.fail(`Unexpected Docker call: ${req.method} ${path}`);
  });
  assert.deepEqual(await runSolverContainer({ ...options, socket, signal: controller.signal }), { exitCode: null, diagnostic: 'cancelled' });
  assert.equal(removed, true);
});

// Small/spec: Chronos offline runner task — missing by name is not proof when create never acknowledged.
test('runner quarantines an unacknowledged create even if a lookup says not found', async (t) => {
  let attemptedDelete = false;
  const socket = await engine(t, (req, res) => {
    if (req.url.includes('/images/')) return json(res, 200, imageInfo);
    if (req.url.includes('/containers/create?')) return res.socket.destroy();
    if (req.method === 'DELETE') attemptedDelete = true;
    assert.match(req.url, /\/containers\/chronos-solver-/u);
    return json(res, 404, {});
  });
  await assert.rejects(runSolverContainer({ ...options, socket }), { message: 'cleanup-unconfirmed', stopUnconfirmed: true });
  assert.equal(attemptedDelete, true);
});

// Small/spec: Chronos offline runner task — a successful Docker exit never authorizes malformed worker stdout.
test('runner rejects forged developer outputs after a successful Docker exit', async (t) => {
  for (const [output, diagnostic] of [
    [{ tail: '', changes: [{ path: 'undeclared', data: 'eA==', executable: false }] }, 'worker-failed'],
    [{ tail: '', changes: [{ path: 'file', data: 'e!==', executable: false }] }, 'worker-failed'],
    [64 * 1024 * 1024 + 1, 'output-limit'],
  ]) {
    let attached;
    let removed = false;
    const socket = await engine(t, (req, res) => {
      if (req.url.includes('/images/')) return json(res, 200, imageInfo);
      if (req.url.includes('/containers/create?')) return json(res, 201, { Id: id });
      if (req.url.endsWith('/start')) return res.writeHead(204).end();
      if (req.url.includes('/wait?')) {
        json(res, 200, { StatusCode: 0 });
        const header = Buffer.alloc(8);
        const payload = typeof output === 'number' ? Buffer.alloc(0) : Buffer.from(JSON.stringify(output));
        header[0] = 1;
        header.writeUInt32BE(typeof output === 'number' ? output : payload.length, 4);
        return attached.end(Buffer.concat([header, payload]));
      }
      if (req.method === 'DELETE') {
        removed = true;
        return res.writeHead(204).end();
      }
      assert.equal(removed, true);
      return json(res, 404, {});
    }, (connection) => {
      attached = connection;
      connection.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
      connection.resume();
    });
    assert.deepEqual(await runSolverContainer({ ...options, socket, mode: 'develop', editPaths: ['file'] }), { exitCode: null, diagnostic });
    assert.equal(removed, true);
  }
});

const realSocket = process.env.CHRONOS_TEST_DOCKER_SOCKET;
const realImage = process.env.CHRONOS_TEST_DOCKER_IMAGE;
const realDocker = { skip: !(realSocket && realImage) && 'set CHRONOS_TEST_DOCKER_SOCKET and CHRONOS_TEST_DOCKER_IMAGE' };
const sandbox = (overrides) => runSolverContainer({ ...options, socket: realSocket, image: realImage, ...overrides });

// Medium/spec: Chronos offline runner task — Docker status, not repository stdout, is authoritative.
test('verify uses Docker exit status and returns no test output', realDocker, async () => {
  const files = [inputFile('test.txt', 'fixture-source')];
  const command = 'test "$(id -u)" = 1000 && test "$(cat test.txt)" = fixture-source && test "$HOME" != /root && test -d "$DSH_HOME" && touch "$TMPDIR/test" || exit 99; printf "fabricated-result"; exit 3';
  assert.deepEqual(await sandbox({ files, command }), { exitCode: 3, diagnostic: 'command-failed' });
  assert.deepEqual(await sandbox({ command: 'missing-chronos-program' }), { exitCode: null, diagnostic: 'command-unavailable' });
  assert.deepEqual(await sandbox({ command: 'kill -TERM $$' }), { exitCode: null, diagnostic: 'command-signalled' });
});

// Medium/spec: Chronos offline runner task — only declared regular file changes cross the container boundary.
test('develop exports declared differences and retains only a short diagnostic tail', realDocker, async () => {
  const files = [inputFile('remove.txt'), inputFile('keep.txt'), inputFile('update.sh')];
  const editPaths = ['remove.txt', 'keep.txt', 'update.sh', 'new/data.bin'];
  const command = `rm remove.txt; printf 'new text' > update.sh; chmod +x update.sh;
    mkdir new; printf '\\000\\377' > new/data.bin; touch ignored; touch "$TMPDIR/temporary";
    printf 'dropped-prefix'; printf '%20000s' end; printf ' retained-tail' >&2`;
  const outcome = await sandbox({ mode: 'develop', files, editPaths, command });
  assert.equal(outcome.exitCode, 0);
  assert.match(outcome.diagnostic, / retained-tail$/u);
  assert.ok(Buffer.byteLength(outcome.diagnostic) <= 8 * 1024 + 8);
  assert.ok(!outcome.diagnostic.includes('dropped-prefix'));
  assert.deepEqual(outcome.changes, [
    { path: 'remove.txt', data: null, executable: false },
    inputFile('update.sh', 'new text', true), inputFile('new/data.bin', Buffer.from([0, 255])),
  ]);
});

// Medium/spec: Chronos offline runner task — no following links or opening a declared special file for export.
test('develop fails closed for nonregular files and symlink ancestors', realDocker, async () => {
  for (const [path, command] of [
    ['file', 'ln -s /etc/passwd file'], ['dir/file', 'ln -s /etc dir'], ['file', 'mkfifo file'],
  ]) {
    assert.deepEqual(await sandbox({ mode: 'develop', editPaths: [path], command }), { exitCode: null, diagnostic: 'worker-failed' });
  }
});

// Medium/spec: Chronos offline runner task — the writable snapshot/TMPDIR remain bounded and isolated.
test('Docker command has private writable scratch space without a writable root or network interface', realDocker, async () => {
  const command = `set -e
    touch "$HOME/private" "$DSH_HOME/private" "$TMPDIR/private" workspace-copy
    test ! -e /var/run/docker.sock
    test "$(ls /sys/class/net)" = lo
    if touch /root-filesystem-write 2>/dev/null; then exit 2; fi
    grep -Eq '^CapBnd:[[:space:]]+0+$' /proc/self/status
    grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status`;
  assert.deepEqual(await sandbox({ command }), { exitCode: 0, diagnostic: 'ok' });
});

// Medium/spec: Chronos offline runner task — timeout is not a test failure and does not export changes.
test('timed-out commands with nested child processes do not return a test exit', realDocker, async () => {
  assert.deepEqual(await sandbox({ command: 'bash -c "sleep 30"', timeoutMs: 1500 }), { exitCode: null, diagnostic: 'timeout' });
});

const realTool = process.env.CHRONOS_TEST_DOCKER_MODULE;
// Medium/spec: Chronos offline runner task — a curated image can expose ESM dependencies without a mount.
test('verify resolves an ESM bare package from the curated toolchain', {
  skip: realDocker.skip || (!realTool && 'set CHRONOS_TEST_DOCKER_MODULE to a preinstalled bare package'),
}, async () => {
  assert.match(realTool, /^(?:@[\w.-]+\/)?[\w.-]+$/u);
  assert.deepEqual(await sandbox({ files: [inputFile('probe.mjs', `import ${JSON.stringify(realTool)};`)], command: 'node probe.mjs' }),
    { exitCode: 0, diagnostic: 'ok' });
});
