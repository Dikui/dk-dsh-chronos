// Chronos local-owner panel contract (small/spec). All settings are synthetic.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { PanelError, registerManagement } from '../lib/management.js'
import { buildIssuePage } from '../lib/status.js'
const route = '/api/dk-dsh-chronos/repos'
const selection = { provider: 'alpha', model: 'shared', reasoningEffort: 'high' }
const settings = { path: resolve('checkout'), baseBranch: 'release/1.0', mergeMode: 'pr', modelSelection: selection }
const addValue = { repo: 'team/app', ...settings }
const liveCatalog = () => ({
  default: { provider: 'other', model: 'shared' }, routableProviders: ['alpha', 'other'],
  groups: [{ id: 'alpha', name: 'First provider', models: [{ id: 'shared', name: 'Shared', badge: { label: 'private' },
    reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High', description: 'private detail' }] } }] },
  { id: 'other', name: 'Another provider', models: [{ id: 'shared', name: 'Shared' }] }],
  failures: [{ id: 'offline', name: 'Offline', message: 'private failure detail' }],
})

// Model the Cordis injection's child context, the raw Loader entry and the
// editor's transaction. No profile, credential, listener or watcher is opened.
function fixture(raw = {}, opts = {}) {
  const entry = { options: { config: structuredClone(raw) } }
  const browserPeer = { principal: { kind: 'owner' } }
  const authentication = { authenticate: opts.authenticate ?? (() => ({ peer: browserPeer })) }
  const connection = { allowsRemoteAuthorities: false, browserPeer, authentication, admit: req => authentication.authenticate(req) }
  const webServer = { host: '127.0.0.1', port: 4000, protocol: 'http:' }
  const configEditor = { async edit(target, change) {
    assert.equal(target, entry, 'edit the plugin entry, not the injected child')
    opts.beforeEdit?.(entry.options.config)
    const next = change(structuredClone(entry.options.config))
    if (opts.rejectSave) throw Error('simulated private editor detail')
    entry.options.config = next
  } }
  const handlers = []; let effects = 0
  // Optional Cordis service lookup, including removal or a changed provider catalog.
  const webCtx = { fiber: {}, connection, 'connection.authentication': authentication, webServer, configEditor,
    get: name => name === 'deviceHub' ? opts.deviceHub
      : name === 'modelController' && opts.missing !== name ? { catalog: opts.catalog ?? liveCatalog }
      : name === 'sessionController' ? opts.sessionController : undefined,
    on(event, listener) { assert.equal(event, 'connection/request'); handlers.push(listener) } }
  const ctx = { fiber: { entry }, get: name => ({ agents:opts.agents, profileContext:opts.profileContext, agentPresets:opts.agentPresets })[name], logger: { info() {}, warn() {}, error() {} }, effect(f) { effects++; opts.effect?.(f) },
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
    const res = { writeHead(status, headers) { Object.assign(out, { status, headers }) }, end(data) { out.body = JSON.parse(data) } }
    const run = i => i < handlers.length ? handlers[i](req, res, () => run(i + 1)) : (out.next = true)
    await run(0)
    return out
  }
  return { connection, webServer, entry, post, get mounted() { return handlers.length > 0 }, get effects() { return effects } }
}

async function ok(host, action, opts) {
  const { status, body } = await host.post(action, opts)
  assert.equal(status, 200, JSON.stringify(body)); return body
}

// Small/regression: an installed legacy endpoint is not a registered DSH execution mode.
test('an absent DSH registry does not invent a selectable Pstack mode', async () => {
  const host = modeFixture({}, async () => assert.fail('must not probe an unregistered mode'), {agentPresets:undefined})
  const first = await ok(host,{action:'list'})
  assert.deepEqual(first.executionMode, missingCatalog())
  assert.equal((await host.post({action:'set-mode',mode:'pstack',revision:first.revision})).status,409)
})

// Global mode, small/spec: use the real local-owner route and editor transaction;
// substitute only the trusted provider readiness probe. No user profile is modified.
const modeOption = (id, reason = 'ready', extra = {}) => ({id, available:reason === 'ready', reason, ...extra})
const missingCatalog = (selected = 'preset:standard', explicit = false) => ({selected, explicit, catalogUnavailable:true,
  options:[modeOption(selected,'preset_unavailable')]})
function modeFixture(raw, probe, extra={}) {
  return fixture(raw,{ agentPresets:{list:async () => [{id:'pstack'}]}, ...extra, apply:ctx=>registerManagement(ctx,null,null,null,probe) })
}
test('saving the global mode never rewrites repositories and stale tabs cannot switch it back', async()=>{
  const raw={repos:[addValue], privateSetting:'not public'}, calls=[]
  const f=modeFixture(raw,async (_cfg,{prepare})=>{calls.push(prepare);return {available:true,reason:'ready',secret:'not public'}})
  const list=await ok(f,{action:'list'})
  assert.deepEqual(list.executionMode,{selected:'preset:standard', explicit:false,
    options:[modeOption('pstack'), modeOption('preset:standard','preset_unavailable')]})
  assert.deepEqual(calls,[false]);assert.doesNotMatch(JSON.stringify(list),/not public/)
  const next=await ok(f,{action:'set-mode',mode:'pstack',revision:list.revision})
  assert.deepEqual(next.executionMode,{selected:'pstack', explicit:true, options:[modeOption('pstack')]})
  assert.deepEqual(calls,[false,true])
  assert.deepEqual(f.entry.options.config,{...raw,executionMode:'pstack'});assert.notEqual(next.revision,list.revision)
  assert.equal((await f.post({action:'set-mode',mode:'legacy',revision:list.revision})).status,409)
  assert.equal((await f.post({action:'set-mode',mode:'pstack',revision:next.revision,command:'/anywhere'})).status,400)
})
test('a failing readiness probe blocks every mode and the CLI is no longer settable',async()=>{
  const f=modeFixture({executionMode:'pstack',repos:[]},async()=>{throw Error('SECRET diagnostic')})
  const first=await ok(f,{action:'list'});assert.equal(first.executionMode.options.find(row => row.id === 'pstack').available,false)
  assert.equal(first.executionMode.options.some(row => row.id === 'legacy'),false)
  const cli=await f.post({action:'set-mode',mode:'legacy',revision:first.revision});assert.equal(cli.status,400)
  const denied=await f.post({action:'set-mode',mode:'preset:standard',revision:first.revision});assert.equal(denied.status,409)
  assert.doesNotMatch(JSON.stringify(denied.body),/SECRET/)
  assert.equal(f.entry.options.config.executionMode,'pstack')
})
test('changed backend settings during preparation prevent a stale mode save',async()=>{
  const f=modeFixture({repos:[],pstackCommand:'/admin/one'},async()=>({available:true,reason:'ready'}),{beforeEdit:raw=>{raw.pstackCommand='/admin/two'}})
  const list=await ok(f,{action:'list'});assert.equal((await f.post({action:'set-mode',mode:'pstack',revision:list.revision})).status,409);assert.equal(f.entry.options.config.executionMode,undefined)
})

test('the mode roster follows DSH, exposes no diagnostics and rejects removed or broken presets', async () => {
  let rows = [{id:'standard'}, {id:'ptc'}, {id:'minimal'}, {id:'cordis'}, {id:'pstack'},
    {id:'legacy', name:'Custom Legacy'}, {id:'custom', name:'New Workflow'}, {id:'broken', broken:'/private/diagnostic'}]
  const calls = []
  const f = modeFixture({repos:[addValue]}, async (cfg, opts) => {
    calls.push([cfg.executionMode, opts.presetId]); return {available:true, reason:'ready'}
  }, {agentPresets:{list:async () => rows}})
  const first = await ok(f, {action:'list'})
  assert.deepEqual(first.executionMode.options, [modeOption('preset:standard'), modeOption('preset:ptc'),
    modeOption('preset:minimal'), modeOption('preset:cordis'), modeOption('pstack'),
    modeOption('preset:legacy', 'ready', {name:'Custom Legacy'}), modeOption('preset:custom', 'ready', {name:'New Workflow'}),
    modeOption('preset:broken', 'preset_unavailable')])
  assert.equal(first.executionMode.options.some(row => row.id === 'legacy'), false)
  assert.doesNotMatch(JSON.stringify(first), /private/)
  const save = (mode, revision = first.revision) => f.post({action:'set-mode', mode, revision})
  for (const mode of ['preset:unknown', 'preset:broken']) assert.equal((await save(mode)).status, 409)
  const next = await save('preset:custom')
  assert.equal(next.status, 200)
  assert.equal(next.body.executionMode.selected, 'preset:custom')
  assert.equal(f.entry.options.config.executionMode, 'preset:custom')
  assert.ok(calls.some(row => row[0] === 'preset:custom' && row[1] === 'custom'))
  rows = rows.filter(row => row.id !== 'custom')
  const removed = (await ok(f, {action:'list'})).executionMode
  assert.equal(removed.selected, 'preset:custom')
  assert.deepEqual(removed.options.at(-1), modeOption('preset:custom', 'preset_unavailable'))
  assert.equal((await save('preset:custom', next.body.revision)).status, 409)
  assert.equal((await save('preset:standard', next.body.revision)).status, 200)
})

test('a registry error preserves the repository list and marks the DSH mode catalog unavailable', async () => {
  const f = modeFixture({repos:[addValue]}, assert.fail, {agentPresets:{list:async () => { throw Error('private roster diagnostic') }}})
  const first = await ok(f, {action:'list'})
  assert.equal(first.repos[0].repo, addValue.repo)
  assert.deepEqual(first.executionMode, {selected:'preset:standard', explicit:false, catalogUnavailable:true, options:[modeOption('preset:standard','preset_unavailable')]})
  assert.doesNotMatch(JSON.stringify(first), /private/)
  assert.equal((await f.post({action:'set-mode', mode:'preset:standard', revision:first.revision})).status, 409)
  assert.equal((await f.post({action:'set-mode', mode:'legacy', revision:first.revision})).status, 400)
})

// issue-solver/v1 §6: the ordinary management form is not the admin control plane.
test('pstack administrator rows are read-only in the ordinary repository editor', async () => {
  const row = { ...addValue, solver:'pstack', solverConfigFile:'/private/fixture/control.json' }
  const host = fixture({ repos:[row] }), {revision,repos} = await ok(host,{ action:'list' })
  assert.equal(Object.hasOwn(repos[0], 'solverConfigFile'), false)
  for (const action of [{ action:'edit',value:settings }, { action:'remove' }, { action:'toggle',enabled:false }]) {
    assert.equal((await host.post({ ...action,repo:row.repo,revision })).status, 403)
  }
  assert.deepEqual(host.entry.options.config.repos, [row])
})

test('the list carries watcher summaries while settings mutations return settings only', async () => {
  const status = { enabled: true, phase: 'running', error: '', startedAt: '2026-12-05T00:00:00.000Z', lastPollAt: null, intervalSec: 120,
    repos: { 'team/app': { paused: false, counts: { queued: 0, working: 1, 'awaiting-approval': 0, 'needs-decision': 0, done: 0, failed: 1 },
      runningCount: 1, queuedCount: 0, lastActivityAt: '2026-12-05T00:00:00.000Z' } } }
  const host = fixture({ repos: [{ repo: 'team/app', ...settings }] }, { apply: ctx => registerManagement(ctx, () => status) })
  const list = await ok(host, { action: 'list' })
  assert.deepEqual(list.repos, [{ repo: 'team/app', path: settings.path, baseBranch: 'release/1.0', mergeMode: 'pr', enabled: true, modelSelection: selection }])
  assert.deepEqual(list.status, status)
  const editor = await ok(host, { action: 'add', value: { ...addValue, repo: 'team/new' }, revision: list.revision })
  assert.equal('status' in editor, false, 'a settings mutation returns settings only')
})

test('the repository editor stores and clears the maintainer list without leaking other settings', async () => {
  const raw = { repos:[{ repo:'team/app', ...settings }] }
  const host = fixture(raw), first = await ok(host,{ action:'list' })
  const value = { ...settings, maintainers:['alice','bob'] }
  const edited = await ok(host,{ action:'edit', repo:addValue.repo, value, revision:first.revision })
  assert.deepEqual(edited.repos[0].maintainers,['alice','bob'])
  assert.deepEqual(host.entry.options.config.repos[0].maintainers,['alice','bob'])
  for (const maintainers of [['alice','alice'],['alice','Alice'],['-bad'],['bad name'],['a'.repeat(40)],[42],{}]) {
    assert.equal((await host.post({ action:'edit', repo:addValue.repo, value:{ ...value, maintainers }, revision:edited.revision })).status,400,JSON.stringify(maintainers))
  }
  const cleared = await ok(host,{ action:'edit', repo:addValue.repo, value:{ ...value, maintainers:[] }, revision:edited.revision })
  assert.equal(Object.hasOwn(cleared.repos[0],'maintainers'),false)
  assert.deepEqual(host.entry.options.config.repos[0].maintainers,[])
})

test('a manual retry admits only the displayed revision and reads the saved repository policy', async () => {
  const key = {action:'retry-failed',repo:addValue.repo,number:7,revision:'11111111-1111-4111-8111-111111111111'}
  const calls = [], host = fixture({repos:[addValue]}, {apply:ctx=>registerManagement(ctx,null,null,(input,readSaved)=>{
    assert.equal(readSaved().repos[0].repo,addValue.repo); calls.push(input); return {ok:true,number:7,action:input.action}
  })})
  assert.equal((await host.post(key)).status,200)
  for (const extra of [{note:'change'}, {headSha:'a'.repeat(40)}, {approve:true}]) assert.equal((await host.post({...key,...extra})).status,400)
  assert.deepEqual(calls,[key])
})

test('owner instructions preserve freeform text and optional preview pins', async () => {
  const calls = [], host = fixture({ repos: [addValue] }, { apply: ctx => registerManagement(ctx, () => null, null, (body, currentRepo) => {
    assert.equal(currentRepo().baseBranch, settings.baseBranch); calls.push(body)
    return { ok: true, action: body.action, number: body.number }
  }) })
  const before = await ok(host, { action: 'list' })
  const key = { repo: addValue.repo, number: 3, revision: '11111111-1111-4111-8111-111111111111' }
  const input = { ...key, action: 'instruction', note: '  先跑测试。\n只有通过才合入，否则告诉我原因。  ' }
  const pinned = { ...input, headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40) }
  const valid = [input, pinned, { ...input, note: '批准' }, { ...input, note: '不要合入' }, { ...key, action: 'diff' }, { ...key, action: 'remote-diff' }]
  for (const req of valid) assert.deepEqual(await ok(host, req), { ok: true, action: req.action, number: 3 })
  for (const patch of [{ note: undefined }, { note: ' ' }, { note: 'x'.repeat(2001) }, { note: 42 }, { repo: '../app' }, { number: 0 },
    { revision: 'HEAD' }, { actor: 'owner' }, { headSha: pinned.headSha }, { baseSha: pinned.baseSha }, { sessionId: 'agent' },
    { headSha: 'main', baseSha: pinned.baseSha }, { action: 'diff' }, { action: 'remote-diff' }]) {
    assert.equal((await host.post({ ...input, ...patch })).status, 400)
  }
  for (const action of ['approve', 'text-approve', 'continue', 'retry', 'remote-approve', 'remote-continue']) {
    assert.equal((await host.post({ ...key, action })).status, 400)
  }
  assert.deepEqual(await ok(host, { action: 'list' }), before)
  host.connection.browserPeer.principal.kind = 'agent'; assert.equal((await host.post(input)).status, 403)
  assert.deepEqual(calls, valid)
})

test('only an owner can redispatch; default local access still requires loopback', async () => {
  const calls = [], raw = { repos:[{...addValue,testCommand:'fixture checks'}] }
  const host = fixture(raw, { apply:ctx => registerManagement(ctx, null, null, (body, currentConfig) => {
    assert.equal(currentConfig().repos[0].testCommand,'fixture checks')
    calls.push(body)
    return {ok:true,action:body.action,number:body.number}
  }) })
  const req = {action:'redispatch',repo:addValue.repo,number:3,revision:'11111111-1111-4111-8111-111111111111'}
  for (const patch of [{note:'approve'},{headSha:'a'.repeat(40)},{actor:'local'},{revision:'HEAD'}]) {
    assert.equal((await host.post({...req,...patch})).status,400)
  }
  assert.equal((await host.post(req,{address:'192.0.2.1'})).status,403)
  host.connection.browserPeer.principal.kind = 'agent'
  assert.equal((await host.post(req)).status,403)
  host.connection.browserPeer.principal.kind = 'owner'
  assert.deepEqual(await ok(host,req),{ok:true,action:'redispatch',number:3})
  assert.deepEqual(calls,[req]); assert.deepEqual(host.entry.options.config,raw)
})

// small/spec — waiting alone is not evidence that there is an approvable candidate.
test('repository issue history identifies the current backend wait without offering unsupported actions', async () => {
  const repo = 'team/app', revision = '11111111-1111-4111-8111-111111111111', question = 'Keep the original date format?'
  const base = { solver:'pstack', revision, solverTask:{ runId:revision }, sessionId:`session-${revision}` }
  const records = [ { ...base, number:1, phase:'awaiting-ci' }, { ...base, number:2, phase:'needs-decision',
    solverSnapshot:{ state:'finished', runId:revision, result:{ status:'needs_input', question } } } ]
  const cfg = { repo, ...settings }, source = { config:{ repos:[cfg] }, watcher:{ engine:{ state:{ records: () => records } } } }
  const host = fixture({ repos:[cfg] }, { apply:ctx => registerManagement(ctx, null, (...args) => buildIssuePage(source, ...args), assert.fail) })
  const { records:[ci, input] } = await ok(host, { action:'issues', repo, page:1 })
  assert.deepEqual([ci.phase, ci.solverWait, ci.sessionId], ['working','awaiting-ci',''])
  assert.deepEqual([input.phase, input.solverWait, input.reason, input.sessionId], ['needs-decision','needs-input',question,''])
  for (const row of [ci,input]) assert.equal(row.review?.approvalStage,undefined)
})

test('remote errors expose only recognized conflict codes, not runner diagnostics', async () => {
  const diff = { action: 'remote-diff', repo: 'team/app', number: 3, revision: '11111111-1111-4111-8111-111111111111' }
  let code, status = 409
  const host = fixture({}, { apply: ctx => registerManagement(ctx, null, null, () => {
    throw PanelError.fromReview(Object.assign(new Error('private runner output'), { code, status }), status, 'Review unavailable.')
  }) })
  for (code of ['REMOTE_NO_CANDIDATE', 'REMOTE_WORKTREE_CONFLICT', 'REMOTE_CANDIDATE_CHANGED', 'REMOTE_CHECK_FAILED', 'REMOTE_MERGE_UNCONFIRMED']) {
    const res = await host.post(diff); assert.equal(res.status, 409); assert.equal(res.body.code, code); assert.doesNotMatch(res.body.error, /private/)
  }
  code = 'private'; assert.equal((await host.post(diff)).body.code, undefined)
  code = 'REMOTE_CHECK_FAILED'; status = 503; assert.equal((await host.post(diff)).body.code, undefined)
})

test('sending an instruction fails cleanly when no watcher is available', async () => {
  const host = fixture({ repos: [{ repo: 'team/app', ...settings }] })
  const request = { action: 'instruction', repo: 'team/app', number: 3, revision: '11111111-1111-4111-8111-111111111111', note: 'Explain the failure' }
  const response = await host.post(request)
  assert.equal(response.status, 503); assert.deepEqual(Object.keys(response.body), ['error'])
  const stopped = fixture({}, { apply: ctx => registerManagement(ctx, null, null, () => { throw new PanelError(503, 'Watcher is not running.') }) })
  assert.equal((await stopped.post(request)).status, 503)
})

test('a failing status view never breaks repository management', async () => {
  const host = fixture({ repos: [{ repo: 'team/app', ...settings }] }, { apply: ctx => registerManagement(ctx, () => { throw Error('private watcher state') }) })
  const list = await ok(host, { action: 'list' })
  assert.equal('status' in list, false)
  assert.doesNotMatch(JSON.stringify(list), /private watcher state/)
  const editor = await ok(host, { action: 'toggle', repo: 'team/app', enabled: false, revision: list.revision })
  assert.equal('status' in editor, false)
})

test('issue queries require an exact repository name and a positive safe integer page', async () => {
  const host = fixture({ repos: [addValue] }), query = { action: 'issues', repo: addValue.repo, page: 1 }
  for (const fields of [{ page: undefined }, { page: 0 }, { page: -1 }, { page: 1.5 }, { page: '2' },
    { page: Number.MAX_SAFE_INTEGER + 1 }, { repo: '../x' }, { repo: null }, { revision: 'unused' }]) {
    assert.equal((await host.post({ ...query, ...fields })).status, 400, JSON.stringify(fields))
  }
})

test('filtered issue queries require distinct known phases and no extra fields', async () => {
  const host = fixture({ repos: [addValue] }), query = { action: 'issues', repo: null, page: 1, phases: ['working'] }
  for (const phases of [null, 'working', {}, [], [null], [3], ['Working'], ['done', 'other'], ['failed', 'failed']]) {
    assert.equal((await host.post({ ...query, phases })).status, 400, JSON.stringify(phases))
  }
  for (const fields of [{ repo: undefined }, { repo: '../x' }, { repo: [] }, { page: '1' }, { page: 0 }, { sessionId: '' }]) {
    assert.equal((await host.post({ ...query, ...fields })).status, 400, JSON.stringify(fields))
  }
})

test('the owner sees only exact model routes and advertised effort IDs from the current catalog', async () => {
  let catalog = liveCatalog(); const host = fixture({}, { catalog: () => catalog })
  assert.deepEqual(await ok(host, { action: 'models' }), { routes: [
    { provider: 'alpha', model: 'shared', efforts: ['high'] }, { provider: 'other', model: 'shared', efforts: [] },
  ], partial: true })
  catalog = { groups: [], failures: [] }
  assert.deepEqual(await ok(host, { action: 'models' }), { routes: [], partial: false })
})

test('DSH 0.2 still lists model routes through the session catalog', async () => {
  const host = fixture({}, { missing: 'modelController', sessionController: { modelCatalog: liveCatalog } })
  assert.deepEqual((await ok(host, { action: 'models' })).routes[0], { provider: 'alpha', model: 'shared', efforts: ['high'] })
})

test('an unavailable model catalog does not leak its error or prevent a legacy repository from being paused or removed', async () => {
  const legacy = { repo: 'team/old', path: settings.path }
  for (const opts of [
    { missing: 'modelController' },
    { catalog: () => { throw Error('private adapter detail') }, sessionController: { modelCatalog: liveCatalog } },
    { catalog: () => ({}) },
  ]) {
    const host = fixture({ repos: [legacy] }, opts)
    const unavailable = await host.post({ action: 'models' })
    assert.equal(unavailable.status, 503); assert.doesNotMatch(JSON.stringify(unavailable.body), /private adapter detail/)
    const view = await ok(host, { action: 'list' }); assert.equal(view.repos[0].modelSelection, undefined)
    const paused = await ok(host, { action: 'toggle', repo: legacy.repo, enabled: false, revision: view.revision })
    assert.deepEqual((await ok(host, { action: 'remove', repo: legacy.repo, revision: paused.revision })).repos, [])
  }
})

test('panel changes only managed fields and never returns unrelated raw config', async () => {
  const globals = { githubToken: 'private', pollIntervalSec: 25, futureSetting: { __jsExpr: 'existing setting' } }
  const advanced = { testCommand: 'check', trustedAuthors: ['owner'], remote: 'upstream', permissionMode: 'configured', future: { a: 1 } }
  const first = { repo: 'team/other', path: resolve('other'), ...advanced }
  const host = fixture({ ...globals, repos: [first] })
  const list = await ok(host, { action: 'list' })
  const original = { repo: first.repo, path: first.path, baseBranch: 'main', mergeMode: 'direct', enabled: true }
  assert.deepEqual(list, {
    repos: [original], revision: list.revision,
    executionMode: missingCatalog(),
  })
  assert.equal(typeof list.revision, 'string')
  // Preserve non-panel edits made after list but before this editor transaction.
  host.entry.options.config.repos[0].testCommand = 'new check'
  host.entry.options.config.pollIntervalSec = 30
  const added = await ok(host, { action: 'add', value: addValue, revision: list.revision })
  assert.deepEqual(added.repos, [original, { ...addValue, enabled: false }]); assert.notEqual(added.revision, list.revision)
  const edited = await ok(host, { action: 'edit', repo: first.repo, value: settings, revision: added.revision })
  const toggled = await ok(host, { action: 'toggle', repo: addValue.repo, enabled: true, revision: edited.revision })
  assert.deepEqual(toggled.repos, [{ ...original, ...settings }, { ...addValue, enabled: true }])
  const removed = await ok(host, { action: 'remove', repo: addValue.repo, revision: toggled.revision })
  assert.deepEqual(removed.repos, [{ ...original, ...settings }])
  const { executionMode, ...current } = await ok(host, { action: 'list' })
  assert.equal(executionMode.selected, 'preset:standard')
  assert.deepEqual(removed, current)
  assert.deepEqual(host.entry.options.config, { ...globals, pollIntervalSec: 30, repos: [{ ...first, ...settings, testCommand: 'new check' }] })
})

test('add, edit and enable require an explicit exact route and supported effort in the current Web catalog', async () => {
  for (const modelSelection of [undefined, null, { ...selection, token: 'private' }, { ...selection, model: 'absent' },
    { ...selection, provider: 'other' }, { ...selection, reasoningEffort: 'high\n' }, { provider: 'unknown', model: 'shared' }]) {
    const { modelSelection: _, ...legacy } = addValue
    const row = { ...legacy, ...(modelSelection !== undefined && { modelSelection }) }
    const host = fixture({ repos: [legacy] }); const { revision } = await ok(host, { action: 'list' })
    const { repo, ...value } = row
    for (const action of [{ action: 'add', value: { ...row, repo: 'team/new' } }, { action: 'edit', repo, value }]) {
      assert.equal((await host.post({ ...action, revision })).status, 400)
    }
    assert.equal((await host.post({ action: 'toggle', repo, enabled: true, revision })).status, 400)
    assert.deepEqual(host.entry.options.config.repos, [legacy])
  }
  let catalog = liveCatalog(); const host = fixture({}, { catalog: () => catalog }); const { revision } = await ok(host, { action: 'list' })
  const value = { ...addValue, modelSelection: { provider: 'other', model: 'shared' } } // No effort required.
  const added = await ok(host, { action: 'add', value, revision }); catalog = { groups: [], failures: [] }
  assert.equal((await host.post({ action: 'toggle', repo: value.repo, enabled: true, revision: added.revision })).status, 400)
  assert.deepEqual((await ok(host, { action: 'list' })).repos, [{ ...value, enabled: false }])
})

test('a stale panel request cannot overwrite settings reconciled by the editor', async () => {
  for (const concurrent of [{ baseBranch: 'updated' }, { modelSelection: { provider: 'other', model: 'shared' } },
    { modelSelection: { provider: 'alpha', model: 'shared' } }]) {
    const host = fixture({ repos: [addValue] }, { beforeEdit: raw => Object.assign(raw.repos[0], concurrent) })
    const { revision } = await ok(host, { action: 'list' })
    const resp = await host.post({ action: 'edit', repo: addValue.repo, value: settings, revision })
    assert.equal(resp.status, 409); assert.equal(typeof resp.body.error, 'string')
    assert.deepEqual(host.entry.options.config.repos, [{ ...addValue, ...concurrent }])
  }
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

test('legacy empty model settings can be listed, paused and repaired without changing other repositories', async () => {
  for (const modelSelection of [undefined, null, {}]) {
    const row = { ...addValue, enabled: true, modelSelection }; const other = { ...addValue, repo: 'team/other' }
    const host = fixture({ repos: [row, other] }); const list = await ok(host, { action: 'list' })
    assert.equal(list.repos[0].modelSelection, undefined); assert.equal(list.repos[0].enabled, true)
    assert.deepEqual(list.repos[1].modelSelection, selection)
    const paused = await ok(host, { action: 'toggle', repo: row.repo, enabled: false, revision: list.revision })
    const edited = await ok(host, { action: 'edit', repo: row.repo, value: settings, revision: paused.revision })
    assert.deepEqual(edited.repos[0], { ...addValue, enabled: false }); assert.deepEqual(edited.repos[1], list.repos[1])
  }
})

test('expression-backed managed settings are never evaluated, leaked or overwritten', async () => {
  for (const raw of [{ repos: { __jsExpr: 'private expression' } }, { repos: [{ ...addValue, path: { __jsExpr: 'private expression' } }] },
    { repos: [{ ...addValue, modelSelection: { ...selection, provider: { __jsExpr: 'private expression' } } }] },
    { repos: [{ ...addValue, modelSelection: { ...selection, extra: 'private expression' } }] }]) {
    const host = fixture(raw); const response = await host.post({ action: 'list' })
    assert.equal(response.status, 422); assert.doesNotMatch(JSON.stringify(response.body), /private expression/)
    const issues = await host.post({ action: 'issues', repo: addValue.repo, page: 1 })
    assert.equal(issues.status, 503); assert.doesNotMatch(JSON.stringify(issues.body), /private expression/)
    assert.deepEqual(host.entry.options.config, raw)
  }
})

test('by default only the authenticated local browser can read or mutate repository settings', async () => {
  const raw = { repos: [addValue] }
  const { revision } = await ok(fixture(raw), { action: 'list' })
  const denied = [
    ['nonlocal socket', null, { address: '192.0.2.10' }, 'REMOTE_PEER'],
    ['nonlocal deployment', h => { h.webServer.host = '192.0.2.1' }, undefined, 'LISTENER_NOT_LOOPBACK'],
    ['trusted remote authorities', h => { h.connection.allowsRemoteAuthorities = true }, undefined, 'REMOTE_AUTHORITIES'],
    ['not admitted', h => { h.connection.admit = () => ({ rejection: 401 }) }, undefined, 'OWNER_SESSION_REQUIRED'],
    ['separate owner API peer', h => { h.connection.admit = () => ({ peer: { principal: { kind: 'owner' } } }) }, undefined, 'OWNER_SESSION_REQUIRED'],
    ['shared peer', h => { h.connection.browserPeer.principal.kind = 'viewer' }, undefined, 'OWNER_SESSION_REQUIRED'],
    ['nonlocal host', null, { headers: { host: 'elsewhere.test:4000', origin: 'http://elsewhere.test:4000' } }, 'HOST_NOT_LOOPBACK'],
    ['wrong listener port', null, { headers: { host: 'localhost:4001', origin: 'http://localhost:4001' } }, 'HOST_MISMATCH'],
    ['cross-origin', null, { headers: { origin: 'http://127.0.0.1:4001' } }, 'ORIGIN_MISMATCH'],
    ['wrong scheme', null, { headers: { origin: 'https://127.0.0.1:4000' } }, 'ORIGIN_MISMATCH'],
    ['opaque origin', null, { headers: { origin: 'null' } }, 'ORIGIN_MISMATCH'],
    ['cross-site', null, { headers: { 'sec-fetch-site': 'cross-site' } }, 'CROSS_SITE_REQUEST'],
    ['no CSRF marker', null, { headers: { 'x-dk-chronos': undefined } }, 'CSRF_MARKER_REQUIRED'],
    ['forwarded authority', null, { headers: { 'x-forwarded-host': 'localhost' } }, 'FORWARDED_HEADERS'],
    ['proxied connection', null, { headers: { forwarded: 'for=127.0.0.1' } }, 'FORWARDED_HEADERS'],
  ]
  for (const [name, setup, opts, code] of denied) {
    const host = fixture(raw); setup?.(host)
    for (const action of [{ action: 'list' }, { action: 'models' }, { action: 'issues', repo: addValue.repo, page: 1 },
      { action: 'issues', repo: null, page: 1, phases: ['working'] }, { action: 'remove', repo: addValue.repo, revision }]) {
      const { status, body, headers } = await host.post(action, opts)
      assert.equal(status, 403, name); assert.deepEqual(Object.keys(body).sort(), ['code', 'error'], name)
      assert.equal(body.code, code, name)
      assert.equal(headers['cache-control'], 'no-store', name); assert.equal(headers['access-control-allow-origin'], undefined, name)
    }
    assert.deepEqual(host.entry.options.config, raw, name)
  }
})

test('managementAccess network trusts a remote owner session but never weakens admission or CSRF checks', async () => {
  const raw = { managementAccess: 'network', repos: [addValue] }
  const host = fixture(raw)
  host.webServer.host = '192.0.2.1'
  const remote = { address: '192.0.2.10', headers: { host: 'chronos.internal:4000', origin: 'http://chronos.internal:4000' } }
  const list = await ok(host, { action: 'list' }, remote)
  assert.deepEqual(list.repos.map(r => r.repo), [addValue.repo])
  const paused = await ok(host, { action: 'toggle', repo: addValue.repo, enabled: false, revision: list.revision }, remote)
  assert.equal(paused.repos[0].enabled, false)
  const denied = [
    ['trusted remote authorities', h => { h.connection.allowsRemoteAuthorities = true }, 'REMOTE_AUTHORITIES'],
    ['not admitted', h => { h.connection.admit = () => ({ rejection: 401 }) }, 'OWNER_SESSION_REQUIRED'],
    ['separate owner API peer', h => { h.connection.admit = () => ({ peer: { principal: { kind: 'owner' } } }) }, 'OWNER_SESSION_REQUIRED'],
    ['shared peer', h => { h.connection.browserPeer.principal.kind = 'viewer' }, 'OWNER_SESSION_REQUIRED'],
  ]
  for (const [name, setup, code] of denied) {
    const other = fixture(raw)
    other.webServer.host = '192.0.2.1'
    setup(other)
    for (const action of [{ action: 'list' }, { action: 'models' }, { action: 'remove', repo: addValue.repo, revision: list.revision }]) {
      const { status, body } = await other.post(action, remote)
      assert.equal(status, 403, name); assert.equal(body.code, code, name)
    }
    assert.deepEqual(other.entry.options.config, raw, name)
  }
  for (const headers of [
    { forwarded: 'for=127.0.0.1' }, { via: '1.1 proxy' }, { 'x-real-ip': '192.0.2.10' }, { 'x-forwarded-host': 'chronos.internal' },
    { origin: 'http://other.invalid:4000' }, { origin: 'https://chronos.internal:4000' }, { origin: 'null' },
    { 'sec-fetch-site': 'cross-site' }, { 'x-dk-chronos': undefined },
    { host: 'chronos.internal:4001', origin: 'http://chronos.internal:4001' }, { host: 'chronos.internal', origin: 'http://chronos.internal' },
    { host: 'chronos.internal/path', origin: 'http://chronos.internal:4000' },
  ]) {
    const { status, body } = await host.post({ action: 'list' }, { ...remote, headers: { ...remote.headers, ...headers } })
    assert.equal(status, 403, JSON.stringify(headers))
    assert.ok(['FORWARDED_HEADERS', 'ORIGIN_MISMATCH', 'CROSS_SITE_REQUEST', 'CSRF_MARKER_REQUIRED', 'HOST_MISMATCH', 'HOST_INVALID'].includes(body.code), JSON.stringify([headers, body.code]))
  }
})

test('the management access switch is read per request and fails closed', async () => {
  const host = fixture({ repos: [addValue] })
  host.webServer.host = '192.0.2.1'
  const remote = { address: '192.0.2.10', headers: { host: 'chronos.internal:4000', origin: 'http://chronos.internal:4000' } }
  for (const value of [undefined, 'local', 'NETWORK', 'Network ', null]) {
    if (value === undefined) delete host.entry.options.config.managementAccess
    else host.entry.options.config.managementAccess = value
    assert.equal((await host.post({ action: 'list' }, remote)).status, 403, String(value))
  }
  host.entry.options.config.managementAccess = 'network'
  const list = await ok(host, { action: 'list' }, remote)
  assert.deepEqual(list.repos.map(r => r.repo), [addValue.repo])
  host.entry.options.config.managementAccess = 'local'
  assert.equal((await host.post({ action: 'list' }, remote)).status, 403)
})

test('a per-login Web owner can list and update repositories only while its browser binding is live', async () => {
  const browser = { principal: { kind: 'owner' } }, api = { principal: { kind: 'owner' } }
  const devices = new Map([[browser, { kind: 'browser' }]])
  const host = fixture({ repos: [addValue] }, {
    authenticate: ({ headers }) => ({ peer: headers.cookie === 'login' ? browser : api }),
    deviceHub: { lookup: peer => devices.get(peer) },
  })
  const web = { headers: { cookie: 'login' } }
  const list = await ok(host, { action: 'list' }, web)
  assert.equal(list.repos[0].repo, addValue.repo)
  const pause = { action: 'toggle', repo: addValue.repo, enabled: false, revision: list.revision }
  assert.equal((await host.post(pause, { headers: { cookie: 'api' } })).status, 403)
  assert.equal((await host.post(pause, { headers: { ...web.headers, origin: 'https://other.test' } })).status, 403)
  assert.equal((await ok(host, pause, web)).repos[0].enabled, false)
  devices.delete(browser)
  assert.equal((await host.post({ action: 'list' }, web)).status, 403)
})

test('a distinct Desktop owner can load repositories but an API owner cannot impersonate the relay', async () => {
  const desktop = { principal: { kind: 'owner' } }, api = { principal: { kind: 'owner' } }
  const cookie = 'dsh-desktop-session=' + 'x'.repeat(43)
  const host = fixture({ repos: [addValue] }, { authenticate({ headers }) {
    if (headers.authorization === 'api') return { peer: api }
    return headers.cookie === cookie ? { peer: desktop } : { rejection: 401 }
  } })
  const headers = { cookie, origin: undefined, 'sec-fetch-site': undefined }
  const list = await ok(host, { action: 'list' }, { headers })
  assert.equal(list.repos[0].repo, addValue.repo)
  const remove = { action: 'remove', repo: addValue.repo, revision: list.revision }
  for (const extra of [{ 'x-dk-chronos': undefined }, { authorization: 'api' },
    { authorization: 'api', cookie: 'dsh-desktop-session=' + 'y'.repeat(43) }]) {
    assert.equal((await host.post(remove, { headers: { ...headers, ...extra } })).status, 403)
  }
  assert.deepEqual(host.entry.options.config.repos, [addValue])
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

test('chat approval route is owner-only and cannot invent a binding from user text', async () => {
  const host = fixture({}, { apply: (await loadHost()).apply }), url = '/api/dk-dsh-chronos/chat-approval'
  const id = 'session-11111111-2222-3333-4444-555555555555', probe = { action: 'context', sessionId: id }
  const grant = { action: 'instruction', sessionId: id, repo: addValue.repo, number: 1, revision: 'old', text: '批准' }
  assert.deepEqual(await ok(host, probe, { url }), { binding: null })
  assert.equal((await host.post(grant, { url })).status, 409)
  assert.equal((await host.post({ ...probe, role: 'user' }, { url })).status, 400)
  host.connection.admit = () => ({ peer: { principal: { kind: 'agent' } } })
  for (const body of [probe, grant]) assert.equal((await host.post(body, { url })).status, 403)
})

test('an open issue session counts as processing only during its own active turn, without scheduling recovery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-live-phase-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = addValue.repo, worktree = join(dir, 'worktree'), sessionId = 'session-11111111-2222-3333-4444-555555555555'
  const issue = { number: 1, phase: 'awaiting-approval', worktree, sessionId, sessionBackend: 'cli' }
  const saved = JSON.stringify({ repos: { [repo]: { issues: { 1: issue, 2: { ...issue, number: 2, sessionId: 'session-22222222-2222-3333-4444-555555555555' } } } } })
  const file = join(dir, 'state.json'); writeFileSync(file, saved)
  const agents = new Map(), agent = { session: { header: { cwd: worktree } }, status: 'idle' }
  const host = fixture({ storageDir: dir, repos: [{ ...addValue, enabled: false }] }, { apply: (await loadHost()).apply, agents })
  async function expectPhase(phase) {
    const { records } = await ok(host, { action: 'issues', repo, page: 1 })
    assert.deepEqual(records.map(r => r.phase), ['awaiting-approval', phase])
    const { counts } = (await ok(host, { action: 'list' })).status.repos[repo]
    assert.equal(counts.working, phase === 'working' ? 1 : 0); assert.equal(counts['awaiting-approval'], 2 - counts.working)
  }
  agents.set(sessionId, agent); await expectPhase('awaiting-approval') // merely opened
  agent.status = 'running'; await expectPhase('working')
  agent.session.header.cwd = '/other'; await expectPhase('awaiting-approval')
  agent.session.header.cwd = worktree; agent.status = 'idle'; await expectPhase('awaiting-approval')
  agents.clear(); await expectPhase('awaiting-approval'); assert.equal(readFileSync(file, 'utf8'), saved)
})

// A transport wait belongs in the active list, without raw Git diagnostics or owner controls.
test('repository issue page preserves the safe Git retry reason in the queued filter', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-wait-page-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { repo } = addValue
  const issue = { number: 1, title: 'Waiting', phase: 'queued', dispatchWait: 'git_read_unavailable' }
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ repos: { [repo]: { issues: { 1: issue } } } }))
  const host = fixture({ storageDir: dir, repos: [{ ...addValue, enabled: false }] }, { apply: (await loadHost()).apply, rejectSave: true })
  const { records: [row] } = await ok(host, { action: 'issues', repo, page: 1, phases: ['queued'] })
  assert.equal(row.dispatchWait, 'git_read_unavailable'); assert.ok(!row.canRedispatch)
})

// Repository issue pages (small/spec): exercise the real paused host with an atomic state snapshot.
test('repository issue pages read all records in update order without exposing raw state or writing settings', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-pages-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = 'team/app', other = 'team/empty', path = join(dir, 'state.json')
  const sessionId = 'session-11111111-2222-3333-4444-555555555555'
  const issues = {}
  for (let number = 1; number <= 27; number++) issues[number] = {
    number, updatedAt: new Date(Date.UTC(2026, 0, number === 1 ? 28 : number)).toISOString(), phase: 'failed',
    title: `issue ${number}`, author: 'alice', reviewFailure: 'model unavailable', requestedModel: selection,
    revision: '7d9f6c2a-1b2c-4d3e-8f90-123456789abc', sessionId, workspacePath: '/private/checkout', transcript: 'private contents',
  }
  const saved = JSON.stringify({ repos: { [repo]: { issues }, 'team/removed': { issues } } }); writeFileSync(path, saved)
  const raw = { storageDir: dir, repos: [repo, other].map(repo => ({ ...addValue, repo, enabled: false })) }
  const host = fixture(raw, { apply: (await loadHost()).apply, rejectSave: true })
  const query = (repo, page) => ({ action: 'issues', repo, page })
  const list = await ok(host, { action: 'list' })
  assert.deepEqual(list.status.repos[repo], { paused: true, counts: { queued: 0, working: 0, 'awaiting-approval': 0, 'needs-decision': 0, done: 0, failed: 27, major: 0, held: 27 },
    runningCount: 0, queuedCount: 0, lastActivityAt: '2026-01-28T00:00:00.000Z' })
  const first = await ok(host, query(repo, 1))
  assert.deepEqual(Object.keys(first).sort(), ['page', 'pageCount', 'records', 'repo'])
  assert.equal(first.repo, repo); assert.equal(first.page, 1); assert.equal(first.pageCount, 2)
  assert.deepEqual(first.records.map(r => r.number), [1, ...Array.from({ length: 24 }, (_, i) => 27 - i)])
  assert.deepEqual(first.records[0], { number: 1, title: 'issue 1', phase: 'failed', attentionKind:'blocked', author: 'alice', trusted: false,
    updatedAt: '2026-01-28T00:00:00.000Z', reason: 'model unavailable', requestedModel: selection, confirmedModel: null,
    sessionId, revision: '7d9f6c2a-1b2c-4d3e-8f90-123456789abc', issueUrl: 'https://github.com/team/app/issues/1' })
  const last = await ok(host, query(repo, 2))
  assert.deepEqual(last.records.map(r => r.number), [3, 2]); assert.equal(last.page, 2)
  assert.deepEqual(await ok(host, query(repo, Number.MAX_SAFE_INTEGER)), last)
  assert.deepEqual(await ok(host, query(other, 2)), { repo: other, page: 1, pageCount: 1, records: [] })
  assert.equal((await host.post(query('team/removed', 1))).status, 404)
  assert.deepEqual(host.entry.options.config, raw); assert.equal(readFileSync(path, 'utf8'), saved)
  host.entry.options.config.repos = [] // The watcher still has the old configuration during a reload.
  assert.equal((await host.post(query(repo, 1))).status, 404)
})

