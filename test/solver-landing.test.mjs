// Medium/spec, issue-solver/v1 §7. Real Git worktrees and remote; only the forge and verification result are synthetic.
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,realpathSync,writeFileSync,mkdirSync,rmSync,readFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {Chronos} from '../lib/chronos.js'
import {Git} from '../lib/git.js'
import {StateStore} from '../lib/state.js'
import {normalizeConfig} from '../lib/config.js'
import {newIssueBinding,routePolicyPin} from '../lib/pstack-dispatch.js'
import {buildIssuePage,buildStatus,solverApprovalStage} from '../lib/status.js'
import {Readable} from 'node:stream'
import {registerManagement} from '../lib/management.js'
import {createRepositoryIssueAction} from '../lib/issue-actions.js'
import {JobQueue} from '../lib/queue.js'
import {FakeGitHub} from './fixtures/fake-github.mjs'
const vectors=JSON.parse(readFileSync(new URL('../docs/issue-solver/v1/vectors.json',import.meta.url))).cases
const localOnly = {mode:'pr', policy:{solverCiMode:'local-only', solverRequiredChecks:[]}, conclusion:null}
async function fixture(t,{path='parser.txt',mode='direct',conclusion='success',policy={},author='me',maintainer,candidate=()=>{},host=false,workflowVersion,taskReview,priorPath,manifest}={}){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'solver-landing-')), checkout=join(root,'repo'),remote=join(root,'remote.git'),name='me/widget',n=42
 t.after(()=>{assert.ok(realpathSync(root)===root && dirname(root)===realpathSync(tmpdir()));rmSync(root,{recursive:true,force:true})})
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  git(root,'init','--bare','-b','main',remote);git(root,'clone',remote,checkout);git(checkout,'config','user.name','fixture');git(checkout,'config','user.email','a@b.invalid');writeFileSync(join(checkout,'README'),'base')
  if(manifest) writeFileSync(join(checkout,'package.json'),manifest[0])
  git(checkout,'add','.');git(checkout,'commit','-qm','base');git(checkout,'push','origin','main');const base=git(checkout,'rev-parse','HEAD')
 const solverConfigFile=join(root,'endpoint.json'),stateDir=join(root,'ledger');mkdirSync(stateDir)
 writeFileSync(solverConfigFile,JSON.stringify({providerId:'fixture',controlKey:'ab'.repeat(32),stateDir}),{mode:0o600})
 const req=structuredClone(vectors.find(c=>c.name==='01-start').message),snap=structuredClone(vectors.find(c=>c.name==='05-candidate').message)
 const config=normalizeConfig({storageDir:join(root,'state'),...(host && {executionMode:'preset:standard'}),repos:[{repo:name,path:checkout,mergeMode:mode,modelSelection:req.task.modelSelection,testCommand:'true',solver:'pstack',solverCommand:process.execPath,solverConfigFile,solverRequiredChecks:['123:test'],solverChecks:req.task.checks,solverAcceptance:req.task.acceptance,...policy}]}),repo=config.repos[0]
 const gh=new FakeGitHub();gh.getRepo=async()=>({owner:gh.owner,clone_url:remote});gh.openIssue(n,{title:'parser',author})
 const maintainerInitiated=maintainer ?? (gh.owner.type==='User' && gh.owner.login.toLowerCase()===author.toLowerCase())
 const state=new StateStore(config.storageDir),e=new Chronos({config,github:gh,git:new Git(),state,queue:new JobQueue(),...(host && {pstackHostSession:{status:async()=>({available:true})}}),logger:{info(){},warn(){},error(){}}});await e.setupRepo(repo)
 const w=await e.git.prepareWorktree(repo,n,config.worktreeRoot,{}),target=await e.target(repo,n)
 if(priorPath){
   mkdirSync(dirname(join(w.dir,priorPath)),{recursive:true});writeFileSync(join(w.dir,priorPath),'temporary')
   git(w.dir,'add','--',priorPath);git(w.dir,'commit','-qm','first attempt');git(w.dir,'revert','--no-edit','HEAD')
 }
  for(const file of [path].flat()){mkdirSync(dirname(join(w.dir,file)),{recursive:true});writeFileSync(join(w.dir,file),'fixed')}
  if(manifest) writeFileSync(join(w.dir,'package.json'),manifest[1])
 git(w.dir,'add','.');git(w.dir,'commit','-qm','fix');const head=git(w.dir,'rev-parse','HEAD')
 const binding=await newIssueBinding(e,repo);assert.equal(binding.solverRoute,host?'host':'repository');assert.ok(binding.solverPolicyPin)
 req.runId=snap.runId='11111111-1111-4111-8111-111111111111';req.task.issue.repo=name;req.task.review=taskReview??repo.solverReview
 Object.assign(req.task.target,{checkout,worktree:w.dir,branch:w.branch,baseSha:base,startHeadSha:base});Object.assign(snap,{baseSha:base,startHeadSha:base});snap.result.headSha=head;snap.result.checks[0].headSha=head;Object.assign(snap.result.review,{baseSha:base,headSha:head});candidate(snap)
 state.putIssue(name,n,{title:'parser',author,solverInitiatorMaintainer:maintainerInitiated,workspacePath:checkout,branch:w.branch,worktree:w.dir,commonDir:w.commonDir,reviewTarget:target,phase:'working',revision:req.runId,...binding,solverPolicyPin:routePolicyPin(repo,binding.solverRoute,workflowVersion),solverBinding:binding.solverEndpointPin,sessionBackend:'pstack',solverTask:req,solverSnapshot:snap,workflowVersion,...(host && {sessionId:snap.execution.sessionRef,solverHostSnapshot:snap,solverHostLocalHead:head,solverHostReviewer:snap.result.review.reviewerRef})});e.verifySolverCommit=async()=>({ok:true,tail:''})
 const checks=()=>conclusion?[{id:1,name:'test',status:'completed',app:{id:123},conclusion,head_sha:head}]:[];gh.checkRuns=async()=>checks()
 gh.getPull=async(_,num)=>{const p=gh.pulls.find(p=>p.number===num);return {draft:false,mergeable:true,mergeable_state:'clean',...p,merged:!!p.mergedSha,merge_commit_sha:p.mergedSha,head:{ref:w.branch,sha:head,repo:{full_name:name}},base:{ref:'main',sha:base,repo:{full_name:name}}}}
 gh.mergePull=async(_,num,sha)=>{assert.equal(sha,head);git(checkout,'fetch','origin',w.branch);git(checkout,'merge','--no-ff','--no-edit',head);const s=git(checkout,'rev-parse','HEAD');git(checkout,'push','origin','main');gh.pulls.find(p=>p.number===num).mergedSha=s;return {merged:true,sha:s}}
 return {run:()=>e.deliverSolver(repo,n,{task:req.task,snapshot:snap}),rec:()=>state.getIssue(name,n),set:data=>state.putIssue(name,n,data),tip:()=>git(remote,'rev-parse','main'),fix:()=>e.git.remoteHead(checkout,'origin',w.branch),ci:x=>{conclusion=x},approve:(overrides={})=>e.approveSolver(repo,n,{revision:req.runId,source:'gui',actor:'local',headSha:head,baseSha:base,stage:state.getIssue(name,n).solverPublishHold===req.runId?'publish':'merge',...overrides}),poll:async()=>{e.pollSolverDeliveries(repo);await e.queue.onIdle()},repo,e,gh,head,base}
}
// Product review split [medium/regression]: actual destination, not a status inferred from green tests.
test('a verified ordinary direct fix automatically reaches main without an owner decision',async t=>{
  const f=await fixture(t,{mode:'direct',conclusion:null});await f.run()
  assert.equal(f.tip(),f.base);assert.equal(f.rec().phase,'awaiting-ci')
  f.ci('success');await f.poll()
  assert.deepEqual([f.tip(),f.rec().phase,f.rec().mergeReceipt?.trigger,f.rec().mergeReceipt?.method,f.gh.pulls.length],[f.head,'done','auto','direct',0])
})
test('a compatible fix touching an explicitly protected file explains why the owner is needed',async t=>{
  const path='lib/preferences.js', f=await fixture(t,{path,policy:{solverSensitivePaths:['lib']}});await f.run()
  const page=buildIssuePage({config:f.e.config,watcher:{engine:f.e}},f.repo.repo,1)
  assert.match(page.records[0].review.functionalChange.reason,/lib\/preferences\.js.*solverSensitivePaths.*「lib」/)
  assert.ok(f.gh.botComments(42).length > 0 && f.gh.botComments(42).every(({body})=>!body.includes(path)), 'private candidate paths stay out of GitHub comments')
  assert.equal(f.tip(),f.base);assert.equal(await f.fix(),'');assert.equal(f.rec().review.guard,'repository-policy')
  assert.match(f.rec().reviewFailure,/仓库.*审核/);assert.doesNotMatch(f.rec().reviewFailure,/差异|代码/)
})
test('PR waits for positive CI, then records the observed remote merge once',async t=>{
 const f=await fixture(t,{mode:'pr',conclusion:null});await f.run();assert.equal(f.rec().phase,'awaiting-ci');assert.equal(f.tip(),f.base);assert.equal(f.gh.pulls.length,1)
 f.ci('success');await f.poll();assert.equal(f.rec().mergeReceipt?.sha,f.tip());assert.notEqual(f.tip(),f.base);await f.poll();assert.equal(f.gh.pulls.length,1)
})
test('sensitive path requires separate publication and landing approval on the bound SHA',async t=>{
 const f=await fixture(t,{path:'.github/workflows/verify.yml'});await f.run()
 const githubOwner={source:'github',actor:'me',commentId:123}
 await assert.rejects(f.approve(githubOwner)); assert.equal(await f.fix(),''); assert.equal(f.rec().phase,'awaiting-approval')
 await assert.rejects(f.approve({stage:'merge'})); await f.approve()
 assert.equal(await f.fix(),f.head); assert.equal(f.tip(),f.base)
 await assert.rejects(f.approve(githubOwner)); await assert.rejects(f.approve({stage:'publish'})); await assert.rejects(f.approve({headSha:f.base}))
 assert.equal(f.tip(),f.base); assert.equal(f.rec().mergeReceipt,undefined)
 await f.approve(); assert.equal(f.tip(),f.head); assert.equal(f.rec().mergeReceipt.trigger,'manual')
})
test('replaying delivery cannot publish a sensitive candidate with an old grant of unknown origin',async t=>{
 const f=await fixture(t,{path:'.github/workflows/verify.yml'})
 // Older versions stored only the run ID, including for grants made from GitHub.
 f.set({solverPublishGrant:f.rec().revision}); await f.run()
 assert.equal(await f.fix(),''); assert.equal(f.tip(),f.base); assert.equal(f.rec().phase,'awaiting-approval')
 assert.equal(f.rec().solverPublishHold,f.rec().revision); assert.equal(f.rec().solverPublishGrant,null)
 await f.approve(); assert.equal(await f.fix(),f.head); assert.equal(f.tip(),f.base)
})
test('lost publication acknowledgement is reconciled by observing the exact remote fix without a second push',async t=>{
 const f=await fixture(t,{mode:'pr',conclusion:null});const publish=f.e.publishFix.bind(f.e);let calls=0
 f.e.publishFix=async(...args)=>{calls++;await publish(...args);throw Error('lost publication acknowledgement')}
 await f.run();assert.equal(f.rec().solverPublishing,f.head);assert.equal(f.rec().phase,'needs-decision');assert.equal(f.rec().attentionKind,'blocked');assert.equal(f.tip(),f.base)
 await f.poll();assert.equal(calls,1);assert.equal(f.rec().phase,'needs-decision');assert.equal(f.gh.pulls.length,0,'recovery cannot submit a possibly lost PR request');assert.equal(f.tip(),f.base)
 await f.gh.createPull('me/widget',{title:'operator-created PR',head:'fix/issue-42',base:'main'});await f.poll();assert.equal(f.rec().phase,'awaiting-ci');assert.equal(f.rec().attentionKind,null);assert.equal(calls,1)
})
test('only a definitive failed check starts a pinned repair and exhausted budgets stop',async t=>{
 const f=await fixture(t,{conclusion:'failure'});let request;f.e.processIssue=async(_r,_n,opts)=>{request=opts};await f.run();assert.equal(request.source,'ci');assert.equal(request.headSha,f.head);assert.equal(request.baseSha,f.base);assert.equal(request.parentRunId,f.rec().solverTask.runId)
 f.set({solverRepairCount:3});request=null;await f.poll();assert.equal(request,null);assert.equal(f.rec().phase,'needs-decision');assert.equal(f.rec().attentionKind,'blocked')
 f.ci('success');await assert.rejects(f.approve());assert.equal(f.tip(),f.base,'a later green CI does not turn a blocked record into a merge grant')
})

