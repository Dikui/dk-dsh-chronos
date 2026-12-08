// issue-solver/v1 §§3–7 [medium/spec]. Real linked worktree and fake remote; the only simulated worker boundary is invoke().
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { newIssueBinding } from '../lib/pstack-dispatch.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'
const repo = 'team/proj', model = {provider:'test',model:'small'}, protocol='issue-solver/v1'
const git = (cwd,...args) => execFileSync('git',['-c','user.name=fixture','-c','user.email=fixture@invalid',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
function setup(t, overrides={}, global={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'dispatch-'))); t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path=join(root,'checkout'),remote=join(root,'remote'),stateDir=join(root,'ledger'),solverConfigFile=join(root,'endpoint.json'); mkdirSync(stateDir)
  writeFileSync(solverConfigFile,JSON.stringify({providerId:'fixture', controlKey:'ab'.repeat(32),stateDir}),{mode:0o600})
  git(root,'init','--bare','-b','main',remote); git(root,'clone',remote,path); writeFileSync(join(path,'note'),'hello'); git(path,'add','note'); git(path,'commit','-m','baseline'); git(path,'push','origin','main')
  const gh=new FakeGitHub(); gh.getRepo=async()=>({ owner:gh.owner,clone_url:remote }); gh.openIssue(1,{title:'Parser output',body:'## Plan\nAdd an empty-input regression\n## Acceptance\n- Empty input yields no rows'})
  const config=normalizeConfig({storageDir:join(root,'chronos'), startFrom:'all-open', ...global, repos:[{repo,path,modelSelection:model,solver:'pstack',solverCommand:process.execPath,solverConfigFile,...overrides}]})
  // The CLI executor is no longer a selectable mode; this fixture opts into it after migration.
  if (global.executionMode === 'legacy') config.executionMode = 'legacy'
  const calls=[], observed=[],errors=[]; let request, response
  const snapshot=(state='accepted',revision=0,result)=>({protocol,kind:'snapshot',runId:request.runId,state,revision,baseSha:request.task.target.baseSha,startHeadSha:request.task.target.startHeadSha,execution:state==='accepted'?null:{sessionRef:'test-session',confirmedModel:model},...(result&&{result})})
  const managedLookups=[]
  // Stand-in for the separately shipped endpoint bootstrap; never create a new endpoint on recovery.
  function ensureGlobalEndpoint(cfg,r,{existingOnly}) {
    assert.equal(r,cfg.repos[0]); managedLookups.push(existingOnly)
    if (!existingOnly) mkdirSync(cfg.worktreeRoot,{recursive:true})
    return {solverCommand:process.execPath,solverConfigFile}
  }
  function engine() {
    const state=new StateStore(config.storageDir),queue=new JobQueue({onError:e=>errors.push(e.message)})
    const c=new Chronos({config,state,queue,git:new Git(),github:gh,logger:{warn(){},error(){},info(){}},now:()=>new Date(gh.clock),runSession:async()=>{errors.push('unexpected legacy CLI');throw Error()},invokeSolver:async req=>{
      calls.push(req); if(req.op==='start'){request=req; observed.push({saved:structuredClone(state.getIssue(repo,1)), comments:gh.botComments(1).map(c=>c.body)})}
      return response?response(req):snapshot()
    } }); c.ensureGlobalEndpoint=ensureGlobalEndpoint; c.pollSolverDeliveries=async()=>{}; c.deliverSolver=async()=>{errors.push('unexpected delivery')}; return c
  }
  const c=engine()
  // An older release could admit new work through a managed endpoint. Seed
  // that frozen record using the same endpoint/policy pin as a repository route.
  async function savedManagedIssue() {
    const row={...config.repos[0],solver:'pstack',solverCommand:process.execPath,solverConfigFile}
    const binding=await newIssueBinding({config:{...config,executionMode:undefined,repos:[row]},repos:()=>[row]},row)
    return c.state.putIssue(repo,1,{phase:'queued',...binding,solverRoute:'managed'})
  }
  return {c,config,gh,engine,calls,observed,errors,snapshot,managedLookups,remote,savedManagedIssue,change:f=>{response=f},get request(){return request},rec:(e=c)=>e.state.getIssue(repo,1),cycle:async(e=c)=>{await e.pollAll();await e.queue.onIdle()}}
}
const localRetry = (s, note) => s.c.reviewAction(s.config.repos[0], {action:'retry', number:1, revision:s.rec().revision, note}, 'local')
test('explicit Pstack without a native host waits instead of bootstrapping a legacy endpoint', async t => {
  for (const solver of ['legacy','pstack']) {
    const s=setup(t,{solver},{executionMode:'pstack'})
    await s.cycle()
    assert.equal(s.rec()?.dispatchWait,'host_unavailable')
    assert.deepEqual(s.managedLookups,[]); assert.deepEqual(s.calls,[]); assert.deepEqual(s.errors,[])
  }
})

