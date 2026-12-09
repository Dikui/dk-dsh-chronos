// medium/spec: independent solver verification, using a real local repository and shell.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { verifySolverCommit } from '../lib/solver-verification.js'

const probe = ['--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session']
for (const dir of ['/bin', '/lib', '/lib64', '/usr/lib', '/usr/lib64']) probe.push('--ro-bind-try', dir, dir)
const linuxUnavailable = process.platform === 'linux' && spawnSync('/usr/bin/bwrap', [...probe, '--', '/bin/true'], { stdio: 'ignore' }).status !== 0
const isolated = ['linux', 'darwin'].includes(process.platform) && !linuxUnavailable
async function fixture(t) {
  const checkout = await mkdtemp(join(tmpdir(), 'chronos-verify-test-'))
  t.after(() => rm(checkout, { recursive: true, force: true }))
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'user.name=Verifier', '-c', 'user.email=noreply@example.invalid', ...args], {
    cwd: checkout, env: { PATH: '/usr/bin:/bin', HOME: checkout, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8',
  }).trim()
  git('init', '-q'); await writeFile(join(checkout, 'check.txt'), 'committed\n'); git('add', '--', 'check.txt'); git('commit', '-qm', 'fixture')
  const headSha = git('rev-parse', 'HEAD')
  const run = (command, options) => verifySolverCommit({ checkout, headSha, command, timeoutMs: 5000, ...options })
  return { checkout, headSha, git, run }
}

test('runs a non-login bash command on platforms with mandatory isolation', async t => {
  const { run } = await fixture(t)
  const result = await run('echo verified')
  assert.equal(result.ok, isolated, result.tail)
  assert.equal(typeof result.tail, 'string')
})

// simple-v1 repair: only an actual isolated check failure can spend an automatic repair slot.
test('distinguishes a failing check from an unavailable check command', { skip: !isolated }, async t=>{
  const {run}=await fixture(t)
  assert.equal((await run('exit 7')).code,'check_failed')
  for(const command of ['chronos-command-does-not-exist','exit 126','kill -TERM $$'])assert.equal((await run(command)).code,undefined)
})

test('uses the specified commit rather than export rules, index or work files', { skip: !isolated }, async t => {
  const { checkout, git, run } = await fixture(t)
  await writeFile(join(checkout, '.gitattributes'), 'check.txt export-ignore\n')
  git('add', '.gitattributes'); git('commit', '-qm', 'track attributes')
  const headSha = git('rev-parse', 'HEAD')
  await writeFile(join(checkout, 'check.txt'), 'later\n'); git('add', 'check.txt'); git('commit', '-qm', 'later version')
  await writeFile(join(checkout, 'check.txt'), 'local\n'); await writeFile(join(checkout, 'notes'), 'local notes')
  const result = await run('read -r text < check.txt && test "$text" = committed && test ! -e .git && test ! -e notes', { headSha })
  assert.equal(result.ok, true, result.tail)
})

const container={socket:process.env.CHRONOS_TEST_DOCKER_SOCKET,image:process.env.CHRONOS_TEST_DOCKER_IMAGE}
test('container verification runs the frozen commit and keeps scratch edits private', {
  skip: !(container.socket && container.image) && 'set CHRONOS_TEST_DOCKER_SOCKET and CHRONOS_TEST_DOCKER_IMAGE',
}, async t => {
  const {checkout,git,run}=await fixture(t)
  await writeFile(join(checkout,'.gitattributes'),'check.txt export-ignore\n')
  git('add','.gitattributes');git('commit','-qm','track attributes')
  const headSha=git('rev-parse','HEAD')
  await writeFile(join(checkout,'check.txt'),'indexed\n');git('add','check.txt')
  await writeFile(join(checkout,'check.txt'),'working tree\n');await writeFile(join(checkout,'private.txt'),'untracked\n')
  const options={headSha,container,timeoutMs:15000}
  const command='test "$(/bin/cat check.txt)" = committed && test ! -e .git && test ! -e private.txt && ' +
    'test -n "$DSH_HOME" && printf private > "$DSH_HOME/chronos-test" && printf changed > check.txt'
  assert.deepEqual(await run(command,options),{ok:true,tail:''})
  assert.equal(await readFile(join(checkout,'check.txt'),'utf8'),'working tree\n')
  assert.equal((await run('exit 7',options)).code,'check_failed')
  assert.equal((await run('chronos-command-does-not-exist',options)).code,undefined)
})