// issue-solver/v1 §7, per-repo CI [medium/spec]. The forge and verifier are fakes;
// target pins, publication, merge commit and remote receipt go through real Git.
test('a local-only PR merges the independently verified head without claiming remote CI passed',async t=>{
 const f=await fixture(t,localOnly)
 f.e.verifySolverCommit=async({checkout,command,headSha})=>({ok:checkout===f.repo.path && command===f.repo.testCommand && headSha===f.head,tail:''})
 await f.run()
 const {mergeReceipt,solverCi,revision}=f.rec()
 assert.equal(mergeReceipt?.trigger,'auto',f.rec().reviewFailure)
 assert.equal(mergeReceipt.method,'pr');assert.equal(mergeReceipt.prNumber,f.gh.pulls[0].number)
 assert.equal(mergeReceipt.sha,f.tip());assert.notEqual(f.tip(),f.base)
 assert.equal(mergeReceipt.verification.status,'passed');assert.equal(mergeReceipt.verification.headSha,f.head)
 assert.deepEqual([solverCi.status,solverCi.mode,solverCi.runId,solverCi.headSha,solverCi.baseSha],['not-required','local-only',revision,f.head,f.base])
 const history=()=>buildIssuePage({config:f.e.config,watcher:{engine:f.e}},f.repo.repo,1).records[0]
 assert.equal(history().solverCiStatus,'not-required');assert.equal(history().merge.sha,f.tip())
 for(const stale of [{...solverCi,headSha:f.base},{mode:'local-only',status:'not-required'}]) {
   f.set({solverCi:stale});assert.equal(history().solverCiStatus,undefined)
 }
})
test('an unconfigured required-check list still blocks a PR, even with maintainer approval',async t=>{
 const f=await fixture(t,{mode:'pr',policy:{solverRequiredChecks:[]}})
 await f.run();assert.equal(f.rec().phase,'needs-decision');assert.equal(await f.fix(),f.head)
 await assert.rejects(f.approve());assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt)
})
for(const [condition,options,verify] of [
 ['no independent test is configured',{policy:{...localOnly.policy,testCommand:''}}],
 ['the independent verifier fails',{},async()=>({ok:false,tail:'parser failed'})],
 ['only the writer reviewed its own fix',{candidate:s=>{s.result.review.reviewerRef=s.execution.sessionRef}}],
])test(`local-only does not publish when ${condition}`,async t=>{
 const f=await fixture(t,{...localOnly,...options});if(verify)f.e.verifySolverCommit=verify
 await f.run();assert.equal(f.rec().phase,'needs-decision')
 assert.equal(await f.fix(),'');assert.equal(f.gh.pulls.length,0);assert.equal(f.tip(),f.base)
})
// Impact routing [medium/spec]: missing evidence is not a decision the owner can approve away.
for(const [condition,candidate] of [
 ['a bug was not reproduced',s=>{s.result.reproduction.status='not_reproduced'}],
 ['the effect on the public contract is unknown',s=>{s.result.publicApiChanged=null}],
])test(`delivery is blocked before publication when ${condition}`,async t=>{
 const f=await fixture(t,{...localOnly,candidate});await f.run()
 assert.equal(f.rec().attentionKind,'blocked');assert.equal(await f.fix(),'');assert.equal(f.gh.pulls.length,0)
 assert.doesNotMatch(f.gh.botComments(42).at(-1).body,/\/approve/);await assert.rejects(f.approve());assert.equal(f.tip(),f.base)
})
for(const [condition,options,attentionKind,patch] of [
 ['the issue author is untrusted',{author:'visitor'},'policy'],
 ['the repository requires branch approval',{mode:'branch',policy:{solverRequiredChecks:['123:test']},conclusion:'success'},'policy'],
 ['review was explicitly requested',{},'policy',{reviewRequested:true}],
 ['the public API changes',{author:'visitor',candidate:s=>{s.result.publicApiChanged=true}},'major'],
 ['review was delegated downstream',{policy:{...localOnly.policy,solverReview:'downstream'},candidate:s=>{s.result.review={status:'not_run'}}},'policy'],
])test(`a pinned approval remains actionable as ${attentionKind} when ${condition}`,async t=>{
 const f=await fixture(t,{...localOnly,...options});if(patch)f.set(patch);await f.run()
 assert.equal(f.rec().phase,'awaiting-approval',f.rec().reviewFailure);assert.equal(f.rec().attentionKind,attentionKind)
 assert.equal(f.tip(),f.base);assert.equal(await f.fix(),f.head);assert.ok(!f.rec().mergeReceipt)
 await f.approve();assert.equal(f.rec().mergeReceipt?.trigger,'manual')
})

