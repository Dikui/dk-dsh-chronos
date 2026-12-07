import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeConfig } from '../lib/config.js'
import { findSessionId, sessionArgs, runSession } from '../lib/session.js'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'

test('only the explicit host backend may request a grouped Session; never downgrade unknown backends', async () => {
  assert.equal(normalizeConfig({}).sessionBackend, 'cli')
  assert.equal(normalizeConfig({ sessionBackend: 'host' }).sessionBackend, 'host')
  assert.throws(() => normalizeConfig({ sessionBackend: 'auto' }), /sessionBackend/)
  const { assertHostSessionSupported, runHostSession } = await import('../lib/host-session.js')
  assert.throws(assertHostSessionSupported, { code: 'CHRONOS_HOST_ISOLATION_UNAVAILABLE' })
  await assert.rejects(runHostSession({ prompt: 'untrusted' }), { code: 'CHRONOS_HOST_ISOLATION_UNAVAILABLE' })
})

test('CLI uses confined permission presets and a non-GUI headless deployment', () => {
  const options = { profile: 'headless-custom', permissionMode: 'workspace-write' }
  assert.ok(sessionArgs(options).includes('never'))
  for (const permissionMode of ['auto', 'danger-full-access', 'unknown']) {
    assert.throws(() => sessionArgs({ ...options, permissionMode }), /permissionMode/)
    assert.throws(() => normalizeConfig({ repos: [{ repo: 'a/b', path: '/x', permissionMode }] }), /permissionMode/)
  }
  for (const profile of ['web', 'desktop', 'tui', '../web', '--profile']) {
    assert.throws(() => sessionArgs({ ...options, profile }), /sessionProfile/)
  }
})

test('only the opening protocol event may identify a supervised session', () => {
  assert.equal(findSessionId({ type: 'session', sessionId: 'opaque' }), 'opaque')
  assert.equal(findSessionId({ type: 'text', text: 'session-spoof' }), '')
  assert.equal(findSessionId({ type: 'tool_result', sessionId: 'other' }), '')
})

test('cold CLI retry checks header and effective directory; a live or unobservable Session cannot be adopted', async () => {
  const { preflightCliResume } = await import('../lib/session.js')
  const id = 'pinned', cwd = '/worktree'
  let disposed = 0
  const observation = { header: { id, cwd }, source: 'prepared', events: [], [Symbol.dispose]() { disposed++ } }
  const changed = path => ({ type: 'working-directory/change', data: { cwd: path } })
  const query = { observeSession: async () => observation }
  await preflightCliResume(query, id, cwd)
  observation.events = [changed('/elsewhere'), changed(cwd)]
  await preflightCliResume(query, id, cwd)
  observation.events = [changed('/elsewhere')]
  await assert.rejects(preflightCliResume(query, id, cwd), /effective/)
  observation.source = 'live'
  await assert.rejects(preflightCliResume(query, id, cwd), { code: 'CHRONOS_SESSION_IN_USE' })
  observation.source = 'prepared'
  observation.header.cwd = '/elsewhere'
  await assert.rejects(preflightCliResume(query, id, cwd), /header/)
  assert.equal(disposed, 5)
  await assert.rejects(preflightCliResume({ observeSession: async () => { throw new Error('missing') } }, id, cwd), /missing/)
  await assert.rejects(preflightCliResume(null, id, cwd), /preflight/)
})

test('successful exit requires one opening at the pinned cwd and a completed matching final record', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-protocol-')))
  t.after(() => { if (dirname(cwd) === realpathSync(tmpdir())) rmSync(cwd, { recursive: true, force: true }) })
  const opening = { type: 'session', sessionId: 'pinned', cwd }
  const final = { type: 'final', sessionId: 'pinned', reason: { kind: 'completed' } }
  const retry = { sessionId: 'pinned', preflightResume: async () => {} }
  const modelSelection = { provider: 'fixture', model: 'fixture-chat' }
  const proof = [JSON.stringify({ ready: modelSelection }), JSON.stringify({ confirmed: modelSelection, sessionId: 'pinned' })].join('\n') + '\n'
  const run = (events, options = {}) => runSession({
    dshCommand: 'fixture', profile: 'headless', permissionMode: 'workspace-write', cwd, prompt: 'test',
    logFile: join(cwd, 'session.log'), modelSelection, env: { ...process.env, DSH_HOME: join(cwd, 'home') }, ...options,
    spawn: (_cmd, _args, opts) => spawn(process.execPath, ['-e',
      `require('node:fs').writeSync(3, ${JSON.stringify(proof)}); process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(events.map(e => JSON.stringify(e)).join('\n') + '\n')}));`], opts),
  })
  await assert.rejects(run([opening, final], { sessionId: 'pinned' }), /preflight/)
  const ids = []
  assert.equal((await run([opening, final], { onSessionId: id => ids.push(id) })).code, 0)
  assert.deepEqual(ids, ['pinned'])
  const opened = []
  const observe = { ...retry, onSessionOpened: id => opened.push(id) }
  const locked = id => ({ type: 'error', message: `session "${id}" is already owned by an active write handle` })
  await assert.rejects(run([locked('pinned')], observe), { code: 'CHRONOS_SESSION_IN_USE' })
  await assert.rejects(run([locked('another-session')], observe), { code: 'CHRONOS_MODEL_UNVERIFIED' })
  assert.deepEqual(opened, [])
  assert.equal((await run([opening, final], observe)).sessionId, 'pinned')
  assert.deepEqual(opened, ['pinned'])
  for (const events of [[opening], [final], [{ ...opening, cwd: dirname(cwd) }, final],
    [{ ...opening, sessionId: 'unexpected' }, final], [opening, { ...final, sessionId: 'unexpected' }],
    [opening, { ...final, reason: { kind: 'canceled' } }], [opening, opening, final], [opening, final, final]]) {
    await assert.rejects(run(events, retry), /Session protocol/)
  }
})
