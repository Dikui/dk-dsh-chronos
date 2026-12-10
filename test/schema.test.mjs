// Host-facing schema: the whole plugin is rejected before it starts when any
// optional block fails validation, so omitted blocks must validate cleanly.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, Repo } from '../lib/schema.js'

const base = { repo: 'me/proj', path: '/repos/project' }
const image = `sha256:${'a'.repeat(64)}`

test('a repository without solverContainer validates and keeps the block absent', () => {
  assert.equal(Repo(base).solverContainer, undefined)
  const { repos } = Config({ repos: [base, { ...base, repo: 'other/proj' }] })
  assert.deepEqual(repos.map(r => r.solverContainer), [undefined, undefined])
})

test('managementAccess defaults to local and accepts only the two documented values', () => {
  assert.equal(Config({}).managementAccess, 'local')
  assert.equal(Config({ managementAccess: 'local' }).managementAccess, 'local')
  assert.equal(Config({ managementAccess: 'network' }).managementAccess, 'network')
  for (const managementAccess of ['remote', 'Network', null, true]) {
    assert.throws(() => Config({ managementAccess }), undefined, String(managementAccess))
  }
})

test('solverContainer is validated only when it is present', () => {
  const container = { socket: '/run/chronos/docker.sock', image, testCommand: 'npm test' }
  assert.deepEqual(Repo({ ...base, solverContainer: container }).solverContainer, container)
  for (const solverContainer of [{}, { socket: container.socket }, { image }]) {
    assert.throws(() => Repo({ ...base, solverContainer }), /solverContainer/, JSON.stringify(solverContainer))
  }
})