for(const [condition,patch] of [['a cancelled round',{solverCancel:true}],['a superseded revision',{revision:'superseded'}]])test(`delivery cannot publish ${condition}`,async t=>{
 const f=await fixture(t);f.set(patch);await f.run()
 assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt)
})

// Impact routing [medium/spec]: only the pinned repository objective and checks extend the compatible-fix grant.
const compatibleFeature=s=>{s.result.classification='feature';s.result.reproduction.status='not_applicable'}
for(const [condition,policy,exploratory,manual] of [
 ['the repository objective and checks match',{},false,false],
 ['only the Issue supplied the objective',{solverAcceptance:[]},false,true],
 ['the repository objective differs from the task',{solverAcceptance:['a different outcome']},false,true],
 ['the repository delegated no pinned checks',{solverChecks:[]},false,true],
 ['the candidate predates objective provenance',{},undefined,true],
])test(`a compatible feature respects the repository grant when ${condition}`,async t=>{
 const f=await fixture(t,{...localOnly,policy:{...localOnly.policy,...policy},candidate:compatibleFeature})
 if(exploratory!==undefined)f.set({solverExploratory:exploratory})
 await f.run()
 if(manual){assert.equal(f.rec().attentionKind,'policy');assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt)}
 else {assert.equal(f.rec().mergeReceipt?.trigger,'auto',f.rec().reviewFailure);assert.notEqual(f.tip(),f.base)}
})

// medium/spec: the simple-v1 grant is made by local intake, never by the Issue or the solver.
const simple = {host:true,workflowVersion:'simple-v1',author:'visitor',policy:{solverRequiredChecks:[],solverAcceptance:[]}}
for (const mode of ['direct','pr']) test(`simple-v1: an independently verified compatible feature lands on main via ${mode} without unconfigured CI`,async t=>{
  const f=await fixture(t,{...simple,mode,candidate:compatibleFeature}); await f.run()
  assert.equal(f.rec().phase,'done',f.rec().reviewFailure);assert.equal(f.rec().mergeReceipt?.trigger,'auto')
  assert.equal(f.rec().mergeReceipt.method,mode);assert.equal(f.rec().mergeReceipt.sha,f.tip());assert.notEqual(f.tip(),f.base)
  assert.equal(f.rec().solverCi.status,'not-required');assert.equal(f.rec().mergeReceipt.verification.headSha,f.head)
})

for (const [impact,options] of [
  ['a public contract',{author:'visitor',candidate:s=>{s.result.publicApiChanged=true}}],
  ['a migration',{path:'db/migrations/add-column.sql'}],
  ['a cross-component change',{author:'visitor',path:Array.from({length:30},(_,i)=>`packages/component-${i%6}/source-${i}.js`)}],
]) test(`simple-v1: ${impact} stays private until one exact local publication and merge decision`,async t=>{
  const f=await fixture(t,{...simple,...options});await f.run()
  assert.equal(f.rec().attentionKind,'major');assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  const stage='publish-merge', approve=(extra={})=>f.approve({stage,...extra})
  assert.equal(solverApprovalStage(f.repo,f.rec(),f.e,f.rec().phase),stage)
  for(const bad of [{stage:'publish'},{stage:'merge'},{actor:'visitor'},{source:'github'},{baseSha:f.head},{headSha:f.base}])await assert.rejects(approve(bad))
  assert.equal(await f.fix(),'');await approve();assert.equal(f.tip(),f.head,f.rec().reviewFailure)
  assert.equal(f.rec().mergeReceipt?.trigger,'manual');assert.equal(f.rec().mergeReceipt?.source,'gui');await assert.rejects(approve())
})

for (const [impact,options] of [
  ['a public contract',{author:'me',candidate:s=>{s.result.publicApiChanged=true}}],
  ['a cross-component change',{author:'me',path:Array.from({length:30},(_,i)=>`packages/component-${i%6}/source-${i}.js`)}],
]) test(`simple-v1: a maintainer-initiated ${impact} still lands automatically`,async t=>{
  const f=await fixture(t,{...simple,...options});await f.run()
  assert.equal(f.rec().phase,'done',f.rec().reviewFailure)
  assert.equal(f.rec().solverInitiatorMaintainer,true)
  assert.equal(f.rec().mergeReceipt?.trigger,'auto');assert.equal(f.tip(),f.head)
  assert.equal(f.rec().reviewFailure,'')
})

test('simple-v1: a maintainer-initiated sensitive path still waits for one exact approval',async t=>{
  const f=await fixture(t,{...simple,author:'me',path:'src/auth/session.js'});await f.run()
  assert.equal(f.rec().solverInitiatorMaintainer,true)
  assert.equal(f.rec().attentionKind,'major');assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  await f.approve({stage:'publish-merge'});assert.equal(f.tip(),f.head,f.rec().reviewFailure)
  assert.equal(f.rec().mergeReceipt?.trigger,'manual')
})

