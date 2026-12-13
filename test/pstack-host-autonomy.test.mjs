// Medium/spec and regression: new native rounds investigate and correct their own drafts without redispatch.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { candidate, decisionEvidence, git, fixture } from './pstack-host-autonomy.fixture.mjs'

test('an unavailable frozen check never spends a writer repair turn', async t => {
  const s = fixture(t, ({write}) => {
    write('candidate'); return {value:candidate}
  }, {checks:[{id:'missing',argv:['/bin/chronos-nonexistent']}]})
  const result = await s.run()
  assert.equal(result.code,'review_blocked')
  assert.deepEqual(s.feedback,[])
})

test('a clarification on an empty issue leads to investigation on the same writer, not an owner decision', async t => {
  const s = fixture(t, ({turn}) => turn===1 ? {inspected:false,value:{status:'needs_input',summary:'No details',question:'Which file?'}}
    : {value:{status:'no_change',reason:'already_satisfied',summary:'Display already handles empty input',evidence:'Existing fixture expects an empty result.'}})
  assert.equal((await s.run()).status,'no_change'); assert.deepEqual(s.roles,['writer']); assert.match(s.feedback[0],/chronos_read/)
})

test('a failed full-file read leads to paged reads or a technical blocker, not a reporter question', async t => {
  const s = fixture(t, ({turn,message}) => {
    if (turn === 1) return {inspected:false,value:{status:'needs_input',summary:'Large source file',question:'Can you paste the rest?'}}
    assert.match(message,/chronos_read.*startLine.*lineCount/)
    return {value:{status:'blocked',detail:'Inspected the remaining lines. The referenced module is absent.'}}
  })
  const result = await s.run()
  assert.equal(result.code,'review_blocked');assert.match(result.summary,/referenced module is absent/)
  assert.deepEqual(s.roles,['writer']);assert.equal(s.row.solverHostDecisionImpact,null)
})


test('an independent blocking finding returns to the same writer and requires a new independent review', async t => {
  let reviews = 0
  const s = fixture(t, ({role,turn,write}) => {
    if (role==='reviewer') return {value:++reviews === 1 ? {status:'blocked',detail:'Empty input is still wrong.'} : {status:'passed',detail:'Empty input is now handled.'}}
    write(turn===1 ? 'small input' : 'small and empty input'); return {value:candidate}
  },{review:'solver'})
  const r = await s.run(); assert.equal(r.status,'candidate_ready',JSON.stringify(r))
  assert.match(s.feedback[0],/Empty input is still wrong/); assert.deepEqual(s.roles,['writer','reviewer','reviewer'])
  assert.equal(r.review.headSha,r.headSha); assert.equal(r.review.reviewerRef,s.row.solverHostReviewer)
  assert.equal(git(s.worktree,'show',`${r.headSha}:result.txt`),'small and empty input')
})

// A repeated defect cannot be mistaken for Host unavailability, an approved decision, or successful no-change.
for (const [label, value, expected] of [
  ['bad evidence count',{...candidate,acceptanceEvidence:[]},/acceptanceEvidence.*2.*0/],
  ['invalid JSON','no evidence yet',/JSON object/],
  ['forged verification receipt',{...candidate,checks:[]},/unexpected field.*checks/],
  ['ordinary clarification',{status:'needs_input',summary:'Opening failed',question:'Which file?'},/Opening failed/],
  ['performance question labeled public-contract',{status:'needs_input',summary:'Archive loads slowly',question:'What latency target in milliseconds?',decisionImpact:'public-contract'},/Archive loads slowly/],
  ['decision citing an unread source',{status:'needs_input',summary:'Confirmed incompatible formats',question:'Change export compatibility?',decisionImpact:'public-contract',decisionEvidence:{...decisionEvidence,sources:['unread.txt']}},/未核对/],
  ['unreproduced report',{status:'no_change',reason:'cannot_reproduce',summary:'Display could not start',evidence:'Fixture data is absent'},/Fixture data is absent/],
  ['unknown public impact',{...candidate,publicApiChanged:null},/契约/],
]) test(`an unresolved ${label} ends in a specific verification block, without redispatch`, async t => {
  const s=fixture(t,()=>({value})); const r=await s.run()
  assert.equal(r.code,'review_blocked'); assert.match(r.summary,expected); assert.equal(r.retryable,false)
  assert.equal(s.feedback.length,5); assert.deepEqual(s.roles,['writer']); assert.equal(s.row.solverHostDecisionImpact,null)
  assert.equal(git(s.worktree,'rev-parse','HEAD'),s.baseSha)
})

test('an empty or unreadable repository can report its observed blocker without pretending a source read succeeded', async t=>{
  const s=fixture(t,()=>({inspected:false,value:{status:'blocked',detail:'No readable files listed; the source tree for this build is missing.'}}))
  const r=await s.run(); assert.equal(r.code,'review_blocked'); assert.match(r.summary,/source tree for this build is missing/)
  assert.equal(s.row.solverHostDecisionImpact,null)
})

test('a verified public-contract decision remains private and does not become a candidate', async t=>{
  const s=fixture(t,()=>({value:{status:'needs_input',summary:'Confirmed incompatible formats',question:'Change export compatibility?',decisionImpact:'public-contract',decisionEvidence}}))
  assert.deepEqual(await s.run(),{status:'needs_input',summary:'Confirmed incompatible formats',question:'Change export compatibility?'})
  assert.equal(s.row.solverHostDecisionImpact,'public-contract'); assert.deepEqual(s.feedback,[])
})

