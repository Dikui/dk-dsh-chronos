import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPstackHostSession } from '../lib/pstack-host-session.js'

// Small spec: missing native Host capabilities must not produce a session or a fallback.
test('missing Host session services are unavailable before any work is started', async () => {
  const host = createPstackHostSession({ get: () => undefined })
  assert.deepEqual(await host.status({ provider: 'offline', model: 'task' }), { available: false, reason: 'host_unavailable' })
})
