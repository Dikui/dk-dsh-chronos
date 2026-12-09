// Medium/spec: owner dispatch queues survive watcher replacement without replaying review authority.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { createRepositoryIssueAction } from '../lib/issue-actions.js'
import { newIssueBinding } from '../lib/pstack-dispatch.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { buildIssuePage } from '../lib/status.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const repo = 'team/project', modelSelection = { provider:'fixture', model:'fixture' }
const original = '11111111-1111-4111-8111-111111111111'
const session = n => `session-10000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const git = (cwd, ...args) => execFileSync('git', ['-c','user.name=fixture','-c','user.email=fixture@invalid',...args], { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()

async function setup(t, action, permissionMode = 'workspace-write') {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'chronos-owner-queue-')))
  const path = join(root,'checkout'), remote = join(root,'remote.git')
  git(root,'init','-b','main',path)
  writeFileSync(join(path,'source.txt'),'initial')
  git(path,'add','source.txt'); git(path,'commit','-m','initial')
  git(root,'clone','--bare',path,remote); git(path,'remote','add','origin',remote)
  const config = normalizeConfig({ storageDir:join(root,'state'), executionMode:'pstack', startFrom:'all-open',
    repos:[{repo,path,modelSelection,mergeMode:'direct',testCommand:'test -f source.txt',permissionMode}] })
  // In-memory forge and deterministic Host session transport, real Host round state and offline Git worktrees.
  const github = new FakeGitHub(), calls = [], entered = Promise.withResolvers(), blocker = Promise.withResolvers()
  github.getRepo = async () => ({owner:github.owner,clone_url:remote})
  github.openIssue(1,{title:'Correct the output',body:'## Acceptance\n- Correct output'})
  const run = async ({role,cwd,onSession,onExecution}) => {
    const sessionRef = session(calls.length+1), number = Number(cwd.split('issue-').at(-1))
    calls.push({sessionRef, number, role})
    await onSession({sessionRef,role}); await onExecution({sessionRef,confirmedModel:modelSelection})
    if (number === 2) { entered.resolve(); await blocker.promise }
    if (action !== 'redispatch' && calls.length === 1) {
      writeFileSync(join(cwd,'source.txt'),'unfinished changes')
      throw Error('fixture writer stopped after editing')
    }
    return {sessionRef,inspected:true,text:JSON.stringify({status:'no_change',reason:'answered',summary:'Checked output',evidence:'Read source'})}
  }
  let saved = config, e, working = false
  const open = (config, readSaved = () => saved) => new Chronos({ config, state:new StateStore(config.storageDir), queue:new JobQueue(),
    github, git:new Git(), now:() => new Date(github.clock), logger:{info(){},warn(){},error(){}},
    readSavedDispatchConfig:readSaved, isSessionWorking:r => working && r.number === 1,
    pstackHostSession:{status:async () => ({available:true}),run} })
  e = open(config)
  t.after(async () => { blocker.resolve(); await e.stop(); rmSync(root,{recursive:true,force:true}) })
  const cycle = async () => { await e.pollAll(); await e.queue.onIdle() }
  const drain = async () => { await cycle(); await e.pstackHostBackend.onIdle(); await cycle() }
  const state = () => e.state.getIssue(repo,1), current = () => ({config:e.config,watcher:{engine:e},isSessionWorking:e.isSessionWorking})
  if (action !== 'redispatch') {
    await drain()
    assert.equal(state().phase,'failed')
  } else {
    const binding = await newIssueBinding(e,config.repos[0])
    e.state.putIssue(repo,1,{...binding,phase:'needs-decision',workspacePath:path,revision:original})
  }
  const prior = state(), request = {action,repo,number:1,revision:prior.revision}
  const row = () => buildIssuePage(current(),repo,1,undefined,undefined,undefined,saved).records.find(r => r.number === 1)
  const submit = () => createRepositoryIssueAction(current)(request,() => saved)
  const busy = async () => { github.openIssue(2,{title:'Hold the repo slot'}); await cycle(); await entered.promise }
  const restart = async (next = config, beforeStart = () => {}) => { await e.stop(); e = open(next); beforeStart(e); await e.start() }
  const advance = () => {
    writeFileSync(join(path,'source.txt'),'main advanced after acceptance')
    git(path,'commit','-am','advance main')
    git(remote,'fetch',path,'refs/heads/main:refs/heads/main')
    return git(remote,'rev-parse','main')
  }
  return {github,calls,state,row,submit,busy,drain,restart,advance,prior,config,path,
    worktree:join(config.worktreeRoot,'team__project','issue-1'),
    flushLabels:() => e.issueLabelTasks.get(`${repo}#1`), release:() => blocker.resolve(),
    save:next => { saved = next }, sessionWorking:() => { working = true }, engine:() => e,
    revise:() => e.state.putIssue(repo,1,{revision:session(999).slice(8)}) }
}

