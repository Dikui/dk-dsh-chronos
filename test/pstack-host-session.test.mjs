import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPstackHostSession, hostTurnFailure } from '../lib/pstack-host-session.js'

// Small spec: missing native Host capabilities must not produce a session or a fallback.
test('missing Host session services are unavailable before any work is started', async () => {
  const host = createPstackHostSession({ get: () => undefined })
  assert.deepEqual(await host.status({ provider: 'offline', model: 'task' }), { available: false, reason: 'host_unavailable' })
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