test('new pstack work writes the exact plan to the Issue and persists a frozen start before invoking Helm',async t=>{
  const s=setup(t,{testCommand:'legacy shell only',solverChecks:[{id:'unit',argv:['node','--test']} ]}); await s.cycle()
  assert.deepEqual(s.errors,[]); assert.deepEqual(s.calls.map(x=>x.op),['start']); const [{saved,comments}]=s.observed
  assert.deepEqual(saved.solverTask,s.request); assert.equal(saved.solver,'pstack'); assert.equal(saved.phase,'working')
  assert.match(comments.join('\n'),/Add an empty-input regression/); assert.match(comments.join('\n'),/Empty input yields no rows/)
  assert.doesNotMatch(comments.join('\n'), /\/cancel|\/retry|\/approve/)
  assert.deepEqual(s.request.task.acceptance,['Empty input yields no rows']); assert.deepEqual(s.request.task.checks,[{id:'unit',argv:['node','--test']}]);assert.deepEqual(s.rec().solverSnapshot,s.snapshot())
})

// Passive intake [medium/spec]: no report format, label, or author is an admission requirement.
test('a fresh blank report reaches the solver despite every old label filter, but PRs never enter the queue', async t => {
  const s = setup(t, {includeLabels:['ready'], excludeLabels:['later']})
  Object.assign(s.gh.issues.get(1), {body:null, labels:[{name:'later'}, {name:'chronos:skip'}], user:{login:'reporter'}})
  s.gh.openIssue(2, {title:'Not an issue', labels:['ready']}); s.gh.issues.get(2).pull_request = {url:'pr'}
  await s.cycle()
  assert.equal(s.request?.task.issue.number, 1)
  assert.equal(s.request.task.issue.body, '')
  assert.equal(s.c.state.getIssue(repo, 2), null)
})

// Installer #1 [medium/regression]: common headings are usable even without an Issue template.
for (const [format, body] of [
  ['plain text', '问题概述\n非默认配置读错登记表。\n\n期望结果\n非默认配置读取当前配置的登记表。\n\n补充说明\n默认配置不受影响。'],
  ['GitHub Markdown', '### Acceptance criteria\n\n<!-- Describe how to verify. -->\n\n### Expected behavior\n- [ ] 非默认配置读取当前配置的登记表。\n\n### Logs\nNo output.'],
  ['inline heading', '**期望结果：** 非默认配置读取当前配置的登记表。'],
]) test(`dispatch uses expected behavior written as ${format}`, async t => {
  const s = setup(t)
  s.gh.issues.get(1).body = body
  await s.cycle()
  assert.deepEqual(s.request?.task.acceptance, ['非默认配置读取当前配置的登记表。'])
})

// Passive intake [medium/spec]: examples outside the requested scope are not acceptance criteria.
for (const heading of ['**不在本 issue 范围内**', '不在本 issue 范围：', 'Out of scope']) test(`acceptance ends before the ${heading} section`, async t => {
  const s = setup(t)
  s.gh.issues.get(1).body = `Acceptance:\n- Out of scope items stay hidden\n- Rename entries\n\n${heading}\n- Delete entries`
  await s.cycle()
  assert.deepEqual(s.request.task.acceptance, ['Out of scope items stay hidden', 'Rename entries'])
})

// Medium/spec: a flexible Issue format must not discard a configured verification default.
for (const [format, body, expected] of [
  ['explicit criteria', '期望结果：不再返回错误。\n\n## 验收标准\n- 返回空列表。', '返回空列表。'],
  ['repository default', '期望结果：不再返回错误。', '空输入记录零行。'],
]) test(`dispatch preserves ${format} ahead of a free-form expected outcome`, async t => {
  const s = setup(t, {solverAcceptance:['空输入记录零行。']})
  s.gh.issues.get(1).body = body
  await s.cycle()
  assert.deepEqual(s.request?.task.acceptance, [expected])
})

// Passive intake [medium/spec]: wire limits must not make a valid GitHub report ineligible.
for (const [format, body] of [
  ['many criteria', '## Acceptance\n' + '- Check the output\n'.repeat(65)],
  ['long criterion', '## Acceptance\n- ' + 'A'.repeat(5000)],
  ['large encoded body', 'Reported result:\n' + '🔴'.repeat(65500)],
]) test(`dispatch investigates ${format} within the existing wire contract`, async t => {
  const s = setup(t); s.gh.issues.get(1).body = body
  await s.cycle()
  assert.equal(s.rec().phase, 'working')
  assert.ok(s.request.task.issue.body.startsWith(body.slice(0,100)))
  if (format !== 'large encoded body') assert.equal(s.request.task.issue.body, body)
  else assert.match(s.request.task.issue.body, /节选/)
  assert.deepEqual(s.calls.map(c=>c.op), ['start'])
})

