import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runSession } from '../lib/session.js'

test('missing or malformed selection never preflights or spawns', async () => {
  const unexpected = () => assert.fail('must not run')
  for (const modelSelection of [undefined, {}, { provider: 'ok', model: 'bad\n' }, { provider: 'ok', model: 'ok', token: 'hidden' }]) {
    await assert.rejects(runSession({ modelSelection, profile: 'headless', permissionMode: 'read-only',
      sessionId: 'retry', preflightResume: unexpected, spawn: unexpected }), { code: 'CHRONOS_MODEL_SELECTION_INVALID' })
  }
})
