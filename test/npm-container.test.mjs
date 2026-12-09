// Medium/spec: administrator npm container preparation. All Git objects are synthetic.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const cli = fileURLToPath(new URL('../bin/prepare-npm-container.mjs', import.meta.url))
const manifest = { name: 'sample', version: '1.0.0', scripts: { test: 'node check.cjs' } }
const lock = { name: 'sample', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'sample', version: '1.0.0' } } }

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'npm-container-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'user.name=Fixture', '-c', 'user.email=noreply@example.invalid', ...args], {
    cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
  const put = (file, data) => writeFile(join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD') }
  git('init', '-qb', 'main'); await put('package.json', manifest); await put('check.cjs', 'process.exit(0)\n')
  return { root, git, put, commit }
}

test('requires a regular package-lock.json in the trusted commit, not one in the checkout', async t => {
  const f = await fixture(t)
  await symlink('other.json', join(f.root, 'package-lock.json')); f.commit()
  f.git('switch', '-qc', 'work'); f.git('rm', '-q', 'package-lock.json'); await f.put('package-lock.json', lock); f.commit()
  const result = spawnSync(process.execPath, [cli, f.root], { encoding: 'utf8' })
  assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.match(result.stderr, /regular.*package-lock\.json/i)
})

test('rejects non-registry and unpinned dependency inputs before contacting Docker', async t => {
  const f = await fixture(t)
  const registry = 'https://registry.npmjs.org/sample/-/sample-1.0.0.tgz'
  for (const [pkg, entry] of [
    [{ workspaces: ['packages/*'] }, null], [{ dependencies: { sample: 'file:../other' } }, null],
    [{ overrides: { sample: 'github:owner/sample' } }, null], [{}, { link: true, resolved: 'packages/sample' }],
    [{}, { resolved: registry }], [{}, { resolved: 'git+https://example.invalid/repo', integrity: 'sha512-eA==' }],
    [{}, { resolved: registry + '?private=fixture', integrity: 'sha512-eA==' }],
  ]) {
    await f.put('package.json', { ...manifest, ...pkg }); await f.put('package-lock.json', entry ? { ...lock, packages: { ...lock.packages, 'node_modules/sample': entry } } : lock); f.commit()
    const run = spawnSync(process.execPath, [cli, f.root, '--socket', '/nonexistent/docker.sock'], { encoding: 'utf8' })
    assert.equal(run.status, 1); assert.equal(run.stdout, ''); assert.match(run.stderr, /registry/i)
  }
})

const baseId = `sha256:${'a'.repeat(64)}`
const imageId = `sha256:${'b'.repeat(64)}`
// Substitute only the external Docker CLI. The real verifier will still have to talk to the socket.
async function dockerFixture(t, f, { handler, base = { Id: baseId, Os: 'linux', Config: {} }, failBuild = false } = {}) {
  const socket = join(f.root, 'engine.sock'), alias = join(f.root, 'current.sock')
  const server = createServer(handler ?? ((req, res) => res.writeHead(503).end()))
  await new Promise(resolve => server.listen(socket, resolve)); t.after(() => server.close()); await symlink(socket, alias)
  const capture = join(f.root, 'captured.json')
  await f.put('docker', `#!${process.execPath}\nconst fs=require('node:fs'), path=require('node:path'), a=process.argv.slice(2), out=v=>process.stdout.write(v);
if(a.includes('context') && a.includes('inspect')) out(${JSON.stringify(`unix://${alias}`)});
else if(!a.includes('--host') || a[a.indexOf('--host')+1] !== ${JSON.stringify(`unix://${socket}`)}) process.exit(2);
else if(a.includes('inspect') && a.includes('image')) out(${JSON.stringify(JSON.stringify(base))});
else if(a.includes('build')) {
  if(${failBuild}) process.exit(1);
  const dir=a.at(-1), entries=Object.fromEntries(fs.readdirSync(dir).map(n=>[n, fs.readFileSync(path.join(dir,n),'utf8')]));
  fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({entries,config:fs.readdirSync(a[a.indexOf('--config')+1]),hasAmbient:!!process.env.CHRONOS_FIXTURE_AMBIENT}));
  fs.writeFileSync(a[a.indexOf('--iidfile')+1],'${imageId}');
} else process.exit(2);
`)
  await chmod(join(f.root, 'docker'), 0o700)
  const run = (...options) => new Promise(resolve => execFile(process.execPath, [cli, f.root, ...options], {
    env: { HOME: f.root, PATH: `${f.root}:/usr/bin:/bin`, CHRONOS_FIXTURE_AMBIENT: 'not-for-builder' }, encoding: 'utf8', timeout: 15000,
  }, (error, stdout, stderr) => resolve({ status: error?.code ?? 0, stdout, stderr })))
  return { run, capture, server, socket }
}

test('builds only from the two frozen manifests and a clean Docker client context', async t => {
  const f = await fixture(t); await f.put('package-lock.json', lock); await f.put('.npmrc', 'color=false'); f.commit()
  f.git('switch', '-qc', 'work'); await f.put('package.json', { name: 'not-main' }); await f.put('package-lock.json', {}); f.commit()
  const docker = await dockerFixture(t, f)
  const run = await docker.run()
  const { entries, config, hasAmbient } = JSON.parse(await readFile(docker.capture, 'utf8').catch(() => assert.fail(run.stderr)))
  assert.deepEqual(Object.keys(entries).sort(), ['Dockerfile', 'package-lock.json', 'package.json'])
  assert.deepEqual(JSON.parse(entries['package.json']), manifest); assert.deepEqual(JSON.parse(entries['package-lock.json']), lock)
  assert.ok(entries.Dockerfile.startsWith(`FROM ${baseId}\n`)); assert.match(entries.Dockerfile, /npm ci [^\n]*--ignore-scripts/)
  assert.match(entries.Dockerfile, /--include=dev/); assert.match(entries.Dockerfile, /WORKDIR \/opt\/chronos/)
  assert.deepEqual(config, []); assert.equal(hasAmbient, false); assert.equal(run.stdout, '')
})

test('does not publish configuration for a remote endpoint, regular file, unsuitable base or failed build', async t => {
  const f = await fixture(t); await f.put('package-lock.json', lock); f.commit()
  for (const env of [{ DOCKER_HOST: 'ssh://remote.invalid' }, { DOCKER_HOST: `unix://${join(f.root, 'package.json')}` }]) {
    const run = spawnSync(process.execPath, [cli, f.root], { encoding: 'utf8', env })
    assert.equal(run.status, 1); assert.equal(run.stdout, ''); assert.match(run.stderr, /local Unix Docker context/)
  }
  for (const [options, message] of [
    [{ base: { Id: baseId, Os: 'linux', Config: { OnBuild: ['RUN true'] } } }, /without VOLUME or ONBUILD/],
    [{ failBuild: true }, /Dependency image build failed/],
  ]) {
    const repo = await fixture(t); await repo.put('package-lock.json', lock); repo.commit()
    const docker = await dockerFixture(t, repo, options), run = await docker.run()
    assert.equal(run.status, 1); assert.equal(run.stdout, ''); assert.match(run.stderr, message)
  }
})