// Upgrade [medium/spec]: recover the exact endpoint from disk, not from the new setting.
test('a queued managed record from an older version keeps its endpoint after a mode switch', async t => {
  const githubToken='demo', s=setup(t,{solver:'legacy'}, {executionMode:'preset:standard', githubToken})
  const saved=await s.savedManagedIssue()
  assert.equal(saved.solverRoute,'managed'); assert.equal(saved.phase,'queued')
  assert.ok(!JSON.stringify(saved).includes(githubToken)); assert.doesNotMatch(JSON.stringify(saved),/(?:ab){32}/)
  const fresh=s.engine(); await fresh.start(); await fresh.queue.onIdle(); await fresh.stop()
  assert.deepEqual(s.managedLookups,[true])
  assert.deepEqual(s.calls.map(c=>c.op),['start']); assert.deepEqual(s.errors,[]); assert.equal(s.rec(fresh).phase,'working')
})

test('an unknown start is recovered with get; only authoritative never-accepted not_found replays the identical request',async t=>{
  const s=setup(t); s.change(()=>{throw Error('disconnected')}); await s.cycle()
  assert.equal(s.rec().phase,'working');assert.equal(s.rec().solverSnapshot,null)
  const fresh=s.engine(); s.change(req=>req.op==='get'?{protocol,kind:'error',runId:req.runId,code:'not_found',message:'absent'}:s.snapshot())
  await s.cycle(fresh);assert.deepEqual(s.calls.map(x=>x.op),['start','get','start']);assert.deepEqual(s.calls[2],s.calls[0]);assert.equal(s.rec(fresh).solverSnapshot.state,'accepted')
  await s.cycle(fresh);assert.deepEqual(s.calls.map(x=>x.op),['start','get','start','get']); assert.equal(s.rec(fresh).phase,'needs-decision');assert.equal(s.rec(fresh).solverQuarantined,true)
})

// Passive intake [medium/spec]: no repository comment feed is consulted, even during an active run.
test('polling never reads GitHub comments as control input', async t => {
  const s = setup(t, {trustedAuthors:['maintainer']}, {retryCommand:'/again'})
  const poll = t.mock.method(s.gh, 'listRepoComments')
  await s.cycle()
  for (const author of ['me', 'maintainer', 'outsider']) {
    for (const text of [`/cancel ${s.request.runId}`, '/retry', '/again', '/approve', 'Switch the plan']) s.gh.userComment(1, author, text)
  }
  await s.cycle()
  assert.equal(poll.mock.callCount(), 0)
  assert.deepEqual(s.calls.map(x => x.op), ['start', 'get'])
  assert.equal(s.rec().solverCancel, false)
})

for(const [result,phase] of [
  [{status:'no_change',reason:'cannot_reproduce',summary:'Private note',evidence:'test parser'},'needs-decision'],
  [{status:'needs_input',summary:'Private note',question:'Should whitespace count?'},'needs-decision'],
  [{status:'failed',code:'worker_lost',summary:'Private note',retryable:true},'failed'],
])test(`finished/${result.status} keeps evidence locally and does not publish, approve or retry`,async t=>{
  const s=setup(t);await s.cycle();s.change(()=>s.snapshot('finished',3,result));await s.cycle();await s.cycle()
  const rec=s.rec();assert.equal(rec.phase,phase);assert.equal(rec.attentionKind,'blocked');assert.equal(rec.solverSnapshot.result.status,result.status);
  if (result.question) assert.equal(rec.result.summary,result.question)
  assert.equal(rec.review,null);assert.equal(s.gh.pulls.length,0);assert.deepEqual(s.errors,[]);assert.deepEqual(s.calls.map(x=>x.op),['start','get']);assert.ok(!s.gh.botComments(1).some(c=>c.body.includes('Private note')))
})

// Passive feedback [medium/spec]: even a first retryable execution failure is not a command target.
for (const code of ['worker_lost','review_blocked']) test(`an external retry after ${code} cannot restart a failed round`,async t=>{
  const s=setup(t); await s.cycle(); const parent=s.request.runId
  s.change(()=>s.snapshot('finished',2,{status:'failed',code,summary:'failed',retryable:true})); await s.cycle()
  s.change(()=>s.snapshot()); s.gh.userComment(1,'me','/retry'); await s.cycle()
  assert.equal(s.request.runId,parent); assert.equal(s.rec().phase,'failed'); assert.equal(s.rec().mergeReceipt,undefined)
})

