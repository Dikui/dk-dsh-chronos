// Chronos local-owner panel contract (small/spec). All settings are synthetic.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { registerManagement } from '../lib/management.js'

const route = '/api/dk-dsh-chronos/repos'
const settings = { path: resolve('checkout'), baseBranch: 'release/1.0', mergeMode: 'pr' }
const addValue = { repo: 'team/app', ...settings }

// Model the Cordis injection's child context, the raw Loader entry and the
// editor's transaction. No profile, credential, listener or watcher is opened.
function fixture(raw = {}, opts = {}) {
  const entry = { options: { config: structuredClone(raw) } }
  const browserPeer = { principal: { kind: 'owner' } }
  const connection = { allowsRemoteAuthorities: false, browserPeer, admit: () => ({ peer: browserPeer }) }
  const webServer = { host: '127.0.0.1', port: 4000, protocol: 'http:' }
  const configEditor = { async edit(target, change) {
    assert.equal(target, entry, 'edit the plugin entry, not the injected child')
    opts.beforeEdit?.(entry.options.config)
    const next = change(structuredClone(entry.options.config))
    if (opts.rejectSave) throw Error('simulated private editor detail')
    entry.options.config = next
  } }
  let handler, effects = 0
  const webCtx = { fiber: {}, connection, webServer, configEditor, on(event, listener) {
    assert.equal(event, 'connection/request'); handler = listener
  } }
  const ctx = { fiber: { entry }, logger: { info() {}, warn() {}, error() {} }, effect() { effects++ },
    inject(names, mount) { if (names.every(n => webCtx[n] && n !== opts.missing)) mount(webCtx) } }
  ;(opts.apply ?? registerManagement)(ctx, raw)
  async function post(body, options = {}) {
    const data = options.chunks ?? [Buffer.from(options.raw ?? JSON.stringify(body))]
    const req = Object.assign(Readable.from(data), {
      url: options.url ?? route, method: options.method ?? 'POST', socket: { remoteAddress: options.address ?? '127.0.0.1' },
      headers: { host: '127.0.0.1:4000', origin: 'http://127.0.0.1:4000', 'sec-fetch-site': 'same-origin',
        'x-dk-chronos': '1', 'content-type': 'application/json', ...options.headers },
    })
    const out = { next: false }
    await handler(req, { writeHead(status, headers) { Object.assign(out, { status, headers }) }, end(data) { out.body = JSON.parse(data) } }, () => { out.next = true })
    return out
  }
  return { connection, webServer, entry, post, get mounted() { return !!handler }, get effects() { return effects } }
}

async function ok(host, action, opts) {
  const { status, body } = await host.post(action, opts)
  assert.equal(status, 200, JSON.stringify(body)); return body
}

test('panel changes only managed fields and never returns unrelated raw config', async () => {
  const globals = { githubToken: 'private', pollIntervalSec: 25, futureSetting: { __jsExpr: 'existing setting' } }
  const advanced = { testCommand: 'check', trustedAuthors: ['owner'], remote: 'upstream', permissionMode: 'configured', future: { a: 1 } }
  const first = { repo: 'team/other', path: resolve('other'), ...advanced }
  const host = fixture({ ...globals, repos: [first] })
  const list = await ok(host, { action: 'list' })
  const original = { repo: first.repo, path: first.path, baseBranch: 'main', mergeMode: 'direct', enabled: true }
  assert.deepEqual(list, { repos: [original], revision: list.revision }); assert.equal(typeof list.revision, 'string')
  // Preserve non-panel edits made after list but before this editor transaction.
  host.entry.options.config.repos[0].testCommand = 'new check'
  host.entry.options.config.pollIntervalSec = 30
  const added = await ok(host, { action: 'add', value: addValue, revision: list.revision })
  assert.deepEqual(added.repos, [original, { ...addValue, enabled: false }]); assert.notEqual(added.revision, list.revision)
  const edited = await ok(host, { action: 'edit', repo: first.repo, value: settings, revision: added.revision })
  const toggled = await ok(host, { action: 'toggle', repo: addValue.repo, enabled: true, revision: edited.revision })
  assert.deepEqual(toggled.repos, [{ ...original, ...settings }, { ...addValue, enabled: true }])
  const removed = await ok(host, { action: 'remove', repo: addValue.repo, revision: toggled.revision })
  assert.deepEqual(removed.repos, [{ ...original, ...settings }]); assert.deepEqual(removed, await ok(host, { action: 'list' }))
  assert.deepEqual(host.entry.options.config, { ...globals, pollIntervalSec: 30, repos: [{ ...first, ...settings, testCommand: 'new check' }] })
})