test('simple-v1: a maintainer-initiated public contract stays frozen after the maintainer list changes',async t=>{
  const f=await fixture(t,{...simple,author:'me',candidate:s=>{s.result.publicApiChanged=true}})
  f.repo.maintainers=[];f.gh.owner={login:'org',type:'Organization'}
  await f.e.setupRepo(f.repo)
  assert.equal(f.e.isMaintainer(f.repo,'me'),false,'the live identity is no longer a maintainer')
  await f.run()
  assert.equal(f.rec().phase,'done',f.rec().reviewFailure)
  assert.equal(f.rec().mergeReceipt?.trigger,'auto');assert.equal(f.tip(),f.head)
})

for (const [impact,options] of [
  ['a public contract',{candidate:s=>{s.result.publicApiChanged=true}}],
  ['a cross-component change',{path:Array.from({length:30},(_,i)=>`packages/component-${i%6}/source-${i}.js`)}],
]) test(`simple-v1: a pre-upgrade round without a frozen marker keeps ${impact} behind approval`,async t=>{
  const f=await fixture(t,{...simple,author:'me',...options})
  f.set({solverInitiatorMaintainer:undefined});f.repo.maintainers=['me']
  assert.equal(f.rec().solverInitiatorMaintainer,undefined)
  assert.equal(f.e.isMaintainer(f.repo,'me'),true,'a live list must not be enough')
  await f.run()
  assert.equal(f.rec().attentionKind,'major');assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  await f.approve({stage:'publish-merge'});assert.equal(f.tip(),f.head,f.rec().reviewFailure)
  assert.equal(f.rec().mergeReceipt?.trigger,'manual')
})

test('simple-v1: a container command is the receipt and decision gate, without falling back to the host command',async t=>{
  const solverContainer={socket:'/run/chronos/docker.sock',image:`sha256:${'0'.repeat(64)}`,testCommand:'npm test'}
  const f=await fixture(t,{...simple,path:'src/auth/session.js',policy:{...simple.policy,solverContainer,testCommand:''}})
  const attempts=[]
  f.e.verifySolverCommit=async args=>{attempts.push(args);return {ok:true,tail:''}}
  await f.run()
  assert.equal(solverApprovalStage(f.repo,f.rec(),f.e,f.rec().phase),'publish-merge');assert.equal(await f.fix(),'')
  await f.approve({stage:'publish-merge'})
  assert.equal(f.tip(),f.head,f.rec().reviewFailure);assert.equal(f.rec().mergeReceipt.verification.command,'npm test')
  assert.deepEqual(attempts.map(({headSha,command,container})=>[headSha,command,container]),
    [[f.head,'npm test',solverContainer],[f.head,'npm test',solverContainer]])
})

test('only a preauthorized exact root patch increment is exempt from the manifest guard',async t=>{
  const old='{"name":"pkg", "version": "1.2.9"}\n', next=old.replace('1.2.9','1.2.10')
  for(const [enabled,after,path,allowed] of [[true,next,'src.js',true],[false,next,'src.js',false],
    [true,next+'\n','src.js',false],[true,next.replace('1.2.10','1.3.0'),'src.js',false],
    [true,next.replace('}',',"scripts":{"test":"true"}}'),'src.js',false],[true,next,'scripts/build.mjs',false]]) {
    const policy={...simple.policy,solverSensitivePaths:['package.json','scripts'],solverAllowPatchBump:enabled}
    const f=await fixture(t,{...simple,manifest:[old,after],path,policy});await f.run()
    assert.equal(f.rec().phase,allowed?'done':'awaiting-approval',f.rec().reviewFailure)
    assert.equal(f.tip(),allowed?f.head:f.base)
    if (!allowed) assert.equal(await f.fix(),'')
  }
})

// Navigation #12: an outdated registration check must not train the writer to change working code.
test('simple-v1: a failing baseline keeps the reviewed candidate private without spending a repair',async t=>{
  const f=await fixture(t,simple), checks=[], repairs=[]
  f.e.verifySolverCommit=async input=>{checks.push(input);return {ok:false,code:'check_failed',tail:'secret output'}}
  f.e.processIssue=async(...args)=>{repairs.push(args)}
  await f.run()
  assert.deepEqual(checks.map(c=>c.headSha),[f.head,f.base])
  assert.deepEqual(checks[1],{...checks[0],headSha:f.base})
  const row=new StateStore(f.e.config.storageDir).getIssue(f.repo.repo,42)
  assert.equal(row.phase,'needs-decision');assert.match(row.reviewFailure,/基线.*失败/)
  assert.equal(row.solverDiagnosis.kind,'baseline-failed')
  assert.equal(row.solverSnapshot.result.review.headSha,f.head)
  assert.ok(!row.solverVerificationFailure);assert.equal(repairs.length,0)
  assert.doesNotMatch(JSON.stringify([row,f.gh.botComments(42)]),/secret output/)
  assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
})

test('a read-only diagnosis is only local advice, never a grant or a second repair',async t=>{
  const f=await fixture(t,{...simple,policy:{...simple.policy,testCommand:'private-command'}}),requests=[]
  f.set({solverHostFinishedAt:Date.now()})
  f.e.verifySolverCommit=async()=>({ok:false,code:'check_failed',tail:'private-log'})
  f.e.pstackHostSession.run=async opts=>{
    requests.push(opts)
    const sessionRef='session-12345678-1234-4123-8123-123456789003'
    await opts.onSession({role:opts.role,sessionRef})
    return {sessionRef,inspected:true,readPaths:new Set(['parser.txt']),
      text:JSON.stringify({category:'rule-mismatch',evidence:'parser.txt',detail:'private interpretation',approved:true})}
  }
  await f.run();await f.poll()
  assert.equal(requests.length,1);const [req]=requests
  assert.equal(req.role,'reviewer');assert.equal(req.writable,false);assert.ok(!req.runCheck && !req.runTest && !req.runShell)
  assert.doesNotMatch(req.prompt,/private-command|private-log/)
  const view={config:f.e.config,watcher:{engine:f.e,phase:'running'}}
  const row=buildIssuePage(view,f.repo.repo,1).records[0]
  assert.equal(row.recovery.advice,'rule-mismatch');assert.equal(row.recovery.kind,'baseline-failed')
  assert.equal(buildStatus(view).repos[f.repo.repo].verificationHealth.status,'failed')
  assert.doesNotMatch(JSON.stringify([f.rec().solverDiagnosis,row.recovery,f.gh.botComments(42)]),/private-command|private-log|private interpretation/)
  assert.equal(f.rec().phase,'needs-decision');assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
})

test('a saved verification-only update rechecks the same private commit; it cannot change delivery authority',async t=>{
  const f=await fixture(t,simple), checks=[]
  f.set({solverHostFinishedAt:Date.now()})
  f.e.verifySolverCommit=async ({headSha,command})=>{
    checks.push([headSha,command]);return command==='updated' ? {ok:true} : {ok:false,code:'check_failed'}
  }
  await f.run()
  const old=f.rec(), saved=structuredClone(f.e.config)
  f.e.readSavedDispatchConfig=()=>saved
  f.repo.testCommand='updated'
  await f.poll();assert.equal(f.rec().phase,'needs-decision','unsaved change')
  saved.repos[0].testCommand='updated';saved.repos[0].solverSensitivePaths=f.repo.solverSensitivePaths=['new-path']
  await f.poll();assert.equal(f.rec().phase,'needs-decision','policy drift')
  saved.repos[0].solverSensitivePaths=f.repo.solverSensitivePaths=[]
  saved.verificationNode='/changed/node'
  await f.poll();assert.equal(f.rec().phase,'needs-decision','unloaded verifier change')
  f.e.config.verificationNode=saved.verificationNode
  await f.poll();assert.equal(f.rec().phase,'needs-decision','runtime drift is not a command-only update')
  delete saved.verificationNode;delete f.e.config.verificationNode
  await f.poll()
  assert.deepEqual(checks,[[f.head,'true'],[f.base,'true'],[f.head,'updated']])
  assert.equal(f.rec().revision,old.revision);assert.equal(f.tip(),f.head)
  assert.equal(f.rec().solverVerificationHistory.at(-1).kind,'baseline-failed')
  assert.equal(f.rec().mergeReceipt.verification.command,'updated')
})

