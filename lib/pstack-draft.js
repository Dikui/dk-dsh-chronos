// Model output is a draft, never a source of session, Git or check facts. Use
// a closed draft vocabulary (including lengths) before applying any Git change.
export const nativeDraftAttempts = 3 // first response and at most two same-session corrections
const invalid = detail => { throw new Error(detail) }
function shape(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) invalid('Expected a JSON object.')
  const missing = keys.find(k => !Object.hasOwn(obj,k))
  if (missing) invalid(`Draft is missing required field ${missing}.`)
  const extra = Object.keys(obj).find(k => !keys.includes(k))
  if (extra !== undefined) invalid(`Draft contains unexpected field ${JSON.stringify(extra.slice(0,64))}.`)
}
function text(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0')) invalid(`${field}: expected non-empty text up to 4096 characters without NUL.`)
}
function one(value, field, ...options) {
  if (!options.includes(value)) invalid(`${field}: expected one of ${options.map(v=>JSON.stringify(v)).join(', ')}.`)
}
export function validateDraft(draft, count, reviewer = false, allowWriterBlock = false) {
  switch (draft?.status) {
    case 'needs_input':
      // decisionImpact is an optional private routing hint, not a v1 field. An unknown value cannot upgrade the question.
      shape(draft, ['status', 'summary', 'question', ...(Object.hasOwn(draft,'decisionImpact') ? ['decisionImpact'] : [])])
      text(draft.summary,'summary'); text(draft.question,'question'); break
    case 'no_change':
      if (reviewer) invalid('Reviewers cannot return no_change.')
      shape(draft, ['status', 'summary', 'evidence', 'reason']); text(draft.summary,'summary'); text(draft.evidence,'evidence')
      one(draft.reason, 'reason', 'answered', 'invalid', 'already_satisfied', 'cannot_reproduce'); break
    case 'candidate_ready':
      if (reviewer) invalid('Reviewers cannot return candidate_ready.')
      shape(draft, ['status', 'summary', 'classification', 'reproduction', 'publicApiChanged', 'acceptanceEvidence'])
      text(draft.summary,'summary'); one(draft.classification,'classification','feature','bug','design'); one(draft.publicApiChanged,'publicApiChanged',true,false,null)
      shape(draft.reproduction, ['status', 'detail']); one(draft.reproduction.status,'reproduction.status','reproduced','not_reproduced','not_applicable')
      if (draft.classification === 'bug' && draft.reproduction.status === 'not_applicable') invalid('A bug requires a reproduction result.')
      text(draft.reproduction.detail,'reproduction.detail')
      if (!Array.isArray(draft.acceptanceEvidence) || draft.acceptanceEvidence.length !== count) {
        const received = Array.isArray(draft.acceptanceEvidence) ? draft.acceptanceEvidence.length : 'a non-array'
        invalid(`acceptanceEvidence: expected ${count} items (one per criterion, in order); received ${received}.`)
      }
      draft.acceptanceEvidence.forEach((s,i) => text(s,`acceptanceEvidence[${i}]`)); break
    case 'passed': case 'blocked':
      if (!reviewer && !(allowWriterBlock && draft.status==='blocked')) invalid('Writer cannot return this review status.')
      shape(draft, ['status', 'detail']); text(draft.detail,'detail'); break
    default: invalid('Missing or unsupported draft status; use one of the requested JSON response formats.')
  }
}
