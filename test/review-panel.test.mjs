// small/spec — workspace-scoped issue review. Fake host membership and issue store;
// no profile, network, or credential. Exercise the actual local-owner HTTP boundary.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newIssueBinding, routePolicyPin } from '../lib/pstack-dispatch.js'
import { normalizeConfig } from '../lib/config.js'
import { buildIssuePage } from '../lib/status.js'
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

// small/spec — issue-solver/v1 §6. Wire examples stand in for the finished backend run.
const vectors = JSON.parse(readFileSync(new URL('../docs/issue-solver/v1/vectors.json', import.meta.url))).cases
const solverSettings = { solver:'pstack', testCommand:'npm test', solverCommand:'/fixture/solver', solverConfigFile:'/fixture/solver.json' }
const headSha = 'b'.repeat(40), baseSha = 'a'.repeat(40)
function candidate(f, stage) {
  const { repo, path: checkout, baseBranch } = f.repo, number = 1, branch = 'fix/issue-1'
  const solverTask = structuredClone(vectors.find(c => c.name === '01-start').message)
  const solverSnapshot = structuredClone(vectors.find(c => c.name === '05-candidate').message)
  solverTask.runId = solverSnapshot.runId = revision
  Object.assign(solverTask.task.issue, { repo, number })
  Object.assign(solverTask.task.target, { checkout, worktree: join(checkout, 'team__app', 'issue-1'), baseBranch, branch })
  const publishedSha = stage === 'publish' ? '' : headSha
  return { solver: 'pstack', sessionBackend: 'pstack', sessionId: '', mergeIntent: null, mergeReceipt: null, solverCancel: false,
    solverPublishing: null, solverQuarantined: false, phase: 'awaiting-approval', solverTask, solverSnapshot,
    solverPublishHold: stage === 'publish' ? revision : null, solverPublishGrant: stage === 'merge' ? revision : null, publishedSha,
    review: { baseSha, headSha, publishedSha, verification: { status: 'passed', headSha, command: f.repo.testCommand } } }
}

// Simplified-flow panel [small/spec]: a completed investigation and an externally closed issue are not merge receipts.
test('workspace and repository views distinguish a sealed no-change outcome from a closed issue',async t=>{
  const f=fixture(t,solverSettings), seed=candidate(f,'publish')
  const result={status:'no_change',reason:'already_satisfied',summary:'The existing list refreshes.',evidence:'Observed the restored item.'}
  const snap={...seed.solverSnapshot,result}
  f.add(1,{...seed,workflowVersion:'simple-v1',solverRoute:'host',phase:'done',attempt:1,solverSnapshot:snap,solverHostSnapshot:snap,
    result:{summary:result.summary},solverNoChangeRun:revision,review:null,solverPublishHold:null})
  const page=()=>buildIssuePage({config:f.engine.config,watcher:{engine:f.engine}},f.repo.repo,1).records[0]
  const list=async()=>(await f.post({action:'list',sessionId:'ordinary'})).data
  const {completed,merged}=await list()
  assert.deepEqual(merged,[]); assert.equal(completed?.length,1)
  const summary=page().workflowSummary
  assert.deepEqual(summary,{state:'no-change',candidateSha:'',verification:'not-run',target:'main',mergedSha:'',attempt:1,approved:false})
  assert.deepEqual(completed[0],{repo:f.repo.repo,number:1,title:'Issue 1',phase:'done',summary:result.summary,workflowSummary:summary})
  f.engine.state.putIssue(f.repo.repo,1,{solverNoChangeRun:null,solverQuarantined:true}) // Externally closed after final local checks rejected the run.
  assert.equal((await list()).completed,undefined);assert.notEqual(page().workflowSummary?.state,'no-change')
  f.engine.state.putIssue(f.repo.repo,1,{solverNoChangeRun:revision,solverQuarantined:false})
  for(const solverSnapshot of [{...snap,runId:'older'},{...snap,result:{...result,reason:'cannot_reproduce'}},null]) {
    f.engine.state.putIssue(f.repo.repo,1,{solverSnapshot});assert.equal((await list()).completed,undefined);assert.equal(page().workflowSummary?.state,'unconfirmed')
  }
})