for (const action of ['redispatch','reset-rerun']) test(`${action} is acknowledged durably while a Host writer owns the repo, then executes once after restart`, { timeout:8000 }, async t => {
  const s = await setup(t,action)
  // The reset is authorized under the first container policy, not a global upgrade of the old run.
  if (action === 'reset-rerun') s.config.repos[0].solverContainer = firstContainer
  assert.equal(s.row()[action === 'redispatch' ? 'canRedispatch' : 'canResetRerun'],true)
  await s.busy()
  // Prove the request finishes without releasing the occupying Host writer.
  const receipt = await Promise.race([s.submit(),new Promise(resolve => setTimeout(() => resolve('still waiting'),100).unref())])
  assert.deepEqual(receipt,{ok:true,action,number:1,queued:true})
  assert.equal(s.row().phase,'queued')
  assert.equal(s.row().queuedDispatchAction,action)
  assert.equal(s.row().canRedispatch,undefined); assert.equal(s.row().canResetRerun,undefined)
  assert.equal(s.row().review?.canRequestChanges,undefined)
  await s.flushLabels(); assert.deepEqual(s.github.labelsOf(1),['chronos:queued'])
  assert.equal(s.state().revision,s.prior.revision)
  const disk = new StateStore(s.config.storageDir), rec = disk.getIssue(repo,1)
  assert.equal(buildIssuePage({config:s.config,watcher:{engine:{state:disk}}},repo,1).records.find(r => r.number === 1).phase,'queued')
  assert.equal(rec.revision,s.prior.revision)
  await assert.rejects(s.submit(),{status:409})
  const latest = s.advance()
  s.release(); await s.restart(); await s.drain(); await s.drain(); await s.drain()
  const run = s.state()
  assert.notEqual(run.revision,s.prior.revision)
  assert.equal(run.phase,'done')
  assert.equal(run.solverTask.task.target.baseSha,latest)
  assert.equal(run.solverTask.task.target.startHeadSha,latest)
  assert.equal(run.reviewRequested,action === 'redispatch')
  assert.equal(run.mergeIntent ?? null,null); assert.equal(run.solverDeliveryGrant ?? null,null)
  assert.equal(git(s.worktree,'ls-remote','--heads','origin','fix/issue-1'),'')
  if (action === 'reset-rerun') {
    assert.equal(run.solverTask.task.followUp.parentRunId,s.prior.revision)
    const [old] = run.solverHistory
    assert.equal(old.sessionId,s.prior.sessionId); assert.notEqual(run.sessionId,old.sessionId)
    assert.deepEqual(old.task,s.prior.solverTask); assert.deepEqual(old.snapshot,s.prior.solverSnapshot)
    assert.equal(old.policyPin,s.prior.solverPolicyPin); assert.notEqual(run.solverPolicyPin,old.policyPin)
    assert.equal(git(s.worktree,'show',`${old.stash.sha}:source.txt`),'unfinished changes')
  } else {
    assert.equal(run.attempt,1); assert.equal(run.solverTask.task.followUp,undefined)
    assert.deepEqual(run.solverHistory,[])
  }
  assert.equal(readFileSync(join(s.worktree,'source.txt'),'utf8'),'main advanced after acceptance')
  assert.equal(s.calls.filter(r => r.number === 1).length,action === 'reset-rerun' ? 2 : 1)
})

test('an already read-only repository can redispatch immediately but cannot queue a deferred start', async t => {
  const s = await setup(t,'redispatch','read-only')
  await s.busy()
  await assert.rejects(s.submit(),{status:409})
  assert.equal(s.state().queuedOwnerDispatch,undefined)
  s.release(); await s.drain()
  assert.equal(s.calls.filter(r => r.number === 1).length,0)
  assert.deepEqual(await s.submit(),{ok:true,action:'redispatch',number:1})
  await s.drain()
  assert.equal(s.state().phase,'done')
  assert.equal(s.calls.filter(r => r.number === 1).length,1)
})

for (const [action,scenario] of [
  ['redispatch','hot read-only'], ['reset-rerun','read-only on restart'], ['reset-rerun','session running'],
  ['redispatch','revision changed'], ['redispatch','checkout replaced'], ['reset-rerun','remote replaced'],
  ['redispatch','closed issue'], ['reset-rerun','closed issue'],
]) test(`${action} drops a queued request without a new writer when ${scenario}`, async t => {
  const s = await setup(t,action), readOnly = {...s.config,repos:[{...s.config.repos[0],permissionMode:'read-only'}]}
  const base = git(s.path,'rev-parse','HEAD'), calls = s.calls.filter(r => r.number === 1).length
  await s.busy(); assert.equal((await s.submit()).queued,true)
  if (scenario === 'read-only on restart' || scenario === 'hot read-only') s.save(readOnly)
  if (scenario === 'revision changed') s.revise()
  if (scenario === 'session running') s.sessionWorking()
  if (scenario === 'closed issue') s.github.issues.get(1).state = 'closed'
  if (scenario === 'checkout replaced') {
    // Same path, Git data, remote, branch and commits, but a different canonical checkout inode.
    renameSync(s.path,`${s.path}-old`)
    git(`${s.path}-old`,'clone',git(`${s.path}-old`,'remote','get-url','origin'),s.path)
  }
  if (scenario === 'remote replaced') git(s.path,'remote','set-url','origin',s.path)
  const revision = s.state().revision
  s.release()
  if (scenario === 'read-only on restart') await s.restart(readOnly)
  await s.drain(); await s.drain()
  assert.equal(s.state().queuedOwnerDispatch,null)
  assert.equal(s.state().revision,revision)
  assert.equal(s.row().queuedDispatchAction,undefined)
  assert.ok(!s.github.labelsOf(1).includes('chronos:queued'))
  assert.equal(s.calls.filter(r => r.number === 1).length,calls)
  if (scenario === 'closed issue') assert.equal(s.state().phase,'done')
  if (action === 'reset-rerun') {
    assert.equal(git(s.worktree,'rev-parse','HEAD'),base)
    assert.equal(readFileSync(join(s.worktree,'source.txt'),'utf8'),'unfinished changes')
    assert.equal(s.state().solverStash ?? null,null)
    assert.equal(s.state().sessionId,s.prior.sessionId)
  } else assert.equal(existsSync(s.worktree),false)
})