test('a saved policy withdrawn during the isolated check cannot authorize a push',async t=>{
  const f=await fixture(t,simple), saved=structuredClone(f.e.config)
  f.e.readSavedDispatchConfig=()=>saved
  f.e.verifySolverCommit=async()=>{
    saved.repos[0].solverSensitivePaths=['parser.txt']
    return {ok:true}
  }
  await f.run()
  assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  assert.equal(f.rec().attentionKind,'blocked');assert.ok(!f.rec().solverPublishing)
})

test('repository checks are additive: the failing step is compared in the same container and a missing baseline is not a repair',async t=>{
  const solverContainer={socket:'/tmp/test.sock',image:`sha256:${'a'.repeat(64)}`,testCommand:'smoke'}
  const policy={...simple.policy,solverContainer,solverVerificationChecks:[{id:'behavior',command:'test behavior'}]}
  const f=await fixture(t,{...simple,policy}),checks=[]
  f.e.verifySolverCommit=async ({headSha,command,container})=>{
    checks.push([headSha,command,container]);return command==='smoke' ? {ok:true} : headSha===f.base ? {ok:false,reason:'runtime_unavailable'} : {ok:false,code:'check_failed'}
  }
  await f.run()
  assert.deepEqual(checks,[[f.head,'smoke',solverContainer],[f.head,'test behavior',solverContainer],[f.base,'test behavior',solverContainer]])
  const row=f.rec()
  assert.equal(row.solverDiagnosis.check,'behavior');assert.equal(row.solverDiagnosis.kind,'baseline-unavailable')
  assert.equal(row.solverDiagnosis.baseline,'runtime_unavailable');assert.equal(row.phase,'needs-decision')
  assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
})

test('simple-v1: a failed independent check can only start a pinned fresh repair, not release this commit',async t=>{
  const f=await fixture(t,simple), attempts=[]
  f.e.verifySolverCommit=async({headSha})=>headSha===f.base ? {ok:true,tail:''} : {ok:false,code:'check_failed',tail:'private log'}
  f.e.processIssue=async(...args)=>{attempts.push(args[2])} // no slot yet, keep the same failed candidate
  await f.run();assert.equal(attempts.length,1);assert.equal(attempts[0].source,'verification')
  assert.deepEqual([attempts[0].parentRunId,attempts[0].baseSha,attempts[0].headSha],[f.rec().revision,f.base,f.head])
  assert.doesNotMatch(attempts[0].note,/private log/)
  f.e.verifySolverCommit=async()=>({ok:true,tail:''});await f.run();assert.equal(attempts.length,2)
  assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  f.set({solverRepairCount:3});await f.run();assert.equal(attempts.length,2);assert.equal(f.rec().attentionKind,'blocked')
})

for(const [condition,options] of [
  ['its native round predates this workflow',{host:true}],
  ['a repository endpoint has no native grant',{workflowVersion:'simple-v1'}],
  ['its pinned branch mode requires review',{host:true,workflowVersion:'simple-v1',mode:'branch'}],
])test(`an ordinary candidate keeps the original restrictions when ${condition}`,async t=>{
  const f=await fixture(t,{...options,author:'visitor',candidate:compatibleFeature});await f.run()
  assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt);await assert.rejects(f.approve({stage:'publish-merge'}))
})
for(const [condition,options,mutate] of [
  ['the repository configured no verifier',{policy:{...simple.policy,testCommand:''}},()=>{}],
  ['the sandbox was unavailable',{},f=>{f.e.verifySolverCommit=async()=>({ok:false,tail:'Verification sandbox unavailable.'})}],
  ['a downstream task has no independent review',{taskReview:'downstream',candidate:s=>{s.result.review={status:'not_run'}}},()=>{}],
  ['the sealed reviewer identity differs',{},f=>f.set({solverHostReviewer:'someone-else'})],
])test(`simple-v1: a safety failure is not an approval when ${condition}`,async t=>{
  const f=await fixture(t,{...simple,...options});mutate(f);f.e.processIssue=assert.fail
  await f.run();assert.equal(f.rec().attentionKind,'blocked');await assert.rejects(f.approve({stage:'publish-merge'}))
  assert.equal(f.tip(),f.base);assert.equal(await f.fix(),'');assert.ok(!f.rec().solverVerificationFailure)
})

test('simple-v1: a sealed independent review satisfies a legacy downstream review setting',async t=>{
  const f=await fixture(t,{...simple,policy:{...simple.policy,solverReview:'downstream'},taskReview:'solver'})
  await f.run();assert.equal(f.rec().mergeReceipt?.sha,f.head,f.rec().reviewFailure)
})

test('simple-v1: required checks can finish before GitHub removes its PR rule block',async t=>{
  const f=await fixture(t,{...simple,mode:'pr',policy:{solverRequiredChecks:['123:test']},conclusion:null})
  const get=f.gh.getPull.bind(f.gh);f.gh.getPull=async(...args)=>({...await get(...args),mergeable_state:'blocked'})
  await f.run();assert.equal(f.rec().phase,'awaiting-ci',f.rec().reviewFailure);assert.equal(f.tip(),f.base)
  f.ci('success');f.gh.getPull=get;await f.poll();assert.equal(f.rec().mergeReceipt?.sha,f.tip());assert.notEqual(f.tip(),f.base)
})

test('simple-v1: approval cannot publish if main changes during independent verification',async t=>{
  const f=await fixture(t,{...simple,path:'src/auth/session.js'});await f.run()
  const checkout=f.repo.path
  f.e.verifySolverCommit=async()=>{
    writeFileSync(join(checkout,'README'),'maintainer update')
    for(const args of [['add','--','README'],['commit','-qm','concurrent update'],['push','origin','main']]) execFileSync('git',args,{cwd:checkout,stdio:'ignore'})
    return {ok:true,tail:''}
  }
  await assert.rejects(f.approve({stage:'publish-merge'}));assert.equal(await f.fix(),'');assert.ok(!f.rec().mergeReceipt);assert.notEqual(f.tip(),f.head)
})