test('can execute a committed Node check without host package caches', { skip: !isolated }, async t => {
  const { checkout, git, run } = await fixture(t)
  await writeFile(join(checkout, 'verify.cjs'), "const fs = require('node:fs'); process.exitCode = fs.readFileSync('check.txt', 'utf8') === 'committed\\n' ? 0 : 1")
  git('add', 'verify.cjs'); git('commit', '-qm', 'add check')
  const result = await run('node verify.cjs', { headSha: git('rev-parse', 'HEAD') })
  assert.equal(result.ok, true, result.tail)
})

test('refuses symbolic refs and non-commit objects', async t => {
  const { git, run } = await fixture(t)
  for (const headSha of ['HEAD', git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'HEAD:check.txt')]) {
    assert.equal((await run('true', { headSha })).ok, false)
  }
})

test('fails closed for snapshots containing a symbolic link', async t => {
  const { checkout, git, run } = await fixture(t)
  await symlink('check.txt', join(checkout, 'alias')); git('add', 'alias'); git('commit', '-qm', 'ordinary link')
  assert.equal((await run('true', { headSha: git('rev-parse', 'HEAD') })).ok, false)
})

test('starts without ambient configuration or credentials', { skip: !isolated }, async t => {
  const { run } = await fixture(t)
  const name = 'CHRONOS_TEST_AMBIENT', previous = process.env[name]
  process.env[name] = 'ambient'
  try {
    const result = await run('test -z "${CHRONOS_TEST_AMBIENT+x}" && test ! -d "$HOME"')
    assert.equal(result.ok, true, result.tail)
  } finally { if (previous === undefined) delete process.env[name]; else process.env[name] = previous }
})

const quote = s => `'${s.replaceAll("'", "'\\''")}'`
test('cannot open even a known local path outside the snapshot', { skip: !isolated }, async t => {
  const { checkout, run } = await fixture(t), privateNote = join(checkout, 'local-only')
  await writeFile(privateNote, 'fixture note\n')
  const result = await run(`! read -r note < ${quote(privateNote)}`)
  assert.equal(result.ok, true, result.tail)
})

test('leaves the caller checkout unchanged and denies snapshot writes', { skip: !isolated }, async t => {
  const { checkout, run } = await fixture(t)
  assert.equal((await run('printf changed > check.txt')).ok, false)
  assert.equal(await readFile(join(checkout, 'check.txt'), 'utf8'), 'committed\n')
})

test('does not relay local paths or command output into the persisted diagnostic', async t => {
  const { checkout, run } = await fixture(t)
  const result = await run(`echo ${quote(checkout)}; echo sample-diagnostic >&2; exit 7`)
  assert.equal(result.ok, false); assert.ok(result.tail); assert.ok(!result.tail.includes(checkout)); assert.doesNotMatch(result.tail, /sample-diagnostic/)
})

test('cannot connect to a fixture server on host loopback', { skip: !isolated }, async t => {
  const { checkout, git, run } = await fixture(t), server = createServer(socket => socket.end())
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  await writeFile(join(checkout, 'check.cjs'), `const s = require('node:net').connect(${server.address().port}, '127.0.0.1'); s.once('connect', () => process.exit(1)); s.once('error', () => process.exit(0))`)
  git('add', 'check.cjs'); git('commit', '-qm', 'loopback-only check')
  const result = await run('node check.cjs', { headSha: git('rev-parse', 'HEAD') })
  assert.equal(result.ok, true, result.tail)
})

test('stops a slow command without reporting success', { skip: !isolated }, async t => {
  const { run } = await fixture(t), start = Date.now()
  const result = await run('/bin/sleep 12', { timeoutMs: 1000 })
  assert.equal(result.ok, false); assert.match(result.tail, /timed out/i); assert.ok(Date.now() - start < 10000)
})

test('does not leave a normal background subprocess running after shell success', { skip: !isolated }, async t => {
  const { run } = await fixture(t), marker = `chronos-fixture-${randomUUID()}`
  const result = await run(`(exec -a ${marker} /bin/sleep 20) & /bin/sleep 0.2; true`)
  assert.equal(result.ok, true, result.tail)
  // Match only our synthetic argv[0]; never print a host process listing or command line.
  assert.equal(spawnSync('/usr/bin/pgrep', ['-f', `^${marker} 20$`], { stdio: 'ignore' }).status, 1)
})