const firstContainer = {socket:'/run/docker-fixture.sock',image:`sha256:${'1'.repeat(64)}`}

for (const action of ['retry-failed','reset-rerun']) test(`${action} refuses a changed container after the operator request and before preserving or moving files`, async t => {
  const s = await setup(t,action), cfg=s.config.repos[0]
  cfg.solverContainer=firstContainer
  if (action==='reset-rerun') git(s.worktree,'commit','-am','failed commit')
  const tip=git(s.worktree,'rev-parse','HEAD')
  writeFileSync(join(s.worktree,'pending.txt'),'not yet stashed')
  await s.busy(); assert.equal((await s.submit()).queued,true)
  assert.equal(s.row().queuedDispatchAction,action)
  // During execution, both the watcher's live repo AND the saved repo switch image.
  // Checking current settings against one another is not sufficient authorization.
  const adapter=s.engine().git
  const boundary=action==='retry-failed' ? 'stash' : 'remoteBase', operation=adapter[boundary].bind(adapter)
  let changed=false
  adapter[boundary]=async (dir,...args)=>{
    if (dir===s.worktree) { changed=true; cfg.solverContainer={...firstContainer,image:`sha256:${'2'.repeat(64)}`} }
    return operation(dir,...args)
  }
  s.release(); await s.drain(); await s.drain()
  assert.equal(changed,true); assert.equal(s.state().revision,s.prior.revision)
  assert.equal(s.state().queuedOwnerDispatch,null); assert.equal(s.state().solverStash??null,null)
  assert.equal(git(s.worktree,'rev-parse','HEAD'),tip)
  assert.equal(git(s.worktree,'for-each-ref','refs/chronos/preserved'), '')
  assert.equal(readFileSync(join(s.worktree,'pending.txt'),'utf8'),'not yet stashed')
  assert.equal(s.calls.filter(r=>r.number===1).length,1)
})

test('redispatch rechecks a hot change after a blocked fetch and before Git worktree add', async t => {
  const s = await setup(t,'redispatch')
  await s.busy(); assert.equal((await s.submit()).queued,true)
  const readOnly = {...s.config,repos:[{...s.config.repos[0],permissionMode:'read-only'}]}
  const adapter = s.engine().git, exec = adapter.exec
  let checked = false
  adapter.exec = async (command,args,options) => {
    const result = await exec(command,args,options)
    if (args[0] === 'fetch' && options.cwd === s.path) { checked = true; s.save(readOnly) }
    return result
  }
  s.release(); await s.drain(); await s.drain()
  assert.equal(checked,true)
  assert.equal(existsSync(s.worktree),false)
  assert.equal(s.state().revision,s.prior.revision)
  assert.equal(s.state().queuedOwnerDispatch,null)
  assert.equal(s.calls.filter(r => r.number === 1).length,0)
})

for (const readOnly of [false,true]) test(`fresh watcher ${readOnly ? 'refuses' : 'starts exactly once'} after a crash before executor acceptance`, {timeout:8000}, async t => {
  const s = await setup(t,'redispatch')
  await s.busy(); assert.equal((await s.submit()).queued,true)
  const freeze = Promise.withResolvers(), e = s.engine(), put = e.state.putIssue.bind(e.state)
  let stopped
  e.state.putIssue = (repo,number,patch) => {
    const saved = put(repo,number,patch)
    if (number === 1 && patch.ownerDispatchStart) { stopped = e.stop(); freeze.resolve() }
    return saved
  }
  s.release()
  const poll = s.drain()
  await freeze.promise; await stopped; await poll
  const revision = s.state().revision
  assert.notEqual(revision,s.prior.revision)
  assert.equal(s.state().solverHostSnapshot,null)
  assert.equal(s.state().queuedOwnerDispatch,null)
  if (readOnly) s.save({...s.config,repos:[{...s.config.repos[0],permissionMode:'read-only'}]})
  await s.restart(); await s.drain(); await s.drain()
  assert.equal(s.state().revision,revision)
  assert.equal(s.calls.filter(r => r.number === 1).length,readOnly ? 0 : 1)
  assert.equal(s.state().phase,readOnly ? 'needs-decision' : 'done')
})
