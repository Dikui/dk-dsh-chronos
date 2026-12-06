// small/spec — workspace-scoped issue review. Fake host membership and issue store;
// no profile, network, or credential. Exercise the actual local-owner HTTP boundary.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerReviews } from '../lib/reviews.js'
import { StateStore } from '../lib/state.js'

const revision = '11111111-1111-4111-8111-111111111111'
const note = '  暂不合入。\n补齐测试通过后再处理。  '
const act = { sessionId: 'ordinary', repo: 'team/app', action: 'instruction', revision, number: 1, note }

test('workspace instructions cannot cross workspaces, bypass owner admission, or replay another revision', async t => {
  const f = fixture(t); f.add(1, {}); f.add(2, { mergeIntent: {} })
  for (const [extra, status] of [[{ number: 2 },409],[{ sessionId:'other' },404],[{ revision:'21111111-1111-4111-8111-111111111111' },409],[{ actor:'owner' },400]]) {
    assert.equal((await f.post({ ...act, ...extra })).status,status)
  }
  assert.equal((await f.post(act, { origin:'http://foreign.invalid' })).status,403)
  assert.equal(f.calls.length,0); assert.deepEqual(await f.post(act),{ status:200,data:{ok:true,action:'instruction',number:1} })
  assert.deepEqual(f.calls, [['team/app',{ number:1,action:'instruction',revision,note },'local']])
  f.offline(); const { data } = await f.post({ sessionId:act.sessionId,action:'list' })
  assert.equal(data.pending.length,2); assert.ok(data.pending.every(r => r.canInstruct === false))
  assert.equal((await f.post(act)).status,503)
})

test('pending and failed workspace cards admit whole instructions only for resumable review sessions', async t => {
  const f = fixture(t)
  for (const phase of ['failed','awaiting-approval','needs-decision']) {
    f.add(1,{ phase,result:{decisionReason:'Keep the old API?'} })
    const {data:{pending:[row]}} = await f.post({ action:'list',sessionId:'ordinary' })
    assert.equal(row.canInstruct,true); assert.ok(row.reasons.includes('Keep the old API?'))
    for (const invalid of ['', '   ', 'x'.repeat(2001)]) assert.equal((await f.post({...act,note:invalid})).status,400)
    assert.equal((await f.post(act)).status,200)
  }
  assert.equal(f.calls.length,3); f.add(1,{ sessionId:'' }); assert.equal((await f.post(act)).status,409)
})

test('removed workspace commands cannot bypass the single instruction action', async t => {
  const f = fixture(t); f.add(1,{})
  for (const action of ['approve','retry','continue','remote-approve','remote-continue']) assert.equal((await f.post({...act,action})).status,400)
  assert.equal(f.calls.length,0)
})

// small/regression: a pre-admission ref conflict is public, not the underlying command or diagnostics.
test('only the known remote mismatch is exposed by the workspace owner route', async t => {
  const f = fixture(t); f.add(1,{})
  const request = act
  for (const [status,code,expected] of [[409,'REMOTE_FIX_CONFLICT','REMOTE_FIX_CONFLICT'],[409,'private-detail',undefined],[503,'REMOTE_FIX_CONFLICT',undefined]]) {
    f.engine.reviewAction = async () => { throw Object.assign(new Error('private diagnostic'),{status,code}) }
    const res = await f.post(request); assert.equal(res.status,status); assert.equal(res.data.code,expected)
    assert.doesNotMatch(JSON.stringify(res.data),/private/)
  }
})

// Chronos #1 [small/spec]: review the attempt, not the current repository preference.
test('review cards distinguish requested, confirmed and unverified models without projecting arbitrary state', async t => {
  const f = fixture(t), requested = { provider: 'studio', model: 'chat' }, confirmed = { ...requested, reasoningEffort: 'high' }
  f.add(1, { requestedModel: requested, confirmedModel: confirmed })
  f.add(2, { requestedModel: requested, confirmedModel: { ...confirmed, extra: 'private' } })
  f.add(3, {})
  const { data: { pending } } = await f.post({ sessionId: 'ordinary', action: 'list' })
  assert.deepEqual(pending.map(r => [r.requestedModel, r.confirmedModel]), [[null, null], [requested, null], [requested, confirmed]])
  assert.doesNotMatch(JSON.stringify(pending), /private/)
})