// Chronos watcher handover (small/regression): delay only the fake GitHub response; use the real host and issue routes.
test('issue pages identify the watcher handover without enabling legacy issue instructions early', async t => {
  const { apply } = await loadHost()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-handover-page-')))
  const { repo, baseBranch, mergeMode } = addValue
  const number = 2, branch = 'fix/issue-2', revision = '11111111-1111-4111-8111-111111111111'
  const worktree = join(dir, 'worktrees', 'team__app', 'issue-2')
  const raw = { githubToken: 'offline', storageDir: dir, repos: [{ ...addValue, path: dir }] }
  const issue = { number, revision, phase: 'needs-decision', branch, worktree, workspacePath: dir,
    sessionId: `session-${revision}`, sessionBackend: 'cli',
    reviewTarget: { repo, number, dir: worktree, checkout: dir, branch, baseBranch, remote: 'origin', mergeMode } }
  let drainPrevious, finishStartup
  const lookups = [new Promise(resolve => { drainPrevious = resolve }), new Promise(resolve => { finishStartup = resolve })]
  const disposers = new Set()
  t.after(async () => {
    for (const dispose of disposers) dispose()
    drainPrevious(); finishStartup()
    await nextTurn()
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(worktree, { recursive: true }); writeFileSync(join(worktree, '.git'), 'gitdir: fixture')
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ repos: { [repo]: { issues: { [number]: issue } } } }))
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname !== `/repos/${repo}`) return Response.json([])
    await lookups.shift()
    return Response.json({ owner: { login: 'team', type: 'User' } })
  })
  const install = () => fixture(raw, { apply, effect: fn => disposers.add(fn()) })
  const query = { action: 'issues', repo, page: 1 }
  async function expectPage(host, waiting, canInstruct) {
    for (const fields of [{}, { phases: ['needs-decision'] }, { repo: null, phases: ['needs-decision'] }]) {
      const page = await ok(host, { ...query, ...fields })
      assert.equal(Object.hasOwn(page, 'watcherWaitingForPrevious'), waiting)
      if (waiting) assert.equal(page.watcherWaitingForPrevious, true)
      const [row] = page.records
      assert.deepEqual([row.number, row.phase, row.review.canInstruct], [number, 'needs-decision', canInstruct])
    }
  }
  const first = install()
  await nextTurn()
  await expectPage(first, false, false)
  const [disposeFirst] = disposers
  disposeFirst(); disposers.delete(disposeFirst)
  const replacement = install()
  await expectPage(replacement, true, false)
  const instruction = { action: 'instruction', repo, number, revision, note: 'Explain the failure' }
  assert.equal((await replacement.post(instruction)).status, 503)
  drainPrevious(); await nextTurn()
  await expectPage(replacement, false, false)
  finishStartup(); await nextTurn()
  await expectPage(replacement, false, true)
})

