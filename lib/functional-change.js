import { isDeepStrictEqual } from 'node:util'
import { isDecisionImpact } from './investigation.js'

// Owner-facing, read-only evidence. The Issue can describe an observation or a goal,
// never what a candidate implements or whether it may be published.
const headings = [
  ['before', /^(?:问题概述|(?:实际|当前)(?:行为|表现|现象|结果|输出)?|actual(?: behaviou?r| results?| output)?|observed behaviou?r)$/iu],
  ['expected', /^(?:(?:期望|预期)(?:行为|表现|结果|输出)?|expected(?: behaviou?r| results?| outcomes?| output)?)$/iu],
  ['stop', /^(?:环境|复现(?:步骤|方式)|验收(?:标准|条件)|日志|备注|计划|补充(?:说明|信息)|environment|(?:steps to )?reproduce|reproduction steps|logs?|acceptance(?: criteria)?|plan|additional (?:context|information))$/iu],
]

// Only the first complete observation, not arbitrary trailing analysis, scripts,
// examples or implementation notes. An oversized/ambiguous value stays absent.
function readable(value) {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (!text || text.length > 300 || /[\p{Cc}\p{Cf}{}\[\]`\\;]|=>|&&|\w\([^)]*\)|<\/|<\w+[\s/][^>]*>|<(?:script|html|pre|style|div|body|img|iframe)\b/iu.test(text)) return
  if (/(?:^|[\s("'])\/?[\w.~-]+\/[\w.~-]+|\/[\w.~-]+\/[\w.~-]+/u.test(text) || /^(?:#|>|\$\s|\/\/|[+-]{2}|at \S+\s*\()/iu.test(text)) return
  if (/^(?:git|npm|node|python\d*|sudo|curl|diff|import|export (?:default|const|function)|return|function|const|let|var|def)\s/iu.test(text) || /^(?:[_*]*(?:no response|n\/a|none|tbd|未填写)[_*]*|[-—]+)$/iu.test(text)) return
  if (!/\p{L}/u.test(text) || (!/\p{Script=Han}/u.test(text) && !/\p{L}\S*\s+\S*\p{L}/u.test(text))) return
  return text
}

function issueBrief(body) {
  const brief = {}
  if (typeof body !== 'string' || body.length > 131072) return brief
  // Keep markup blocks out rather than interpreting an example's headings as facts.
  const plain = body.replace(/<!--[^]*?(?:-->|$)/gu, '')
  if (/^[ \t]*<[\w!/]/mu.test(plain)) return brief
  let section, fence
  for (const line of plain.split(/\r\n?|\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined
      continue
    }
    if (marker) { fence = marker[1]; section = undefined; continue }
    if (!line.trim()) continue
    if (/^(?: {4}|\t|\s*>)/u.test(line)) { section = undefined; continue }
    const heading = /^ {0,3}#{1,6}(?:\s+|$)(.*)$/u.exec(line)
    const label = (heading ? heading[1].replace(/\s+#+\s*$/u, '') : line).trim()
    const bold = /^(\*\*|__)(.+?)\1\s*(.*)$/u.exec(label)
    const [title, inline] = (bold ? `${bold[2]}${bold[3]}` : label).split(/[:：](.*)/su)
    const key = headings.find(([, re]) => re.test(title.trim()))?.[0]
    if (key || heading) { section = key === 'stop' ? undefined : key; if (!inline?.trim()) continue }
    if (!section) continue
    const first = (key ? inline : line).trim().replace(/^(?:[-+*]|\d+[.)])\s+/u, '').match(/^.*?(?:[。！？]|[.!?](?=\s|$)|$)/u)?.[0]
    // A technical location is not a feature. Keep an explicit, independent
    // observed/expected outcome after it (not a condition, negation or cause).
    const outcome = first?.length <= 300 && /^([^，,]+)[，,]\s*并(?:且)?((?:列出|显示|展示|提示|保留|返回|支持|允许|提供|恢复|隐藏|禁用|拒绝).+)$/u.exec(first)
    const text = readable(first) ?? (outcome && /[/\\]/u.test(outcome[1]) && !/(?:不|未|无|若|如果|仅当|只有|除非|否则)/u.test(outcome[1]) ? readable(outcome[2]) : undefined)
    if (text && !brief[section]) brief[section] = text
    section = undefined
  }
  return brief
}

// Render repository-relative evidence as one bounded line, not active markup.
const displayPath = value => typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\p{Cc}\p{Cf}「」]/u.test(value) ? value : ''

// Match the issue frozen at dispatch, not a later edit, another worktree,
// or an earlier round's cached summary. Incomplete history yields no evidence.
export function functionalChange(rec) {
  const request = rec?.solverTask, snapshot = rec?.solverSnapshot, target = rec?.reviewTarget, review = rec?.review
  if (rec?.sessionBackend === 'cli' && (!rec.solver || rec.solver === 'legacy')) {
    const receipt = review?.functionalChange
    if (!rec.revision || receipt?.revision !== rec.revision || !review.headSha || receipt.headSha !== review.headSha ||
      !(review.commitsAhead > 0) || review.remoteCandidate || target?.number !== rec.number ||
      !['repo','branch','baseBranch'].every(k => target?.[k] && target[k] === review[k])) return {}
    return candidateBrief(receipt)
  }
  const issue = request?.task?.issue, frozen = request?.task?.target
  if (rec?.solver !== 'pstack' || typeof rec.revision !== 'string' || !rec.revision || request?.op !== 'start' || request.runId !== rec.revision ||
      snapshot?.runId !== rec.revision || snapshot.state !== 'finished' || !issue || !target || !frozen ||
      !issue.repo || issue.repo !== target.repo || !Number.isSafeInteger(rec.number) || rec.number !== issue.number || rec.number !== target.number ||
      !['branch','baseBranch','checkout'].every(k => typeof target[k] === 'string' && !!target[k] && target[k] === frozen[k]) ||
      !target.dir || target.dir !== frozen.worktree || !frozen.baseSha || frozen.baseSha !== snapshot.baseSha || !frozen.startHeadSha || frozen.startHeadSha !== snapshot.startHeadSha) return {}
  const result = snapshot.result
  if (!['candidate_ready','needs_input','no_change','failed'].includes(result?.status) || (review && (result.status !== 'candidate_ready' || review.repo !== issue.repo || review.branch !== target.branch ||
      review.baseBranch !== target.baseBranch || !review.headSha || review.headSha !== result.headSha || review.baseSha !== snapshot.baseSha))) return {}
  const brief = issueBrief(issue.body)
  const sealedHost = rec.solverRoute === 'host' && isDeepStrictEqual(rec.solverHostSnapshot, snapshot)
  const note = rec.solverHostFunctionalChange
  if (review && sealedHost && note?.runId === rec.revision && note.headSha === result.headSha) {
    const {before, after} = candidateBrief(note)
    if (before) brief.before = before
    if (after) { brief.after = after; delete brief.expected }
  }
  if (rec.phase === 'awaiting-approval' && review) {
    const path = displayPath(review.guardPath), rule = displayPath(review.guardRule)
    if (review.guard === 'repository-policy') brief.reason = path && rule ? `提交中的「${path}」命中仓库 solverSensitivePaths 规则「${rule}」，需要人工确认。` : '仓库把这类改动列为需要人工确认；请核对功能影响。'
    else if (review.guard === 'sensitive-change') brief.reason = path ? `提交中的「${path}」命中内置敏感路径规则，需要人工确认。` : '这项改动涉及敏感范围，需要你确认影响是否可接受。'
    else if ([rec.solverPublishHold, rec.solverPublishGrant].includes(rec.revision)) brief.reason = '本轮触发了受保护改动的审核规则，需要你确认功能影响。'
    else if (result.publicApiChanged === true) brief.reason = '这项改动会改变公开接口或既有行为约定，需要你确认。'
  } else if (rec.phase === 'needs-decision' && rec.attentionKind === 'major' && sealedHost && result.status === 'needs_input' && isDecisionImpact(rec.solverHostDecisionImpact)) {
    const question = readable(briefSummary(result.question, 140))
    if (question) brief.reason = question
  }
  return brief
}

// Private native result. Never copy extra keys, including a model's approval or policy claims.

export function briefSummary(value, max = 140) {
  if (typeof value !== 'string') return ''
  const normalized = value.replace(/\s+/gu, ' ').trim()
  if (!normalized) return ''
  if (normalized.length <= max) return normalized
  const firstSentence = normalized.match(/^.*?(?:[。！？]|[.!?](?=\s|$))/u)?.[0]?.trim()
  if (firstSentence && firstSentence.length >= 12 && firstSentence.length <= max) return firstSentence
  return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}
export function candidateBrief(note) {
  const before = readable(note?.before), after = readable(note?.after)
  return {...(before && {before}), ...(after && {after})}
}
