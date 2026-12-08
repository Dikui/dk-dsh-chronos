// Large/spec: opt-in test across two real checkouts, detached provider, installed DSH,
// offline model adapter, actual Git and local verification. No user profile or GitHub writes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Readable } from 'node:stream'
import { registerManagement } from '../lib/management.js'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

// Drive the same local-owner endpoint used by the selector. The editor below
// persists only this test's temporary settings, never a real DSH profile.
function modeEditor(raw) {
 const entry={options:{config:raw}}, peer={principal:{kind:'owner'}}; let handle
 const web={connection:{allowsRemoteAuthorities:false,browserPeer:peer,admit:()=>({peer})},webServer:{host:'127.0.0.1',protocol:'http:',port:4100},
   configEditor:{edit:async(_,change)=>{entry.options.config=change(entry.options.config)}},on:(_,fn)=>{handle=fn}}
 registerManagement({fiber:{entry},inject:(_,fn)=>fn(web)})
 async function post(data) {
   const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{method:'POST',url:'/api/dk-dsh-chronos/repos',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:4100','x-dk-chronos':'1','content-type':'application/json'}})
   let status,body;await handle(req,{writeHead:s=>{status=s},end:s=>{body=JSON.parse(s)}},assert.fail);assert.equal(status,200,JSON.stringify(body));return body
 }
 return {config:()=>normalizeConfig(entry.options.config),save:async mode=>{const list=await post({action:'list'}); const option=list.executionMode.options.find(row=>row.id===mode); assert.equal(option?.available,true,option?.reason); const saved=await post({action:'set-mode',mode,revision:list.revision});assert.equal(saved.executionMode.selected,mode)}}
}

const pkg=process.env.PSTACK_TEST_PACKAGE, dsh=process.env.PSTACK_TEST_DSH_CLI
const name='me/widget', number=42
const options={skip:(!pkg || !dsh) && 'Set PSTACK_TEST_PACKAGE and PSTACK_TEST_DSH_CLI',timeout:90_000}
for (const managed of [false,true]) test(managed ? 'global Pstack provisions the backend once and its candidate survives a watcher restart' : 'a real background Pstack candidate survives a watcher restart and only lands after approval',options,async t=>{
 const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'chronos-pstack-e2e-'))
 t.after(()=>{assert.equal(dirname(realpathSync(root)),parent);rmSync(root,{recursive:true,force:true})})
 const checkout=join(root,'checkout'),wtRoot=join(root,'trees'),remote=join(root,'remote.git'),configFile=join(root,'control.json'),cli=realpathSync(join(pkg,'solver/cli.js'))
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();mkdirSync(wtRoot)
 git(root,'init','--bare','-b','main',remote);git(root,'clone',remote,checkout);git(checkout,'config','user.name','fixture');git(checkout,'config','user.email','test@example.invalid');writeFileSync(join(checkout,'main.txt'),'original\n');git(checkout,'add','.');git(checkout,'commit','-qm','base');git(checkout,'push','origin','main');const base=git(checkout,'rev-parse','HEAD')
 const control={providerId:'local-fixture',stateDir:join(root,'ledger'),checkout,worktreeRoot:wtRoot,controlKey:randomBytes(32).toString('hex'),runner:{dshCommand:realpathSync(dsh),adapterModule:realpathSync(join(pkg,'test/fixtures/solver-adapter.mjs'))}}
 writeFileSync(configFile,JSON.stringify(managed?control.runner:control),{mode:0o600});if(!managed)execFileSync(process.execPath,[cli,'init'],{env:{PATH:'/usr/bin:/bin',ELECTRON_RUN_AS_NODE:'1',PSTACK_ISSUE_SOLVER_CONFIG:JSON.stringify(control)}})
 const editor=modeEditor({...(managed?{pstackCommand:cli,pstackRunnerConfigFile:configFile}:{}),storageDir:join(root,'chronos'),worktreeRoot:wtRoot,startFrom:'all-open',repos:[{repo:name,path:checkout,modelSelection:{provider:'offline',model:'local'},baseBranch:'main',mergeMode:'branch',...(managed?{}:{solver:'pstack',solverCommand:cli,solverConfigFile:configFile}),solverChecks:[{id:'content',argv:['/usr/bin/grep','-q','revised','main.txt']}],solverReview:'solver',testCommand:'/usr/bin/grep -q revised main.txt'}]})
 const gh=new FakeGitHub();gh.getRepo=async()=>({owner:gh.owner,clone_url:remote});gh.openIssue(number,{author:'me',title:'Local edit scenario',body:'## Plan\nFix the content regression.\n## Acceptance\n- main.txt is revised.'})
 if(managed) await editor.save('pstack')
 function watcher(){const config=editor.config();return new Chronos({config,github:gh,git:new Git(),state:new StateStore(config.storageDir),queue:new JobQueue(),logger:{info(){},warn(){},error:console.error},runSession:()=>assert.fail('legacy fallback is forbidden')})}
 let e=watcher();const cycle=async()=>{await e.pollAll();await e.queue.onIdle()};await cycle();const runId=e.state.getIssue(name,number)?.solverTask?.runId;assert.ok(runId,'persisted task before restart');await e.stop();e=watcher();t.after(()=>e.stop());await e.start();await e.queue.onIdle()
 for(let i=0;i<160;i++){const rec=e.state.getIssue(name,number);if(['needs-decision','failed','awaiting-approval','done'].includes(rec?.phase))break;await delay(150);await cycle()}
 const rec=e.state.getIssue(name,number);assert.equal(rec.phase,'awaiting-approval',`${rec.phase}: ${rec.reviewFailure||rec.error||rec.solverSnapshot?.result?.code}`);assert.equal(rec.solverTask.runId,runId);assert.equal(rec.solverSnapshot.result.status,'candidate_ready');assert.equal(rec.solverSnapshot.result.review.status,'passed');assert.equal(rec.review.verification.status,'passed');assert.equal(base,git(remote,'rev-parse','main'))
 // The forge never controls the operator lease. Only local owner approval of these pins can land the candidate.
 gh.userComment(number,'me','/approve');await cycle();assert.equal(base,git(remote,'rev-parse','main'))
 await e.reviewAction(e.config.repos[0],{number,action:'approve',revision:runId,headSha:rec.review.headSha,baseSha:rec.review.baseSha,stage:'merge'},'local')
 assert.equal(git(remote,'show','main:main.txt'),'revised');assert.equal(e.state.getIssue(name,number).mergeReceipt?.sha,git(remote,'rev-parse','main'));assert.equal(readFileSync(configFile,'utf8'),JSON.stringify(managed?control.runner:control))
})