// Simplified-flow card [small/regression]: a valid-looking receipt from a different attempt must not populate the legacy merged list either.
test('an old receipt cannot present a simple-workflow card as merged on either surface',async t=>{
  const f=fixture(t,solverSettings), seed=candidate(f,'merge')
  const receipt={revision:'old-attempt',repo:f.repo.repo,number:1,workflowVersion:'simple-v1',trigger:'auto',method:'direct',headSha,baseSha,baseBranch:'main',sha:headSha,at:'2026-10-01T00:00:00Z'}
  f.add(1,{...seed,workflowVersion:'simple-v1',solverRoute:'host',phase:'done',solverHostSnapshot:seed.solverSnapshot,solverHostLocalHead:headSha,mergeReceipt:receipt})
  const list=async()=>(await f.post({action:'list',sessionId:'ordinary'})).data
  const page=()=>buildIssuePage({config:f.engine.config,watcher:{engine:f.engine}},f.repo.repo,1).records[0]
  for(const patch of [{revision:'old-attempt'},{revision,baseSha:headSha}]) {
    f.engine.state.putIssue(f.repo.repo,1,{mergeReceipt:{...receipt,...patch}})
    assert.deepEqual((await list()).merged,[]);assert.equal(page().merge,undefined)
  }
  f.engine.state.putIssue(f.repo.repo,1,{reviewTarget:null,mergeReceipt:receipt})
  assert.deepEqual((await list()).merged,[]);assert.equal(page().merge,undefined)
})

// Live card [small/regression]: initial verification can fail before the review envelope exists.
test('a first failed check without a reviewed commit keeps the issue history renderable', async t=>{
  const f=fixture(t,solverSettings), seed=candidate(f,'publish')
  f.add(1,{...seed,workflowVersion:'simple-v1',solverRoute:'host',phase:'failed',solverHostSnapshot:seed.solverSnapshot,
    solverHostLocalHead:headSha,solverLastVerification:{runId:revision,headSha,baseSha,status:'failed'}})
  f.engine.state.putIssue(f.repo.repo,1,{review:null})
  const row=buildIssuePage({config:f.engine.config,watcher:{engine:f.engine}},f.repo.repo,1).records[0]
  assert.equal(row.workflowSummary.verification,'failed');assert.equal(row.workflowSummary.candidateSha,headSha)
  assert.equal(row.review.headSha,'');assert.equal(row.review.verification,'not-run');assert.equal(row.review.verificationSha,'');assert.equal(row.review.canDiff,false)
  const [side]=(await f.post({action:'list',sessionId:'ordinary'})).data.pending
  assert.deepEqual(side.workflowSummary,row.workflowSummary);assert.equal(side.verification,'not-run');assert.equal(side.verificationSha,'')
})

// Live card [small/regression]: incomplete or moved evidence cannot revive old green review fields.
test('both owner views discard review evidence when the current target or run cannot be confirmed',async t=>{
  const f=fixture(t,solverSettings), seed=candidate(f,'publish'), original={...seed,workflowVersion:'simple-v1',solverRoute:'host',solverHostSnapshot:seed.solverSnapshot,solverHostLocalHead:headSha}
  for (const damage of ['run','target','pins']) {
    f.repo.baseBranch='main';const row=structuredClone(original); f.add(1,row)
    if (damage==='run') f.engine.state.putIssue(f.repo.repo,1,{revision:'old-attempt'})
    if (damage==='target') f.repo.baseBranch='release' // admin changed the target after the freeze
    if (damage==='pins') {
      delete row.solverTask.task.target.baseSha; delete row.solverSnapshot.baseSha; delete row.review.baseSha
      f.engine.state.putIssue(f.repo.repo,1,{solverTask:row.solverTask,solverSnapshot:row.solverSnapshot,solverHostSnapshot:row.solverSnapshot})
    }
    const main=buildIssuePage({config:f.engine.config,watcher:{engine:f.engine}},f.repo.repo,1).records[0]
    const [side]=(await f.post({action:'list',sessionId:'ordinary'})).data.pending
    for (const card of [main,side]) {
      assert.equal(card.workflowSummary?.state,'unconfirmed',damage); assert.equal(card.workflowSummary.candidateSha,'')
      assert.notEqual((card.review ?? card).verification,'passed');assert.equal((card.review ?? card).approvalStage,undefined)
    }
  }
})

