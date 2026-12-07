// small / spec — The global task execution mode uses the existing local-owner
// repos endpoint. A save changes only that setting, never a repository row.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const snapshot = { revision: 'after', repos: [], executionMode: { selected: 'preset:custom', explicit: true,
  options: [{ id: 'preset:custom', name: 'Custom', available: true, reason: 'ready' }] } }

// Capture the public API injected into the main slot. No browser, network or host configuration.
function repositoryService(reply) {
  let module, main
  const calls = []
  vm.runInNewContext(client, { window: { __ModuleLoader__: { load: m => { module = m } } },
    fetch: async (url, options) => {
      calls.push({ url, method: options.method, body: JSON.parse(options.body), header: options.headers['x-dk-chronos'] })
      return { ok: true, json: async () => structuredClone(reply) }
    } })
  module.factory(() => ({})).apply({ get() {}, effect: fn => fn(), inject() {}, locale: { register() {}, bind: () => () => '' },
    slots: { inject: (_, fn) => fn(), register: slot => { if (slot.name === 'main') main = slot } } })
  return { api: main.inject().repositories, calls }
}

test('saving the global execution mode submits only the chosen mode and displayed revision', async () => {
  const { api, calls } = repositoryService(snapshot)
  const result = await api.save('set-mode', { mode: 'preset:custom', repo: 'example/ignored', mergeMode: 'direct' }, 'before')
  assert.deepEqual(result, snapshot)
  assert.deepEqual(calls, [{ url: '/api/dk-dsh-chronos/repos', method: 'POST', body: { action: 'set-mode', revision: 'before', mode: 'preset:custom' }, header: '1' }])
})

test('a malformed or absent execution mode leaves the repository overview usable without a global control', async () => {
  const { executionMode, ...old } = snapshot
  for (const invalid of [undefined, null, { ...executionMode, options: [] }, { ...executionMode, selected: 'other' },
    { ...executionMode, explicit: 'false' }, { ...executionMode, options: [{ id: 'preset:custom', available: true, reason: {} }] }]) {
    const { api } = repositoryService({ ...old, ...(invalid !== undefined && { executionMode: invalid }) })
    assert.deepEqual(await api.list(), old)
  }
})
