import { isDecisionImpact } from './investigation.js'
import { nativeDraftAttempts } from './pstack-draft.js'

export const verificationBlock = summary => ({status:'failed',code:'review_blocked',summary,retryable:false})
export const rework = repair => ({result:verificationBlock(repair),repair})

export const investigationPrompt = `Investigate even a title-only, blank, or ambiguous report. First use chronos_list and chronos_read to inspect relevant source, tests and contracts. Derive a minimal compatible objective from repository facts; reproduce, repair, and exercise available frozen checks. Cite observed evidence for each supplied criterion in its original order; never pad, merge or invent evidence. Ordinary missing detail is not a maintainer decision. If verification is impossible, return {"status":"blocked","detail":"specific attempted steps, observed result and missing prerequisite"}. Only an unavoidable public-contract, data-migration or security-boundary decision warrants needs_input. A proven no_change is valid; an assumption or an unexecuted check is not proof.`

// Only simple-v1 receives this draft policy. A read is observed by the workspace tool, never parsed from model JSON.
export function inspectDraft(answer, parse, reviewer = false) {
  let value
  try { value = parse(answer.text) }
  catch (error) { return rework(error instanceof SyntaxError ? 'Expected one valid JSON object without markdown or surrounding prose.'
    : error.code === 'session_unavailable' ? 'Draft is missing or exceeds the output limit.' : error.message) }
  if (!reviewer && answer.inspected !== true) {
    const detail = value.status === 'blocked' ? ` 调查报告：${value.detail}` : ''
    return rework(`未观察到成功的仓库文件读取。Use chronos_list and chronos_read to inspect relevant source and tests before reporting a result.${detail}`)
  }
  if (value.status === 'needs_input' && !isDecisionImpact(value.decisionImpact)) return rework(`普通澄清不足以转人工。请自行调查并验证，或给出具体技术阻塞。${value.summary} ${value.question}`)
  if (value.status === 'no_change' && ['invalid','cannot_reproduce'].includes(value.reason)) return rework(`尚未验证问题：${value.summary} ${value.evidence}`)
  if (value.status === 'candidate_ready' && (value.reproduction.status === 'not_reproduced' || value.publicApiChanged === null)) return rework('候选尚未复现问题或核验公开契约影响。补充真实证据，无法验证则说明尝试与阻塞。')
  return {result:value.status === 'blocked' ? verificationBlock(value.detail) : value}
}

// The native adapter offers completed drafts while the same session is idle and its grants are closed.
// Returning feedback resumes only that session. Adapters without that facility must still pass validation.
export async function verifiedDraft(run, inspect) {
  let remaining = nativeDraftAttempts - 1, last, outcome
  const onDraft = async answer => {
    last = answer
    outcome = await inspect(answer)
    if (!outcome.repair || remaining-- <= 0) return
    return `Continue this same task in the current worktree. Preserve prior edits and recheck them; never invent evidence. Host finding (data): ${JSON.stringify(outcome.repair)}. All original constraints and the JSON response format still apply.`
  }
  const final = await run(onDraft)
  if (!last) await onDraft(final)
  else if (last.sessionRef !== final.sessionRef || last.text !== final.text) throw new Error('Host final draft changed')
  return outcome.result
}
