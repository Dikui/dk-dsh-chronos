// medium/regression: native Pstack dispatch avoids private background credentials without bypassing delivery gates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { functionalChange } from '../lib/functional-change.js'
import { createRepositoryIssueAction } from '../lib/issue-actions.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { matchesSolverPolicy, newIssueBinding } from '../lib/pstack-dispatch.js'
import { buildIssuePage, buildStatus } from '../lib/status.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const repo = 'team/project', modelSelection = { provider: 'signed-in', model: 'fixture' }
const sessionRef = 'session-10000000-0000-4000-8000-000000000001'
const reviewerRef = 'session-10000000-0000-4000-8000-000000000002'
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args], { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()

function setup(t, run, settings = {}, executionMode = 'pstack') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-native-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'checkout'), remote = join(root, 'remote')
  git(root, 'init', '--bare', '-b', 'main', remote); git(root, 'clone', remote, path)
  writeFileSync(join(path, 'source.txt'), 'initial'); git(path, 'add', 'source.txt'); git(path, 'commit', '-m', 'initial'); git(path, 'push', 'origin', 'main')
  const github = new FakeGitHub(); github.getRepo = async () => ({ owner: github.owner, clone_url: remote }); github.checkRuns = async () => []
  github.openIssue(1, { title: 'Correct the result', body: '## Plan\nFix the result.\n## Acceptance\n- The result is corrected.' })
  const config = normalizeConfig({ storageDir: join(root, 'state'), executionMode, startFrom:'all-open', repos:[{ repo, path, modelSelection, mergeMode:'branch', testCommand:'test -f source.txt', ...settings }] })
  const state = new StateStore(config.storageDir), queue = new JobQueue(), calls = []
  const e = new Chronos({
    config, github, git:new Git(), state, queue, now:() => new Date(github.clock), logger:{ info(){},warn(){},error(){} },
    pstackHostSession:{ status:async () => ({ available:true, reason:'ready' }), run:async args => { calls.push(args.role); return run(args) } },
    invokeSolver:async () => assert.fail('native dispatch must not call a CLI solver'),
  })
  e.ensureGlobalEndpoint = async () => assert.fail('native dispatch must not prepare a background endpoint')
  const cycle = async () => { await e.pollAll(); await queue.onIdle() }
  const record = () => state.getIssue(repo, 1)
  return { e, cycle, record, path, remote, github, calls, state }
}

const candidate = JSON.stringify({ status:'candidate_ready', summary:'Corrected the result', classification:'bug', publicApiChanged:false, reproduction:{status:'reproduced',detail:'Wrong result'}, acceptanceEvidence:['Result fixed'] })

test('Pstack opens native worktree sessions and hands the sealed candidate to independent Chronos verification', async t => {
  const prompts = []
  const s = setup(t, async ({ cwd, modelSelection: requested, role, prompt, onSession, onExecution }) => {
    prompts.push(prompt)
    assert.notEqual(cwd, s.path)
    assert.equal(realpathSync(cwd), cwd)
    assert.deepEqual(requested, modelSelection)
    const ref = role === 'writer' ? sessionRef : reviewerRef
    await onSession({ sessionRef:ref, role })
    if (role === 'reviewer') {
      assert.match(prompt, /\+corrected/)
      assert.match(prompt, /Wrong result/); assert.match(prompt, /Result fixed/) // reviewer sees the unverified claims as well as the actual diff
      return { sessionRef:ref, text:'{"status":"passed","detail":"Reviewed the change"}' }
    }
    await onExecution({ sessionRef:ref, confirmedModel:modelSelection })
    assert.match(prompt, /The result is corrected/)
    assert.equal(s.record().sessionId, sessionRef)
    writeFileSync(join(cwd, 'source.txt'), 'corrected')
    return { sessionRef:ref, text:candidate, paths:new Set(['source.txt']) }
  })
  let verified
  s.e.verifySolverCommit = async args => { verified = args; return { ok:true, tail:'' } }
  await s.cycle()
  // Explicitly drain completion through the same polling boundary used by persisted issue rounds.
  await s.e.pstackHostBackend?.onIdle()
  await s.cycle()
  assert.deepEqual(s.calls, ['writer','reviewer'])
  for (const prompt of prompts) {
    assert.match(prompt, /using only the restricted Chronos tools/)
    assert.doesNotMatch(prompt, /Follow the installed Pstack workflow/)
  }
  const row = s.record()
  assert.equal(row.solverRoute, 'host')
  assert.equal(row.sessionId, sessionRef)
  const page = buildIssuePage({config:s.e.config,watcher:{engine:s.e}},repo,1)
  assert.equal(page.records[0].sessionId,sessionRef)
  assert.equal(row.phase, 'awaiting-approval')
  assert.equal(row.solverSnapshot.result.review.reviewerRef, reviewerRef)
  assert.equal(verified.headSha, row.solverSnapshot.result.headSha)
  assert.equal(git(s.remote, 'rev-parse', 'main'), row.solverTask.task.target.baseSha)
  assert.equal(readFileSync(join(s.path, 'source.txt'), 'utf8'), 'initial')
})

