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
  const gh = new FakeGitHub(); gh.getRepo=async()=>({owner:gh.owner,clone_url:bare}); const prHead=()=>git(bare,'rev-parse',branch), main=()=>git(bare,'rev-parse','main')
  gh.getPull=async (_,n)=>{const p=gh.pulls.find(p=>p.number===n);return {number:n,state:p.state,merged:p.state==='closed',html_url:p.html_url,merge_commit_sha:p.sha,head:{ref:p.head,sha:prHead(),repo:{full_name:repo}},base:{ref:p.base,sha:main(),repo:{full_name:repo}}}}
  gh.mergePull=async (_,n,head)=>{assert.equal(head,prHead());const parent=main(),sha=git(bare,'commit-tree',`${head}^{tree}`,'-p',parent,'-p',head,'-m','Merge reviewed PR');git(bare,'update-ref','refs/heads/main',sha,parent);const p=gh.pulls.find(p=>p.number===n); Object.assign(p,{state:'closed',sha}); return {merged:true,sha}}
  const id='session-11111111-2222-4333-8abc-555555555555', turns=[]
  const engine=new Chronos({config,github:gh,state:new StateStore(config.storageDir),git:new Git(),queue:new JobQueue(),runTests:async()=>({ok:true}),runSession:async opts=>{
    turns.push(opts); if(turns.length===1) opts.onSessionId(id)
    mkdirSync(join(opts.cwd,'.chronos'),{recursive:true});writeFileSync(join(opts.cwd,'.chronos/result.json'),JSON.stringify({classification:'feature',needsDecision:true,testsPassed:true,summary:'old run'}));return {code:0,sessionId:id}
  }})
  gh.openIssue(number,{title:'feature'});await engine.pollAll();await engine.queue.onIdle()
  const rec=()=>engine.state.getIssue(repo,number), wt=rec().worktree, outside=join(root,'outside');git(root,'clone',bare,outside);git(outside,'switch','-c',branch)
  function publish(content){writeFileSync(join(outside,'feature'),content);git(outside,'commit','-am','outside fix');git(outside,'push','origin',branch);return prHead()}
  const head=publish('enabled\n');writeFileSync(join(wt,'feature'),'enabled\n')
  const key={repo,number,revision:rec().revision},pins={headSha:head,baseSha:base}, call=createRepositoryIssueAction(()=>({config,watcher:{engine}}));const act=(action,extra)=>call({...key,action,...extra})
  return {engine,gh,wt,base,head,id,rec,turns,pins,main,act,publish,bare,branch}
}
for(const mode of ['branch','direct','pr']) test(`Chronos page approval lands exactly the remote fix and leaves private edits intact (${mode})`,async t=>{
  const {act,engine,main,wt,head,base,pins,rec,gh,turns}=await fixture(t,mode)
  writeFileSync(join(wt,'private-note'),'do not touch');const prior=structuredClone(rec()),local=git(wt,'status','--porcelain')
  await assert.rejects(act('continue',{note:'please continue'}),{code:'REMOTE_FIX_CONFLICT'});await engine.queue.onIdle()
  const preview=await act('remote-diff');assert.equal(preview.headSha,head);assert.equal(preview.baseSha,base);assert.match(preview.text,/\+enabled/)
  assert.deepEqual(rec(),prior);assert.equal(main(),base);assert.equal(gh.pulls.length,0)
  let checked=false;engine.runTests=async({cwd})=>{checked=true;assert.notEqual(cwd,wt);assert.equal(git(cwd,'rev-parse','HEAD'),head);assert.equal(readFileSync(join(cwd,'feature'),'utf8'),'enabled\n');return {ok:true}}
  const res=await act('remote-approve',pins);await engine.queue.onIdle();assert.equal(res.ok,true);assert.ok(checked)
  if(mode==='pr') assert.equal(git(wt,'show','-s','--format=%P',main()),`${base} ${head}`); else assert.equal(main(),head)
  assert.equal(rec().phase,'done');assert.equal(rec().mergeReceipt.headSha,head);assert.equal(rec().mergeReceipt.sha,main());assert.equal(rec().mergeReceipt.verification.status,'passed');assert.equal(rec().result,null)
  const completed = buildIssuePage({config:engine.config,watcher:{engine}},null,1,['done']);assert.equal(completed.records[0].merge.sha,main())
  assert.equal(gh.pulls.length,mode==='pr'?1:0);assert.equal(turns.length,1);assert.ok(existsSync(wt));assert.equal(git(wt,'status','--porcelain'),local);assert.equal(git(wt,'rev-parse','HEAD'),base)
  await assert.rejects(act('remote-approve',pins),{status:409})
})

// [medium/regression] An owner's single explicit message, not a diff click or model turn, authorizes the currently bound fix.
test('one typed approval lands the remote fix and returns the confirmed commit without a preview', async t => {
  const {act,main,head,base,turns,rec} = await fixture(t)
  for (const note of ['不批准','如果检查都通过就批准','他说“批准”','批准合入 other','approve merge into MAIN']) {
    await assert.rejects(act('text-approve',{note}),{status:400}); assert.equal(main(),base)
  }
  const receipt = await act('text-approve',{note:'批准'})
  assert.deepEqual(receipt,{ok:true,action:'text-approve',number:1,sha:main(),target:'main'})
  assert.equal(main(),head); assert.equal(rec().mergeReceipt.sha,head); assert.equal(turns.length,1)
  await assert.rejects(act('text-approve',{note:'批准'}),{status:409})
})

