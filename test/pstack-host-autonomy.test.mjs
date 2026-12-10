// Medium/spec and regression: new native rounds investigate and correct their own drafts without redispatch.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPstackHostBackend } from '../lib/pstack-host-backend.js'

const modelSelection = {provider:'offline',model:'fixture'}
const candidate = {status:'candidate_ready',summary:'Fixed display',classification:'bug',publicApiChanged:false,
  reproduction:{status:'reproduced',detail:'Display showed the wrong result.'},acceptanceEvidence:['Small input displays correctly.','Large input displays correctly.']}
const decisionEvidence = {sources:['result.txt'],observed:'A stored number is exported as text with its leading zero.',
  compatibleAttempt:'Checked a dual-format export against the fixed one-column contract.',whyInsufficient:'An extra column is rejected by the current importer.',
  unavoidableImpact:'Changing the sole column to a numeric value drops leading zeros for old consumers.'}
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
function fixture(t, respond, {workflowVersion='simple-v1', benchmarks, initial='before', ...overrides} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'chronos-self-verify-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const checkout = join(root,'repo'), worktree = join(root,'issue-1')
  git(root,'init','-b','main',checkout); writeFileSync(join(checkout,'result.txt'),initial)
  git(checkout,'add','result.txt'); git(checkout,'-c','user.name=Fixture','-c','user.email=fixture-noreply@example.invalid','commit','-m','seed')
  git(checkout,'worktree','add','-b','issue-1',worktree)
  const baseSha = git(checkout,'rev-parse','HEAD'), roles = [], feedback = []
  const task = {issue:{repo:'example/project',number:1,title:'Display problem',body:''},plan:'Investigate',
    acceptance:['Small input works','Large input works'],checks:[],review:'downstream',deadlineMs:Date.now()+30000,modelSelection,
    target:{checkout,worktree,baseSha,startHeadSha:baseSha,branch:'issue-1',baseBranch:'main'},...overrides}
  const solverTask = {protocol:'issue-solver/v1',op:'start',runId:'fixture',task}
  const row = {solverTask}
  // Stand-in for one authenticated Host session; only the adapter can report reads/writes, not draft JSON.
  const backend = createPstackHostBackend({async run({role,prompt,onSession,onExecution,onDraft,runCheck,runTest}) {
    roles.push(role)
    const sessionRef = `session-00000000-0000-4000-8000-${String(roles.length).padStart(12,'0')}`
    onSession({role,sessionRef}); if (role==='writer') onExecution({sessionRef,confirmedModel:modelSelection})
    const paths = new Set(); let message = prompt
    for(let turn=1;turn<=8;turn++) {
      const write = text => {writeFileSync(join(worktree,'result.txt'),text); paths.add('result.txt')}
      const {value,inspected=true,readPaths=new Set(['result.txt'])} = await respond({role,turn,message,worktree,write,runCheck,runTest})
      const answer = {sessionRef,text:typeof value==='string'?value:JSON.stringify(value),paths,inspected,readPaths}
      message = await onDraft?.(answer)
      if (!message) return answer
      feedback.push(message)
    }
    throw Error('unbounded feedback')
  }},Date.now)
  return {row,roles,feedback,baseSha,worktree, async run(extra = {}) {
    await backend.invoke(solverTask,{read:()=>row,write:patch=>Object.assign(row,patch),writable:true,workflowVersion,benchmarks,...extra})
    await backend.onIdle(); return row.solverHostSnapshot.result
  }}
}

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

test('a failed frozen check can be repaired by the original writer; receipts bind only the corrected HEAD', {skip:process.platform!=='darwin'}, async t => {
  const s = fixture(t, ({turn,write,worktree}) => {
    if (turn===2) assert.equal(readFileSync(join(worktree,'result.txt'),'utf8'),'still wrong')
    write(turn===1 ? 'still wrong' : 'correct'); return {value:candidate}
  },{checks:[{id:'display',argv:['/usr/bin/grep','-qx','correct','result.txt']}]})
  const r = await s.run(); assert.equal(r.status,'candidate_ready',JSON.stringify(r))
  assert.match(s.feedback[0],/display/); assert.deepEqual(s.roles,['writer'])
  assert.equal(r.checks.length,1); assert.equal(r.checks[0].exitCode,0); assert.equal(r.checks[0].headSha,r.headSha)
  assert.equal(git(s.worktree,'rev-parse','HEAD'),r.headSha)
})

test('a native writer can measure a delegated baseline and candidate without changing the frozen checks', {skip:process.platform!=='darwin'}, async t => {
  const s = fixture(t, async ({write,runCheck,message}) => {
    assert.match(message,/archive-open/)
    assert.deepEqual(await runCheck('archive-open',AbortSignal.timeout(2000)),{exitCode:0,metrics:{open_ms:180,sessions:1000}})
    await assert.rejects(async () => runCheck('invented',AbortSignal.timeout(2000)))
    write('{"open_ms":60,"sessions":1000}')
    assert.deepEqual(await runCheck('archive-open',AbortSignal.timeout(2000)),{exitCode:0,metrics:{open_ms:60,sessions:1000}})
    return {value:{...candidate,summary:'Archive open: 180 ms before, 60 ms after (1000 sessions).'}}
  },{initial:'{"open_ms":180,"sessions":1000}',benchmarks:[{id:'archive-open',argv:['/bin/cat','result.txt'],metrics:['open_ms','sessions']}]})
  const r = await s.run()
  assert.equal(r.status,'candidate_ready',JSON.stringify(r))
  assert.deepEqual(r.checks,[])
  assert.deepEqual(s.row.solverTask.task.checks,[])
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