// Medium/spec: a native writer can report visible behavior without extending v1 or granting publication.
test('a native candidate seals its readable functional change outside the solver protocol', async t => {
  const brief = {before:'预约没有显示月份。', after:'每个预约都标出了月份。'}
  const s = setup(t, async ({cwd,role,prompt,onSession,onExecution}) => {
    const ref = role === 'writer' ? sessionRef : reviewerRef
    await onSession({sessionRef:ref,role})
    if (role === 'reviewer') {
      assert.ok(prompt.includes(brief.after)) // reviewer receives the claimed outcome as data
      return {sessionRef:ref,text:'{"status":"passed","detail":"Reviewed the outcome"}'}
    }
    await onExecution({sessionRef:ref,confirmedModel:modelSelection})
    writeFileSync(join(cwd,'source.txt'),'corrected')
    return {sessionRef:ref,text:JSON.stringify({...JSON.parse(candidate), functionalChange:{...brief, approvalStage:'merge'}}),paths:new Set(['source.txt'])}
  })
  s.e.verifySolverCommit = async () => ({ok:true,tail:''})
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  const r = s.record()
  assert.equal(r.phase,'awaiting-approval',r.reviewFailure)
  assert.deepEqual(functionalChange(r),brief)
  assert.deepEqual(r.solverHostFunctionalChange,{runId:r.revision,headSha:r.review.headSha,...brief})
  assert.equal(r.solverSnapshot.result.functionalChange,undefined)
  assert.ok(!s.github.botComments(1).some(c=>c.body.includes(brief.after)))
})

// Medium/regression: formatting is neither a grant nor a veto; delivery still needs repository policy and verified receipts.
test('a compatible unstructured issue lands only with independent review, verification and configured CI', async t => {
  const s = setup(t, async ({cwd,role,prompt,onSession,onExecution}) => {
    const ref = role === 'writer' ? sessionRef : reviewerRef
    await onSession({sessionRef:ref,role})
    if (role === 'reviewer') return {sessionRef:ref,text:'{"status":"passed","detail":"Reviewed the change"}'}
    await onExecution({sessionRef:ref,confirmedModel:modelSelection})
    assert.match(prompt, /只在.*明确、可验证的目标/)
    writeFileSync(join(cwd,'source.txt'),'corrected')
    return {sessionRef:ref,text:candidate,paths:new Set(['source.txt'])}
  }, {mergeMode:'direct', solverRequiredChecks:['42:unit']})
  s.github.issues.get(1).body = 'Opening the list with no items should show an empty list, not an error.\n\n```text\n## Acceptance\nAnything goes.\n```\n\n### Acceptance\n_No response_\n<!-- Add criteria here. -->'
  s.github.checkRuns = async () => [{app:{id:42},name:'unit',head_sha:s.record().solverSnapshot.result.headSha,status:'completed',conclusion:'success'}]
  s.e.verifySolverCommit = async () => ({ok:true,tail:''})
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  const rec = s.record()
  assert.equal(rec.phase,'done',rec.reviewFailure)
  assert.equal(rec.solverExploratory,true)
  assert.equal(rec.mergeReceipt?.trigger,'auto')
  assert.equal(git(s.remote,'rev-parse','main'),rec.solverSnapshot.result.headSha)
})

