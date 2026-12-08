// [medium/regression] A remote-only fix used to dead-end at REMOTE_FIX_CONFLICT.
// Only GitHub API and CLI are doubles. Branches, outside commits, dirty worktrees and pushes are real, disposable Git repositories.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { createRepositoryIssueAction } from '../lib/issue-actions.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { buildIssuePage } from '../lib/status.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const git = (cwd,...args) => execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
async function fixture(t, mergeMode = 'branch') {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'chronos-external-'))); t.after(() => rmSync(root,{recursive:true,force:true}))
  const bare=join(root,'origin.git'), path=join(root,'checkout'), number=1, repo='me/example', branch='fix/issue-1'
  git(root,'init','--bare','-b','main',bare); git(root,'clone',bare,path)
  writeFileSync(join(path,'feature'),'old\n');git(path,'add','feature');git(path,'commit','-m','base');git(path,'push','origin','main')
  const base=git(bare,'rev-parse','main'), config=normalizeConfig({startFrom:'all-open',storageDir:join(root,'store'),repos:[{repo,path,mergeMode,testCommand:'check',modelSelection:{provider:'fixture',model:'demo'}}]})
  config.executionMode = 'legacy'
  const gh = new FakeGitHub(); gh.getRepo=async()=>({owner:gh.owner,clone_url:bare}); const prHead=()=>git(bare,'rev-parse',branch), main=()=>git(bare,'rev-parse','main')
  gh.getPull=async (_,n)=>{const p=gh.pulls.find(p=>p.number===n);return {number:n,state:p.state,merged:p.state==='closed',html_url:p.html_url,merge_commit_sha:p.sha,head:{ref:p.head,sha:prHead(),repo:{full_name:repo}},base:{ref:p.base,sha:main(),repo:{full_name:repo}}}}
  gh.mergePull=async (_,n,head)=>{assert.equal(head,prHead());const parent=main(),sha=git(bare,'commit-tree',`${head}^{tree}`,'-p',parent,'-p',head,'-m','Merge reviewed PR');git(bare,'update-ref','refs/heads/main',sha,parent);const p=gh.pulls.find(p=>p.number===n); Object.assign(p,{state:'closed',sha}); return {merged:true,sha}}
  const id='session-11111111-2222-4333-8abc-555555555555', turns=[]
  const engine=new Chronos({config,github:gh,state:new StateStore(config.storageDir),git:new Git(),queue:new JobQueue(),runTests:async()=>({ok:true}),runSession:async opts=>{
    turns.push(opts); if(turns.length===1) opts.onSessionId(id); else opts.onSessionOpened(id)
    mkdirSync(join(opts.cwd,'.chronos'),{recursive:true});writeFileSync(join(opts.cwd,'.chronos/result.json'),JSON.stringify({classification:'feature',needsDecision:true,testsPassed:true,summary:'old run'}));return {code:0,sessionId:id}
  }})
  gh.openIssue(number,{title:'feature'});await engine.pollAll();await engine.queue.onIdle()
  const rec=()=>engine.state.getIssue(repo,number), wt=rec().worktree, outside=join(root,'outside');git(root,'clone',bare,outside);git(outside,'switch','-c',branch)
  function publish(content){writeFileSync(join(outside,'feature'),content);git(outside,'commit','-am','outside fix');git(outside,'push','origin',branch);return prHead()}
  const head=publish('enabled\n');writeFileSync(join(wt,'feature'),'enabled\n')
  const key={repo,number,revision:rec().revision},pins={headSha:head,baseSha:base}, call=createRepositoryIssueAction(()=>({config,watcher:{engine}}));const act=(action,extra)=>call({...key,action,...extra})
  function respond(report) {
    engine.runSession = async opts => { turns.push(opts); opts.onSessionOpened(id); const sha = git(opts.cwd,'rev-parse','HEAD'), turnId = opts.prompt.match(/turnId: ([\da-f-]{36})/)[1]
      writeFileSync(join(opts.cwd,'.chronos/result.json'),JSON.stringify(report({sha,turnId,opts}))); return {code:0,sessionId:id} }
  }
  const requestMerge = () => respond(({sha,turnId}) => ({summary:'已请求合入固定版本。',mergeRequest:{turnId,headSha:sha,requiresPassingTests:false}}))
  const merge = async () => { requestMerge(); const accepted=await act('instruction',{...pins,note:'请将这次修改合入目标分支。'}); await engine.queue.onIdle(); return accepted }
  return {engine,gh,wt,base,head,id,rec,turns,pins,main,act,publish,bare,branch,respond,requestMerge,merge}
}
for(const mode of ['branch','direct','pr']) test(`owner instruction merges the independently verified remote candidate (${mode})`,async t=>{
  const {act,engine,main,wt,head,base,pins,rec,gh,turns,merge,bare}=await fixture(t,mode)
  const prior=structuredClone(rec()), preview=await act('remote-diff')
  assert.equal(preview.headSha,head);assert.equal(preview.baseSha,base);assert.match(preview.text,/\+enabled/)
  assert.deepEqual(rec(),prior);assert.equal(main(),base);assert.equal(gh.pulls.length,0)
  let checked=false;engine.runTests=async({cwd})=>{checked=true;assert.notEqual(cwd,wt);assert.equal(git(cwd,'rev-parse','HEAD'),head);assert.equal(readFileSync(join(cwd,'feature'),'utf8'),'enabled\n');return {ok:true}}
  const res=await merge();assert.equal(res.ok,true);assert.ok(checked)
  if(mode==='pr') assert.equal(git(bare,'show','-s','--format=%P',main()),`${base} ${head}`); else assert.equal(main(),head)
  assert.equal(rec().phase,'done');assert.equal(rec().mergeReceipt.headSha,head);assert.equal(rec().mergeReceipt.sha,main());assert.equal(rec().mergeReceipt.verification.status,'passed')
  const completed = buildIssuePage({config:engine.config,watcher:{engine}},null,1,['done']);assert.equal(completed.records[0].merge.sha,main())
  assert.equal(gh.pulls.length,mode==='pr'?1:0);assert.equal(turns.length,2);assert.ok(!existsSync(wt),'merged work discards its checkout')
  await assert.rejects(act('instruction',{...pins,note:'合入'}),{status:409})
})