// medium/spec: actions and polling must preserve negative and ambiguous outcomes across restarts.
test('simple-v1: red CI after local approval blocks this exact candidate even if CI later turns green',async t=>{
  const f=await fixture(t,{...simple,path:'src/auth/session.js',policy:{solverRequiredChecks:['123:test']},conclusion:null})
  await f.run();await f.approve({stage:'publish-merge'});assert.equal(f.rec().phase,'awaiting-ci');assert.equal(await f.fix(),f.head)
  f.ci('failure');await f.poll();assert.equal(f.rec().attentionKind,'blocked');assert.equal(f.tip(),f.base)
  f.ci('success');await f.poll();await f.run();await assert.rejects(f.approve({stage:'publish-merge'}));assert.equal(f.tip(),f.base)
})
test('simple-v1: a stale grant cannot land a candidate when CI becomes ready',async t=>{
  const f=await fixture(t,{...simple,path:'src/auth/session.js',policy:{solverRequiredChecks:['123:test']},conclusion:null})
  await f.run();await f.approve({stage:'publish-merge'});assert.equal(f.tip(),f.base)
  f.set({solverDeliveryGrant:{...f.rec().solverDeliveryGrant,headSha:f.base},solverPublishGrant:f.rec().revision})
  f.ci('success');await f.poll();assert.equal(f.rec().attentionKind,'blocked');assert.equal(f.tip(),f.base)
})
// Approved workflow card [medium/spec]: these are read-only observations of real Git/queue transitions, not action permissions.
test('a local decision appears on the current candidate only, and merging appears only after the remote receipt',async t=>{
  const f=await fixture(t,{...simple,path:'src/auth/session.js',policy:{solverRequiredChecks:['123:test']},conclusion:null})
  const row=async()=>(await ownerPanel(f).row()).workflowSummary
  await f.run()
  const before=await row(); assert.equal(before?.state,'review'); assert.equal(before.candidateSha,f.head);assert.equal(before.verification,'passed');assert.equal(before.approved,false);assert.equal(before.mergedSha,'')
  await f.approve({stage:'publish-merge'});const granted=await row();assert.equal(granted.state,'verifying');assert.equal(granted.approved,true); assert.equal(granted.mergedSha,'')
  const grant=f.rec().solverDeliveryGrant;f.set({solverDeliveryGrant:{...grant,endpointPin:'retired'}});assert.equal((await row()).approved,false);f.set({solverDeliveryGrant:grant})
  f.ci('success');await f.poll();const done=await row();assert.equal(done.state,'merged');assert.equal(done.mergedSha,f.tip());assert.equal(done.approved,true)
  f.set({mergeReceipt:{...f.rec().mergeReceipt,revision:'retired'}});assert.notEqual((await row())?.state,'merged')
})
test('simple-v1: approval rechecks independent verification before publishing',async t=>{
  const f=await fixture(t,{...simple,path:'src/auth/session.js'});await f.run()
  f.e.verifySolverCommit=async()=>({ok:false,code:'check_failed',tail:''});f.e.processIssue=assert.fail
  await assert.rejects(f.approve({stage:'publish-merge'}));assert.equal(f.rec().attentionKind,'blocked')
  const card=await ownerPanel(f).row()
  assert.equal(card.workflowSummary.state,'blocked');assert.equal(card.workflowSummary.verification,'failed');assert.equal(card.review.verification,'failed')
  assert.equal(card.review.approvalStage,undefined)
  await assert.rejects(f.approve({stage:'publish-merge'}));assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  // Simulate a restart after recording the failed recheck but before updating the phase.
  f.set({phase:'awaiting-approval',attentionKind:'major'});const interrupted=await ownerPanel(f).row()
  assert.equal(interrupted.workflowSummary.state,'blocked');assert.equal(interrupted.review.approvalStage,undefined)
})
for(const [outcome,method] of [['publication','publishFix'],['merge','pushPinnedBase']])test(`simple-v1: an uncertain ${outcome} attempt is never submitted again`,async t=>{
  const f=await fixture(t,{...simple,path:'src/auth/session.js'});let attempts=0
  const adapter=method==='publishFix'?f.e:f.e.git;adapter[method]=async()=>{attempts++;throw Error('transport unavailable')}
  await f.run();await assert.rejects(f.approve({stage:'publish-merge'}));await f.poll();await f.run()
  await assert.rejects(f.approve({stage:'publish-merge'}));assert.equal(attempts,1);assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt)
})

test('sensitive local-only PR needs separate pinned publication and merge approvals',async t=>{
 const f=await fixture(t,{...localOnly,path:'db/migrations/001_update.sql'})
 const stage=(patch={})=>solverApprovalStage(f.repo,{...f.rec(),...patch},f.e,f.rec().phase)
 await f.run();assert.equal(f.rec().attentionKind,'major');assert.equal(stage(),'publish');assert.equal(await f.fix(),'');assert.equal(f.gh.pulls.length,0)
 await assert.rejects(f.approve({stage:'merge'}));await f.approve()
 assert.equal(await f.fix(),f.head);assert.equal(stage(),'merge');assert.equal(f.tip(),f.base)
 const {solverCi:ci}=f.rec()
 for(const patch of [{solverCi:null},...['status','mode','runId','headSha','baseSha'].map(k=>({solverCi:{...ci,[k]:'stale'}}))]) {
   assert.equal(stage(patch),null,JSON.stringify(patch))
 }
 f.set({solverCi:{...ci,runId:'previous-run'}});await assert.rejects(f.approve());assert.equal(f.tip(),f.base);f.set({solverCi:ci})
 await assert.rejects(f.approve({headSha:f.base}));await assert.rejects(f.approve({stage:'publish'}));await assert.rejects(f.approve({actor:'visitor'}))
 await f.approve();assert.equal(f.rec().mergeReceipt?.trigger,'manual');assert.equal(f.rec().mergeReceipt?.sha,f.tip());assert.notEqual(f.tip(),f.base)
})
test('changing required to local-only cannot grant a previously blocked PR',async t=>{
 const f=await fixture(t,{mode:'pr',policy:{solverRequiredChecks:[]}});await f.run();assert.equal(f.rec().phase,'needs-decision')
 f.repo.solverCiMode='local-only';await assert.rejects(f.approve());await f.run()
 assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt)
})
test('a local-only PR with unknown mergeability may land only after GitHub reports it clean',async t=>{
 const f=await fixture(t,localOnly), get=f.gh.getPull.bind(f.gh)
 f.gh.getPull=async(...args)=>({...await get(...args),mergeable:null,mergeable_state:'unknown'})
 await f.run();assert.equal(f.tip(),f.base);assert.equal(f.rec().phase,'awaiting-ci');assert.ok(!f.rec().mergeReceipt)
 f.gh.getPull=get;await f.poll();assert.equal(f.rec().mergeReceipt?.trigger,'auto');assert.notEqual(f.tip(),f.base)
})
test('local-only approval cannot override a changed PR target or a remote rule',async t=>{
 const f=await fixture(t,{...localOnly,author:'visitor'}),get=f.gh.getPull.bind(f.gh);await f.run()
 assert.equal(f.rec().phase,'awaiting-approval')
 for(const [label,change] of [
   ['draft',p=>{p.draft=true}],['closed',p=>{p.state='closed'}],
   ['base pin',p=>{p.base.sha=f.head}],['head pin',p=>{p.head.sha=f.base}],
   ['blocked by rule',p=>{p.mergeable_state='blocked'}],['conflicts',p=>{p.mergeable=false;p.mergeable_state='dirty'}],
   ['missing mergeability',p=>{delete p.mergeable;delete p.mergeable_state}],
 ]){
   f.gh.getPull=async(...args)=>{const p=await get(...args);change(p);return p}
   await assert.rejects(f.approve(),undefined,label);assert.equal(f.tip(),f.base,label);assert.ok(!f.rec().mergeReceipt,label)
 }
})
test('local-only checks remote rules again at merge time and respects a rejected PUT',async t=>{
 const f=await fixture(t,{...localOnly,author:'visitor'});await f.run();assert.equal(f.rec().phase,'awaiting-approval')
 let puts=0
 f.gh.mergePull=async()=>{puts++;throw Object.assign(new Error('branch protection'),{githubStatus:405})}
 // Readiness can change between the solver's decision and the GitHub merge operation.
 const merge=f.e.mergePull.bind(f.e),get=f.gh.getPull.bind(f.gh)
 f.e.mergePull=(...args)=>{f.gh.getPull=async(...a)=>({...await get(...a),mergeable_state:'blocked'});return merge(...args)}
 await assert.rejects(f.approve());assert.equal(puts,0);assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeIntent)
 f.e.mergePull=merge;f.gh.getPull=get
 await assert.rejects(f.approve());assert.equal(puts,1);assert.equal(f.tip(),f.base);assert.ok(!f.rec().mergeReceipt)
})