// Medium/spec: answering the issue finishes local work; it is not permission to merge or close it.
for (const reason of ['answered','already_satisfied']) test(`no change/${reason} completes without a delivery receipt`,async t=>{
  const s=setup(t), summary='Private answer', evidence='Private verification';await s.cycle()
  s.change(()=>s.snapshot('finished',2,{status:'no_change',reason,summary,evidence}));await s.cycle();await s.cycle()
  const rec=s.rec();assert.equal(rec.phase,'done');assert.equal(rec.attentionKind,null);assert.equal(rec.result?.summary,summary)
  assert.equal(rec.solverSnapshot.result.evidence,evidence);assert.equal(rec.mergeReceipt,undefined)
  assert.equal(s.gh.issues.get(1).state,'open');assert.equal(s.gh.pulls.length,0)
  assert.ok(!s.gh.botComments(1).some(c=>c.body.includes('Private')));assert.deepEqual(s.calls.map(c=>c.op),['start','get'])
})

function candidate(s){
  const {worktree,baseSha}=s.request.task.target;writeFileSync(join(worktree,'note'),'changed');git(worktree,'add','note');git(worktree,'commit','-m','repair');const headSha=git(worktree,'rev-parse','HEAD')
  return {status:'candidate_ready',headSha,summary:'parser',classification:'bug',publicApiChanged:false,reproduction:{status:'reproduced',detail:'parser'},acceptanceEvidence:['empty input regression'],checks:[],review:{status:'passed',reviewerRef:'independent',baseSha,headSha,detail:'reviewed'}}
}
// Global routing [medium/regression]: exercise real publication, CI and both sides of a watcher restart.
function enableDelivery(s,e) {
  delete e.deliverSolver; delete e.pollSolverDeliveries
  e.verifySolverCommit=async()=>({ok:true,tail:''})
  s.gh.checkRuns=async()=>[]
}
test('a managed candidate still needs its original CI and pinned approval after switching to legacy',async t=>{
  const s=setup(t,{solver:'legacy',mergeMode:'branch',testCommand:'test parser',solverRequiredChecks:['39:ci']},{executionMode:'pstack'})
  await s.savedManagedIssue(); enableDelivery(s,s.c);await s.cycle();const result=candidate(s),base=s.request.task.target.baseSha
  s.change(()=>s.snapshot('finished',2,result));await s.cycle();assert.equal(s.rec().phase,'awaiting-ci')
  await s.c.stop();s.config.executionMode='legacy'
  const fresh=s.engine();enableDelivery(s,fresh);await s.cycle(fresh);assert.equal(s.rec(fresh).phase,'awaiting-ci')
  s.gh.checkRuns=async()=>[{app:{id:39},name:'ci',head_sha:result.headSha,status:'completed',conclusion:'success'}]
  await s.cycle(fresh);assert.equal(s.rec(fresh).phase,'awaiting-approval');assert.equal(git(s.remote,'rev-parse','main'),base)
  s.gh.userComment(1,'me','/approve');await s.cycle(fresh)
  assert.equal(s.rec(fresh).mergeReceipt,undefined); assert.equal(git(s.remote,'rev-parse','main'),base)
  await fresh.reviewAction(s.config.repos[0],{number:1,action:'approve',revision:s.request.runId,headSha:result.headSha,baseSha:base,stage:'merge'},'local')
  assert.equal(s.rec(fresh).mergeReceipt?.sha,result.headSha);assert.equal(git(s.remote,'rev-parse','main'),result.headSha)
})

test('changing the endpoint, route or frozen gates cannot grant a pending solver approval',async t=>{
  for (const change of ['endpoint','route','policy','repo identity']) {
    const s=setup(t,{solver:'legacy',mergeMode:'branch',testCommand:'test parser'},{executionMode:'pstack'}), row=s.config.repos[0]
    await s.savedManagedIssue(); enableDelivery(s,s.c);await s.cycle();const result=candidate(s),base=s.request.task.target.baseSha
    s.change(()=>s.snapshot('finished',2,result));await s.cycle();assert.equal(s.rec().phase,'awaiting-approval')
    let repoForAction=row
    if (change==='endpoint') writeFileSync(join(row.path,'..','endpoint.json'),JSON.stringify({providerId:'replacement',stateDir:join(row.path,'..','ledger'),controlKey:'cd'.repeat(32)}))
    if (change==='route') row.solver='pstack'
    if (change==='policy') row.testCommand='weaker test'
    if (change==='repo identity') repoForAction={...row}
    await assert.rejects(s.c.reviewAction(repoForAction,{number:1,action:'approve',revision:s.request.runId,stage:'merge',headSha:result.headSha,baseSha:base},'local'),{status:409},change)
    assert.equal(git(s.remote,'rev-parse','main'),base,change);assert.equal(s.rec().mergeReceipt,undefined)
  }
})

