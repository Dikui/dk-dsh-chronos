// Medium/regression: restart a Chronos watcher using the same Git repository and state file.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const repo = 'team/project'
const modelSelection = { provider:'fixture', model:'fixture' }
const git = (cwd,...args) => execFileSync('git', ['-c','user.name=fixture','-c','user.email=fixture@invalid',...args],
  { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()

async function setup(t, {conflict = false, untracked = false, upstreamHasFix = false} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'chronos-auto-baseline-restart-')))
  const path = join(root,'checkout'), remote = join(root,'remote.git')
  git(root,'init','--bare','-b','main',remote); git(root,'clone',remote,path)
  writeFileSync(join(path,'source.txt'),'initial\n'); git(path,'add','source.txt'); git(path,'commit','-m','initial'); git(path,'push','origin','main')
  const github = new FakeGitHub()
  github.getRepo = async () => ({owner:github.owner,clone_url:remote})
  github.openIssue(1,{title:'Complete the source change',body:'## Acceptance\n- Source is corrected.'})
  const config = normalizeConfig({storageDir:join(root,'state'),executionMode:'pstack',startFrom:'all-open',
    repos:[{repo,path,modelSelection,mergeMode:'direct',testCommand:'test -f source.txt'}]})
  const calls = []
  const host = {status:async () => ({available:true}),run:async ({cwd,role,onSession,onExecution,onDraft}) => {
    const sessionRef = `session-10000000-0000-4000-8000-${String(calls.length+1).padStart(12,'0')}`
    calls.push({role,head:git(cwd,'rev-parse','HEAD'),source:readFileSync(join(cwd,'source.txt'),'utf8')})
    await onSession({sessionRef,role}); await onExecution({sessionRef,confirmedModel:modelSelection})
    if (calls.length === 1) {
      writeFileSync(join(cwd,'source.txt'),'staged change\n'); git(cwd,'add','source.txt')
      writeFileSync(join(cwd,'source.txt'),'staged change\nunstaged change\n')
    }
    if (upstreamHasFix && calls.length === 2) {
      const text = JSON.stringify({status:'no_change',reason:'already_satisfied',summary:'Current source already matches the expected behavior.',
        evidence:'I read source.txt at the new base and observed both corrected lines.'})
      const observed = {sessionRef,text,paths:new Set(),readPaths:new Set(['source.txt']),inspected:true}
      return onDraft ? (await onDraft(observed), observed) : observed
    }
    throw Error('fixture writer stops after recording worktree state')
  }}
  let e, savedConfig = config
  t.after(async () => { await e?.stop(); rmSync(root,{recursive:true,force:true}) })
  const open = () => new Chronos({config,github,git:new Git(),state:new StateStore(config.storageDir),queue:new JobQueue(),
    now:() => new Date(github.clock),readSavedDispatchConfig:() => savedConfig,pstackHostSession:host,
    logger:{info(){},warn(){},error(){}}})
  e = open()
  const dead = () => new StateStore(config.storageDir).getIssue(repo,1)
  const poll = async () => { await e.pollAll(); await e.queue.onIdle(); await e.pstackHostBackend.onIdle() }
  const drain = async () => { await poll(); await poll() }
  await drain()
  const prior = dead()
  assert.equal(prior.phase,'failed')
  const worktree = prior.worktree
  if (untracked) writeFileSync(join(worktree,'manual-notes.txt'),'not written by Host\n')
  const upstreamFile = conflict || upstreamHasFix ? 'source.txt' : 'upstream.txt'
  writeFileSync(join(path,upstreamFile),upstreamHasFix ? 'staged change\nunstaged change\n' : 'upstream commit\n')
  git(path,'add',upstreamFile); git(path,'commit','-m','advance main'); git(path,'push','origin','main')
  const latest = git(remote,'rev-parse','main')
  const restart = async () => { await e.stop(); e = open(); await e.start(); await drain() }
  const setSavedPermissionMode = permissionMode => {
    savedConfig = {...config,repos:config.repos.map(r => ({...r,permissionMode}))}
  }
  const close = async () => { await github.closeIssue(repo,1); github.issues.get(1).updated_at = github.tick() }
  const onNewRunNotice = action => {
    const addComment = github.addComment.bind(github)
    let notified = false
    github.addComment = async (name,number,body) => {
      if (!notified && body?.includes('已收到议题') && dead().revision !== prior.revision) {
        notified = true
        action()
      }
      return addComment(name,number,body)
    }
  }
  return {prior,latest,calls,worktree,path,remote,dead,poll,drain,restart,setSavedPermissionMode,close,onNewRunNotice,engine:()=>e}
}

