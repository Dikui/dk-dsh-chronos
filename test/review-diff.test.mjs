// Owner review page [medium/spec]: read actual committed Git objects, not the primary checkout or pending edits.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Chronos } from '../lib/chronos.js'
import { Git } from '../lib/git.js'
import { readReviewDiff } from '../lib/review-diff.js'

const git = (cwd, ...args) => execFileSync('git', ['-c','user.name=fixture','-c','user.email=fixture@invalid.test', ...args], {cwd, encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim()
async function fixture(t, change = 'accepted change') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-diff-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const remote = join(root, 'bare'), path = join(root, 'main'), worktreeRoot = join(root, 'work')
  git(root, 'init','--bare','-b','main',remote); git(root,'clone',remote,path)
  writeFileSync(join(path,'story'), 'before\n'); git(path,'add','story'); git(path,'commit','-m','baseline'); git(path,'push','origin','main')
  const repo = { repo:'team/demo', owner:'team', name:'demo', remote:'origin', baseBranch:'main', mergeMode:'branch', path, enabled:true }
  const engine = new Chronos({ config:{ repos:[repo], worktreeRoot }, git:new Git() }); engine.repoInfo.set(repo.repo,{urls:[remote]})
  const wt = await engine.git.prepareWorktree(repo,1,worktreeRoot)
  writeFileSync(join(wt.dir,'story'), change+'\n'); git(wt.dir,'add','story'); git(wt.dir,'commit','-m','review candidate')
  const headSha = git(wt.dir,'rev-parse','HEAD'), reviewTarget = await engine.target(repo,1)
  const rec = { number:1, phase:'awaiting-approval', reviewTarget, revision:'iteration-2', review:{headSha, commitsAhead:1} }
  return { engine, repo, rec, wt, headSha }
}

test('review preview shows the pinned issue patch without disclosing later worktree edits', async t => {
  const {engine,repo,rec,wt,headSha} = await fixture(t)
  writeFileSync(join(wt.dir,'story'), 'unsubmitted private draft\n'); writeFileSync(join(repo.path,'story'), 'unrelated primary edit\n')
  const diff = await readReviewDiff(engine,repo,rec)
  assert.equal(diff.headSha,headSha); assert.equal(diff.truncated,false); assert.match(diff.text,/\n-before\n\+accepted change\n?/)
  assert.doesNotMatch(diff.text,/unsubmitted|unrelated primary/)
  git(wt.dir,'commit','-am','other change'); await assert.rejects(readReviewDiff(engine,repo,rec), {status:409})
})

// [medium/spec] Large source files must not turn owner preview into an unbounded response.
test('an oversized review has a visibly partial, bounded patch rather than a blank success', async t => {
  const {engine,repo,rec} = await fixture(t, 'long line\n'.repeat(20000)+'end-of-patch')
  const {text,truncated} = await readReviewDiff(engine,repo,rec)
  assert.equal(truncated,true); assert.match(text,/\+long line/); assert.ok(text.length <= 65536); assert.doesNotMatch(text,/end-of-patch/)
})