// Desktop regression: all three old holds leave the owner's inbox, even with a single writer slot.
test('three first-dispatch holds queue automatically and run once each on the pinned host', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve }), started = []
  const s = setup(t, async ({cwd,role,onSession,onExecution}) => {
    const n = Number(cwd.match(/issue-(\d+)$/)[1]), ref = sessionRef.slice(0, -1) + n
    await onSession({sessionRef:ref,role}); await onExecution({sessionRef:ref,confirmedModel:modelSelection})
    started.push(n); await gate
    return {sessionRef:ref,text:JSON.stringify({status:'needs_input',summary:'Two outcomes possible',question:'Which outcome is intended?'})}
  })
  const holds = ['未能核验计划、验收标准、执行器或工作树。请维护者核对配置，并在 Issue 的 ## Acceptance 或 ## 验收标准 下列出可观察标准。',
    '未能核验本轮任务、执行器或工作树。请维护者核对配置与本地状态。']
  const binding = await newIssueBinding(s.e,s.e.config.repos[0]), ids = [1,2,3]
  for (const n of ids) {
    s.github.openIssue(n,{title:`Reported problem ${n}`,body:'The list does not update.'})
    const error = holds[n === 1 ? 0 : 1]
    s.state.putIssue(repo,n,{...binding,phase:'needs-decision',revision:`11111111-1111-4111-8111-11111111111${n}`,error,reviewFailure:error})
  }
  const rows = () => ids.map(n => s.state.getIssue(repo,n))
  try {
    await s.cycle()
    assert.deepEqual(rows().map(r => r.phase), ['working','queued','queued'])
    assert.ok(rows().every(r => r.reviewRequested && r.solverEndpointPin === binding.solverEndpointPin))
  } finally { release(); await s.e.pstackHostBackend.onIdle() }
  for (let i = 0; i < ids.length; i++) { await s.cycle(); await s.e.pstackHostBackend.onIdle() }
  assert.deepEqual(started,ids)
  assert.ok(rows().every(r => r.phase === 'needs-decision' && r.solverSnapshot.result.status === 'needs_input'))
  assert.deepEqual(s.github.pulls,[])
})

test('the repository page can redispatch a pinned issue with no previous solver round, without granting landing', async t => {
  const s = setup(t, async ({cwd,role,onSession,onExecution}) => {
    const ref = role === 'writer' ? sessionRef : reviewerRef
    await onSession({sessionRef:ref,role})
    if (role === 'reviewer') return {sessionRef:ref,text:'{"status":"passed","detail":"Reviewed the change"}'}
    await onExecution({sessionRef:ref,confirmedModel:modelSelection})
    writeFileSync(join(cwd,'source.txt'),'corrected')
    return {sessionRef:ref,text:candidate,paths:new Set(['source.txt'])}
  }, {mergeMode:'direct', solverRequiredChecks:['42:unit']})
  s.e.verifySolverCommit = async () => ({ok:true,tail:''})
  s.github.checkRuns = async () => [{app:{id:42},name:'unit',head_sha:s.record().solverSnapshot.result.headSha,status:'completed',conclusion:'success'}]
  s.github.issues.get(1).body = '问题概述\n结果错误。\n\n期望结果\nThe result is corrected.'
  const config = s.e.config, cfg = config.repos[0], revision = '11111111-1111-4111-8111-111111111111'
  const base = git(s.remote,'rev-parse','main')
  await s.e.setupRepo(cfg)
  const binding = await newIssueBinding(s.e,cfg)
  s.state.putIssue(repo,1,{...binding,phase:'needs-decision',revision,reviewFailure:'Missing acceptance criteria (old version)'})
  // Mirror the old intake failure: only the issue and its executor pin existed.
  assert.equal(s.record().solverTask,undefined)
  const source = () => ({config,watcher:{engine:s.e}}), act = createRepositoryIssueAction(source)
  const rows = (...args) => buildIssuePage(source(),...args).records
  assert.equal(rows(repo,1)[0].canRedispatch,true)
  assert.equal(rows(null,1,['needs-decision','awaiting-approval'])[0].canRedispatch,true)
  const request = {action:'redispatch',repo,number:1,revision}, saved = () => config
  const savedRepo = patch => ({...config,repos:[{...cfg,...patch}]})
  await assert.rejects(act({...request,revision:'22222222-2222-4222-8222-222222222222'},saved),{status:409})
  await assert.rejects(act(request,() => savedRepo({enabled:false})),{status:409})
  await assert.rejects(act(request,() => savedRepo({testCommand:'different policy'})),{status:409})
  await assert.rejects(act(request,() => ({...config,worktreeRoot:join(config.storageDir,'moved')})),{status:409})
  await assert.rejects(act(request,saved,cfg.path),{status:409})
  await assert.rejects(s.e.reviewAction(cfg,request,'maintainer'),{status:400})
  let reads = 0
  await assert.rejects(act(request,() => ++reads === 1 ? config : savedRepo({enabled:false})),{status:409})
  await s.e.queue.onIdle()
  assert.deepEqual(s.calls,[])
  const first = act(request,saved)
  await assert.rejects(act(request,saved),{status:409})
  assert.deepEqual(await first,{ok:true,action:'redispatch',number:1})
  await s.e.pstackHostBackend.onIdle(); await s.cycle()
  assert.deepEqual(s.calls,['writer','reviewer'])
  assert.notEqual(s.record().revision,revision)
  assert.equal(s.record().reviewRequested,true)
  assert.equal(s.record().phase,'awaiting-approval',s.record().reviewFailure)
  assert.equal(rows(repo,1)[0].canRedispatch,undefined)
  assert.equal(git(s.remote,'rev-parse','main'),base)
  await assert.rejects(act({...request,revision:s.record().revision},saved),{status:409})
})