test('CI repair binds a fresh round to the explicit terminal parent, exact tips and one repair slot',async t=>{
  const s=setup(t); await s.cycle();const parent=s.request,result=candidate(s),row=s.config.repos[0];let gate
  s.c.deliverSolver=async(r,n,input)=>{gate=input;s.c.state.putIssue(repo,n,{phase:'awaiting-ci'})};s.change(()=>s.snapshot('finished',3,result));await s.cycle();assert.deepEqual(gate.task,parent.task)
  const opts={source:'ci',parentRunId:parent.runId,baseSha:parent.task.target.baseSha,headSha:result.headSha,note:'unit failed'}
  for (const wrong of [{parentRunId:'old'},{headSha:undefined},{baseSha:'f'.repeat(40)}]){s.c.enqueueProcess(row,1,{...opts,...wrong});await s.c.queue.onIdle()}
  assert.equal(s.rec().solverRepairCount??0,0);s.change(()=>s.snapshot());s.c.enqueueProcess(row,1,opts);await s.c.queue.onIdle()
  assert.notEqual(s.request.runId,parent.runId);assert.deepEqual(s.request.task.followUp,{parentRunId:parent.runId,source:'ci',note:'unit failed'});assert.equal(s.request.task.target.startHeadSha,result.headSha);assert.equal(s.rec().solverRepairCount,1);assert.equal(s.rec().solverHistory.at(-1).snapshot.result.headSha,result.headSha)
})

test('maintainer retry of managed work after a mode switch uses the same endpoint without inheriting approval',async t=>{
  const s=setup(t,{solver:'legacy'}, {executionMode:'pstack'});await s.savedManagedIssue();await s.cycle();s.config.executionMode='legacy';const parent=s.request;s.change(()=>s.snapshot('finished',2,{status:'needs_input',question:'Use blanks?',summary:'choose'}));await s.cycle()
  s.gh.userComment(1,'outsider','/retry allow blanks');await s.cycle();assert.equal(s.request.runId,parent.runId)
  s.change(()=>s.snapshot());s.gh.userComment(1,'me','/retry allow blanks');await s.cycle();assert.equal(s.request.runId,parent.runId)
  await localRetry(s,'allow blanks');assert.notEqual(s.request.runId,parent.runId);assert.equal(s.request.task.followUp.parentRunId,parent.runId);assert.equal(s.rec().reviewRequested,true);assert.equal(s.rec().sessionId,'')
})

// Archive-manager #2/#3 [medium/regression]. The CLI fixture stands in for an
// accepted solver that keeps working after its start RPC has already returned.
test('a pending answer is accepted while another issue in its repository is running',async t=>{
  const s=setup(t); await s.cycle(); const parent=s.request
  s.change(()=>s.snapshot('finished',2,{status:'needs_input',question:'Refresh immediately?',summary:'Need expected behavior'})); await s.cycle()
  s.gh.openIssue(2,{title:'Speed up list'});s.change(()=>s.snapshot());await s.cycle()
  assert.equal(s.request.task.issue.number,2)
  const note='Refresh immediately after restore.'
  assert.deepEqual(await localRetry(s,note),{ok:true,action:'retry',number:1,queued:true})
  assert.equal(s.request.task.issue.number,2)
  assert.equal(s.rec().revision,parent.runId)
  assert.equal(s.rec().queuedRetry.note,note)
  await s.c.issueLabelTasks.get(`${repo}#1`)
  assert.deepEqual(s.gh.labelsOf(1),['chronos:queued'])
  s.change(req=>req.op==='get'?s.snapshot('finished',2,{status:'no_change',reason:'answered',summary:'Explained.',evidence:'Checked list.'}):s.snapshot())
  const restarted=s.engine();await s.cycle(restarted)
  assert.equal(s.request.task.issue.number,1,s.rec(restarted).reviewFailure)
  assert.deepEqual(s.request.task.followUp,{parentRunId:parent.runId,source:'maintainer',note})
  assert.deepEqual(s.gh.labelsOf(1),['chronos:working'])
})

test('a delayed answer does not start after the saved policy is withdrawn',async t=>{
  const s=setup(t);await s.cycle();const parent=s.request
  s.change(()=>s.snapshot('finished',2,{status:'needs_input',question:'Which format?',summary:'Need expected behavior'}));await s.cycle()
  const hold=Promise.withResolvers();s.c.queue.push(`${repo}#2`,()=>hold.promise)
  let allowed=true
  const input={action:'retry',number:1,revision:parent.runId,note:'Keep the original format.'}
  assert.equal((await s.c.reviewAction(s.config.repos[0],input,'local',()=>allowed)).queued,true)
  allowed=false;hold.resolve();await s.c.queue.onIdle()
  assert.equal(s.rec().queuedRetry,null)
  assert.equal(s.rec().revision,parent.runId)
  assert.match(s.rec().reviewFailure,/review policy changed/)
  assert.deepEqual(s.gh.labelsOf(1),['chronos:blocked'])
  assert.equal(s.calls.filter(x=>x.op==='start').length,1)
})

