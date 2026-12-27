import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPstackHostSession, hostTurnFailure } from '../lib/pstack-host-session.js'

// Small spec: missing native Host capabilities must not produce a session or a fallback.
test('missing Host session services are unavailable before any work is started', async () => {
  const host = createPstackHostSession({ get: () => undefined })
  assert.deepEqual(await host.status({ provider: 'offline', model: 'task' }), { available: false, reason: 'host_unavailable' })
})

test('restricted session preflight requires the matching native tool API and reports unsupported versions', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [version, api, suffix, symbol] of [
    ['0.2.2-rc.5', 'setExecutor', 'executor', 'NativeToolExecutor'],
    ['0.3.0-rc.1', 'setRoot', 'registry', 'NativeToolRegistry'],
    ['0.3.0-rc.5', 'setRoot', 'registry', 'NativeToolRegistry'],
    ['0.4.0-rc.1', 'setRoot', 'registry', 'NativeToolRegistry'],
    ['0.4.0-rc.2', null],
    ['0.4.0', null],
    ['0.4.1', null],
    ['0.5.0', null],
  ]) {
    const base = join(root, version)
    const moduleFile = (name, file, contents) => {
      const dir = join(base, 'node_modules', '@deepseek-ai', `dsh${name}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, file), contents)
    }
    moduleFile('', 'package.json', JSON.stringify({ version }))
    const noop = () => {}
    const tools = { get: noop, guard: noop, restrict: noop }
    const services = { profileContext: { installAnchor: join(base, 'package.json') }, tools,
      agents: { create: noop, get: noop, currentInitiator: noop }, agentPresets: { resolve: id => ({ id }), mount: noop, composedPreset: noop },
      llm: { prepareCall: noop }, sessions: { flush: noop, get: noop }, sessionPersistence: {},
      workspaceRegistry: { list: noop, archiveSession: noop }, workingDirectory: { get: noop },
      systemPrompt: { section: noop, suppressRuntimeContext: noop } }
    const host = createPstackHostSession({ get: key => services[key], on: noop })
    if (!api) {
      assert.deepEqual(await host.status(), { available: false, reason: 'host_version' })
      continue
    }
    moduleFile('-agent', 'index.js', 'exports.installModelSelection = () => {}')
    moduleFile('-llm', 'index.js', 'exports.createUserMessage = exports.isAgentLoopRequest = () => {}')
    moduleFile(`-tool-${suffix}-native`, 'index.js', `exports.${symbol} = class {}`)
    assert.deepEqual(await host.status(), { available: false, reason: 'host_unavailable' })
    tools[api] = noop
    if (api === 'setRoot') {
      assert.deepEqual(await host.status(), { available: false, reason: 'host_unavailable' })
      services.sessionData = { create: noop }
    }
    assert.deepEqual(await host.status(), { available: true })
  }
})

test('hostTurnFailure distinguishes upstream network errors and DSH blocked turns without leaking details', () => {
  for (const code of ['TRANSPORT', 'SERVER', 'TIMEOUT', 'RATE_LIMIT', 'EMPTY_RESPONSE']) {
    const err = hostTurnFailure({ kind: 'error', error: { code, message: '502 acp-proxy <secret-host>' } })
    assert.equal(err.code, 'CHRONOS_HOST_UPSTREAM_NETWORK')
    assert.doesNotMatch(err.message, /secret-host|502/)
  }
  const blocked = hostTurnFailure({ kind: 'blocked' })
  assert.equal(blocked.code, 'CHRONOS_HOST_SESSION_BLOCKED')
  const auth = hostTurnFailure({ kind: 'error', error: { code: 'AUTH' } })
  assert.equal(auth.code, 'CHRONOS_MODEL_CREDENTIAL_UNAVAILABLE')
})
