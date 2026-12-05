import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { runSession } from '../lib/session.js'

const command = process.env.CHRONOS_TEST_DSH_CLI
const selection = { provider: 'fixture', model: 'fixture-chat' }
test('installed rc.5 launcher: offline route, default effort, cold retry, no source-profile writes', { skip: !command }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-model-cli-')))
  t.after(() => { if (dirname(root) === realpathSync(tmpdir())) rmSync(root, { recursive: true, force: true }) })
  const home = join(root, 'home'), cwd = join(root, 'checkout'), calls = join(root, 'calls')
  const profile = join(home, 'profiles', 'headless')
  mkdirSync(profile, { recursive: true }); mkdirSync(cwd)
  const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', CHRONOS_FIXTURE_CALLS: calls }
  assert.match(spawnSync(command, ['--version'], { cwd, env, encoding: 'utf8' }).stdout, /^0\.2\.2-rc\.5\s*$/)
  const manifest = JSON.stringify({ private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } } })
  const patch = JSON.stringify([
    ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai'].map(id => ({ id, disabled: true })),
    { insert: [{ id: 'offline-adapter', name: fileURLToPath(new URL('./model-offline-adapter.mjs', import.meta.url)) }] },
    { id: 'agent-default-model', config: { provider: 'never', model: 'never', reasoningEffort: 'never' } },
  ])
  writeFileSync(join(profile, 'package.json'), manifest); writeFileSync(join(profile, 'cordis.patch.yml'), patch)
  const seen = []
  const run = (modelSelection, opts = {}) => runSession({ cwd, dshCommand: command, profile: 'headless', permissionMode: 'read-only',
    prompt: 'offline', timeoutMs: 25_000, logFile: join(root, 'output.log'), modelSelection,
    onModelConfirmed: value => seen.push(value), env, ...opts,
    spawn: (cmd, args, options) => {
      assert.equal(options.env.DSH_HOME, home, 'isolated test environment')
      return spawn(cmd, args, options)
    },
  })
  const explicit = { ...selection, reasoningEffort: 'high' }
  const first = await run(explicit)
  assert.equal(first.code, 0)
  const second = await run(selection, { sessionId: first.sessionId, preflightResume: async (id, dir) => {
    assert.equal(id, first.sessionId); assert.equal(dir, cwd)
  } })
  assert.equal(second.sessionId, first.sessionId)
  await assert.rejects(run({ ...selection, provider: 'not-registered' }), { code: 'CHRONOS_MODEL_UNAVAILABLE' })
  await assert.rejects(run({ ...selection, reasoningEffort: 'impossible' }), { code: 'CHRONOS_MODEL_EFFORT_UNSUPPORTED' })
  await assert.rejects(run({ ...selection, model: 'unknown' }), { code: 'CHRONOS_MODEL_UNAVAILABLE' })
  await assert.rejects(run(selection, { env: { ...env, CHRONOS_FIXTURE_NO_KEY: '1' } }), { code: 'CHRONOS_MODEL_CREDENTIAL_UNAVAILABLE' })
  assert.deepEqual(seen, [explicit, { ...selection, reasoningEffort: 'low' }])
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').map(s => JSON.parse(s)),
    ['high', 'low'].map(effort => [first.sessionId, selection.provider, selection.model, effort]))
  // Two repositories sharing a source profile must not share each other's model binding.
  const otherCwd = join(root, 'other-checkout'); mkdirSync(otherCwd)
  const other = { ...selection, model: 'fixture-text', reasoningEffort: 'low' }
  const [left, right] = await Promise.all([run(explicit), run(other, { cwd: otherCwd, logFile: join(root, 'other.log') })])
  assert.equal(left.code, 0); assert.equal(right.code, 0); assert.notEqual(left.sessionId, right.sessionId)
  const parallelCalls = new Map(readFileSync(calls, 'utf8').trim().split('\n').slice(2).map(line => {
    const [id, ...route] = JSON.parse(line); return [id, route]
  }))
  assert.deepEqual(parallelCalls.get(left.sessionId), [explicit.provider, explicit.model, explicit.reasoningEffort])
  assert.deepEqual(parallelCalls.get(right.sessionId), [other.provider, other.model, other.reasoningEffort])
  assert.deepEqual(readdirSync(dirname(profile)), ['headless'])
  assert.equal(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'), patch)
  assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), manifest)
  assert.equal(existsSync(join(profile, 'cordis.yml')), false)
})