function fixture(t) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-reviews-')))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const peer = { principal: { kind: 'owner' } }
  let handler
  const web = { connection: { browserPeer: peer, admit: () => ({ peer }), allowsRemoteAuthorities: false },
    webServer: { host: '127.0.0.1', port: 4500, protocol: 'http:' },
    workspaceRegistry: { list: () => [{ path, sessionIds: ['ordinary', 'issue-session'] }, { path: '/different', sessionIds: ['other'] }] },
    on: (event, fn) => { assert.equal(event, 'connection/request'); handler = fn } }
  const repo = { repo: 'team/app', owner: 'team', name: 'app', path, baseBranch:'main', remote:'origin', mergeMode:'direct', enabled: true }, state = new StateStore(path)
  const queue = { active: new Set(), pending: [] }
  const calls = [], engine = { config: { worktreeRoot: path, sessionBackend: 'cli' }, state, queue, reviewAction: async (cfg, body, actor) => { calls.push([cfg.repo, body, actor]); return { ok: true } } }
  let live = engine
  registerReviews({ fiber:{entry:{options:{config:{repos:[repo]}}}}, inject: (deps, mount) => { assert.ok(deps.every(k => web[k])); mount(web) } }, { repos: [repo], storageDir: path }, () => live)
  async function post(body, headers = {}) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: '/api/dk-dsh-chronos/reviews',
      socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:4500', 'content-type': 'application/json', 'x-dk-chronos': '1', ...headers } })
    const out = {}; await handler(req, { writeHead: status => { out.status = status }, end: body => { out.data = JSON.parse(body) } }, assert.fail)
    return out
  }
  const add = (number, fields) => {
    const branch = `fix/issue-${number}`, dir = join(path, 'team__app', `issue-${number}`)
    mkdirSync(dir, {recursive:true}); writeFileSync(join(dir,'.git'), 'fixture')
    state.putIssue(repo.repo, number, { title:`Issue ${number}`, workspacePath:path, phase:'needs-decision', revision,
      sessionBackend:'cli',sessionId:'session-11111111-2222-3333-4444-555555555555',worktree:dir,branch,
      reviewTarget:{repo:repo.repo,number,dir,checkout:path,branch,baseBranch:repo.baseBranch,remote:repo.remote,mergeMode:repo.mergeMode},
      reasons:['owner decision'],result:{testsPassed:true, summary:'Repaired parser'},
      ...fields, review:{repo:repo.repo,branch,baseBranch:'main',headSha:'a'.repeat(40),commitsAhead:1,verification:{status:'not-run'},...fields.review} })
  }
  return { add, post, peer, calls, repo, queue, engine, offline: () => { live = undefined } }
}

test('a review being retried stays visible from queue to completion without stale approval actions', async t => {
  const f = fixture(t); f.add(1, { phase: 'awaiting-approval' })
  const list = async () => (await f.post({ sessionId: 'ordinary', action: 'list' })).data
  f.queue.pending.push({ key: 'team/app#1' })
  let view = await list()
  assert.equal(view.pending.length, 0, 'queued work no longer needs approval')
  assert.equal(view.active[0].phase, 'queued')
  f.queue.pending.pop(); f.queue.active.add('team/app#1')
  for (const phase of ['awaiting-approval', 'working']) {
    f.add(1, { phase }); view = await list()
    assert.deepEqual(view.active.map(r => [r.number, r.phase]), [[1, 'working']]); assert.equal(view.pending.length, 0)
    assert.equal((await f.post(act)).status, 409)
  }
  f.queue.active.clear(); f.add(1, { phase: 'needs-decision' }); view = await list()
  assert.equal(view.active.length, 0); assert.equal(view.pending[0].phase, 'needs-decision'); assert.equal(f.calls.length, 0)
})

test('ordinary and issue sessions see only evidence belonging to their original workspace', async t => {
  const f = fixture(t)
  f.add(1, { phase: 'awaiting-approval', privateField: 'private-value' }); f.add(2, { phase: 'done' })
  f.add(3, { phase: 'failed', mergeReceipt: { trigger: 'auto', method: 'direct', baseBranch: 'main', at: '2026-10-01T00:00:00Z', verification: { status: 'passed', command: 'npm test' }, headSha: 'a'.repeat(40), sha: 'b'.repeat(40) } })
  f.add(4, { workspacePath: '/moved' }); f.add(5, { workspacePath: undefined })
  f.add(8, { error: 'private-error', reviewFailure: '候选提交复测失败。', mergeVerification: { status: 'failed', headSha: 'd'.repeat(40) } })
  const receipt = { trigger: 'manual', method: 'pr', actor: 'maintainer', baseBranch: 'main', at: '2026-11-01T00:00:00Z', sha: 'b'.repeat(40), prNumber: 21 }
  f.add(6, { mergeReceipt: { ...receipt, prUrl: 'https://github.com/team/app/pull/21' } }); f.add(7, { review: { prNumber: 21, prUrl: 'https://example.test/team/app/pull/21' } })
  for (const sessionId of ['ordinary', 'issue-session']) {
    const { data, status } = await f.post({ sessionId, action: 'list' }); assert.equal(status, 200)
    assert.deepEqual(data.pending.map(r => r.number), [8, 7, 1]); const [failed, pr, waiting] = data.pending
    assert.ok(failed.reasons.includes('候选提交复测失败。')); assert.equal(failed.verificationSha, 'd'.repeat(40)); assert.equal(failed.headSha, 'a'.repeat(40)); assert.doesNotMatch(JSON.stringify(data), /private-error/)
    assert.equal(pr.prUrl, ''); assert.equal(waiting.agentTest, 'passed'); assert.equal(waiting.verification, 'not-run')
    assert.deepEqual(data.merged.map(r => r.number), [6, 3]); assert.equal(data.merged[0].prUrl, 'https://github.com/team/app/pull/21'); assert.equal(data.merged[0].actor, 'maintainer'); assert.equal(data.merged[0].sha, 'b'.repeat(40)); assert.equal(data.merged[1].verification, 'passed'); assert.equal(data.merged[1].testCommand, 'npm test'); assert.doesNotMatch(JSON.stringify(data), /private-value/)
  }
  assert.deepEqual((await f.post({ sessionId: 'other', action: 'list' })).data, { tracked: false, active: [], pending: [], merged: [] })
})