// Global execution mode, small/regression. Neither changing the global default nor
// editing a different repository grants a new approval path for a sealed candidate.
test('managed Pstack candidate remains reviewable without a per-repository solver setting',async t=>{
  const f=fixture(t,{testCommand:'npm test'}); f.engine.supportsPinnedSolverApproval=true
  f.add(1,{...candidate(f,'merge'),solverRoute:'managed',solverPolicyPin:routePolicyPin(f.repo,'managed'),solverEndpointPin:'a'.repeat(64)})
  const req={...act,action:'approve-merge',baseSha,headSha}; delete req.note
  const {data:{pending:[row]}}=await f.post({action:'list',sessionId:'ordinary'})
  assert.equal(row.approvalStage,'merge'); assert.equal((await f.post(req)).status,200)
  // A retired administrator endpoint cannot become a managed endpoint implicitly.
  f.add(1,{...candidate(f,'merge'),solverRoute:'repository'}); assert.equal((await f.post(req)).status,409)
})

test('a workspace owner can approve publication and landing only as distinct pinned decisions', async t => {
  const f = fixture(t,{...solverSettings}); f.engine.supportsPinnedSolverApproval = true
  for (const stage of ['publish', 'merge']) {
    f.add(1, candidate(f, stage))
    const { data: { pending: [row] } } = await f.post({ action: 'list', sessionId: 'ordinary' })
    assert.equal(row.approvalStage, stage); assert.equal(row.baseSha, baseSha); assert.equal(row.headSha, headSha); assert.equal(row.canInstruct, false)
    const body = { repo: f.repo.repo, number: 1, sessionId: 'ordinary', revision, headSha, baseSha, action: `approve-${stage}` }
    assert.equal((await f.post({ ...body, action: stage === 'publish' ? 'approve-merge' : 'approve-publish' })).status, 409)
    assert.deepEqual(await f.post(body), { status: 200, data: { ok: true, action: `approve-${stage}`, number: 1 } })
    assert.deepEqual(f.calls.at(-1), [f.repo.repo, { action: 'approve', number: 1, revision, headSha, baseSha, stage }, 'local'])
  }
  assert.equal(f.calls.length, 2)
})

// Functional review [small/regression]: read-only workspace history is not an alternate approval channel.
test('an offline workspace retains the product summary but offers no approval', async t => {
  const f=fixture(t,solverSettings), rec=candidate(f,'publish'); f.engine.supportsPinnedSolverApproval=true
  rec.solverTask.task.issue.body='## Actual behavior\nThe date is missing.\n\n## Expected behavior\nThe date should be visible.'
  f.add(1,rec)
  const list=async()=>(await f.post({action:'list',sessionId:'ordinary'})).data.pending[0]
  const online=await list();assert.equal(online.approvalStage,'publish');assert.match(online.functionalChange.expected,/date should be visible/)
  f.offline();const offline=await list();assert.deepEqual(offline.functionalChange,online.functionalChange);assert.equal(offline.unavailableReason,'stopped');assert.equal(offline.approvalStage,undefined)
})

test('a paused CLI product decision reports the unavailable watcher, without granting an action', async t => {
  const f=fixture(t);f.add(1,{phase:'needs-decision',attentionKind:'major'});f.offline()
  const {data:{pending:[row]}}=await f.post({action:'list',sessionId:'ordinary'})
  assert.equal(row.unavailableReason,'stopped');assert.equal(row.canInstruct,false);assert.equal(row.approvalStage,undefined)
})