test('watcher restart detects the advanced baseline of a sealed failed run', async t => {
  const s = await setup(t)
  await s.restart()
  const fresh = s.dead()
  assert.notEqual(fresh.revision,s.prior.revision)
  assert.equal(fresh.solverTask.task.target.baseSha,s.latest)
  assert.equal(fresh.solverTask.task.followUp.parentRunId,s.prior.revision)
  assert.deepEqual(s.calls.map(({role,source}) => ({role,source})), [
    {role:'writer',source:'initial\n'},
    {role:'writer',source:'staged change\nunstaged change\n'},
  ])
  assert.equal(git(s.worktree,'merge-base',s.calls[1].head,s.latest),s.latest)
  assert.equal(git(s.remote,'rev-parse','main'),s.latest)
  assert.equal(git(s.remote,'for-each-ref','refs/heads/fix','refs/chronos/preserved'),'')
  await s.restart()
  assert.equal(s.calls.length,2)
  assert.equal(s.dead().revision,fresh.revision)
})

test('state loss before saving the new task preserves both the original work and the migrated checkpoint', async t => {
  const s = await setup(t), {state} = s.engine()
  const putIssue = state.putIssue.bind(state)
  let interrupted = false
  state.putIssue = (name,number,patch) => {
    if (patch.solverTask?.runId && patch.solverTask.runId !== s.prior.revision) {
      interrupted = true
      throw Error('fixture cannot durably save new task')
    }
    return putIssue(name,number,patch)
  }
  await s.drain()
  assert.equal(interrupted,true)
  const stranded = s.dead(), journal = stranded.solverBaselineRecovery
  assert.equal(stranded.revision,s.prior.revision)
  assert.equal(journal.runId,s.prior.revision)
  assert.equal(journal.baseSha,s.latest)
  assert.equal(git(s.worktree,'show',`${journal.wipSha}^2:source.txt`),'staged change')
  assert.equal(git(s.worktree,'show',`${journal.wipSha}:source.txt`),'staged change\nunstaged change')
  assert.equal(git(s.worktree,'rev-parse','HEAD'),journal.headSha)
  assert.equal(git(s.worktree,'show','HEAD:source.txt'),'staged change\nunstaged change')
  assert.equal(git(s.remote,'rev-parse','main'),s.latest)
  assert.equal(s.calls.length,1)
  for (const sha of [journal.from,journal.wipSha,journal.headSha]) {
    assert.equal(git(s.worktree,'rev-parse',`refs/chronos/preserved/fix/issue-1/${sha}`),sha)
  }
  await s.restart()
  const fresh = s.dead()
  assert.notEqual(fresh.revision,s.prior.revision)
  assert.equal(fresh.solverTask.task.target.startHeadSha,journal.headSha)
  assert.equal(s.calls.length,2)
  await s.restart()
  assert.equal(s.dead().revision,fresh.revision)
  assert.equal(s.calls.length,2)
})

test('an interruption after aligning the checkout but before moving the branch resumes the same migration', async t => {
  const s = await setup(t), {git: adapter} = s.engine()
  const head = adapter.head.bind(adapter)
  let interrupted = false
  adapter.head = async dir => {
    const journal = s.dead().solverBaselineRecovery
    if (!interrupted && journal && dir === s.worktree) {
      interrupted = true
      git(dir,'read-tree','--reset','-u',journal.headSha)
      throw Object.assign(Error('fixture interrupted after aligning index and worktree'),{code:'CHRONOS_GIT_READ_UNAVAILABLE'})
    }
    return head(dir)
  }
  await s.poll()
  const stranded = s.dead()
  assert.equal(interrupted,true)
  assert.equal(git(s.worktree,'rev-parse','HEAD'),stranded.solverBaselineRecovery.from)
  assert.equal(git(s.worktree,'write-tree'),git(s.worktree,'rev-parse',`${stranded.solverBaselineRecovery.headSha}^{tree}`))
  await s.restart()
  assert.equal(s.dead().solverTask.task.target.startHeadSha,stranded.solverBaselineRecovery.headSha)
  assert.equal(s.calls.length,2)
  assert.equal(s.calls[1].source,'staged change\nunstaged change\n')
})

