import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateMessage, parseMessage } from '../lib/solver-wire.js'
const { cases } = JSON.parse(readFileSync(new URL('../docs/issue-solver/v1/vectors.json', import.meta.url)))
// issue-solver/v1 [small/spec]: actual bytes used by both CLI endpoints.
test('both endpoints accept the published messages and reject all malformed vectors', () => {
  for (const {name,message,schemaValid} of cases) {
    if (schemaValid) assert.deepEqual(parseMessage(Buffer.from(JSON.stringify(message))), message, name)
    else assert.throws(() => validateMessage(message), undefined, name)
  }
})
test('ambiguous JSON keys, malformed UTF-8 and oversized frames are not wire messages', () => {
  for (const bytes of ['{"op":"get","\\u006fp":"get","protocol":"issue-solver/v1","runId":"r"}', Buffer.from([0xff]), ' '.repeat(262145)]) assert.throws(()=>parseMessage(bytes))
})