// [medium/regression] Chronos #2: an idle desktop Agent can hold the original CLI session.
test('an occupied original session rejects an instruction without consuming the review', async t => {
  const { act, engine, main, base, pins, rec, turns, wt } = await fixture(t)
  const { preflightCliResume } = await import('../lib/session.js')
  engine.preflightResume = (sessionId, cwd) => preflightCliResume({ observeSession: async () => ({
    source: 'live', header: { id: sessionId, cwd }, events: [], [Symbol.dispose]() {},
  }) }, sessionId, cwd)
  const prior = structuredClone(rec()), before = git(wt, 'rev-parse', 'HEAD')
  await assert.rejects(act('instruction', { ...pins, note: '先解释，不合入。' }), { status: 409, code: 'CHRONOS_SESSION_IN_USE' })
  await engine.queue.onIdle()
  assert.deepEqual(rec(), prior); assert.equal(turns.length, 1)
  assert.equal(git(wt, 'rev-parse', 'HEAD'), before); assert.equal(main(), base)
})

// [medium/regression] Chronos #2: a writer may attach after the read-only preflight.
test('losing the writer race at CLI launch never acknowledges the instruction', async t => {
  const { act, engine, main, base, pins, rec } = await fixture(t)
  engine.preflightResume = async () => {}
  // The supervised CLI reports write contention before it opens this Session.
  engine.runSession = async () => { throw Object.assign(new Error('private runner diagnostic'), { code: 'CHRONOS_SESSION_IN_USE' }) }
  await assert.rejects(act('instruction', { ...pins, note: '先解释，不合入。' }), { status: 409, code: 'CHRONOS_SESSION_IN_USE' })
  await engine.queue.onIdle()
  assert.equal(rec().phase, 'needs-decision'); assert.match(rec().reviewFailure, /写权正被占用/)
  assert.equal(rec().instructionPending, false); assert.equal(main(), base)
})