test('a stale panel request cannot overwrite settings reconciled by the editor', async () => {
  const host = fixture({ repos: [addValue] }, { beforeEdit: raw => { raw.repos[0].baseBranch = 'updated' } })
  const { revision } = await ok(host, { action: 'list' })
  const resp = await host.post({ action: 'remove', repo: addValue.repo, revision })
  assert.equal(resp.status, 409); assert.equal(typeof resp.body.error, 'string')
  assert.deepEqual(host.entry.options.config.repos, [{ ...addValue, baseBranch: 'updated' }])
})

test('rejected profile writes do not report success or disclose editor errors', async () => {
  const host = fixture({}, { rejectSave: true })
  const { revision } = await ok(host, { action: 'list' })
  const { status, body } = await host.post({ action: 'add', value: addValue, revision })
  assert.equal(status, 500); assert.deepEqual(Object.keys(body), ['error']); assert.doesNotMatch(body.error, /private editor detail/)
  assert.deepEqual(host.entry.options.config, {})
})

test('a panel request cannot patch globals, advanced settings, identity or loader expressions', async () => {
  const raw = { repos: [addValue] }; const host = fixture(raw)
  const { revision } = await ok(host, { action: 'list' }); const repo = addValue.repo
  for (const action of [
    null, [], { action: 'replace', value: {} }, { action: 'remove', repo }, { action: 'list', githubToken: 'bad' },
    { action: 'add', value: { ...addValue, enabled: true }, revision },
    { action: 'edit', repo, value: { ...settings, repo }, revision },
    { action: 'edit', repo, value: { ...settings, testCommand: 'new command' }, revision },
    { action: 'edit', repo, value: { ...settings, path: { __jsExpr: 'untrusted' } }, revision },
    { action: 'toggle', repo, enabled: 'false', revision }, { action: 'remove', repo, revision, config: {} },
    { action: 'edit', repo, value: { ...settings, mergeMode: 'other' }, revision },
    { action: 'add', value: { ...addValue, repo: repo.toUpperCase() }, revision },
  ]) { assert.equal((await host.post(action)).status, 400, JSON.stringify(action)) }
  assert.equal((await host.post({ action: 'remove', repo: 'other/missing', revision })).status, 404)
  const collision = fixture({ repos: [{ ...addValue, repo: 'team__app/kit' }] })
  const collisionList = await ok(collision, { action: 'list' })
  assert.equal((await collision.post({ action: 'add', value: { ...addValue, repo: 'team/app__kit' }, revision: collisionList.revision })).status, 400)
  assert.deepEqual(host.entry.options.config, raw)
})

test('managed fields reject unsafe Git refspecs, checkout paths and GitHub coordinates', async () => {
  const host = fixture(); const { revision } = await ok(host, { action: 'list' })
  for (const [field, invalid] of Object.entries({
    repo: ['a/..', '../b', 'a/b/c', 'a/b?x', 'a/b\n'],
    baseBranch: ['-option', 'HEAD', 'a:b', '@{-1}', 'main..next', 'keep.lock/sub', 'refs/heads/main', 'x//y', 'main\n', 'a`b', '+main'],
    path: ['relative', '~/repo', 'https://remote/repo', '//server/checkout', '\\\\server\\checkout', resolve('/'), `${settings.path}/../other`, `${settings.path}/.git`, `${settings.path}\u0000`, `${settings.path}\n`],
  })) for (const v of invalid) assert.equal((await host.post({ action: 'add', value: { ...addValue, [field]: v }, revision })).status, 400, JSON.stringify(v))
  assert.deepEqual(host.entry.options.config, {})
})

test('expression-backed managed settings are never evaluated, leaked or overwritten', async () => {
  for (const raw of [{ repos: { __jsExpr: 'private expression' } }, { repos: [{ ...addValue, path: { __jsExpr: 'private expression' } }] }]) {
    const host = fixture(raw); const response = await host.post({ action: 'list' })
    assert.equal(response.status, 422); assert.doesNotMatch(JSON.stringify(response.body), /private expression/)
    assert.deepEqual(host.entry.options.config, raw)
  }
})

