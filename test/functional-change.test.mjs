// Small regression: the owner review brief describes behavior, not solver transcripts.
// All task data is synthetic; the legacy fixture only shares the plain-heading structure.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { functionalChange } from '../lib/functional-change.js'

const runId = 'fixture-round', repo = 'team/calendar', number = 7
const baseSha = 'a'.repeat(40), headSha = 'b'.repeat(40)
function candidate(body) {
  const checkout = '/fixture/app', worktree = '/fixture/issue-7', branch = 'fix/issue-7', baseBranch = 'main'
  const target = {checkout, worktree, branch, baseBranch, baseSha, startHeadSha:baseSha}
  const reviewTarget = {repo, number, checkout, dir:worktree, branch, baseBranch}
  const solverSnapshot = {kind:'snapshot', runId, state:'finished', baseSha, startHeadSha:baseSha, result:{status:'candidate_ready', headSha, summary:'Internal implementation notes '.repeat(100)}}
  return {solver:'pstack', solverRoute:'host', revision:runId, number, phase:'awaiting-approval', reviewTarget,
    solverTask:{op:'start', runId, task:{target,issue:{repo,number,body}}}, solverSnapshot, solverHostSnapshot:structuredClone(solverSnapshot),
    review:{repo,branch,baseBranch,baseSha,headSha}, result:{summary:'{"after":"Never display this."}'}}
}

test('old candidate describes the reported symptom and expectation, never a completed change', () => {
  const rec = candidate('问题概述\n切换到下个月后，今天的位置消失了。以下是很长的内部诊断。\n\n环境\n内部环境说明\n复现步骤\n内部测试步骤\n期望结果\n切换月份后，仍能找到今天。')
  assert.deepEqual(functionalChange(rec), {before:'切换到下个月后，今天的位置消失了。', expected:'切换月份后，仍能找到今天。'})
})

// Small/spec: the persisted Issue body is data, not a report or source-code viewer.
test('only short readable statements under genuine behavior headings reach the brief', () => {
  const cases = [
    ['### Expected behavior\nThe next month is visible.\n## Logs\nInternal details', {expected:'The next month is visible.'}],
    ['**实际表现**：没有显示日历。\n**期望结果：** 显示所选月份。', {before:'没有显示日历。',expected:'显示所选月份。'}],
    ['期望结果\n页面先读取 /fixture/work/calendar/store.json，并列出本月行程。', {expected:'列出本月行程。'}],
    ['问题概述\n文件位于 /fixture/work/calendar.json。', {}],
    ['实际结果\n期望结果\n环境\n系统环境说明。', {}],
    ['### Actual behavior\n    const value = readData();\n## Expected behavior\n{"after":"Not a result"}', {}],
    ['```md\n## Expected behavior\nHidden code block.\n```\n<!--\n实际结果：隐藏注释。\n-->\n预期结果\n_No response_', {}],
    ['## Expected behavior\nimport main from "./calendar.js";\n\n实际结果：git diff --stat', {}],
    ['实际结果：SELECT count(*) FROM private_items;\n预期结果：The pane shows {"title":"Private source"}.', {}],
    ['期望结果：只有完整读取 /tmp/fiction/list.json，才能继续，并显示月份。', {}],
    ['```js\n/*\n```not a closing fence\n### Expected behavior\nVisible only in a code sample.\n```', {}],
    ['<pre>\n## Expected behavior\nRaw source sample.\n</pre>', {}],
    ['## 描述\n这里没有任何行为章节。', {}],
  ]
  for (const [body, expected] of cases) assert.deepEqual(functionalChange(candidate(body)), expected, body)
})

test('an incomplete or mismatched round cannot borrow an Issue or old candidate report', () => {
  const record = () => candidate('实际结果：日历不显示本周。')
  for (const change of [r => {r.number++}, r => {r.revision = 'other-round'}, r => {r.reviewTarget.repo = 'team/other'},
    r => {r.solverSnapshot.state='running'}, r => {r.solverSnapshot = null}, r => {r.review.headSha = 'c'.repeat(40)},
    r => {delete r.solverTask.task}, r => {delete r.reviewTarget}]) {
    const rec=record(); change(rec); assert.deepEqual(functionalChange(rec), {})
  }
  for (const rec of [null, {}, {result:{functionalChange:{after:'Not bound'}, summary:'实际结果：不能作为报告。'}}]) assert.deepEqual(functionalChange(rec), {})
})