// [medium/spec] Local owner instruction: an explanatory turn does not run fix/merge policy.
test('the original issue Agent receives the entire owner question; even a successful legacy report cannot merge', async t => {
  const {engine,main,head,base,rec,id,wt,gh,pins} = await fixture(t,'pr')
  const repo = engine.config.repos[0], note = '  只解释为什么历史里写着“批准”。\n  不要修改，也不用复测。  '
  const input = {action:'instruction',number:1,revision:rec().revision,note}
  await assert.rejects(engine.reviewAction(repo,input,'outsider'),{status:400})
  let prompt = '', testRuns = 0
  engine.runSession = async opts => {
    assert.equal(opts.cwd,wt); assert.equal(opts.sessionId,id); opts.onSessionOpened(id); prompt = opts.prompt
    writeFileSync(join(wt,'.chronos/result.json'),JSON.stringify({classification:'bug',reproduced:true,fixed:true,testsPassed:true,publicApiChanged:false,summary:'原因是默认值发生变化。'}))
    return {code:0,sessionId:id}
  }
  engine.runTests = async () => { testRuns++; return {ok:true} }
  await assert.rejects(engine.reviewAction(repo,input,'local'),{code:'REMOTE_FIX_CONFLICT'})
  assert.deepEqual(await engine.reviewAction(repo,{...input,...pins},'local'),{ok:true,action:'instruction',number:1}); await engine.queue.onIdle()
  assert.ok(prompt.includes(note)); assert.doesNotMatch(prompt,/## 步骤|用 tdd 技能修复/)
  assert.equal(rec().result.summary,'原因是默认值发生变化。'); assert.equal(rec().phase,'needs-decision')
  assert.equal(testRuns,0); assert.equal(git(wt,'rev-parse','HEAD'),head); assert.equal(main(),base); assert.equal(gh.pulls.length,0); assert.ok(!rec().mergeReceipt)
})

test('original-session owner binding fails closed on wrong, busy, duplicate and stale proposals', async t => {
  const { createBoundInstruction } = await import('../lib/bound-approval.js')
  const {engine,id,rec,main,base,bare,branch} = await fixture(t)
  // Return to the locally reviewed version. A chat draft cannot silently adopt a different remote fix.
  git(bare,'update-ref','-d',`refs/heads/${branch}`)
  const repo=engine.config.repos[0], state=engine.state, source=()=>({config:engine.config,watcher:{engine}})
  const owner=createBoundInstruction(source,createRepositoryIssueAction(source),()=>repo)
  const context={action:'context',sessionId:id}, grant={action:'instruction',sessionId:id,repo:repo.repo,number:1,revision:rec().revision,text:'暂时不合入。'}
  assert.deepEqual(await owner(context),{binding:{repo:repo.repo,number:1,revision:rec().revision,target:'main'}})
  assert.deepEqual(await owner({...context,sessionId:id.replace('11111111','99999999')}),{binding:null})
  for(const patch of [{repo:'else/repo'},{number:2},{revision:'old'},{sessionId:id.replace('11111111','99999999')}]) {
    await assert.rejects(owner({...grant,...patch}),{status:409});assert.equal(main(),base)
  }
  await assert.rejects(owner({...grant,actor:'local'}),{status:400})
  engine.queue.active.add(`${repo.repo}#1`);assert.deepEqual(await owner(context),{binding:null});engine.queue.active.clear()
  state.putIssue(repo.repo,2,{sessionId:id,phase:'done'});assert.deepEqual(await owner(context),{binding:null});await assert.rejects(owner(grant),{status:409})
  state.putIssue(repo.repo,2,{sessionId:null});assert.equal((await owner(grant)).action,'instruction');await engine.queue.onIdle();assert.equal(main(),base)
  await assert.rejects(owner(grant),{status:409});assert.equal((await owner(context)).binding.revision,rec().revision)
})

// [medium/regression] A second publisher or failing verification must never turn a stale request into a merge.
test('a changed fix while verifying cannot replace the approved version',async t=>{
  const {act,engine,main,base,pins,rec,gh,publish,merge}=await fixture(t)
  const preview=await act('remote-diff');assert.equal(preview.headSha,pins.headSha)
  engine.runTests=async()=>{publish('new change\n');return {ok:true}}
  await merge();assert.match(rec().reviewFailure,/变化/);assert.ok(!rec().mergeReceipt);assert.equal(main(),base);assert.equal(gh.pulls.length,0)
})
test('direct approval rejects a target push racing the final compare and swap',async t=>{
  const {merge,engine,bare,base,main,rec}=await fixture(t,'direct');const push=engine.git.pushPinnedBase.bind(engine.git)
  let other;engine.git.pushPinnedBase=async(...args)=>{other=git(bare,'commit-tree',`${base}^{tree}`,'-p',base,'-m','parallel update');git(bare,'update-ref','refs/heads/main',other,base);return push(...args)}
  await merge();assert.match(rec().reviewFailure,/变化/);assert.equal(main(),other);assert.ok(!rec().mergeIntent);assert.ok(!rec().mergeReceipt)
})
test('a lost PR acknowledgement is confirmed by the next watcher poll, without replay or restart',async t=>{
  const {merge,engine,gh,pins,rec}=await fixture(t,'pr'), perform=gh.mergePull;let calls=0
  gh.mergePull=async(...args)=>{calls++;await perform(...args);throw Error('lost response')}
  await merge();assert.match(rec().reviewFailure,/核对远端/);assert.ok(rec().mergeIntent);assert.ok(!rec().mergeReceipt)
  await engine.pollAll();await engine.queue.onIdle();assert.equal(calls,1);assert.equal(rec().phase,'done');assert.equal(rec().mergeReceipt.headSha,pins.headSha)
})
test('a PR base race after the last check leaves a reconciliation record, never a false done or second merge',async t=>{
  const {merge,engine,gh,base,bare,rec}=await fixture(t,'pr')
  const perform=gh.mergePull;let count=0;gh.mergePull=async(...args)=>{count++;const other=git(bare,'commit-tree',`${base}^{tree}`,'-p',base,'-m','concurrent base');git(bare,'update-ref','refs/heads/main',other,base);return perform(...args)}
  await merge();assert.match(rec().reviewFailure,/核对远端/);assert.ok(rec().mergeIntent?.responseSha);assert.ok(!rec().mergeReceipt)
  await engine.reconcile(engine.config.repos[0],1);assert.notEqual(rec().phase,'done');assert.ok(!rec().mergeReceipt);assert.equal(count,1)
})
test('failed remote checks leave the worktree and main untouched and no receipt',async t=>{
  const {merge,engine,main,base,rec,gh}=await fixture(t);engine.runTests=async()=>({ok:false})
  await merge();assert.match(rec().reviewFailure,/未通过/);assert.equal(rec().mergeVerification.status,'failed')
  assert.equal(main(),base);assert.ok(!rec().mergeReceipt);assert.equal(gh.pulls.length,0)
})
// [medium/spec] Control-channel evidence cannot be reused across turns or against a different tip.
for (const invalid of ['prior turn','missing turn','wrong head','failing prerequisite']) test(`instruction cannot merge on ${invalid}`, async t => {
  const {engine,respond,main,base,pins,rec,act}=await fixture(t)
  if (invalid === 'failing prerequisite') engine.config.repos[0].testCommand = ''
  respond(({turnId,sha})=>({summary:'代理自报测试通过',testsPassed:true,mergeRequest:{
    turnId:invalid==='prior turn'?rec().reviewReadyAt:invalid==='missing turn'?undefined:turnId,
    headSha:invalid==='wrong head'?base:sha,requiresPassingTests:true}}))
  await act('instruction',{...pins,note:'测试通过才合入。'});await engine.queue.onIdle()
  assert.equal(main(),base);assert.ok(!rec().mergeReceipt);assert.equal(rec().phase,'needs-decision');assert.ok(rec().reviewFailure)
})

test('a queued instruction without preview never follows a replacement fix',async t=>{
  const {engine,main,base,rec,turns,wt,bare,branch,head}=await fixture(t)
  git(bare,'update-ref','-d',`refs/heads/${branch}`)
  let release,queued; const enqueued=new Promise(resolve=>{queued=resolve})
  engine.queue.push(`${engine.config.repos[0].repo}#2`,()=>new Promise(resolve=>{release=resolve}))
  const push=engine.queue.push.bind(engine.queue);engine.queue.push=(key,fn,ready)=>{const ok=push(key,fn,ready);if(ok)queued();return ok}
  const p=engine.reviewAction(engine.config.repos[0],{action:'instruction',number:1,revision:rec().revision,note:'按这版合入。'},'local')
  await enqueued;git(bare,'update-ref',`refs/heads/${branch}`,head);release()
  await assert.rejects(p,{code:'REMOTE_CANDIDATE_CHANGED'});await engine.queue.onIdle()
  assert.equal(main(),base);assert.equal(turns.length,1);assert.equal(git(wt,'rev-parse','HEAD'),base)
})

test('a local branch replacement during verification cannot land even the previously valid request',async t=>{
  const {engine,merge,main,base,rec,wt}=await fixture(t)
  engine.runTests=async()=>{git(wt,'commit','--allow-empty','-m','replacement during check');return {ok:true}}
  await merge();assert.equal(main(),base);assert.ok(!rec().mergeReceipt);assert.equal(rec().phase,'needs-decision')
})

test('interruption never replays an instruction or merges its result; committed progress is reviewable',async t=>{
  const {engine,act,base,main,pins,rec,wt,turns}=await fixture(t)
  const state=engine.state, repo=engine.config.repos[0]
  let interrupted, headSha
  engine.runSession=async({onSessionOpened,sessionId})=>{onSessionOpened(sessionId);git(wt,'commit','--allow-empty','-m','progress before interruption');headSha=git(wt,'rev-parse','HEAD');interrupted=structuredClone(rec());throw Error('interrupted')}
  await act('instruction',{...pins,note:'先改动，测试通过就合入。'});await engine.queue.onIdle()
  assert.equal(rec().review.headSha,headSha);assert.equal(main(),base)
  state.putIssue(repo.repo,1,interrupted)
  engine.runSession=async()=>{turns.push('replayed');throw Error('should not resume')}
  await engine.start();await engine.queue.onIdle();await engine.stop()
  assert.equal(turns.length,1);assert.equal(rec().phase,'needs-decision');assert.equal(rec().review.headSha,headSha)
  assert.ok(!rec().instructionPending);assert.ok(!rec().mergeReceipt);assert.equal(main(),base)
})

test('continue from a matching external fix sends one note to the original CLI without merging',async t=>{
  const {act,engine,main,base,head,pins,turns,id,wt,gh,rec}=await fixture(t)
  const result=await act('instruction',{...pins,note:'preserve the default'});await engine.queue.onIdle()
  assert.equal(result.ok,true);assert.equal(turns.length,2);assert.equal(turns[1].sessionId,id);assert.equal(turns[1].cwd,wt);assert.match(turns[1].prompt,/preserve the default/)
  assert.equal(git(wt,'rev-parse','HEAD'),head);assert.equal(main(),base);assert.equal(gh.pulls.length,0);assert.ok(!rec().mergeReceipt)
})
