// [medium/regression] The owner's decision, reviewed patch and merge are three separate actions.
// Real linked Git worktree and local bare remote; no real GitHub/DSH credentials, browser or model.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

const git = (cwd, ...args) => execFileSync('git', ['-c','user.name=test','-c','user.email=test@invalid.test', ...args], { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()

test('owner answers a feature decision, inspects the exact resumed fix, and separately approves from the main page', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-page-review-')))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const remote = join(root,'remote.git'), path = join(root,'checkout'), repo = 'me/demo', number = 1
  git(root,'init','--bare','-b','main',remote); git(root,'clone',remote,path)
  writeFileSync(join(path,'mode.txt'), 'old behavior\n'); git(path,'add','mode.txt'); git(path,'commit','-m','base'); git(path,'push','origin','main')
  const base = git(remote,'rev-parse','main'), feedback = '默认启用，不做开关。'
  const config = normalizeConfig({ storageDir:join(root,'store'), startFrom:'all-open', repos:[{ repo, path, mergeMode:'direct', testCommand:'true', modelSelection:{ provider:'test',model:'test' } }] })
  const gh = new FakeGitHub(), sessionId = 'session-11111111-2222-4333-8abc-555555555555', turns = []
  gh.getRepo = async () => ({ owner: gh.owner, clone_url: remote })
  const engine = new Chronos({ config, state:new StateStore(config.storageDir), github:gh, git:new Git(), queue:new JobQueue(), runTests:async () => ({ok:true}), runSession:async opts => {
    turns.push(opts); const first = turns.length === 1
    if (first) opts.onSessionId(sessionId)
    else {
      assert.equal(opts.sessionId,sessionId); assert.equal(opts.cwd,turns[0].cwd); assert.ok(opts.prompt.includes(feedback))
      git(opts.cwd,'add','mode.txt'); git(opts.cwd,'commit','-m','Preserve and finish the requested change')
    }
    mkdirSync(join(opts.cwd,'.chronos'),{recursive:true})
    writeFileSync(join(opts.cwd,'.chronos/result.json'),JSON.stringify({ classification:'feature', reproduced:false, fixed:!first, publicApiChanged:true, needsDecision:first, testsPassed:!first, decisionReason:first?'是否增加开关？':'', summary:first?'等待意见':'已提交默认启用的修改' }))
    return {code:0,sessionId}
  } })
  const source = () => ({config,watcher:{engine}}), act = createRepositoryIssueAction(source)
  const listing = phase => buildIssuePage(source(),null,1,[phase],[repo]).records
  gh.openIssue(number,{title:'增加新行为',author:'me'}); await engine.pollAll(); await engine.queue.onIdle()
  const [question] = listing('needs-decision'); assert.ok(question); assert.equal(question.repo,repo)
  assert.equal(question.review.canContinue,true); assert.equal(question.review.canApprove,false); assert.ok(question.review.reasons.includes('是否增加开关？'))
  const old = {repo,number,revision:question.revision}
  // External publication before any Chronos push: keep the actual branch and do not deliver the note.
  git(path,'push','origin','main:refs/heads/fix/issue-1')
  const before = structuredClone(engine.state.getIssue(repo,number))
  await assert.rejects(act({...old,action:'continue',note:feedback}),{status:409,code:'REMOTE_FIX_CONFLICT'})
  await engine.queue.onIdle(); assert.deepEqual(engine.state.getIssue(repo,number),before); assert.equal(turns.length,1)
  assert.equal(git(remote,'rev-parse','fix/issue-1'),base)
  git(path,'push','origin',':refs/heads/fix/issue-1') // reset only our disposable bare fixture
  // A chat turn may have left useful uncommitted edits. Reuse them; do not reset the tree or bless them as a review.
  writeFileSync(join(turns[0].cwd,'mode.txt'),'enabled by default\n')
  await act({...old,action:'continue',note:feedback}); await engine.queue.onIdle()
  const [proposal] = listing('awaiting-approval'); assert.ok(proposal); assert.notEqual(proposal.revision,old.revision)
  assert.equal(git(remote,'rev-parse','main'),base); assert.equal(turns.length,2)
  const key = {repo,number,revision:proposal.revision}, reviewed = git(remote,'rev-parse','fix/issue-1')
  assert.equal(proposal.review.canContinue,true); assert.equal(proposal.review.canApprove,true)
  assert.equal(proposal.review.agentTest,'passed'); assert.equal(proposal.review.verification,'passed'); assert.equal(proposal.review.verificationSha,reviewed)
  const preview = await act({...key,action:'diff'}); assert.equal(preview.headSha,reviewed); assert.match(preview.text,/\n\+enabled by default/)
  await assert.rejects(act({...old,action:'approve'}),{status:409}); assert.equal(git(remote,'rev-parse','main'),base)
  const receipt = await act({...key,action:'text-approve',note:'批准'}); await engine.queue.onIdle()
  assert.equal(receipt.target,'main'); assert.equal(receipt.sha,git(remote,'rev-parse','main'))
  const done = engine.state.getIssue(repo,number); assert.equal(done.phase,'done'); assert.equal(done.mergeReceipt.trigger,'manual'); assert.equal(done.mergeReceipt.headSha,reviewed); assert.equal(done.mergeReceipt.sha,git(remote,'rev-parse','main'))
  const [completed] = listing('done'); assert.equal(completed.merge.sha,done.mergeReceipt.sha); assert.equal(completed.merge.target,'main')
})