test('original-session owner binding fails closed on wrong, busy, duplicate and stale proposals', async t => {
  const { createBoundTextApproval } = await import('../lib/bound-approval.js')
  const {engine,id,rec,main,head,base} = await fixture(t)
  const repo=engine.config.repos[0], state=engine.state, source=()=>({config:engine.config,watcher:{engine}})
  const owner=createBoundTextApproval(source,createRepositoryIssueAction(source),()=>repo)
  const context={action:'context',sessionId:id}, grant={action:'approve',sessionId:id,repo:repo.repo,number:1,revision:rec().revision,text:'批准'}
  assert.deepEqual(await owner(context),{binding:{repo:repo.repo,number:1,revision:rec().revision,target:'main'}})
  assert.deepEqual(await owner({...context,sessionId:id.replace('11111111','99999999')}),{binding:null})
  for(const patch of [{repo:'else/repo'},{number:2},{revision:'old'},{sessionId:id.replace('11111111','99999999')}]) {
    await assert.rejects(owner({...grant,...patch}),{status:409});assert.equal(main(),base)
  }
  await assert.rejects(owner({...grant,actor:'local'}),{status:400})
  engine.queue.active.add(`${repo.repo}#1`);assert.deepEqual(await owner(context),{binding:null});engine.queue.active.clear()
  state.putIssue(repo.repo,2,{sessionId:id,phase:'done'});assert.deepEqual(await owner(context),{binding:null});await assert.rejects(owner(grant),{status:409})
  state.putIssue(repo.repo,2,{sessionId:null});const result=await owner(grant);assert.equal(result.sha,head);assert.equal(main(),head)
  await assert.rejects(owner(grant),{status:409});assert.deepEqual(await owner(context),{binding:null})
})

// [medium/regression] A second publisher or failing verification must never turn the old click into a merge.
test('a changed fix while verifying requires new approval; the original record and target survive',async t=>{
  const {act,engine,main,base,pins,rec,gh,publish}=await fixture(t)
  const preview=await act('remote-diff'), before=structuredClone(rec());assert.equal(preview.headSha,pins.headSha)
  engine.runTests=async()=>{publish('new change\n');return {ok:true}}
  await assert.rejects(act('remote-approve',pins),{code:'REMOTE_CANDIDATE_CHANGED'})
  assert.deepEqual(rec(),before);assert.equal(main(),base);assert.equal(gh.pulls.length,0)
})
test('direct approval rejects a target push racing the final compare and swap',async t=>{
  const {act,engine,bare,base,main,rec,pins}=await fixture(t,'direct');const push=engine.git.pushPinnedBase.bind(engine.git)
  let other;engine.git.pushPinnedBase=async(...args)=>{other=git(bare,'commit-tree',`${base}^{tree}`,'-p',base,'-m','parallel update');git(bare,'update-ref','refs/heads/main',other,base);return push(...args)}
  await assert.rejects(act('remote-approve',pins),{code:'REMOTE_CANDIDATE_CHANGED'});assert.equal(main(),other);assert.ok(!rec().mergeIntent);assert.ok(!rec().mergeReceipt)
})
test('a lost PR acknowledgement is confirmed by the next watcher poll, without replay or restart',async t=>{
  const {act,engine,gh,pins,rec}=await fixture(t,'pr'), perform=gh.mergePull;let calls=0
  gh.mergePull=async(...args)=>{calls++;await perform(...args);throw Error('lost response')}
  await assert.rejects(act('remote-approve',pins),{code:'REMOTE_MERGE_UNCONFIRMED'});await engine.queue.onIdle();assert.ok(rec().mergeIntent);assert.ok(!rec().mergeReceipt)
  await engine.pollAll();await engine.queue.onIdle();assert.equal(calls,1);assert.equal(rec().phase,'done');assert.equal(rec().mergeReceipt.headSha,pins.headSha)
})
test('a PR base race after the last check leaves a reconciliation record, never a false done or second merge',async t=>{
  const {act,engine,gh,base,bare,pins,rec}=await fixture(t,'pr')
  const perform=gh.mergePull;let count=0;gh.mergePull=async(...args)=>{count++;const other=git(bare,'commit-tree',`${base}^{tree}`,'-p',base,'-m','concurrent base');git(bare,'update-ref','refs/heads/main',other,base);return perform(...args)}
  await assert.rejects(act('remote-approve',pins),{code:'REMOTE_MERGE_UNCONFIRMED'});await engine.queue.onIdle();assert.ok(rec().mergeIntent?.responseSha);assert.ok(!rec().mergeReceipt)
  await engine.reconcile(engine.config.repos[0],1);assert.notEqual(rec().phase,'done');assert.ok(!rec().mergeReceipt);assert.equal(count,1)
})
test('failed remote checks leave the worktree and main untouched and no receipt',async t=>{
  const {act,engine,main,base,pins,rec,gh}=await fixture(t);engine.runTests=async()=>({ok:false})
  await assert.rejects(act('remote-approve',pins),{code:'REMOTE_CHECK_FAILED'})
  assert.equal(main(),base);assert.ok(!rec().mergeReceipt);assert.equal(gh.pulls.length,0)
})
test('continue from a matching external fix sends one note to the original CLI without merging',async t=>{
  const {act,engine,main,base,head,pins,turns,id,wt,gh,rec}=await fixture(t)
  const result=await act('remote-continue',{...pins,note:'preserve the default'});await engine.queue.onIdle()
  assert.equal(result.ok,true);assert.equal(turns.length,2);assert.equal(turns[1].sessionId,id);assert.equal(turns[1].cwd,wt);assert.match(turns[1].prompt,/preserve the default/)
  assert.equal(git(wt,'rev-parse','HEAD'),head);assert.equal(main(),base);assert.equal(gh.pulls.length,0);assert.ok(!rec().mergeReceipt)
})