for (const reason of ['conflict','untracked','saved read-only policy','remote fix already exists']) test(`restart leaves both the index and worktree untouched on ${reason}`, async t => {
  const s = await setup(t,{conflict:reason === 'conflict',untracked:reason === 'untracked'})
  if (reason === 'saved read-only policy') s.setSavedPermissionMode('read-only')
  if (reason === 'remote fix already exists') git(s.worktree,'push','origin','HEAD:refs/heads/fix/issue-1')
  const status = git(s.worktree,'status','--porcelain=v1','--untracked-files=all')
  assert.ok(status.includes('MM source.txt'))
  await s.restart()
  assert.equal(s.dead().revision,s.prior.revision)
  assert.equal(s.calls.length,1)
  assert.equal(git(s.worktree,'rev-parse','HEAD'),s.prior.solverTask.task.target.startHeadSha)
  assert.equal(git(s.worktree,'status','--porcelain=v1','--untracked-files=all'),status)
  assert.equal(git(s.worktree,'show',':source.txt'),'staged change')
  assert.equal(readFileSync(join(s.worktree,'source.txt'),'utf8'),'staged change\nunstaged change\n')
  if (reason === 'untracked') assert.equal(readFileSync(join(s.worktree,'manual-notes.txt'),'utf8'),'not written by Host\n')
})

test('a second baseline advance before Host acceptance resumes its journal after a restart', async t => {
  const s = await setup(t)
  s.onNewRunNotice(() => {
    writeFileSync(join(s.path,'second.txt'),'second upstream change\n')
    git(s.path,'add','second.txt'); git(s.path,'commit','-m','advance again'); git(s.path,'push','origin','main')
  })
  await s.poll()
  const pending=s.dead(), next=pending.solverBaselineStart.next
  assert.equal(s.calls.length,1)
  assert.equal(next.baseSha,git(s.remote,'rev-parse','main'))
  assert.equal(git(s.worktree,'rev-parse','HEAD'),next.from)
  await s.restart()
  assert.equal(s.calls.length,2)
  assert.equal(s.dead().revision,pending.revision)
  assert.equal(s.dead().solverTask.task.target.baseSha,next.baseSha)
  assert.equal(s.calls[1].head,next.headSha)
  assert.equal(s.calls[1].source,'staged change\nunstaged change\n')
  assert.equal(git(s.worktree,'show','HEAD:second.txt'),'second upstream change')
  assert.match(s.dead().solverCarriedWip,/^[a-f0-9]{40}$/)
  assert.equal(s.dead().reviewRequested,false)
})

test('a newer upstream tip after saving the failed round journal is picked up on restart', async t => {
  const s = await setup(t), {state}=s.engine()
  const putIssue=state.putIssue.bind(state)
  state.putIssue=(name,number,patch)=>{
    if (patch.solverTask?.runId && patch.solverTask.runId!==s.prior.revision) throw Error('fixture cannot save new task')
    return putIssue(name,number,patch)
  }
  await s.poll()
  const first=s.dead().solverBaselineRecovery
  assert.equal(git(s.worktree,'rev-parse','HEAD'),first.headSha)
  writeFileSync(join(s.path,'second.txt'),'second upstream change\n')
  git(s.path,'add','second.txt'); git(s.path,'commit','-m','advance again'); git(s.path,'push','origin','main')
  await s.restart()
  assert.equal(s.calls.length,2)
  assert.equal(s.dead().solverTask.task.target.baseSha,git(s.remote,'rev-parse','main'))
  assert.equal(s.calls[1].source,'staged change\nunstaged change\n')
  assert.equal(git(s.worktree,'show','HEAD:second.txt'),'second upstream change')
  assert.match(s.dead().solverCarriedWip,/^[a-f0-9]{40}$/)
  assert.equal(s.dead().reviewRequested,false)
})

test('an unpublished recovery does not start if saved policy changes after freezing the task', async t => {
  const s = await setup(t)
  s.onNewRunNotice(() => s.setSavedPermissionMode('read-only'))
  await s.drain()
  assert.notEqual(s.dead().revision,s.prior.revision)
  assert.equal(s.calls.length,1)
  await s.restart()
  assert.equal(s.calls.length,1)
  assert.equal(git(s.worktree,'show','HEAD:source.txt'),'staged change\nunstaged change')
  assert.equal(git(s.remote,'rev-parse','main'),s.latest)
})

test('the fresh writer confirms no change when upstream already contains the carried patch', async t => {
  const s = await setup(t,{upstreamHasFix:true})
  await s.restart()
  const fresh = s.dead()
  assert.notEqual(fresh.revision,s.prior.revision)
  assert.equal(fresh.phase,'done')
  assert.equal(fresh.solverNoChangeRun,fresh.revision)
  assert.equal(fresh.solverTask.task.target.startHeadSha,s.latest)
  assert.equal(s.calls.length,2)
  assert.equal(git(s.remote,'for-each-ref','refs/heads/fix'),'')
})

test('an external close is observed rather than automatically restarting its writer', async t => {
  const s = await setup(t)
  await s.close()
  await s.restart()
  assert.equal(s.dead().phase,'done')
  assert.equal(s.dead().revision,s.prior.revision)
  assert.equal(s.calls.length,1)
  assert.equal(git(s.worktree,'show',':source.txt'),'staged change')
})