test('a lost/active writer still consumes a concurrency slot, queued issues resume only after a sealed terminal',async t=>{
  const s=setup(t);s.gh.openIssue(2,{title:'Second parser',body:'## Acceptance criteria\n- Ignore spaces'});await s.cycle()
  assert.deepEqual(s.calls.filter(x=>x.op==='start').map(x=>x.task.issue.number),[1]);assert.equal(s.c.state.getIssue(repo,2).phase,'queued')
  s.change(req=>req.op==='get'?s.snapshot('finished',1,{status:'failed',code:'internal',summary:'failed',retryable:false}):s.snapshot());await s.cycle();await s.cycle()
  assert.deepEqual(s.calls.filter(x=>x.op==='start').map(x=>x.task.issue.number),[1,2])
})

test('out-of-order snapshots cannot rewrite state, and a same-revision fork is quarantined',async t=>{
  const s=setup(t);await s.cycle();s.change(()=>s.snapshot('running',2));await s.cycle();s.change(()=>s.snapshot('accepted',0));await s.cycle();assert.equal(s.rec().solverSnapshot.state,'running')
  s.change(()=>({...s.snapshot('running',2),execution:{sessionRef:'new-session',confirmedModel:model}}));await s.cycle();assert.equal(s.rec().solverQuarantined,true);assert.equal(s.rec().solverSnapshot.execution.sessionRef,'test-session')
})
test('an endpoint change after acceptance is isolated, never routed to a replacement provider or legacy CLI',async t=>{
  const s=setup(t);await s.cycle();s.config.repos[0].solverCommand='/nonexistent/provider';await s.cycle();assert.deepEqual(s.calls.map(c=>c.op),['start']);assert.deepEqual(s.errors,[]);assert.equal(s.rec().solverQuarantined,true)
})
test('no_change with an untracked edit and a mismatched confirmed model are both ineligible',async t=>{
  for(const fault of ['dirty','model']) {const s=setup(t);await s.cycle();if(fault==='dirty')writeFileSync(join(s.request.task.target.worktree,'local'),'x');const terminal=s.snapshot('finished',2,{status:'no_change',reason:'already_satisfied',summary:'done',evidence:'unit tests'});if(fault==='model')terminal.execution.confirmedModel={...model,model:'other'};s.change(()=>terminal);await s.cycle();assert.equal(s.rec().solverQuarantined,true);assert.deepEqual(s.errors,[])}
})
test('a pre-upgrade queued repository solver still starts with a fresh worktree root under global legacy',async t=>{
  const s=setup(t,{}, {executionMode:'legacy'});s.c.state.putIssue(repo,1,{solver:'pstack',phase:'queued'})
  await s.c.start();await s.c.queue.onIdle();await s.c.stop()
  assert.equal(s.rec().phase,'working');assert.deepEqual(s.calls.map(c=>c.op),['start']);assert.deepEqual(s.managedLookups,[])
})
test('new work on an explicitly configured solver repo uses legacy when globally selected',async t=>{
  const s=setup(t,{}, {executionMode:'legacy'});s.config.repos[0].solverConfigFile='/unavailable/endpoint.json'
  await s.cycle();assert.equal(s.rec().solver,'legacy');assert.deepEqual(s.calls,[]);assert.deepEqual(s.managedLookups,[])
  assert.deepEqual(s.errors,['unexpected legacy CLI']) // the fixture records entry into the legacy runtime
})
test('records queued before opt-in keep their legacy executor on restart',async t=>{
  const s=setup(t);s.c.state.putIssue(repo,1,{phase:'queued'});await s.c.start();await s.c.queue.onIdle();await s.c.stop();assert.deepEqual(s.calls,[]);assert.deepEqual(s.errors,['unexpected legacy CLI'])
})
// Installer #1 [medium/regression]: an unbound historical decision is not admission authority.
test('GitHub retry cannot displace a pre-upgrade decision hold',async t=>{
  const s=setup(t), binding=await newIssueBinding(s.c,s.config.repos[0])
  s.gh.issues.get(1).body='期望结果\n空输入返回空列表。'
  s.c.state.putIssue(repo,1,{...binding,phase:'needs-decision',revision:'pre-upgrade-intake-hold',reviewReadyAt:new Date(s.gh.clock).toISOString()})
  await s.cycle();assert.deepEqual(s.calls,[])
  s.gh.userComment(1,'me','/retry');await s.cycle()
  assert.deepEqual(s.calls,[]);assert.equal(s.rec().revision,'pre-upgrade-intake-hold');assert.equal(s.rec().phase,'needs-decision')
})

