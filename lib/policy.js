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
  if (request == null) return { result }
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
    result: {
      classification: CLASSIFICATIONS.includes(r.classification) ? r.classification : 'invalid',
      reproduced: r.reproduced === true,
      reproduction: String(r.reproduction || ''),
      fixed: r.fixed === true,
      testsPassed: typeof r.testsPassed === 'boolean' ? r.testsPassed : null,
      publicApiChanged: r.publicApiChanged !== false,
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
 * `branch` mode); anyone else's waits for /approve. After human feedback,
 * judge readiness for review instead; no revision request authorizes merge.
 *
 * @returns {{ action: 'merge'|'await-approval'|'needs-decision', reasons: string[] }}
 */
export function decide({ result, error, verify, commitsAhead, dirty, trusted, mergeMode, reviewRequested = false }) {
  const reasons = []
  if (error) reasons.push(error)
  if (result) {
    if (result.needsDecision) reasons.push(`会话判定需要确认：${result.decisionReason || '未说明原因'}`)
    else if (reviewRequested && result.needsDecision !== false) reasons.push('会话未说明是否仍需产品决定')
    if (result.classification === 'bug') {
      if (!result.reproduced) reasons.push('修复前未能复现')
    } else if (!reviewRequested || !['feature', 'design'].includes(result.classification)) {
      reasons.push(`分类为 ${result.classification}，不是缺陷`)
    }
    if (!result.fixed) reasons.push('会话未完成修复')
    if (result.testsPassed !== true) reasons.push(result.testsPassed === false ? '会话报告测试未通过' : '会话没有报告测试结果')
    if (!reviewRequested && result.publicApiChanged) reasons.push('改动涉及公开接口或行为约定')
  }
  if (verify && verify.ok === false) reasons.push('插件复跑测试命令失败')
  if (!commitsAhead) reasons.push('没有新的提交')
  if (dirty && dirty.length) reasons.push(`工作区有未提交的改动（${dirty.length} 个文件）`)
  if (reasons.length) return { action: 'needs-decision', reasons }
  if (reviewRequested) return { action: 'await-approval', reasons: ['已按反馈处理，需明确审批本次提交'] }
  if (trusted && mergeMode !== 'branch') return { action: 'merge', reasons: [] }
  return { action: 'await-approval', reasons: trusted ? ['仓库配置为 branch 模式，需要审批'] : ['issue 作者不在信任名单，需要审批'] }
}