// Issue review in the repository list (small/spec); no workspace session is open.
test('issue pages expose only the selected pending attempt’s reasons, summary and reviewed head', async t => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-review-page-')))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const repo = 'team/app', branch = 'fix/issue-8', headSha = 'a'.repeat(40), revision = '11111111-1111-4111-8111-111111111111'
  const cfg = { repo, path, baseBranch: 'main', enabled: true }, config = { repos: [cfg] }
  const rec = { number: 8, revision, phase: 'needs-decision', workspacePath: path, branch,
    reviewTarget: { repo, number: 8, checkout: path, branch, baseBranch: 'main' }, result: { summary: 'Parser fixed', decisionReason: 'Retain old syntax?' },
    reasons: ['会话判定需要确认：Retain old syntax?', 'Tests failed'], review: { repo, branch, baseBranch: 'main', headSha, commitsAhead: 2, privateField: 'not public' } }
  const engine = { state: { records: () => [rec] }, queue: { pending: [] } }
  const row = () => buildIssuePage({ config, watcher: { engine } }, repo, 1).records[0]
  assert.equal(row().review.summary, 'Parser fixed'); assert.deepEqual(row().review.reasons, ['Retain old syntax?', 'Tests failed'])
  rec.result.summary = '## What changed\n- `parser` fixed\n\n' + 'x'.repeat(2500)
  const evidence = row().review
  assert.deepEqual(evidence.report.slice(0,2), [{type:'heading',lines:[[{kind:'text',text:'What changed'}]]},{type:'list',lines:[[{kind:'code',text:'parser'},{kind:'text',text:' fixed'}]]}]); assert.equal(evidence.partialReport,true); assert.equal(evidence.summary.length,2000)
  assert.ok(row().review.reasons.includes('Tests failed')); assert.equal(row().review.headSha, headSha)
  assert.equal(row().review.canInstruct, false, 'no instruction without the original session'); assert.equal(row().review.canDiff, true)
  assert.doesNotMatch(JSON.stringify(row()), /not public|privateField|chronos-review-page/)
  assert.equal(row().review.verification, 'not-run'); assert.equal(row().review.agentTest, 'unknown')
  rec.result.testsPassed = true; rec.review.verification = { status: 'failed', headSha, command: 'private-command', tail: 'private-output' }
  assert.equal(row().review.verificationSha, headSha); assert.equal(row().review.agentTest, 'passed'); assert.equal(row().review.verification, 'failed')
  rec.review.verification.headSha = 'c'.repeat(40); assert.equal(row().review.verification, 'not-run', 'never certify another head')
  assert.doesNotMatch(JSON.stringify(row()), /private-command|private-output/)
  rec.mergeReceipt = { repo, revision, baseBranch: 'main', headSha, sha: 'b'.repeat(40), trigger: 'manual', method: 'direct', at: '2026-11-10T00:00:00Z', privateField: 'not public' }; rec.phase = 'done'
  assert.equal(row().merge.sha, 'b'.repeat(40)); assert.equal(row().merge.method, 'direct', 'the client can validate and display the confirmed merge'); assert.equal(row().merge.trigger, 'manual'); assert.equal(row().review, undefined)
  rec.mergeReceipt.revision = 'other'; assert.equal(row().merge, undefined); delete rec.mergeReceipt; rec.phase = 'needs-decision'
  rec.review.commitsAhead = 0; assert.equal(row().review.canInstruct, false); assert.equal(row().review.canDiff, false)
  assert.equal(row().review.canRemote, true, 'a bound pending attempt may have remote changes even when no local changes were produced')
  rec.reviewTarget.mergeMode = cfg.mergeMode = 'pr'; assert.equal(row().review.mergeMode, 'pr', 'the remote approval describes the configured merge operation')
  rec.review.commitsAhead = 1; rec.review.remoteCandidate = true
  assert.equal(row().review.remoteCandidate, true); assert.equal(row().review.canRemote, true); assert.equal(row().review.canInstruct, false); assert.equal(row().review.canDiff, false)
  for (const override of [{ mergeIntent: {} }, { phase: 'failed' }, { revision: '' }, { review: { ...rec.review, headSha: '' } }]) {
    const original = { ...rec }; Object.assign(rec, override); assert.equal(row().review.canRemote, false); Object.assign(rec, original); delete rec.mergeIntent
  }
  engine.queue.pending.push({ key: `${repo}#8` }); assert.equal(row().review, undefined, 'the queued attempt supersedes old evidence')
  engine.queue.pending.length = 0; rec.workspacePath = '/other'; assert.equal(row().review, undefined)
  rec.phase = 'awaiting-approval'; assert.equal(row().unavailableReason, 'stale'); assert.equal(row().review, undefined)
})

