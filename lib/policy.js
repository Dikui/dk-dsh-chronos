import { isDecisionImpact } from './investigation.js'
import { candidateBrief } from './functional-change.js'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'

function reportExists(path) {
  const dir = lstatSync(dirname(path), { throwIfNoEntry: false })
  if (!dir) return false
  if (!dir.isDirectory()) throw new Error('unsafe result directory')
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('unsafe result file')
  return true
}

// The caller has verified the worktree itself. Never follow a link in the
// session-controlled .chronos directory, including when clearing a stale result.
export function clearResult(path) { if (reportExists(path)) unlinkSync(path) }

export const CLASSIFICATIONS = ['bug', 'feature', 'design', 'question', 'invalid', 'cannot-reproduce']

/**
 * Reads the verdict the session wrote. Returns { result } or { error } —
 * a missing or malformed file never counts as success.
 */
function readReport(path) {
  let raw
  let fd
  try {
    if (!reportExists(path)) return { error: 'session wrote no result file' }
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) return { error: 'unsafe or oversized result file' }
    const buf = Buffer.alloc(stat.size); let n = 0
    while (n < buf.length) { const count = readSync(fd, buf, n, buf.length - n, null); if (!count) break; n += count }
    raw = buf.toString('utf8', 0, n)
  } catch { return { error: 'unsafe or unreadable result file' } } finally { if (fd !== undefined) closeSync(fd) }
  let r
  try { r = JSON.parse(raw) } catch { return { error: 'result file is not valid JSON' } }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 'result file is not an object' }
  return { report: r }
}

// A fresh instruction report describes a conversation, not a bug verdict. Legacy fields never request a merge.
export function readInstructionResult(path, turnId, headSha) {
  const { report, error } = readReport(path)
  if (error) return { error }
  if (typeof report.summary !== 'string' || !report.summary.trim()) return { error: '本轮没有给出答复。' }
  const result = { summary: report.summary, testsPassed: typeof report.testsPassed === 'boolean' ? report.testsPassed : null }
  const request = report.mergeRequest
  if (request == null) return { result, functionalChange:candidateBrief(report.functionalChange) }
  if (typeof request !== 'object' || Object.keys(request).some(k => !['headSha','turnId','requiresPassingTests'].includes(k)) ||
      request.turnId !== turnId || request.headSha !== headSha || typeof request.requiresPassingTests !== 'boolean') {
    return { result, error: '合入请求未绑定本轮和当前提交。' }
  }
  return { result, mergeRequest: request }
}

export function readResult(path) {
  const { report: r, error } = readReport(path)
  if (error) return { error }
  return {
    functionalChange:candidateBrief(r.functionalChange),
    result: {
      classification: CLASSIFICATIONS.includes(r.classification) ? r.classification : 'invalid',
      reproduced: r.reproduced === true,
      reproduction: String(r.reproduction || ''),
      fixed: r.fixed === true,
      testsPassed: typeof r.testsPassed === 'boolean' ? r.testsPassed : null,
      publicApiChanged: typeof r.publicApiChanged === 'boolean' ? r.publicApiChanged : null,
      ...(isDecisionImpact(r.decisionImpact) && { decisionImpact: r.decisionImpact }),
      needsDecision: typeof r.needsDecision === 'boolean' ? r.needsDecision : null,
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
 * `branch` mode); anyone else's waits for the local owner's review. After human feedback,
 * judge readiness for review instead; no revision request authorizes merge.
 *
 * @returns {{ action: 'merge'|'await-approval'|'needs-decision', reasons: string[] }}
 */
export function decide({ result, error, verify, commitsAhead, dirty, trusted, mergeMode, reviewRequested = false }) {
  const reasons = [], blocks = []
  const impact = result?.decisionImpact || (result?.publicApiChanged === true && 'public-contract')
  // A concrete product choice can precede implementation. Missing commits/tests
  // in that case are expected; they never make the choice a merge approval.
  const productQuestion = !!(impact && result?.needsDecision && result.decisionReason?.trim())
  if (error || !result) blocks.push(error || '缺少本轮结果')
  if (verify && verify.ok !== true) blocks.push('插件复跑测试命令失败')
  if (dirty?.length) blocks.push(`工作区有未提交的改动（${dirty.length} 个文件）`)
  if (result) {
    if (result.needsDecision) reasons.push(`会话判定需要确认：${result.decisionReason || '未说明原因'}`)
    else if (reviewRequested && result.needsDecision !== false) blocks.push('会话未说明是否仍需产品决定')
    if (!productQuestion || commitsAhead) {
      if (result.classification === 'bug' && !result.reproduced) blocks.push('修复前未能复现')
      if (!['bug', 'feature', 'design'].includes(result.classification)) blocks.push(`分类为 ${result.classification}，不是已验证的改动`)
      if (!result.fixed) blocks.push('会话未完成修复')
      if (result.testsPassed !== true) blocks.push(result.testsPassed === false ? '会话报告测试未通过' : '会话没有报告测试结果')
      if (result.publicApiChanged == null) blocks.push('未说明对公开契约的影响')
    }
    if (!reviewRequested && impact && !reasons.length) reasons.push('改动涉及公开契约、数据迁移或敏感边界')
  }
  if (!commitsAhead && !productQuestion) blocks.push('没有新的提交')
  if (blocks.length) return { action: 'needs-decision', attentionKind:'blocked', reasons:[...blocks, ...reasons] }
  if (reasons.length) return { action: 'needs-decision', attentionKind: impact ? 'major' : 'blocked', reasons }
  if (reviewRequested || impact) return { action:'await-approval', attentionKind: impact ? 'major' : 'policy', reasons:['需明确审批本次提交'] }
  if (result.classification === 'bug' && trusted && mergeMode !== 'branch') return { action: 'merge', reasons: [] }
  return { action:'await-approval', attentionKind:'policy', reasons:[!trusted ? 'issue 作者不在信任名单，需要审批' : mergeMode === 'branch' ? '仓库配置为 branch 模式，需要审批' : '旧执行器仅获准自动合入已复现的兼容缺陷修复'] }
}