// Fake the Engine wire protocol, not verifySolverCommit: observe the actual offline request, snapshot, exit and cleanup.
test('prints configuration only for a successful independent npm test of the exact frozen ref', async t => {
  const f = await fixture(t); await f.put('package-lock.json', lock); const sha = f.commit()
  await f.put('check.cjs', 'process.exit(1)\n'); f.commit()
  const id = 'c'.repeat(64); let exit = 16, snapshot, attached, removed
  const docker = await dockerFixture(t, f, { handler: async (req, res) => {
    const path = req.url.replace(/^\/v1\.44/, '')
    const json = (status, obj) => res.writeHead(status).end(JSON.stringify(obj))
    if (path === `/images/${imageId}/json`) return json(200, { Id: imageId, Config: {} })
    if (path.startsWith('/containers/create?')) {
      let body = ''; for await (const b of req) body += b
      assert.equal(JSON.parse(body).HostConfig.NetworkMode, 'none'); removed = false; return json(201, { Id: id })
    }
    if (path.endsWith('/start')) return res.writeHead(204).end()
    if (path.includes('/wait?')) { await snapshot; return json(200, { StatusCode: exit }) }
    if (req.method === 'DELETE') { removed = true; attached.destroy(); return res.writeHead(204).end() }
    if (path === `/containers/${id}/json` && removed) return json(404, {})
    return json(503, {})
  } })
  docker.server.on('upgrade', (req, stream) => {
    attached = stream; stream.on('error', () => {}); stream.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    snapshot = new Promise(resolve => {
      let bytes = Buffer.alloc(0)
      stream.on('data', b => { bytes = Buffer.concat([bytes, b]); if (bytes.length >= 4 && bytes.length === 4 + bytes.readUInt32BE()) resolve(JSON.parse(bytes.subarray(4))) })
    })
  })
  const failed = await docker.run('--ref', sha)
  assert.equal(failed.status, 1); assert.equal(failed.stdout, ''); assert.match(failed.stderr, /isolated npm test failed/i)
  exit = 0
  const passed = await docker.run('--ref', sha)
  assert.equal(passed.status, 0, passed.stderr); assert.equal(removed, true)
  const { command, mode, files } = await snapshot
  assert.equal(command, 'npm test'); assert.equal(mode, 'verify')
  assert.equal(Buffer.from(files.find(file => file.path === 'check.cjs').data, 'base64').toString(), 'process.exit(0)\n')
  assert.deepEqual(JSON.parse(passed.stdout), { solverContainer: { socket: docker.socket, image: imageId, testCommand: 'npm test' } })
})