// Status drill-down (small/spec): the editor can change before the watcher is reloaded.
test('all-repository drill-down uses only the current editor roster, including newly added paused repos', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-roster-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = 'team/old', added = 'team/new', row = repo => ({ ...addValue, repo, enabled: false })
  const issues = { 1: { number: 1, phase: 'failed' } }
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ repos: { [repo]: { issues }, [added]: { issues } } }))
  const host = fixture({ storageDir: dir, repos: [row(repo)] }, { apply: (await loadHost()).apply })
  host.entry.options.config.repos = [row(added)]
  const query = { action: 'issues', repo: null, page: 1, phases: ['failed'] }
  assert.deepEqual((await ok(host, query)).records.map(r => r.repo), [added])
  assert.equal((await host.post({ ...query, repo })).status, 404)
  host.entry.options.config.repos = []
  assert.deepEqual(await ok(host, query), { repo: null, phases: ['failed'], page: 1, pageCount: 1, records: [] })
})

// Replace only live queue/state observations; filter the same public issue projection.
test('phase filters match live queue overrides without crossing repository boundaries', () => {
  const repo = 'team/live', other = 'team/other', config = { repos: [{ repo }, { repo: other }] }
  const engine = { state: { records: () => [1, 2, 3].map(number => ({ number, phase: 'failed' })) },
    queue: { active: [`${repo}#1`], pending: [{ key: `${repo}#1` }, { key: `${repo}#2` }, { key: `${other}#3` }] } }
  const page = (name, phases) => buildIssuePage({ config, watcher: { engine } }, name, 1, phases, [repo, other]).records
  assert.deepEqual(page(null, ['working', 'queued']).map(r => [r.repo, r.number, r.phase]),
    [[repo, 2, 'queued'], [repo, 1, 'working'], [other, 3, 'queued']])
  assert.deepEqual(page(repo, ['failed']).map(r => r.number), [3])
})