test('a sealed solver question can be answered in the plugin without a candidate to approve', async t => {
  const f=fixture(t,solverSettings);f.engine.supportsPinnedSolverApproval=true
  const record=candidate(f,'publish'), snapshot={...record.solverSnapshot,result:{status:'needs_input',question:'Keep the old date format?'}}
  const update=(patch={})=>f.add(1,{...record,phase:'needs-decision',solverPublishHold:null,review:{commitsAhead:0},solverSnapshot:snapshot,...patch})
  const list=async()=>(await f.post({action:'list',sessionId:'ordinary'})).data.pending[0]
  const request={...act,action:'request-changes',note:'Keep the old format.'};update()
  const row=await list();assert.equal(row.canRequestChanges,true);assert.equal(row.approvalStage,undefined);assert.equal(row.solverWait,'needs-input')
  assert.equal((await f.post(request)).status,200);assert.deepEqual(f.calls[0],[act.repo,{action:'retry',revision,number:1,note:request.note},'local'])
  update({phase:'failed',solverStash:{ref:'stash@{0}',sha:'a'.repeat(40)},solverSnapshot:{...snapshot,result:{status:'failed',retryable:false,code:'session_unavailable'}}})
  const failedRow=await list();assert.equal(failedRow.canRequestChanges,true);assert.equal(failedRow.solverStash.ref,'stash@{0}');assert.equal((await f.post(request)).status,200)
  assert.deepEqual(f.calls[1],[act.repo,{action:'retry',revision,number:1,note:request.note},'local'])
  update({phase:'failed',solverSnapshot:{...snapshot,result:{status:'failed',retryable:false,code:'review_blocked'}}})
  assert.equal((await list()).canRequestChanges,undefined);assert.equal((await f.post(request)).status,409)
  update({solverQuarantined:true});assert.equal((await f.post(request)).status,409);assert.equal(f.calls.length,2)
})

// The workspace route, not just the client, must distinguish a retry from a review instruction.
test('a workspace can retry only its own sealed failed revision, without a note or approval pins', async t => {
  const f = fixture(t, { mergeMode:'pr', testCommand:'npm test' }), { engine } = f
  engine.supportsPinnedSolverApproval = true; engine.pstackHostBackend = { hasActive:() => false }; engine.pstackHostSession = { status:async () => ({available:true}) }
  const binding = await newIssueBinding(engine, f.repo), record = candidate(f, 'publish')
  const snapshot = { ...record.solverSnapshot, result:{status:'failed',code:'session_unavailable',summary:'Session ended',retryable:false} }
  f.add(1, {...record,...binding,phase:'failed',solverBinding:binding.solverEndpointPin,solverSnapshot:snapshot,solverHostSnapshot:snapshot,solverHostFinishedAt:1,solverPublishHold:null})
  engine.state.putIssue(f.repo.repo,1,{review:null})
  const req = {sessionId:'ordinary',action:'retry-failed',repo:f.repo.repo,number:1,revision}
  assert.equal((await f.post({action:'list',sessionId:'ordinary'})).data.pending[0].canRetryFailed,true)
  for (const [patch,status] of [[{sessionId:'other'},404],[{revision:'21111111-1111-4111-8111-111111111111'},409],[{note:'approve'},400],[{headSha,baseSha},400]]) {
    assert.equal((await f.post({...req,...patch})).status,status)
  }
  assert.equal((await f.post(req, {origin:'http://foreign.invalid'})).status,403)
  assert.equal((await f.post(req)).status,200)
  assert.deepEqual(f.calls,[[f.repo.repo,{action:'retry-failed',number:1,revision},'local']])
})