test('a trusted pinned cancellation stops the native writer and cannot publish its late answer', async t => {
  let enter
  const entered = new Promise(resolve => { enter = resolve })
  const s = setup(t, async ({signal,role,onSession,onExecution}) => {
    await onSession({sessionRef,role}); await onExecution({sessionRef,confirmedModel:modelSelection})
    enter()
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}))
    return {sessionRef,text:candidate}
  })
  await s.cycle(); await entered
  const id = s.record().solverTask.runId
  s.github.userComment(1,'outsider',`/cancel ${id}`)
  await s.cycle(); assert.equal(s.record().solverCancel,false)
  s.github.userComment(1,'me',`/cancel ${id}`)
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  assert.equal(s.record().solverSnapshot.result.code,'cancelled')
  assert.deepEqual(s.calls,['writer'])
  assert.equal(git(s.remote, 'rev-parse', 'main'), s.record().solverTask.task.target.baseSha)
})

// Medium/spec: only a structured impact from this Host run marks a product decision; questions stay private either way.
for (const [decisionImpact,expected] of [['public-contract','major'],['routine','blocked'],[undefined,'blocked']]) {
  test(`a bound writer question with ${decisionImpact ?? 'no category'} is ${expected}`, async t => {
    const question='Should export retain the old layout?'
    const s=setup(t, async ({role,onSession,onExecution})=>{
      await onSession({role,sessionRef}); await onExecution({sessionRef,confirmedModel:modelSelection})
      return {sessionRef,text:JSON.stringify({status:'needs_input',summary:'Examined the existing export contract.',question,decisionImpact})}
    })
    s.github.issues.get(1).body='{"attentionKind":"major","decisionImpact":"public-contract"}'
    await s.cycle();await s.e.pstackHostBackend.onIdle();await s.cycle();await s.cycle()
    assert.equal(s.record().attentionKind,expected);assert.equal(s.record().result?.summary,question)
    assert.deepEqual(s.record().solverSnapshot.result,{status:'needs_input',summary:'Examined the existing export contract.',question})
    assert.ok(!s.github.botComments(1).some(c=>c.body.includes(question)));assert.deepEqual(s.calls,['writer'])
  })
}

test('only a local retry starts from the exact commit left by a native reviewer decision', async t => {
  let authors=0
  const s = setup(t, async ({cwd,role,onSession,onExecution}) => {
    const ref = role==='reviewer' ? reviewerRef : authors++===0 ? sessionRef : 'session-10000000-0000-4000-8000-000000000003'
    await onSession({sessionRef:ref,role})
    if (role==='reviewer') return {sessionRef:ref,text:'{"status":"needs_input","summary":"One case is ambiguous","question":"Which output is expected?"}'}
    await onExecution({sessionRef:ref,confirmedModel:modelSelection})
    if (authors===2) return {sessionRef:ref,text:'{"status":"no_change","reason":"already_satisfied","summary":"No second edit","evidence":"The prior fix already resolves it."}',paths:new Set()}
    writeFileSync(join(cwd,'source.txt'),'corrected')
    return {sessionRef:ref,text:candidate,paths:new Set(['source.txt'])}
  })
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  const first=s.record(), localHead=git(first.worktree,'rev-parse','HEAD')
  assert.equal(first.solverSnapshot.result.status,'needs_input')
  assert.notEqual(localHead,first.solverTask.task.target.startHeadSha)
  s.github.userComment(1,'me','/retry throw away the corrected output'); await s.cycle()
  assert.equal(s.record().revision,first.revision); assert.deepEqual(s.calls,['writer','reviewer'])
  await s.e.reviewAction(s.e.config.repos[0],{action:'retry',number:1,revision:first.revision,note:'Keep the corrected output.'},'local')
  await s.e.queue.onIdle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  assert.equal(s.record().solverTask.task.target.startHeadSha,localHead)
  assert.equal(s.record().solverTask.task.followUp.parentRunId,first.revision)
  assert.equal(s.record().solverSnapshot.result.status,'no_change')
})