// The repository-history HTTP route, delivery queue and Git refs; no external service.
function ownerPanel(f) {
  const config=f.e.config, raw=structuredClone(config), watcher={engine:f.e}, source=()=>({config,watcher})
  const peer={principal:{kind:'owner'}}; let handler
  const web={connection:{browserPeer:peer,admit:()=>({peer}),allowsRemoteAuthorities:false},webServer:{protocol:'http:',host:'127.0.0.1',port:4567},
    configEditor:{edit:assert.fail},on:(_,fn)=>{handler=fn}}
  registerManagement({fiber:{entry:{options:{config:raw}}},inject:(_,attach)=>attach(web)},null,(...args)=>buildIssuePage(source(),...args),createRepositoryIssueAction(source))
  const post=async(body,headers={})=>{
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{url:'/api/dk-dsh-chronos/repos',method:'POST',socket:{remoteAddress:'127.0.0.1'},
      headers:{host:'127.0.0.1:4567','x-dk-chronos':'1','content-type':'application/json',...headers}})
    const res={}; await handler(req,{writeHead:s=>{res.status=s},end:b=>{res.data=JSON.parse(b)}},assert.fail); return res
  }
  const row=async()=>{const res=await post({action:'issues',repo:f.repo.repo,page:1});assert.equal(res.status,200);return res.data.records[0]}
  return {post,row,raw,watcher}
}
test('local issue card previews an unpublished sensitive patch and grants only the displayed stage',async t=>{
  const f=await fixture(t,{path:'.github/workflows/change.yml'}); await f.run(); const {post,row,raw,watcher}=ownerPanel(f)
  const record=await row(), key={repo:f.repo.repo,number:record.number,revision:record.revision}, {headSha,baseSha}=record.review
  assert.deepEqual([record.review.approvalStage,record.review.canDiff,record.review.canRemote,record.review.canRequestChanges],['publish',true,false,true])
  assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
  const diff=await post({...key,action:'diff'});assert.equal(diff.status,200);assert.deepEqual([diff.data.headSha,diff.data.baseSha],[headSha,baseSha]);assert.match(diff.data.text,/\+fixed/)
  const publish={...key,headSha,baseSha,action:'approve-publish'}, merge={...publish,action:'approve-merge'}
  assert.equal((await post(publish,{origin:'https://outside.invalid'})).status,403)
  assert.equal((await post({...publish,headSha:baseSha})).status,409); assert.equal((await post(merge)).status,409)
  raw.repos[0].testCommand='changed';assert.equal((await row()).review.approvalStage,undefined);assert.equal((await post(publish)).status,409);raw.repos[0].testCommand=f.repo.testCommand
  watcher.waitingForPrevious=true;assert.equal((await row()).review.approvalStage,undefined);assert.equal((await post(publish)).status,503);watcher.waitingForPrevious=false
  assert.equal(await f.fix(),''); assert.equal((await post(publish)).status,200);assert.equal(await f.fix(),f.head);assert.equal(f.tip(),f.base)
  assert.equal((await post(publish)).status,409);assert.equal((await row()).review.approvalStage,'merge')
  assert.equal((await post(merge)).status,200);assert.equal(f.tip(),f.head);assert.equal(f.rec().mergeReceipt.trigger,'manual');assert.equal((await post(merge)).status,409)
})
test('an offline owner sees why the feature decision is unavailable, not a generic read-only card',async t=>{
  const f=await fixture(t,{path:'.github/workflows/change.yml'});await f.run();const {row,watcher}=ownerPanel(f)
  watcher.engine=undefined
  for(const phase of ['starting','error','stopped']) {
    watcher.phase=phase;const {review}=await row();assert.equal(review.unavailableReason,phase);assert.equal(review.approvalStage,undefined)
  }
  watcher.waitingForPrevious=true;assert.equal((await row()).review.unavailableReason,'handover')
  watcher.engine=f.e;watcher.waitingForPrevious=false;watcher.phase='running';assert.equal((await row()).review.unavailableReason,undefined);assert.equal((await row()).review.approvalStage,'publish')
  assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
})
test('local changes request is a revision-bound note, not publication or landing',async t=>{
  const f=await fixture(t,{path:'.github/workflows/change.yml'});await f.run();const {post,row}=ownerPanel(f), record=await row()
  const req={action:'request-changes',number:record.number,repo:f.repo.repo,revision:record.revision,note:'Keep the current interface.'}
  assert.equal((await post({...req,stage:'publish'})).status,400);assert.equal((await post({...req,note:'  '})).status,400)
  let task; f.e.invokeSolver=async request=>{
    task=request.task
    return {protocol:request.protocol,kind:'snapshot',runId:request.runId,revision:0,state:'accepted',baseSha:task.target.baseSha,startHeadSha:task.target.startHeadSha,execution:null}
  }
  assert.deepEqual(await post(req),{status:200,data:{ok:true,action:req.action,number:req.number}})
  assert.deepEqual(task.followUp,{parentRunId:req.revision,source:'maintainer',note:req.note});assert.equal(f.rec().reviewRequested,true);assert.equal(await f.fix(),'');assert.equal(f.tip(),f.base)
})

for (const [kind,options] of [
  ['a package build/test entry point',{path:'packages/widget/package.json'}],
  ['a reverted sensitive file in the history',{priorPath:'src/security/access.txt'}],
  ['a moderate 16-file change',{path:Array.from({length:16},(_,i)=>`packages/component-${i%4}/source-${i}.js`)}],
  ['a test file matching auth keyword',{path:'test/auth-helper.test.mjs'}],
]) test(`simple-v1: ${kind} automatically merges into main`, async t => {
  const f = await fixture(t, { ...simple, mode: 'direct', ...options })
  await f.run()
  assert.equal(f.rec().phase, 'done', f.rec().reviewFailure)
  assert.equal(f.rec().mergeReceipt?.trigger, 'auto')
  assert.equal(f.tip(), f.head)
})