// Status drill-down (small/spec): use only the read route and a synthetic, paused host.
test('filtered issue pages combine all matching records before global pagination', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-filter-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = 'team/a', z = 'team/z', path = join(dir, 'state.json')
  const issues = {}
  for (let number = 1; number <= 52; number++) issues[number] = { number, phase: number <= 26 ? 'failed' : 'done',
    updatedAt: new Date(Date.UTC(2026, 0, number)).toISOString(), transcript: 'private contents' }
  // Same instant as z#26, expressed with an offset. A tie uses repo then descending issue number.
  const tied = { updatedAt: '2026-01-25T19:00:00-05:00' }
  const saved = JSON.stringify({ repos: { [z]: { issues }, [a]: { issues: {
    1: { ...tied, number: 1, phase: 'needs-decision' }, 2: { ...tied, number: 2, phase: 'failed', sessionId: '' },
  } } } }); writeFileSync(path, saved)
  const raw = { storageDir: dir, repos: [z, a].map(repo => ({ ...addValue, repo, enabled: false })) }
  const host = fixture(raw, { apply: (await loadHost()).apply, rejectSave: true })
  const phases = ['failed', 'needs-decision'], query = { action: 'issues', repo: null, phases, page: 1 }
  const first = await ok(host, query)
  assert.deepEqual(Object.keys(first).sort(), ['page', 'pageCount', 'phases', 'records', 'repo'])
  assert.deepEqual([first.repo, first.phases, first.page, first.pageCount], [null, phases, 1, 2])
  assert.deepEqual(first.records.map(r => [r.repo, r.number]), [[a, 2], [a, 1], ...Array.from({ length: 23 }, (_, i) => [z, 26 - i])])
  assert.equal(first.records[0].sessionId, ''); assert.equal(first.records[1].sessionId, '')
  assert.doesNotMatch(JSON.stringify(first), /private contents|transcript/)
  const last = await ok(host, { ...query, page: Number.MAX_SAFE_INTEGER })
  assert.equal(last.page, 2); assert.deepEqual(last.records.map(r => [r.repo, r.number]), [[z, 3], [z, 2], [z, 1]])
  const single = await ok(host, { ...query, repo: a, phases: ['needs-decision'] })
  assert.deepEqual(single, { repo: a, phases: ['needs-decision'], page: 1, pageCount: 1, records: [first.records[1]] })
  assert.deepEqual(await ok(host, { ...query, phases: ['working'] }), { repo: null, phases: ['working'], page: 1, pageCount: 1, records: [] })
  assert.deepEqual(host.entry.options.config, raw); assert.equal(readFileSync(path, 'utf8'), saved)
})