test('only the authenticated local browser can read or mutate repository settings', async () => {
  const raw = { repos: [addValue] }
  const { revision } = await ok(fixture(raw), { action: 'list' })
  const denied = [
    ['nonlocal socket', null, { address: '192.0.2.10' }],
    ['nonlocal deployment', h => { h.webServer.host = '192.0.2.1' }],
    ['trusted remote authorities', h => { h.connection.allowsRemoteAuthorities = true }],
    ['not admitted', h => { h.connection.admit = () => ({ rejection: 401 }) }],
    ['separate owner API peer', h => { h.connection.admit = () => ({ peer: { principal: { kind: 'owner' } } }) }],
    ['shared peer', h => { h.connection.browserPeer.principal.kind = 'viewer' }],
    ['nonlocal host', null, { headers: { host: 'elsewhere.test:4000', origin: 'http://elsewhere.test:4000' } }],
    ['wrong listener port', null, { headers: { host: 'localhost:4001', origin: 'http://localhost:4001' } }],
    ['cross-origin', null, { headers: { origin: 'http://127.0.0.1:4001' } }],
    ['wrong scheme', null, { headers: { origin: 'https://127.0.0.1:4000' } }],
    ['opaque origin', null, { headers: { origin: 'null' } }],
    ['cross-site', null, { headers: { 'sec-fetch-site': 'cross-site' } }],
    ['no CSRF marker', null, { headers: { 'x-dk-chronos': undefined } }],
    ['forwarded authority', null, { headers: { 'x-forwarded-host': 'localhost' } }],
    ['proxied connection', null, { headers: { forwarded: 'for=127.0.0.1' } }],
  ]
  for (const [name, setup, opts] of denied) {
    const host = fixture(raw); setup?.(host)
    for (const action of [{ action: 'list' }, { action: 'remove', repo: addValue.repo, revision }]) {
      const { status, body, headers } = await host.post(action, opts)
      assert.equal(status, 403, name); assert.deepEqual(Object.keys(body), ['error'], name)
      assert.equal(headers['cache-control'], 'no-store', name); assert.equal(headers['access-control-allow-origin'], undefined, name)
    }
    assert.deepEqual(host.entry.options.config, raw, name)
  }
})

test('Desktop-forwarded owner requests still need the non-simple header', async () => {
  const host = fixture(); const desktop = { origin: undefined, 'sec-fetch-site': undefined }
  const { repos } = await ok(host, { action: 'list' }, { headers: desktop }); assert.deepEqual(repos, [])
  assert.equal((await host.post({ action: 'list' }, { headers: { ...desktop, 'x-dk-chronos': undefined } })).status, 403)
})

test('the panel only accepts bounded JSON POSTs at its own route', async () => {
  const host = fixture(); const list = { action: 'list' }
  for (const method of ['GET', 'HEAD', 'OPTIONS']) assert.equal((await host.post(list, { method })).status, 405, method)
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined]) {
    assert.equal((await host.post(list, { headers: { 'content-type': type } })).status, 415)
  }
  assert.equal((await host.post(list, { raw: '{' })).status, 400)
  assert.equal((await host.post(list, { chunks: [Buffer.alloc(10_000), Buffer.alloc(10_000)] })).status, 413)
  assert.deepEqual(await host.post(list, { url: '/api/other' }), { next: true })
})

// This repository tests without installed peers. Substitute only the unrelated
// settings schema module when loading the real host entry, without creating files.
async function loadHost() {
  const schema = new URL('../lib/schema.js', import.meta.url).href
  const loader = `export async function resolve(s, c, next) {
    if (s === './schema.js' && new URL(s, c.parentURL).href === ${JSON.stringify(schema)})
      return { url: 'data:text/javascript,export const Config={}', shortCircuit: true };
    return next(s,c);
  }`
  register(`data:text/javascript,${encodeURIComponent(loader)}`, import.meta.url)
  return import('../lib/index.js')
}

test('idle configuration keeps management available without starting a watcher', async () => {
  const { apply } = await loadHost()
  for (const raw of [{}, { repos: [{ ...addValue, enabled: false }] }]) {
    const host = fixture(raw, { apply }); assert.equal(host.effects, 0); assert.equal(host.mounted, true)
    const list = await ok(host, { action: 'list' }); assert.equal(list.repos.length, raw.repos?.length ?? 0)
  }
  for (const missing of ['connection', 'webServer', 'configEditor']) {
    const host = fixture({ repos: [addValue] }, { apply, missing }); assert.equal(host.mounted, false, missing)
    assert.equal(host.effects, 1, `headless watcher with no ${missing}`)
  }
})
