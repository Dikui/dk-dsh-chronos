import { isDecisionImpact } from './investigation.js'
import { nativeDraftAttempts } from './pstack-draft.js'

export const verificationBlock = summary => ({status:'failed',code:'review_blocked',summary,retryable:false})
export const rework = repair => ({result:verificationBlock(repair),repair})

const readGuidance = 'Use chronos_glob, chronos_grep, chronos_list, chronos_git, and chronos_read to inspect relevant source and tests. If a file is too large or only partly visible, use chronos_read with startLine and lineCount, following its next-line cursor. If the relevant source is still inaccessible, report what you tried as a technical blocker; do not ask the reporter to paste the file.'

export const investigationPrompt = `Resolve this issue autonomously even from a title-only, blank, or brief report. ${readGuidance} Derive a sensible, minimal compatible objective from repository facts; make reasonable engineering decisions consistent with the codebase, implement the fix, add or update tests, and run available tests/checks (chronos_test, chronos_shell, or chronos_check). If no runtime reproduction command exists, citing the verified faulty code path and adding a regression test satisfies reproduction.status="reproduced". Cite observed evidence for each supplied criterion in its original order; never pad, merge or invent evidence. Ordinary missing detail or technical choices are NOT maintainer decisions—solve them yourself. Only return needs_input for deep architectural changes, breaking public contracts, irreversible data migrations, or security boundaries. Keep summary and any question to ONE concise sentence. If verification is impossible, return {"status":"blocked","detail":"specific attempted steps, observed result and missing prerequisite"}. For performance, first measure a baseline using an available delegated benchmark, try to improve it without changing behavior, and compare under the same workload and cache conditions. Missing target milliseconds is not a blocker. A proven no_change is valid; an assumption or an unexecuted check is not proof.`

export const decisionEvidencePrompt = `Return needs_input ONLY for one unavoidable deep project choice: breaking public-contract, irreversible data-migration, or security-boundary decision. Keep summary and question brief (ONE concise sentence, <=100 chars, never a multi-line questionnaire). Alongside summary and question, include decisionImpact (one of those values) and decisionEvidence (cite 1–8 distinct sources and write the evidence in the reporter’s language): {"sources":["worktree-relative file actually read with chronos_read"],"observed":"existing behavior and observed evidence","compatibleAttempt":"the preservation option examined (for performance, include comparable measurements if attempted)","whyInsufficient":"what concretely rules out that option","unavoidableImpact":"what users, stored data or permissions would lose or change"}. A label alone is not evidence. Do not ask the maintainer for technical choices, missing details, or a latency target. If the evidence, environment or tooling is missing, report the concrete technical blocker instead of needs_input.`

// Only simple-v1 receives this draft policy. A read is observed by the workspace tool, never parsed from model JSON.
export function inspectDraft(answer, parse, reviewer = false) {
  let value
  try { value = parse(answer.text) }
  catch (error) { return rework(error instanceof SyntaxError ? 'Expected one valid JSON object without markdown or surrounding prose.'
    : error.code === 'session_unavailable' ? 'Draft is missing or exceeds the output limit.' : error.message) }
  if (!reviewer && answer.inspected !== true) {
    const detail = value.status === 'blocked' ? ` 调查报告：${value.detail}` : ''
    return rework(`未观察到成功的仓库文件读取。${readGuidance}${detail}`)
  }
  if (value.status === 'needs_input') {
    const evidence = value.decisionEvidence
    if (!isDecisionImpact(value.decisionImpact) || !evidence || !(answer.readPaths instanceof Set) ||
        !evidence.sources.every(path => answer.readPaths.has(path))) {
      return rework(`普通澄清或未核对的证据不足以转人工。请先自行验证兼容方案；只有必须改变现有契约时，才提供本会话读取的来源、观察结果、已尝试的兼容方案及为何不成立、不可避免的影响。否则报告具体技术阻塞。${value.summary}`)
    }
  }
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
