import { readFileSync } from 'node:fs'

export const CLASSIFICATIONS = ['bug', 'feature', 'design', 'question', 'invalid', 'cannot-reproduce']

/**
 * Reads the verdict the session wrote. Returns { result } or { error } —
 * a missing or malformed file never counts as success.
 */
export function readResult(path) {
  let raw
  try { raw = readFileSync(path, 'utf8') } catch { return { error: 'session wrote no result file' } }
  let r
  try { r = JSON.parse(raw) } catch { return { error: 'result file is not valid JSON' } }
  if (!r || typeof r !== 'object') return { error: 'result file is not an object' }
  return {
    result: {
      classification: CLASSIFICATIONS.includes(r.classification) ? r.classification : 'invalid',
      reproduced: r.reproduced === true,
      reproduction: String(r.reproduction || ''),
      fixed: r.fixed === true,
      testsPassed: r.testsPassed === true,
      publicApiChanged: r.publicApiChanged !== false,
      needsDecision: r.needsDecision === true,
      decisionReason: String(r.decisionReason || ''),
      summary: String(r.summary || ''),
    },
  }
}

/**
 * Decides what happens to the fix. Auto-merge needs all of: reproduced
 * before the fix, fixed with tests passing (and the plugin's own test run
 * not failing), no public API/behaviour-contract change, and at least one
 * commit. Then a trusted author's issue merges (unless the repo is in
 * `branch` mode); anyone else's waits for /approve.
 *
 * @returns {{ action: 'merge'|'await-approval'|'needs-decision', reasons: string[] }}
 */
export function decide({ result, error, verify, commitsAhead, dirty, trusted, mergeMode }) {
  const reasons = []
  if (error) reasons.push(error)
  if (result) {
    if (result.needsDecision) reasons.push(`会话判定需要确认：${result.decisionReason || '未说明原因'}`)
    if (result.classification !== 'bug') reasons.push(`分类为 ${result.classification}，不是缺陷`)
    if (!result.reproduced) reasons.push('修复前未能复现')
    if (!result.fixed) reasons.push('会话未完成修复')
    if (!result.testsPassed) reasons.push('会话报告测试未通过')
    if (result.publicApiChanged) reasons.push('改动涉及公开接口或行为约定')
  }
  if (verify && verify.ok === false) reasons.push('插件复跑测试命令失败')
  if (!commitsAhead) reasons.push('没有新的提交')
  if (dirty && dirty.length) reasons.push(`工作区有未提交的改动（${dirty.length} 个文件）`)
  if (reasons.length) return { action: 'needs-decision', reasons }
  if (trusted && mergeMode !== 'branch') return { action: 'merge', reasons: [] }
  return { action: 'await-approval', reasons: trusted ? ['仓库配置为 branch 模式，需要审批'] : ['issue 作者不在信任名单，需要审批'] }
}