test('unavailable credentials for a new issue do not block cancelling an existing native run', async t => {
  let enter
  const entered = new Promise(resolve => { enter=resolve })
  const s = setup(t, async ({signal,role,onSession,onExecution}) => {
    await onSession({sessionRef,role}); await onExecution({sessionRef,confirmedModel:modelSelection}); enter()
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}))
    return {sessionRef,text:candidate}
  })
  t.after(() => s.e.stop())
  await s.cycle(); await entered
  s.github.openIssue(2,{title:'Next',body:'## Acceptance\n- Next case works.'})
  s.e.pstackHostSession.status=async () => ({available:false,reason:'model_unavailable'})
  s.github.userComment(2,'me','/retry take the next case')
  s.github.userComment(1,'me',`/cancel ${s.record().revision}`)
  await s.cycle(); assert.equal(s.record().solverCancel,true)
  assert.equal(s.state.getIssue(repo,2)?.phase,'queued')
  await s.e.pstackHostBackend.onIdle(); await s.cycle()
  assert.equal(s.record().solverSnapshot.result.code,'cancelled')
})

test('an accepted native run without its live owner is quarantined rather than replayed', async t => {
  const s = setup(t, async ({cwd}) => {
    if (cwd.endsWith('/issue-1')) throw Object.assign(Error('stop unconfirmed'),{stopUnconfirmed:true})
    // Availability of independent worktrees is separate from a quarantined writer.
    throw Error('fixture task finished')
  })
  await s.cycle(); await s.e.pstackHostBackend.onIdle()
  const request = s.record().solverTask
  assert.equal(s.record().solverHostSnapshot.state, 'accepted')
  const restarted = new Chronos({ ...s.e, queue:new JobQueue(), state:new StateStore(s.e.config.storageDir) })
  await restarted.pollAll(); await restarted.queue.onIdle()
  const current = restarted.state.getIssue(repo,1)
  assert.equal(current.solverQuarantined,true)
  assert.equal(current.solverTask.runId,request.runId)
  assert.deepEqual(s.calls,['writer'])
  s.github.openIssue(2,{title:'Independent issue',body:'## Acceptance\n- The next case passes.'})
  await restarted.pollAll(); await restarted.queue.onIdle(); await restarted.pstackHostBackend.onIdle()
  assert.ok(restarted.state.getIssue(repo,2)?.solverHostSnapshot)
  assert.deepEqual(s.calls,['writer','writer'])
})


test('new native issues pin the selected DSH preset through dispatch and review, without updating earlier issues', async t => {
  const presets = [], s = setup(t, async ({cwd,presetId,role,prompt,onSession,onExecution}) => {
    presets.push(presetId)
    assert.doesNotMatch(prompt, /Follow the installed Pstack workflow/)
    const ref = role === 'writer' ? sessionRef : reviewerRef
    await onSession({sessionRef:ref, role})
    if (role === 'reviewer') return {sessionRef:ref, text:'{"status":"passed","detail":"Reviewed the change"}'}
    await onExecution({sessionRef:ref, confirmedModel:modelSelection})
    writeFileSync(join(cwd,'source.txt'),'corrected')
    return {sessionRef:ref, text:candidate, paths:new Set(['source.txt'])}
  }, {}, 'preset:custom')
  const oldRepo = s.e.config.repos[0]
  s.e.pstackHostSession.status = async (model, id) => {
    assert.deepEqual(model, modelSelection); assert.equal(id, 'custom'); return {available:true}
  }
  const binding = await newIssueBinding(s.e, oldRepo)
  assert.equal(binding.agentPreset, 'custom')
  assert.equal(matchesSolverPolicy(oldRepo, binding), true)
  assert.equal(matchesSolverPolicy(oldRepo, {...binding, agentPreset:'cordis'}), false)
  assert.equal(matchesSolverPolicy(oldRepo, {...binding, agentPreset:undefined}), false)
  s.state.putIssue(repo, 1, { phase:'queued', ...binding })
  // Update the setting after intake. Existing issues must not use this new value.
  s.e.config.executionMode = 'legacy'
  assert.deepEqual(await newIssueBinding(s.e, oldRepo), {solver:'legacy'})
  s.e.verifySolverCommit = async () => ({ok:true, tail:''})
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  assert.deepEqual(presets, ['custom','custom'])
  assert.equal(s.record().agentPreset, 'custom')
  assert.equal(s.record().phase, 'awaiting-approval')
})