test('unversioned native rounds retain one-shot v1 acceptance semantics', async t=>{
  const s=fixture(t,()=>({value:{...candidate,acceptanceEvidence:[]}}),{workflowVersion:null})
  assert.equal((await s.run()).code,'session_unavailable'); assert.deepEqual(s.feedback,[]); assert.deepEqual(s.roles,['writer'])
})

test('an unchanged rejected candidate cannot shop the same HEAD to a fresh reviewer', async t=>{
  let reviews=0
  const s=fixture(t,({turn,role,write})=>{
    if(role==='reviewer') return {value:++reviews===1 ? {status:'blocked',detail:'Missing guard on empty input.'} : {status:'passed',detail:'No issue found.'}}
    if(turn===1) write('still broken')
    return {value:candidate}
  },{review:'solver'})
  const r=await s.run(); assert.equal(r.code,'review_blocked'); assert.match(r.summary,/Missing guard/)
  assert.deepEqual(s.roles,['writer','reviewer'])
})

test('a writer corrects an acceptance-count mismatch on its original worktree before sealing the candidate', async t => {
  const s = fixture(t, ({turn,write,worktree}) => {
    if (turn===1) {write('after'); return {value:{...candidate,acceptanceEvidence:['Only the first item']}}}
    assert.equal(readFileSync(join(worktree,'result.txt'),'utf8'),'after')
    assert.equal(git(worktree,'rev-parse','HEAD'),s.baseSha)
    return {value:candidate}
  })
  const result = await s.run()
  assert.equal(result.status,'candidate_ready',JSON.stringify(result)); assert.deepEqual(result.acceptanceEvidence,candidate.acceptanceEvidence)
  assert.deepEqual(s.roles,['writer']); assert.match(s.feedback[0],/acceptanceEvidence.*2.*1/)
})

test('a native round without an execution deadline is not aborted by the timer', async t => {
  // The wire deadline is the integer maximum, which overflows setTimeout. The
  // backend must skip arming a timer instead of aborting the round at once.
  const s = fixture(t, () => ({value:{status:'no_change',reason:'already_satisfied',summary:'Already correct',evidence:'Existing fixture expects the stored value.'}}),
    {deadlineMs:Number.MAX_SAFE_INTEGER})
  const result = await s.run()
  assert.equal(result.status,'no_change',JSON.stringify(result))
  assert.notEqual(result.code,'deadline')
  assert.deepEqual(s.roles,['writer'])
})

test('markdown-fenced JSON succeeds on the first turn without burning a correction attempt', async t => {
  const s = fixture(t, ({write}) => {
    write('fixed'); return {value: '```json\n' + JSON.stringify(candidate) + '\n```'}
  })
  const r = await s.run()
  assert.equal(r.status, 'candidate_ready', JSON.stringify(r))
  assert.deepEqual(s.feedback, [])
})

test('large diffs above 160 KiB still reach the reviewer instead of blocking prematurely', async t => {
  const big = 'line '.repeat(40_000)
  const s = fixture(t, ({role,write}) => {
    if (role === 'reviewer') return {value: {status:'passed', detail:'Reviewed large diff.'}}
    write(big); return {value: candidate}
  }, {review:'solver'})
  const r = await s.run()
  assert.equal(r.status, 'candidate_ready', JSON.stringify(r))
  assert.deepEqual(s.roles, ['writer', 'reviewer'])
})

test('simple-v1 provides runTest to run testCommand in an isolated temp copy without dirtying worktree', async t => {
  const s = fixture(t, async ({write,runTest}) => {
    assert.equal(typeof runTest, 'function')
    assert.match(await runTest(), /^exit 1/)
    write('pass')
    assert.match(await runTest(), /^exit 0/)
    return {value: candidate}
  })
  const r = await s.run({testCommand:'test "$(cat result.txt)" = pass'})
  assert.equal(r.status, 'candidate_ready', JSON.stringify(r))
})

test('upstream network and DSH blocked failures seal safe stage diagnostics without altering wire failure code', async t => {
  const reviewerNet = fixture(t, ({role, write}) => {
    if (role === 'reviewer') throw Object.assign(new Error('502 acp-proxy <internal>'), { code: 'CHRONOS_HOST_UPSTREAM_NETWORK' })
    write('fixed'); return {value: candidate}
  }, {review: 'solver'})
  const r1 = await reviewerNet.run()
  assert.equal(r1.code, 'session_unavailable')
  assert.deepEqual(reviewerNet.row.solverHostFailureDetail, { kind: 'upstream_network', stage: 'reviewer' })
  assert.doesNotMatch(r1.summary, /internal|502/)

  const writerBlocked = fixture(t, () => {
    throw Object.assign(new Error('repeat-tool-reminder'), { code: 'CHRONOS_HOST_SESSION_BLOCKED' })
  })
  const r2 = await writerBlocked.run()
  assert.equal(r2.code, 'session_unavailable')
  assert.deepEqual(writerBlocked.row.solverHostFailureDetail, { kind: 'session_blocked', stage: 'writer' })
})
