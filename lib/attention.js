// An inbox category describes a stop; it never grants authority to act on it.
export function attentionKind(rec, phase = rec.phase) {
  if (!['failed', 'needs-decision', 'awaiting-approval'].includes(phase)) return null
  if (phase === 'failed' || rec.mergeIntent || rec.solverQuarantined || rec.review?.verification?.status === 'failed' || rec.mergeVerification?.status === 'failed') return 'blocked'
  if (rec.solverCi?.runId && rec.solverCi.runId === rec.revision && ['failed', 'blocked', 'unconfigured'].includes(rec.solverCi.status)) return 'blocked'
  if (['major', 'policy', 'blocked'].includes(rec.attentionKind)) return rec.attentionKind
  // Older records: use only structured facts. No interpreting old questions,
  // replaying jobs or treating an old approval as evidence of a major change.
  if (rec.solver === 'pstack' && rec.revision && rec.solverTask?.runId === rec.revision &&
      (rec.solverPublishHold === rec.revision || rec.solverPublishGrant === rec.revision ||
       (rec.solverSnapshot?.runId === rec.revision && rec.solverSnapshot.result?.publicApiChanged === true))) return 'major'
  if (rec.sessionBackend === 'cli' && rec.result?.publicApiChanged === true && rec.result.fixed === true && rec.result.testsPassed === true && rec.review?.verification?.status === 'passed' && rec.review.verification.headSha === rec.review.headSha && rec.review.commitsAhead > 0) return 'major'
  return phase === 'awaiting-approval' ? 'policy' : 'blocked'
}
export const attentionGroup = kind => kind === 'major' ? 'major' : kind ? 'held' : null