test('a stale or uncertain Pstack decision cannot acquire merge, chat, or remote authority', async t => {
  const f = fixture(t,{...solverSettings, solverRequiredChecks:['42:test']}); f.engine.supportsPinnedSolverApproval = true
  const good = candidate(f, 'merge'), ci = { runId: revision, baseSha, headSha, status: 'passed' }
  const req = { action: 'approve-merge', repo: f.repo.repo, number: 1, sessionId: 'ordinary', revision, headSha, baseSha }
  f.add(1, { ...good, solverCi: ci })
  for (const [patch, status] of [[{ sessionId: 'other' }, 404], [{ headSha: baseSha }, 409], [{ baseSha: headSha }, 409], [{ revision: '21111111-1111-4111-8111-111111111111' }, 409],
    [{ headSha: undefined }, 400], [{ baseSha: undefined }, 400], [{ headSha: 'HEAD' }, 400], [{ actor: 'local' }, 400], [{ note: 'approve' }, 400]]) {
    assert.equal((await f.post({ ...req, ...patch })).status, status)
  }
  assert.equal((await f.post(req, { 'x-forwarded-for': '127.0.0.1' })).status, 403)
  for (const patch of [{ solver: 'cli' }, { solverSnapshot: { ...good.solverSnapshot, runId: 'retired' } }, { review: { ...good.review, headSha: baseSha } },
    { solverCi: undefined }, { solverCi: { ...ci, status: 'pending' } }, { solverCi: { ...ci, headSha: baseSha } }, { solverCi: { ...ci, baseSha: headSha } },
    { solverCi: { ...ci, runId: 'retired' } }, { mergeIntent: {} }, { mergeReceipt: {} }, { phase: 'needs-decision' }, { solverCancel: true }, { solverQuarantined: true }, { solverPublishing: headSha }]) {
    f.add(1, { ...good, solverCi: ci, ...patch }); assert.equal((await f.post(req)).status, 409, JSON.stringify(patch))
  }
  f.add(1, { ...good, sessionBackend: 'cli', sessionId: 'session-11111111-2222-3333-4444-555555555555' })
  assert.equal((await f.post(act)).status, 409, 'a stale CLI identity must not turn a solver run into a resumable chat')
  f.add(1, { ...good, solverCi: ci }); f.engine.supportsPinnedSolverApproval = false
  assert.equal((await f.post(req)).status, 409, 'an older engine cannot fall back to its generic approval path')
  assert.equal(f.calls.length, 0)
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

test('workspace cards distinguish waiting for CI from a backend question without exposing a solver session', async t => {
  const f = fixture(t,solverSettings)
  const c = candidate(f, 'merge'), result = { status:'needs_input', summary:'Decision needed', question:'Which date format should be retained?' }
  f.add(1, { ...c, phase:'awaiting-ci' })
  f.add(2, { solver:'pstack', sessionBackend:'pstack', phase:'needs-decision', solverTask:{ runId: revision },
    solverSnapshot:{ ...c.solverSnapshot, result }, result:{ summary:'Decision needed' } })
  const { data: { active: [ci], pending: [waiting] } } = await f.post({ action:'list', sessionId:'ordinary' })
  assert.equal(ci.solverWait, 'awaiting-ci'); assert.equal(ci.approvalStage, undefined)
  assert.equal(waiting.solverWait, 'needs-input'); assert.equal(waiting.reasons[0], result.question)
  assert.equal(waiting.canInstruct, false); assert.equal(waiting.approvalStage, undefined)
  assert.doesNotMatch(JSON.stringify([ci, waiting]), /session-author-1|solverSnapshot/)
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

function fixture(t, overrides = {}) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-reviews-')))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const peer = { principal: { kind: 'owner' } }
  let handler
  const web = { connection: { browserPeer: peer, admit: () => ({ peer }), allowsRemoteAuthorities: false },
    'connection.authentication': {},
    webServer: { host: '127.0.0.1', port: 4500, protocol: 'http:' },
    workspaceRegistry: { list: () => [{ path, sessionIds: ['ordinary', 'issue-session'] }, { path: '/different', sessionIds: ['other'] }] },
    on: (event, fn) => { assert.equal(event, 'connection/request'); handler = fn } }
  const raw = { storageDir:path, worktreeRoot:path, repos:[{ repo:'team/app', path, modelSelection:{ provider:'studio', model:'chat' }, ...overrides }] }
  const config = normalizeConfig(raw), repo = config.repos[0], state = new StateStore(path)
  const queue = { active: new Set(), pending: [] }
  const calls = [], engine = { config, state, queue, reviewAction: async (cfg, body, actor, check) => {
    if (check) assert.equal(check(state.getIssue(cfg.repo,body.number)),true)
    calls.push([cfg.repo, body, actor]); return { ok: true }
  } }
  let live = engine
  registerReviews({ fiber:{entry:{options:{config:raw}}}, inject: (deps, mount) => { assert.ok(deps.every(k => web[k])); mount(web) } }, config, () => live)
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
  return { add, post, peer, calls, repo, queue, engine, web, path, offline: () => { live = undefined } }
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

test('0.4 workspace review access resolves only the default environment main directory', async t => {
  const f = fixture(t); f.add(1, {})
  const calls = []
  const environments = {
    directories: { 'env-main': f.path, 'env-other': '/different' },
    mainDirectory(id) { calls.push(id); return this.directories[id] },
  }
  f.web.workspaceRegistry = {
    list: () => [
      { id: 'ws-main', path: '/different', defaultEnvironmentId: 'env-main', sessionIds: ['ordinary', 'issue-session'] },
      { id: 'ws-other', path: f.path, defaultEnvironmentId: 'env-other', sessionIds: ['other'] },
    ],
    environments,
  }
  for (const sessionId of ['ordinary', 'issue-session']) {
    calls.length = 0
    const { status, data } = await f.post({ sessionId, action: 'list' })
    assert.equal(status, 200)
    assert.deepEqual(calls, ['env-main'])
    assert.equal(data.tracked, true); assert.deepEqual(data.pending.map(r => r.number), [1])
  }
  calls.length = 0
  assert.deepEqual((await f.post({ sessionId: 'other', action: 'list' })).data, { tracked: false, active: [], pending: [], merged: [] })
  assert.deepEqual(calls, ['env-other'])
  calls.length = 0
  assert.deepEqual(await f.post(act), { status: 200, data: { ok: true, action: 'instruction', number: 1 } })
  assert.deepEqual(calls, ['env-main'])
  assert.deepEqual(f.calls, [['team/app', { number: 1, action: 'instruction', revision, note }, 'local']])
})

test('0.4 workspace review access fails closed when workspace membership or its environment is unverifiable', async t => {
  const f = fixture(t); f.add(1, {})
  const cases = [
    ['missing environments', { list: () => [{ defaultEnvironmentId: 'env-main', sessionIds: ['ordinary'] }] }],
    ['missing mainDirectory', { list: () => [{ defaultEnvironmentId: 'env-main', sessionIds: ['ordinary'] }], environments: {} }],
    ['throwing mainDirectory', { list: () => [{ defaultEnvironmentId: 'env-main', sessionIds: ['ordinary'] }],
      environments: { mainDirectory() { throw new Error('ENVIRONMENT_UNKNOWN') } } }],
    ['non-string main directory', { list: () => [{ defaultEnvironmentId: 'env-main', sessionIds: ['ordinary'] }],
      environments: { mainDirectory: () => null } }],
    ['different main directory', { list: () => [{ path: f.path, defaultEnvironmentId: 'env-main', sessionIds: ['ordinary'] }],
      environments: { mainDirectory: () => '/different' } }],
    ['missing default environment', { list: () => [{ sessionIds: ['ordinary'] }],
      environments: { mainDirectory() { throw new Error('must not be called') } } }],
    ['ambiguous workspace membership', { list: () => [
      { defaultEnvironmentId: 'env-1', sessionIds: ['ordinary'] }, { defaultEnvironmentId: 'env-2', sessionIds: ['ordinary'] },
    ], environments: { mainDirectory: () => f.path } }],
  ]
  for (const [name, registry] of cases) {
    f.web.workspaceRegistry = registry
    assert.deepEqual((await f.post({ sessionId: 'ordinary', action: 'list' })).data,
      { tracked: false, active: [], pending: [], merged: [] }, name)
    assert.equal((await f.post(act)).status, 404, name)
    assert.equal(f.calls.length, 0, name)
  }
})
