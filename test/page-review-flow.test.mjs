// [medium/regression] One freeform owner instruction can authorize several dependent steps.
// Real linked worktree and bare remote; only GitHub, the Agent and test runner are doubles.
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

for (const pass of [true, false]) test(`owner requests a change and conditional merge in one turn: independent tests ${pass ? 'pass' : 'fail'}`, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-page-review-')))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const remote = join(root,'remote.git'), path = join(root,'checkout'), repo = 'me/demo', number = 1
  git(root,'init','--bare','-b','main',remote); git(root,'clone',remote,path)
  writeFileSync(join(path,'mode.txt'), 'old behavior\n'); git(path,'add','mode.txt'); git(path,'commit','-m','base'); git(path,'push','origin','main')
  const base = git(remote,'rev-parse','main'), feedback = '不做开关。\n请默认启用；测试通过就合入，否则告诉我失败原因。'
  const config = normalizeConfig({ storageDir:join(root,'store'), startFrom:'all-open', repos:[{ repo, path, mergeMode:'direct', testCommand:'check', modelSelection:{ provider:'test',model:'test' } }] })
  config.executionMode = 'legacy'
  const gh = new FakeGitHub(), sessionId = 'session-11111111-2222-4333-8abc-555555555555', turns = [], checked = []
  let newHead
  gh.getRepo = async () => ({ owner: gh.owner, clone_url: remote })
  const engine = new Chronos({ config, state:new StateStore(config.storageDir), github:gh, git:new Git(), queue:new JobQueue(),
    runTests: async ({cwd}) => { checked.push(git(cwd,'rev-parse','HEAD')); return {ok:pass,tail:pass?'passed':'check failed'} },
    runSession: async opts => {
      turns.push(opts); let result
      if (turns.length === 1) {
        opts.onSessionId(sessionId); result = { classification:'feature', needsDecision:true, decisionReason:'是否增加开关？', summary:'等待意见' }
      } else {
        assert.equal(opts.sessionId,sessionId); assert.equal(opts.cwd,turns[0].cwd); assert.ok(opts.prompt.includes(feedback))
        opts.onSessionOpened(sessionId)
        assert.equal(git(opts.cwd,'diff','--','mode.txt').includes('+pending edit'),true,'pre-existing edits were not reset')
        writeFileSync(join(opts.cwd,'mode.txt'),'enabled by default\n'); git(opts.cwd,'add','mode.txt'); git(opts.cwd,'commit','-m','Default to enabled')
        newHead = git(opts.cwd,'rev-parse','HEAD')
        const turnId = opts.prompt.match(/turnId: ([a-f0-9-]{36})/)[1]
        result = { summary:'已默认启用，请核验改动。', testsPassed:true, mergeRequest:{turnId,headSha:newHead,requiresPassingTests:true} }
      }
      mkdirSync(join(opts.cwd,'.chronos'),{recursive:true}); writeFileSync(join(opts.cwd,'.chronos/result.json'),JSON.stringify(result))
      return {code:0,sessionId}
    } })
  const source = () => ({config,watcher:{engine}}), act = createRepositoryIssueAction(source)
  const listing = phase => buildIssuePage(source(),null,1,[phase],[repo]).records
  gh.openIssue(number,{title:'增加新行为',author:'me'}); await engine.pollAll(); await engine.queue.onIdle()
  const [question] = listing('needs-decision'); assert.equal(question.review.canInstruct,true); assert.equal(question.review.hasCommits,false)
  assert.ok(question.review.reasons.includes('是否增加开关？'))
  writeFileSync(join(turns[0].cwd,'mode.txt'),'pending edit\n')
  const input = {repo,number,revision:question.revision,action:'instruction',note:feedback}
  assert.deepEqual(await act(input),{ok:true,action:'instruction',number}); await engine.queue.onIdle()
  assert.equal(turns.length,2); assert.ok(newHead); assert.ok(checked.includes(newHead))
  await assert.rejects(act(input),{status:409})
  const result = engine.state.getIssue(repo,number), main = git(remote,'rev-parse','main')
  if (pass) {
    assert.equal(main,newHead); assert.equal(result.phase,'done'); assert.equal(result.mergeReceipt.trigger,'manual')
    assert.equal(listing('done')[0].merge.sha,newHead)
  } else {
    assert.equal(main,base); assert.ok(!result.mergeReceipt); assert.equal(listing('done').length,0)
    const [pending] = listing('needs-decision'); assert.equal(pending.review.verification, 'failed'); assert.equal(pending.review.verificationSha, newHead)
  }
})