test('simple-v1: advancing main preserves the old evidence and requires a new writer and reviewer before landing', async t => {
  const f = await fixture(t, { ...simple, mode: 'direct' })
  const old=f.set({solverHostFinishedAt:Date.now()})
  const writer='session-12345678-1234-4123-8123-123456789001', reviewer='session-12345678-1234-4123-8123-123456789002'
  // This regular test uses no delegated checks. The isolation suite covers fresh frozen checks.
  f.repo.solverChecks=[];old.solverTask.task.checks=[];old.solverSnapshot.result.checks=[]
  f.set({solverPolicyPin:routePolicyPin(f.repo,'host','simple-v1')})
  f.e.pstackHostSession.run=async ({role,onSession,onExecution})=>{
    const sessionRef=role==='writer'?writer:reviewer
    await onSession({role,sessionRef})
    if (role==='reviewer') return {sessionRef,inspected:true,text:'{"status":"passed","detail":"Inspected new base"}'}
    await onExecution({sessionRef,confirmedModel:f.repo.modelSelection})
    const {headSha,review,checks,...claims}=old.solverSnapshot.result
    return {sessionRef,inspected:true,paths:new Set(),text:JSON.stringify(claims)}
  }
  writeFileSync(join(f.repo.path, 'other.txt'), 'upstream update')
  for (const args of [['add', '--', 'other.txt'], ['commit', '-qm', 'advance main'], ['push', 'origin', 'main']]) {
    execFileSync('git', args, { cwd: f.repo.path, stdio: 'ignore' })
  }
  const advancedBase = execFileSync('git', ['rev-parse', 'main'], { cwd: f.repo.path, encoding: 'utf8' }).trim()
  const verifiedShas = []
  f.e.verifySolverCommit = async ({ headSha }) => { verifiedShas.push(headSha); return { ok: true, tail: '' } }
  await f.run()
  await f.e.pstackHostBackend.onIdle()
  assert.equal(f.tip(),advancedBase,'no merge from rewritten evidence')
  assert.notEqual(f.rec().revision,old.revision,f.rec().reviewFailure)
  assert.deepEqual(f.rec().solverHistory.at(-1).snapshot,old.solverSnapshot)
  await f.e.processIssue(f.repo,42)
  assert.equal(f.rec().phase, 'done', f.rec().reviewFailure)
  assert.equal(f.rec().solverSnapshot.result.review.reviewerRef,reviewer)
  assert.equal(f.rec().mergeReceipt?.trigger, 'auto')
  assert.notEqual(f.rec().mergeReceipt.sha, f.head)
  assert.equal(verifiedShas[0], f.rec().mergeReceipt.sha)
  assert.doesNotThrow(() => execFileSync('git', ['merge-base', '--is-ancestor', advancedBase, f.tip()], { cwd: f.repo.path, stdio: 'ignore' }))
})

test('simple-v1: a rebase conflict when main advances starts a fresh repair round instead of deadlocking', async t => {
  const f = await fixture(t, { ...simple, mode: 'direct', path: 'README' })
  writeFileSync(join(f.repo.path, 'README'), 'conflicting main update')
  for (const args of [['add', '--', 'README'], ['commit', '-qm', 'conflict main'], ['push', 'origin', 'main']]) {
    execFileSync('git', args, { cwd: f.repo.path, stdio: 'ignore' })
  }
  const advancedBase = execFileSync('git', ['rev-parse', 'main'], { cwd: f.repo.path, encoding: 'utf8' }).trim()
  const old=f.set({solverHostFinishedAt:Date.now()})
  f.e.pstackHostSession.run=async()=>{throw Error('fixture: stop after handoff')}
  await f.run()
  await f.e.pstackHostBackend.onIdle()
  assert.notEqual(f.rec().revision,old.revision,f.rec().reviewFailure)
  assert.equal(f.rec().solverTask.task.target.baseSha, advancedBase)
  assert.equal(f.rec().solverTask.task.target.startHeadSha, advancedBase)
  assert.equal(f.rec().solverHistory.at(-1).snapshot.result.headSha,f.head)
  assert.equal(execFileSync('git',['rev-parse',`refs/chronos/preserved/${old.branch}/${f.head}`],{cwd:f.repo.path,encoding:'utf8'}).trim(),f.head)
  assert.equal(f.tip(), advancedBase)
})

test('CI failure repair note includes check-run failure summary details', async t => {
  const f = await fixture(t, { ...simple, mode: 'pr', policy: { solverRequiredChecks: ['123:test'] }, conclusion: null })
  f.gh.checkRuns = async () => [{
    id: 1, name: 'test', status: 'completed', app: { id: 123 }, conclusion: 'failure',
    head_sha: f.head, output: { title: 'Assertion failed', summary: 'Expected 2 but got 1 in parser.test.mjs' },
  }]
  let repairOpts
  f.e.processIssue = async (_r, _n, opts) => { repairOpts = opts }
  await f.run()
  assert.equal(repairOpts?.source, 'ci')
  assert.match(repairOpts?.note, /Assertion failed.*Expected 2 but got 1/)
})

test('awaiting-ci on one issue does not block another issue in the same repository from starting', async t => {
  const f = await fixture(t, { ...simple, mode: 'pr', policy: { solverRequiredChecks: ['123:test'] }, conclusion: null })
  await f.run()
  assert.equal(f.rec().phase, 'awaiting-ci')
  assert.equal(f.e.solverBusy(f.repo, 99), false)
})

test('simple-v1: read-only network error during local approval preserves awaiting-approval for retry', async t => {
  const f = await fixture(t, { ...simple, mode: 'pr', path: 'src/auth/session.js', policy: { solverRequiredChecks: ['123:test'] }, conclusion: null })
  await f.run()
  assert.equal(f.rec().phase, 'awaiting-approval')
  assert.equal(f.rec().attentionKind, 'major')

  const getIssue = f.gh.getIssue.bind(f.gh)
  f.gh.getIssue = async () => { throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'CHRONOS_GITHUB_NETWORK_UNAVAILABLE' }) }
  await assert.rejects(f.approve({ stage: 'publish-merge' }), { status: 503, code: 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE' })
  assert.equal(f.rec().phase, 'awaiting-approval')
  assert.equal(f.rec().attentionKind, 'major')
  assert.equal(f.rec().solverPublishing, null)

  f.gh.getIssue = getIssue
  await f.approve({ stage: 'publish-merge' })
  assert.equal(f.rec().phase, 'awaiting-ci')
  assert.equal(await f.fix(), f.head)
  f.ci('success'); await f.poll()
  assert.equal(f.rec().phase, 'done')
  assert.equal(f.rec().mergeReceipt?.trigger, 'manual')
})

test('simple-v1: network failure during publishFix still prevents duplicate publication and explains network cause', async t => {
  const f = await fixture(t, { ...simple, mode: 'pr', path: 'src/auth/session.js' })
  let attempts = 0
  f.e.publishFix = async () => { attempts++; throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }) }
  await f.run()
  await assert.rejects(f.approve({ stage: 'publish-merge' }), { status: 503, code: 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE' })
  assert.equal(attempts, 1)
  assert.equal(f.rec().phase, 'needs-decision')
  assert.equal(f.rec().attentionKind, 'blocked')
  assert.match(f.rec().reviewFailure, /连接 GitHub 或远端仓库失败（网络或代理异常）/)
  await assert.rejects(f.approve({ stage: 'publish-merge' }))
  assert.equal(attempts, 1)
})

test('simple-v1: read-only network failure backs off across restart and blocks after three retries', async t => {
  const f = await fixture(t, { ...simple, mode: 'pr' })
  let reads=0
  f.e.now=()=>new Date(f.gh.clock)
  f.e.git.remoteRefs = async () => { reads++;throw Object.assign(new Error('offline'), { code: 'CHRONOS_GIT_READ_UNAVAILABLE' }) }
  await f.run()
  for (const delay of [30000,60000,120000]) {
    const row=new StateStore(f.e.config.storageDir).getIssue(f.repo.repo,42)
    assert.equal(row.phase,'working');assert.equal(row.solverRetry.at,f.gh.clock+delay)
    const before=reads;await f.run();assert.equal(reads,before)
    f.gh.clock=row.solverRetry.at;await f.run()
  }
  assert.equal(f.rec().phase, 'needs-decision')
  assert.equal(f.rec().attentionKind, 'blocked')
  assert.match(f.rec().reviewFailure, /连接 GitHub 或远端仓库失败（网络或代理异常）/)
})