// Exercise the real owner routes; only startup/network and the downstream review executor are stubbed.
test('the owner can instruct only the same resumable issue attempt, with or without a commit', async t => {
  const { apply, Chronos } = await loadHost()
  const dir = mkdtempSync(join(tmpdir(), 'chronos-retry-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { repo } = addValue, number = 3, revision = '11111111-1111-4111-8111-111111111111'
  const root = join(realpathSync(dir), 'worktrees'), worktree = join(root, 'team__app', 'issue-3')
  const foreign = join(root, 'team__app', 'issue-4')
  for (const path of [worktree, foreign]) { mkdirSync(path, { recursive: true }); writeFileSync(join(path, '.git'), 'gitdir: fixture') }
  const sessionId = 'session-11111111-2222-3333-4444-555555555555'
  const branch = `fix/issue-${number}`
  const base = { number, revision, sessionId, sessionBackend: 'cli', worktree, branch, reviewTarget: { repo, number, dir: worktree, branch } }
  let engine, dispose
  t.mock.method(Chronos.prototype, 'start', async function () { engine = this })
  const executor = t.mock.method(Chronos.prototype, 'reviewAction', async (_repo, body) => ({ ok: true, action: body.action, number: body.number }))
  const agents = new Map()
  const host = fixture({ githubToken: 'offline', storageDir: dir, worktreeRoot: root, repos: [addValue] }, { apply, agents, effect: f => { dispose = f() } })
  t.after(() => dispose()); await new Promise(resolve => setImmediate(resolve))
  const cfg = engine.config.repos[0], checkout = realpathSync(dir), headSha = 'b'.repeat(40)
  cfg.path = host.entry.options.config.repos[0].path = checkout
  base.workspacePath = checkout
  Object.assign(base.reviewTarget, { checkout, baseBranch: cfg.baseBranch, remote: cfg.remote, mergeMode: cfg.mergeMode })
  const request = { repo, number, revision, action: 'instruction', note: 'run the extra test; do not merge' }
  const row = async () => (await ok(host, { action: 'issues', repo, page: 1 })).records[0]
  const set = patch => { engine.state.repo(repo).issues[number] = { ...base, phase: 'awaiting-approval', ...patch } }
  for (const phase of ['awaiting-approval', 'needs-decision', 'failed']) {
    set({ phase }); const { review } = await row(); assert.equal(review.canInstruct, true, phase)
    if (phase === 'failed') assert.equal(review.canRemote, true, 'a resumable failure can inspect an external fix even without a recorded head')
    assert.deepEqual(await ok(host, request), { ok: true, action: 'instruction', number })
    const [cfg, body, actor] = executor.mock.calls.at(-1).arguments
    assert.equal(cfg.repo, repo); assert.deepEqual(body, { number, revision, action: 'instruction', note: request.note }); assert.equal(actor, 'local')
  }
  assert.equal((await host.post({ ...request, revision: '22222222-1111-4111-8111-111111111111' })).status, 409)
  for (const patch of [{ sessionId: '' }, { sessionId: 'bad' }, { sessionBackend: undefined }, { sessionBackend: 'host' },
    { worktree: '' }, { branch: 'main' }, ...[join(root, 'missing'), join(worktree, '.git'), root, foreign].map(dir => ({ worktree: dir, reviewTarget: { ...base.reviewTarget, dir } })),
    { reviewTarget: null }, { reviewTarget: { ...base.reviewTarget, number: 4 } }, { reviewTarget: { ...base.reviewTarget, repo: 'other/app' } },
    { revision: '' }, { revision: 'invalid' }, { mergeIntent: {} }, { mergeReceipt: {} },
    ...['done', 'queued', 'working', 'unknown'].map(phase => ({ phase }))]) {
    set(patch); assert.equal(!!(await row()).review?.canInstruct, false, JSON.stringify(patch)); assert.equal((await host.post(request)).status, 409)
  }
  set({}); agents.set(sessionId, { status: 'running', session: { header: { cwd: worktree } } })
  assert.equal(!!(await row()).review?.canInstruct, false); assert.equal((await host.post(request)).status, 409)
  agents.clear(); engine.queue.active.add(`${repo}#${number}`)
  assert.equal(!!(await row()).review?.canInstruct, false); assert.equal((await host.post(request)).status, 409)
  engine.queue.active.clear(); engine.queue.pending.push({ key: `${repo}#${number}` })
  assert.equal(!!(await row()).review?.canInstruct, false); assert.equal((await host.post(request)).status, 409)
  engine.queue.pending.length = 0; engine.config.sessionBackend = 'host'
  assert.equal(!!(await row()).review?.canInstruct, false); assert.equal((await host.post(request)).status, 409)
  engine.config.sessionBackend = 'cli'; engine.config.repos[0].enabled = false
  assert.equal(!!(await row()).review?.canInstruct, false); assert.equal((await host.post(request)).status, 409)
  assert.equal(executor.mock.callCount(), 3, 'stale instructions never reach the queue')

  cfg.enabled = true
  const evidence = { repo, branch, baseBranch: cfg.baseBranch, headSha, commitsAhead: 1 }
  const waiting = { phase: 'needs-decision', review: evidence }
  set(waiting); assert.equal((await row()).review.canInstruct, true)
  const pins = { headSha, baseSha: 'a'.repeat(40) }
  await ok(host, { ...request, ...pins })
  assert.deepEqual(executor.mock.calls.at(-1).arguments[1], { number, revision, action: 'instruction', note: request.note, ...pins })
  const { note, ...diff } = { ...request, action: 'diff' }
  for (const action of [request, diff]) {
    for (const patch of [{ revision: 'stale' }, { workspacePath: '/other' }, { phase: 'queued' }, { mergeIntent: {} }, { mergeReceipt: {} }]) {
      set({ ...waiting, ...patch }); assert.equal((await host.post(action)).status, 409)
    }
    set(waiting); agents.set(sessionId, { status: 'running', session: { header: { cwd: worktree } } }); assert.equal((await host.post(action)).status, 409); agents.clear()
    assert.equal((await host.post(action, { headers: { 'x-dk-chronos': '' } })).status, 403)
  }
  set({ ...waiting, sessionId: '' }); assert.equal((await host.post(request)).status, 409)
  set({ ...waiting, review: { ...evidence, commitsAhead: 0 } }); assert.equal((await host.post(diff)).status, 409)
  assert.equal((await ok(host, request)).action, 'instruction', 'a question can be answered before any commit exists')
  const url = '/api/dk-dsh-chronos/chat-approval', binding = { repo, number, revision, target: cfg.baseBranch }
  assert.deepEqual(await ok(host, { action: 'context', sessionId }, { url }), { binding })
  const chat = { action: 'instruction', sessionId, repo, number, revision, text: '  先解释，再等我回复。  ' }
  assert.deepEqual(await ok(host, chat, { url }), { ok: true, action: 'instruction', number })
  assert.equal(executor.mock.calls.at(-1).arguments[1].note, chat.text)
  for (const text of ['', ' ', 'x'.repeat(2001), null]) assert.equal((await host.post({ ...chat, text }, { url })).status, 400)
  assert.equal((await host.post({ ...chat, action: 'approve' }, { url })).status, 400)
  set(waiting); host.entry.options.config.repos = []
  for (const action of [request, diff]) assert.equal((await host.post(action)).status, 404, 'recently removed repository')
})

test('unreadable issue state returns 503 rather than a successful empty page or private details', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-pages-bad-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'state.json'), 'private invalid state')
  const host = fixture({ storageDir: dir, repos: [{ ...addValue, enabled: false }] }, { apply: (await loadHost()).apply })
  for (const fields of [{ repo: addValue.repo }, { repo: addValue.repo, phases: ['done'] }, { repo: null, phases: ['failed'] }]) {
    const response = await host.post({ action: 'issues', page: 1, ...fields })
    assert.equal(response.status, 503); assert.deepEqual(Object.keys(response.body), ['error'])
    assert.doesNotMatch(response.body.error, /private|chronos-pages-bad/)
  }
  assert.equal((await host.post({ action: 'issues', repo: 'team/removed', page: 1 })).status, 404)
  assert.equal((await ok(host, { action: 'list' })).repos[0].repo, addValue.repo)
})

test('idle configuration keeps management available without starting a watcher', async () => {
  const { apply } = await loadHost()
  for (const raw of [{}, { repos: [{ ...addValue, enabled: false }] }]) {
    const host = fixture(raw, { apply }); assert.equal(host.effects, 0); assert.equal(host.mounted, true)
    const list = await ok(host, { action: 'list' }); assert.equal(list.repos.length, raw.repos?.length ?? 0)
    assert.deepEqual(list.executionMode, missingCatalog())
    assert.equal((await host.post({ action: 'instruction', repo: addValue.repo, number: 3, revision: '11111111-1111-4111-8111-111111111111', note: 'explain' })).status, 503)
  }
  for (const missing of ['connection', 'connection.authentication', 'webServer', 'configEditor']) {
    const host = fixture({ repos: [addValue] }, { apply, missing }); assert.equal(host.mounted, false, missing)
    assert.equal(host.effects, 1, `headless watcher with no ${missing}`)
  }
})
