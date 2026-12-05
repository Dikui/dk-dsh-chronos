import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { runSession } from '../lib/session.js'
import { publicModelError } from '../lib/model-runtime.js'
import { adapterError } from '../lib/model-guard.js'

const modelSelection = { provider: 'fixture', model: 'only', reasoningEffort: 'high' }
function harness(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-proof-')))
  t.after(() => { if (dirname(root) === realpathSync(tmpdir())) rmSync(root, { recursive: true, force: true }) })
  const exposures = []
  const env = { DSH_HOME: join(root, 'home') }
  const run = (script, opts = {}) => runSession({ dshCommand: process.execPath, cwd: root, env,
    profile: 'headless', permissionMode: 'read-only', logFile: join(root, 'log'), prompt: 'private task',
    timeoutMs: 1500, modelSelection, onModelConfirmed: v => exposures.push(v), ...opts,
    spawn: (cmd, args, options) => spawn(cmd, ['-e', `const fs=require('node:fs'), selected=${JSON.stringify(modelSelection)};
      const proof=v=>fs.writeSync(3,JSON.stringify(v)+'\\n'); const out=v=>process.stdout.write(JSON.stringify(v)+'\\n');
      const opening=()=>out({type:'session',sessionId:'s',cwd:process.cwd()}); const final=()=>out({type:'final',sessionId:'s',reason:{kind:'completed'}});
      process.stdin.once('data', ()=>fs.writeFileSync('saw-prompt','yes')); ${script}`], options),
  })
  return { run, root, exposures, profiles: join(env.DSH_HOME, 'profiles') }
}

test('stdout cannot prove a route; wrong/malformed fd 3 proof cannot release the prompt', async t => {
  const { run, root, exposures, profiles } = harness(t)
  for (const script of ["opening();out({ready:selected});final();process.exit(0)", "proof({ready:{...selected,model:'other'}})", "fs.writeSync(3,'bad\\n')", 'process.exit(9)']) {
    await assert.rejects(run(script), { code: 'CHRONOS_MODEL_UNVERIFIED' })
    assert.equal(existsSync(join(root, 'saw-prompt')), false)
    assert.deepEqual(readdirSync(profiles), [])
  }
  assert.deepEqual(exposures, [])
})

test('a valid opening and final cannot replace exact dispatch evidence', async t => {
  const { run, exposures, profiles } = harness(t)
  for (const second of ['', "proof({confirmed:{...selected,reasoningEffort:'low'},sessionId:'s'})", "proof({confirmed:selected,sessionId:'other'})"]) {
    await assert.rejects(run(`proof({ready:selected});process.stdin.on('end',()=>{opening();${second};final()})`), { code: 'CHRONOS_MODEL_UNVERIFIED' })
  }
  assert.deepEqual(exposures, [])
  assert.deepEqual(readdirSync(profiles), [])
})

test('model diagnostics do not forward adapter messages, paths or secrets', () => {
  for (const code of [null, '__proto__', 'toString', 'raw private diagnostic']) assert.equal(publicModelError(code), undefined)
  for (const code of ['MISSING_CREDENTIAL', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID']) {
    assert.match(publicModelError(adapterError(code)) ?? '', /凭据/)
  }
})