// Installer #1 / archive-manager #2-3 [medium/regression]: run the real poll and persist to disk.
const oldIntakeErrors = [
  '未能核验计划、验收标准、执行器或工作树。请维护者核对配置，并在 Issue 的 ## Acceptance 或 ## 验收标准 下列出可观察标准。',
  '未能核验本轮任务、执行器或工作树。请维护者核对配置与本地状态。',
]
async function seedHold(s, message, patch={}) {
  const binding=await newIssueBinding(s.c,s.config.repos[0])
  return s.c.state.putIssue(repo,1,{...binding,phase:'needs-decision',revision:'bbbbbbbb-1111-4111-8111-111111111111',
    error:message,reviewFailure:message,reviewReadyAt:new Date(s.gh.clock).toISOString(),...patch})
}
for (const [i,message] of oldIntakeErrors.entries()) test(`poll leaves historical intake hold ${i+1} untouched on restart`,async t=>{
  const s=setup(t), hold=await seedHold(s,message), restarted=s.engine()
  await s.cycle(restarted); await s.cycle(restarted)
  assert.deepEqual(s.rec(restarted),hold); assert.deepEqual(s.calls,[]); assert.deepEqual(s.gh.botComments(1),[])
})

// Archive-manager #2-3 [medium/regression]: simulate a marked Git read outage, never real network.
test('a first Git read outage waits for ordinary polls and retains its binding through restart',async t=>{
  const s=setup(t), row=s.config.repos[0];let reads=0
  const unavailable=async()=>{reads++;throw Object.assign(new Error('offline'),{code:'CHRONOS_GIT_READ_UNAVAILABLE'})}
  s.c.git.remoteHead=unavailable;await s.cycle()
  const initial=s.rec();assert.equal(initial.phase,'queued');assert.equal(initial.dispatchWait,'git_read_unavailable')
  assert.equal(initial.solverTask,undefined);assert.deepEqual(s.gh.botComments(1),[])
  for(let i=0;i<3;i++){s.c.pollSolverRounds(row);await s.c.queue.onIdle()};await s.cycle();assert.equal(reads,1)
  const fresh=s.engine();fresh.git.remoteHead=unavailable;s.config.executionMode='preset:replacement';await fresh.start();await fresh.queue.onIdle();t.after(()=>fresh.stop())
  assert.equal(reads,1);s.gh.clock+=s.config.pollIntervalSec*1000;await s.cycle(fresh);assert.equal(reads,2)
  s.gh.clock+=s.config.pollIntervalSec*1000;await s.cycle(fresh);assert.equal(reads,2,'second wait should back off')
  assert.deepEqual(s.gh.botComments(1),[]);fresh.git=new Git();s.gh.clock+=s.config.pollIntervalSec*1000
  await s.cycle(fresh);assert.deepEqual(s.calls.map(c=>c.op),['start']);assert.equal(s.rec(fresh).solverEndpointPin,initial.solverEndpointPin)
  assert.equal(s.rec(fresh).solverRoute,initial.solverRoute);assert.equal(s.rec(fresh).dispatchWait,null)
})

test('a failed read after creating a worktree stays a visible conflict and is not replayed',async t=>{
  const s=setup(t);s.c.git.remoteBase=async()=>{throw Object.assign(Error('offline'),{code:'CHRONOS_GIT_READ_UNAVAILABLE'})}
  await s.cycle();assert.equal(s.rec().phase,'needs-decision');assert.equal(s.rec().dispatchWait,null)
  assert.equal(s.rec().attentionKind,'blocked');assert.equal(s.rec().solverTask,undefined);assert.equal(s.gh.botComments(1).length,1)
  await s.cycle(s.engine());await s.cycle(s.engine());assert.deepEqual(s.calls,[]);assert.equal(s.gh.botComments(1).length,1)
})

test('a stale delayed retry cannot reopen a different revision inside the issue queue',async t=>{
  const s=setup(t), original=s.c.git.remoteHead.bind(s.c.git)
  s.c.git.remoteHead=async()=>{throw Object.assign(Error('offline'),{code:'CHRONOS_GIT_READ_UNAVAILABLE'})};await s.cycle()
  s.c.git.remoteHead=original;s.gh.clock+=s.config.pollIntervalSec*1000
  const hold=Promise.withResolvers();s.c.queue.push(`${repo}#2`,()=>hold.promise)
  await s.c.pollAll();s.c.state.putIssue(repo,1,{phase:'done',dispatchWait:null,revision:'newer-closed-record'});hold.resolve()
  await s.c.queue.onIdle();assert.equal(s.rec().phase,'done');assert.deepEqual(s.calls,[])
})

