// Model output is a draft, never a source of session, Git or check facts. Use
// a closed draft vocabulary (including lengths) before applying any Git change.
const bad = () => { throw new Error('Invalid solver draft') }
function shape(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length !== keys.length || keys.some(k => !Object.hasOwn(obj, k))) bad()
}
const text = (s, limit = 4096) => { if (typeof s !== 'string' || !s.trim() || s.length > limit || s.includes('\0')) bad() }
const one = (value, ...options) => { if (!options.includes(value)) bad() }
export function validateDraft(draft, count, reviewer = false) {
  switch (draft?.status) {
    case 'needs_input':
      // decisionImpact is an optional private routing hint, not a v1 field. An unknown value cannot upgrade the question.
      shape(draft, ['status', 'summary', 'question', ...(Object.hasOwn(draft,'decisionImpact') ? ['decisionImpact'] : [])])
      text(draft.summary); text(draft.question); break
    case 'no_change':
      if (reviewer) bad()
      shape(draft, ['status', 'summary', 'evidence', 'reason']); text(draft.summary); text(draft.evidence)
      one(draft.reason, 'answered', 'invalid', 'already_satisfied', 'cannot_reproduce'); break
    case 'candidate_ready':
      if (reviewer) bad()
      shape(draft, ['status', 'summary', 'classification', 'reproduction', 'publicApiChanged', 'acceptanceEvidence'])
      text(draft.summary); one(draft.classification, 'feature', 'bug', 'design'); one(draft.publicApiChanged, true, false, null)
      shape(draft.reproduction, ['status', 'detail']); one(draft.reproduction.status, 'reproduced', 'not_reproduced', 'not_applicable')
      if (draft.classification === 'bug' && draft.reproduction.status === 'not_applicable') bad()
      text(draft.reproduction.detail)
      if (!Array.isArray(draft.acceptanceEvidence) || draft.acceptanceEvidence.length !== count) bad()
      draft.acceptanceEvidence.forEach(s => text(s)); break
    case 'passed': case 'blocked':
      if (!reviewer) bad()
      shape(draft, ['status', 'detail']); text(draft.detail); break
    default: bad()
  }
}
