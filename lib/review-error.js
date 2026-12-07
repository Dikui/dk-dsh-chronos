export class ReviewError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export const reviewError = (status, message) => new ReviewError(status, message)
export const conflict = message => reviewError(409, message)
export const sessionInUse = () => Object.assign(conflict('原会话的写权正被占用，未执行本次审批意见。请在写权释放后重试。'), { code: 'CHRONOS_SESSION_IN_USE' })
export const safeFailure = (err, fallback) => err instanceof ReviewError ? err.message : fallback
export const remoteErrors = Object.freeze({ REMOTE_MERGE_UNCONFIRMED: '远端合入结果待核对，请刷新，不要重复批准。', REMOTE_NO_CANDIDATE: '没有可接手的远端修复提交。', REMOTE_CANDIDATE_CHANGED: '远端修复提交或目标分支已变化，请在卡片重新查看。', REMOTE_WORKTREE_CONFLICT: '继续修改会覆盖本地改动，工作树已保留。', REMOTE_CHECK_FAILED: '远端提交未通过配置的验证，未合入。' })
export const remoteError = code => Object.assign(conflict(remoteErrors[code]), { code })
export const fullSha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s)
