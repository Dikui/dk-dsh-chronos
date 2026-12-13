// medium/spec: independent solver verification, using a real local repository and shell.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { verifySolverCommit } from '../lib/solver-verification.js'

import { fixture } from './solver-verification.fixture.mjs'

// Regression: a second Seatbelt policy can fail before either payload starts.
test('nested sandbox refusal is infrastructure failure for both verification and delegated checks', async t => {
  if (process.platform !== 'darwin') return
  const {checkout,headSha} = await fixture(t)
  const guard = ['-p','(version 1)(allow default)(deny network*)']
  const probe = spawnSync('/usr/bin/sandbox-exec',[...guard,'/usr/bin/true'],{stdio:'ignore'})
  if (probe.status === 71) {
    const {runCheck} = await import('../lib/pstack-checks.js')
    const result = await verifySolverCommit({checkout,headSha,command:'exit 7'})
    assert.equal(result.ok,false); assert.equal(result.reason,'isolation_unavailable'); assert.equal(result.code,undefined)
    assert.equal(await runCheck({argv:['/usr/bin/true']},checkout,AbortSignal.timeout(3000)),null)
    return
  }
  assert.equal(probe.status,0)
  const script = `
    import {verifySolverCommit} from './lib/solver-verification.js'
    import {runCheck} from './lib/pstack-checks.js'
    const [checkout,headSha] = process.argv.slice(1)
    const result = await verifySolverCommit({checkout,headSha,command:'exit 7'})
    const check = await runCheck({argv:['/usr/bin/true']},checkout,AbortSignal.timeout(3000))
    console.log(JSON.stringify([result.ok,result.reason,result.code,check]))`
  const output = execFileSync('/usr/bin/sandbox-exec',[...guard,process.execPath,'--input-type=module','-e',script,checkout,headSha],
    {env:{PATH:'/usr/bin:/bin',HOME:checkout,TMPDIR:checkout},timeout:10000})
  assert.deepEqual(JSON.parse(output),[false,'isolation_unavailable',null,null])
})

test('an explicit unavailable runtime never silently uses the host Node', async t => {
  const {run,checkout} = await fixture(t)
  const result = await run('true',{verificationNode:join(checkout,'missing','node')})
  assert.equal(result.reason,'runtime_unavailable')
  assert.equal(result.code,undefined)
  assert.ok(!JSON.stringify(result).includes(checkout))
})

test('an unavailable container never falls back to the native command', async t => {
  const {run,checkout} = await fixture(t)
  const result = await run('true',{container:{socket:join(checkout,'absent.sock'),image:`sha256:${'a'.repeat(64)}`}})
  assert.equal(result.ok,false)
  assert.equal(result.reason,'isolation_unavailable')
  assert.equal(result.code,undefined)
})

test('cancelled verification returns no repair request or cancellation payload on either backend', async t => {
  const {run} = await fixture(t)
  for (const container of [undefined, {socket:'/missing.sock',image:`sha256:${'a'.repeat(64)}`}]) {
    const result = await run('exit 7',{signal:AbortSignal.abort('private'),container})
    assert.deepEqual(result,{ok:false,reason:'cancelled',tail:'Verification cancelled.'})
  }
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