// Medium/regression: the Desktop Pstack incident hid detected issues behind dispatch readiness.
test('an unavailable DSH mode leaves every detected issue visible without launching work', async t => {
  const s = setup(t, assert.fail, {}, 'preset:gone')
  s.github.openIssue(2, {title:'Also detected'})
  s.e.pstackHostSession.status = async (model, id) => {
    assert.deepEqual(model, modelSelection); assert.equal(id, 'gone')
    return {available:false, reason:'preset_unavailable'}
  }
  await s.cycle()
  const source = {config:s.e.config, watcher:{engine:s.e}}
  const { records } = buildIssuePage(source, repo, 1)
  assert.deepEqual(records.map(r => [r.number, r.title, r.phase, r.dispatchWait]), [
    [2, 'Also detected', 'queued', 'preset_unavailable'], [1, 'Correct the result', 'queued', 'preset_unavailable'],
  ])
  const overview = buildStatus(source).repos[repo]
  assert.equal(overview.counts.queued, 2); assert.equal(overview.runningCount, 0)
  assert.ok(records.every(r => !r.sessionId && !r.review))
  assert.deepEqual(s.calls, []); assert.deepEqual(s.github.comments, [])
})

test('intake records the whole batch before the first mode check and shares its result', async t => {
  const s = setup(t, assert.fail)
  s.github.openIssue(2, {title:'Next issue'})
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  let probes = 0
  s.e.pstackHostSession.status = () => { probes++; entered.resolve(); return release.promise }
  const cycle = s.cycle()
  try {
    await entered.promise
    const saved = new StateStore(s.e.config.storageDir)
    const { records } = buildIssuePage({config:s.e.config, watcher:{engine:s.e}}, repo, 1)
    assert.deepEqual(records.map(({number, phase, dispatchWait}) => [number, phase, dispatchWait]), [[2, 'queued', 'checking'], [1, 'queued', 'checking']])
    assert.equal(saved.repo(repo).issuesSince, s.github.issues.get(2).updated_at)
    assert.deepEqual(s.calls, [])
  } finally {
    release.resolve({available:false, reason:'pstack_unavailable'})
    await cycle
  }
  assert.equal(probes, 1)
})

// Medium/regression: a waiting issue is durable even after the GitHub cursor advances.
test('waiting issues recover after restart without rediscovery or launching a closed issue', async t => {
  const presets = [], s = setup(t, async ({presetId, role, onSession, onExecution}) => {
    presets.push(presetId)
    await onSession({sessionRef, role}); await onExecution({sessionRef, confirmedModel:modelSelection})
    return {sessionRef, text:'{"status":"no_change","reason":"already_satisfied","summary":"No change","evidence":"The result is correct."}'}
  }, {}, 'preset:temporarily-missing')
  s.github.openIssue(2, {title:'Will close'})
  s.github.openIssue(3, {title:'Keeps the first issue behind the cursor', labels:['chronos:skip']})
  s.e.pstackHostSession.status = async () => ({available:false, reason:'preset_unavailable'})
  await s.cycle(); await s.e.stop()
  const saved = new StateStore(s.e.config.storageDir)
  assert.ok(saved.repo(repo).issuesSince > s.github.issues.get(1).updated_at)
  await s.github.closeIssue(repo, 2); s.github.issues.get(2).updated_at = s.github.tick()
  const next = new Chronos({ ...s.e, config:{...s.e.config, executionMode:'preset:ready'}, state:saved, queue:new JobQueue(),
    pstackHostSession:{...s.e.pstackHostSession, status:async (_model, id) => ({available:id === 'ready', reason:'preset_unavailable'})} })
  t.after(() => next.stop())
  await next.start(); await next.queue.onIdle(); await next.pstackHostBackend.onIdle()
  await next.pollAll(); await next.queue.onIdle()
  const { records } = buildIssuePage({config:next.config, watcher:{engine:next}}, repo, 1)
  assert.deepEqual(records.map(r => [r.number, r.phase, r.dispatchWait]).sort((a,b) => a[0]-b[0]), [[1,'done',undefined],[2,'done',undefined]])
  assert.deepEqual(presets,['ready'])
})