test('only local feedback can resolve a product question, under the original task scope',async t=>{
  const s=setup(t);s.gh.issues.get(1).body='The column layout needs improvement.'
  await s.cycle();const parent=s.request
  s.change(()=>s.snapshot('finished',2,{status:'needs_input',summary:'No preference given',question:'Should the name or date come first?'}))
  await s.cycle();assert.equal(s.rec().phase,'needs-decision');assert.equal(s.gh.pulls.length,0)
  s.gh.issues.get(1).body='## Acceptance\n- Place the date column first.'
  s.gh.userComment(1,'outsider','/retry implement');s.gh.userComment(1,'me','/retry date first');await s.cycle();assert.equal(s.request.runId,parent.runId)
  s.change(()=>s.snapshot());await localRetry(s,'Keep the name first.')
  assert.deepEqual(s.request.task.followUp,{parentRunId:parent.runId,source:'maintainer',note:'Keep the name first.'})
  assert.deepEqual(s.request.task.issue,parent.task.issue);assert.deepEqual(s.request.task.acceptance,parent.task.acceptance)
  assert.equal(s.rec().reviewRequested,true)
})

test('pinned solver approval rejects missing, displaced or wrong-stage pins inside the issue queue',async t=>{
  const s=setup(t);await s.cycle();const result=candidate(s),r=s.config.repos[0],baseSha=s.request.task.target.baseSha,headSha=result.headSha
  s.c.deliverSolver=async(_,n)=>s.c.state.putIssue(repo,n,{phase:'awaiting-approval',review:{headSha,baseSha},solverPublishHold:s.request.runId});let approved;s.c.approveSolver=async(_,__,input)=>{approved=input}
  s.change(()=>s.snapshot('finished',2,result));await s.cycle();const input={number:1,revision:s.request.runId,action:'approve',headSha,baseSha,stage:'publish'}
  for(const patch of [{stage:'merge'},{headSha:null},{baseSha:'f'.repeat(40)}])await assert.rejects(s.c.reviewAction(r,{...input,...patch},'local'))
  await assert.rejects(s.c.reviewAction(r,input,'me'),{status:400})
  const hold=Promise.withResolvers(); s.c.queue.push(`${repo}#2`,()=>hold.promise)
  let current=true
  const approval=s.c.reviewAction(r,input,'local',rec=>rec.revision===input.revision && current)
  current=false; hold.resolve(); await assert.rejects(approval,{status:409}); await s.c.queue.onIdle()
  assert.equal(s.rec().phase,'awaiting-approval'); assert.equal(approved,undefined)
  await s.c.reviewAction(r,input,'local');assert.deepEqual(approved,{headSha,baseSha,stage:'publish',source:'gui',actor:'local',revision:input.revision})
})
test('restart after deadline queries cancellation on the original run and never replays its start',async t=>{
  const s=setup(t,{solverDeadlineSec:1});s.change(()=>{throw Error('unknown')});await s.cycle();s.gh.clock+=60000;const fresh=s.engine();s.change(()=>s.snapshot('finished',2,{status:'failed',code:'deadline',summary:'deadline',retryable:false}));await s.cycle(fresh)
  assert.deepEqual(s.calls.map(x=>x.op),['start','cancel']);assert.equal(s.rec(fresh).solverSnapshot.result.code,'deadline')
})
test('a working record with lost durable request cannot create a replacement writer',async t=>{
  const s=setup(t);await s.cycle();s.c.state.putIssue(repo,1,{solverTask:null});await s.cycle();assert.equal(s.calls.length,1);assert.equal(s.rec().solverQuarantined,true)
})

test('a fresh writer cannot reuse its parent’s model-session identity',async t=>{
  const s=setup(t);await s.cycle();s.change(()=>s.snapshot('finished',3,{status:'needs_input',question:'Use blanks?',summary:'choose'}));await s.cycle();s.change(()=>s.snapshot());await localRetry(s,'allow blanks');await s.c.queue.onIdle();s.change(()=>s.snapshot('running',1));await s.cycle();assert.equal(s.rec().solverQuarantined,true)
})
test('a stale response cannot overwrite a newer issue revision even on transport failure',async t=>{
  const s=setup(t);await s.cycle();s.change(()=>{s.c.state.putIssue(repo,1,{revision:'another-revision',phase:'awaiting-approval'});return {...s.snapshot('running',1),runId:'another-run'}});await s.cycle();assert.equal(s.rec().revision,'another-revision');assert.equal(s.rec().phase,'awaiting-approval');assert.equal(s.rec().solverSnapshot.state,'accepted')
})