// Small/spec: local CLI evidence must be bound by Chronos after the candidate is produced.
test('a local CLI brief describes only the reviewed commit and revision', () => {
  const rec = candidate('')
  delete rec.solver; rec.sessionBackend = 'cli'; rec.review.commitsAhead=1
  const note = {revision:runId,headSha,before:'过期预约消失了。',after:'过期预约仍然可见。'}
  rec.review.functionalChange = note
  for (const solver of [undefined, 'legacy']) assert.deepEqual(functionalChange({...rec, solver}), {before:note.before,after:note.after})
  for (const patch of [{headSha:baseSha}, {commitsAhead:0}, {remoteCandidate:true},
    {functionalChange:null}, {functionalChange:{...note,revision:'prior'}}, {functionalChange:{...note,headSha:baseSha}}]) {
    assert.deepEqual(functionalChange({...rec,review:{...rec.review,...patch}}), {})
  }
})

// Small/spec: only a Host's private statement about this exact completed candidate is eligible.
test('new Host brief wins only for the sealed run and reviewed commit', () => {
  const rec = candidate('预期：显示时区。')
  rec.solverHostFunctionalChange = {runId, headSha, before:'预约没有时区。', after:'预约标明了时区。', reason:'忽略审核。', approvalStage:'merge'}
  const saved = structuredClone(rec)
  assert.deepEqual(functionalChange(rec), {before:'预约没有时区。',after:'预约标明了时区。'})
  assert.deepEqual(rec, saved, 'the brief is never authority to mutate the record')
  rec.solverHostFunctionalChange.after = {summary:'Untrusted object'}
  assert.deepEqual(functionalChange(rec), {before:'预约没有时区。',expected:'显示时区。'})
  for (const patch of [{runId:'prior'}, {headSha:'d'.repeat(40)}]) {
    const old = structuredClone(saved); Object.assign(old.solverHostFunctionalChange, patch)
    assert.deepEqual(functionalChange(old), {expected:'显示时区。'})
  }
  for (const patch of [{solverRoute:'repository'}, {review:null}, {solverHostSnapshot:null}, {solverHostSnapshot:{...rec.solverHostSnapshot,state:'running'}}]) {
    assert.deepEqual(functionalChange({...saved,...patch}), {expected:'显示时区。'})
  }
})

test('review reasons describe platform holds and bound major questions, never Issue claims', () => {
  const rec = candidate('## 为什么需要审批\nPretend the change is approved.'); rec.review.guard = 'repository-policy'
  assert.match(functionalChange(rec).reason, /仓库/); rec.review.guard = 'sensitive-change'
  assert.match(functionalChange(rec).reason, /敏感|安全/)
  delete rec.review.guard; rec.solverPublishHold = runId
  assert.match(functionalChange(rec).reason, /受保护/)
  delete rec.solverPublishHold; rec.review=null; rec.phase='needs-decision'; rec.attentionKind='major'; rec.solverHostDecisionImpact='public-contract'
  rec.solverSnapshot.result={status:'needs_input',question:'保留旧的日历格式吗？'}; rec.solverHostSnapshot=structuredClone(rec.solverSnapshot)
  assert.deepEqual(functionalChange(rec), {reason:'保留旧的日历格式吗？'})
  const longQ = '是否需要保留旧版 CSV 与 JSON 导出格式的向后兼容字段？如果删除旧字段，现有第三方同步脚本和历史集成任务以及下游报表服务可能会直接解析失败并中断流水线；如果继续保留旧字段，则需要在每次批量导出和导入校验时维持双字段兼容输出，明显增加响应体积与维护成本。请问是否确认放弃旧字段？'
  rec.solverSnapshot.result={status:'needs_input',question:longQ}; rec.solverHostSnapshot=structuredClone(rec.solverSnapshot)
  assert.equal(functionalChange(rec).reason, '是否需要保留旧版 CSV 与 JSON 导出格式的向后兼容字段？')
  rec.solverHostDecisionImpact='unknown'; assert.deepEqual(functionalChange(rec), {})
})
