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
import {loadSolverEndpoint} from '../lib/pstack-cli.js'
import {JobQueue} from '../lib/queue.js'
import {FakeGitHub} from './fixtures/fake-github.mjs'
const vectors=JSON.parse(readFileSync(new URL('../docs/issue-solver/v1/vectors.json',import.meta.url))).cases
async function fixture(t,{path='parser.txt',mode='direct',conclusion='success'}={}){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'solver-landing-')), checkout=join(root,'repo'),remote=join(root,'remote.git'),name='me/widget',n=42
 t.after(()=>{assert.ok(realpathSync(root)===root && dirname(root)===realpathSync(tmpdir()));rmSync(root,{recursive:true,force:true})})
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 git(root,'init','--bare','-b','main',remote);git(root,'clone',remote,checkout);git(checkout,'config','user.name','fixture');git(checkout,'config','user.email','a@b.invalid');writeFileSync(join(checkout,'README'),'base');git(checkout,'add','.');git(checkout,'commit','-qm','base');git(checkout,'push','origin','main');const base=git(checkout,'rev-parse','HEAD')
 const solverConfigFile=join(root,'endpoint.json'),stateDir=join(root,'ledger');mkdirSync(stateDir)
 writeFileSync(solverConfigFile,JSON.stringify({providerId:'fixture',controlKey:'ab'.repeat(32),stateDir}),{mode:0o600})
 const config=normalizeConfig({storageDir:join(root,'state'),repos:[{repo:name,path:checkout,mergeMode:mode,modelSelection:{provider:'example',model:'solver'},testCommand:'true',solver:'pstack',solverCommand:process.execPath,solverConfigFile,solverRequiredChecks:['123:test']}]}),repo=config.repos[0]
 const gh=new FakeGitHub();gh.getRepo=async()=>({owner:gh.owner,clone_url:remote});gh.openIssue(n,{title:'parser'})
 const state=new StateStore(config.storageDir),e=new Chronos({config,github:gh,git:new Git(),state,queue:new JobQueue(),logger:{info(){},warn(){},error(){}}});await e.setupRepo(repo)
 const w=await e.git.prepareWorktree(repo,n,config.worktreeRoot,{}),target=await e.target(repo,n);mkdirSync(dirname(join(w.dir,path)),{recursive:true});writeFileSync(join(w.dir,path),'fixed');git(w.dir,'add','.');git(w.dir,'commit','-qm','fix');const head=git(w.dir,'rev-parse','HEAD')
 const req=structuredClone(vectors.find(c=>c.name==='01-start').message),snap=structuredClone(vectors.find(c=>c.name==='05-candidate').message);req.task.issue.repo=name;Object.assign(req.task.target,{checkout,worktree:w.dir,branch:w.branch,baseSha:base,startHeadSha:base});Object.assign(snap,{baseSha:base,startHeadSha:base});snap.result.headSha=head;snap.result.checks[0].headSha=head;Object.assign(snap.result.review,{baseSha:base,headSha:head})
 state.putIssue(name,n,{title:'parser',author:'me',workspacePath:checkout,branch:w.branch,worktree:w.dir,commonDir:w.commonDir,reviewTarget:target,phase:'working',revision:req.runId,solver:'pstack',solverBinding:loadSolverEndpoint(repo,config.worktreeRoot).binding,sessionBackend:'pstack',solverTask:req,solverSnapshot:snap});e.verifySolverCommit=async()=>({ok:true,tail:''})
 const checks=()=>conclusion?[{id:1,name:'test',status:'completed',app:{id:123},conclusion,head_sha:head}]:[];gh.checkRuns=async()=>checks()
 gh.getPull=async(_,num)=>{const p=gh.pulls.find(p=>p.number===num);return {...p,merged:!!p.mergedSha,merge_commit_sha:p.mergedSha,head:{ref:w.branch,sha:head,repo:{full_name:name}},base:{ref:'main',sha:base,repo:{full_name:name}}}}
 gh.mergePull=async(_,num,sha)=>{assert.equal(sha,head);git(checkout,'fetch','origin',w.branch);git(checkout,'merge','--no-ff','--no-edit',head);const s=git(checkout,'rev-parse','HEAD');git(checkout,'push','origin','main');gh.pulls.find(p=>p.number===num).mergedSha=s;return {merged:true,sha:s}}
 return {run:()=>e.deliverSolver(repo,n,{task:req.task,snapshot:snap}),rec:()=>state.getIssue(name,n),set:data=>state.putIssue(name,n,data),tip:()=>git(remote,'rev-parse','main'),fix:()=>e.git.remoteHead(checkout,'origin',w.branch),ci:x=>{conclusion=x},approve:(overrides={})=>e.approveSolver(repo,n,{revision:req.runId,source:'github',actor:'me',commentId:null,headSha:head,baseSha:base,stage:state.getIssue(name,n).solverPublishHold===req.runId?'publish':'merge',...overrides}),poll:async()=>{e.pollSolverDeliveries(repo);await e.queue.onIdle()},e,gh,head,base}
}
test('PR waits for positive CI, then records the observed remote merge once',async t=>{
 const f=await fixture(t,{mode:'pr',conclusion:null});await f.run();assert.equal(f.rec().phase,'awaiting-ci');assert.equal(f.tip(),f.base);assert.equal(f.gh.pulls.length,1)
 f.ci('success');await f.poll();assert.equal(f.rec().mergeReceipt?.sha,f.tip());assert.notEqual(f.tip(),f.base);await f.poll();assert.equal(f.gh.pulls.length,1)
})
test('sensitive path requires separate publication and landing approval on the bound SHA',async t=>{
 const f=await fixture(t,{path:'.github/workflows/verify.yml'});await f.run();assert.equal(await f.fix(),'');assert.equal(f.rec().phase,'awaiting-approval');await assert.rejects(f.approve({stage:'merge'}));await f.approve();assert.equal(await f.fix(),f.head);assert.equal(f.tip(),f.base);await assert.rejects(f.approve({stage:'publish'}));await assert.rejects(f.approve({headSha:f.base}));await f.approve();assert.equal(f.tip(),f.head);assert.equal(f.rec().mergeReceipt.trigger,'manual')
})
test('lost publication acknowledgement is reconciled by observing the exact remote fix without a second push',async t=>{
 const f=await fixture(t,{mode:'pr',conclusion:null});const publish=f.e.publishFix.bind(f.e);let calls=0
 f.e.publishFix=async(...args)=>{calls++;await publish(...args);throw Error('lost publication acknowledgement')}
 await f.run();assert.equal(f.rec().solverPublishing,f.head);assert.equal(f.rec().phase,'needs-decision');assert.equal(f.tip(),f.base)
 await f.poll();assert.equal(calls,1);assert.equal(f.rec().phase,'needs-decision');assert.equal(f.gh.pulls.length,0,'recovery cannot submit a possibly lost PR request');assert.equal(f.tip(),f.base)
 await f.gh.createPull('me/widget',{title:'operator-created PR',head:'fix/issue-42',base:'main'});await f.poll();assert.equal(f.rec().phase,'awaiting-ci');assert.equal(calls,1)
})
test('only a definitive failed check starts a pinned repair and exhausted budgets stop',async t=>{
 const f=await fixture(t,{conclusion:'failure'});let request;f.e.processIssue=async(_r,_n,opts)=>{request=opts};await f.run();assert.equal(request.source,'ci');assert.equal(request.headSha,f.head);assert.equal(request.baseSha,f.base);assert.equal(request.parentRunId,f.rec().solverTask.runId)
 f.set({solverRepairCount:3});request=null;await f.poll();assert.equal(request,null);assert.equal(f.rec().phase,'needs-decision');await assert.rejects(f.approve());assert.equal(f.tip(),f.base)
})
