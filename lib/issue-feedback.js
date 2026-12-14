import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const digest = text => createHash('sha256').update(text).digest('base64url')
export const nativeFeedback = rec => rec?.solverRoute === 'host' && rec.workflowVersion === 'simple-v1'
const excerpt = (text, limit) => text.length <= limit ? text : `${text.slice(0,limit)}…（节选）`

// Content, not updated_at: labels, status replies and timestamp ties are not new evidence.
export async function readFeedback(e, repo, issue, rec) {
  const original = rec.solverTask?.task.issue
  const body = issue.body ?? ''
  const previous = rec.issueFeedback?.seen ?? {body:digest(original?.body ?? body), comments:{}}
  const seen = {body:digest(body), length:body.length, comments:{}}
  const updates = []
  if (seen.body !== previous.body) {
    const length=previous.length ?? original?.body?.length ?? 0
    const appended=length>0 && body.length>length && digest(body.slice(0,length))===previous.body
    updates.push(appended ? `Issue 正文追加：\n${body.slice(length)}` : `Issue 正文已编辑：\n${body}`)
  }
  const marker = e.config.botMarker
  const comments = await e.github.listIssueComments(repo,issue.number)
  if (!Array.isArray(comments)) throw Error('Invalid issue comment response')
  const initial = []
  for (const c of comments) {
    const text = typeof c?.body === 'string' && c.body.trim()
    if (!text || !Number.isSafeInteger(c.id) || (marker && text.includes(marker)) || c.user?.type === 'Bot') continue
    const hash = digest(text)
    if (seen.comments[c.id]===hash) continue
    seen.comments[c.id] = hash
    const line = `@${c.user?.login || 'unknown'}: ${excerpt(text,1000)}`
    if (!original) initial.push(line)
    if (!original || previous.comments[c.id] === hash || (!rec.issueFeedback?.seen && original.context?.includes(line))) continue
    // A standalone control command is never a reason to schedule another writer.
    if (/^\/(?:retry|again|approve|cancel)\b[^\n]*$/i.test(text)) continue
    updates.push(`${previous.comments[c.id] ? '编辑' : '新增'}评论 #${c.id} @${c.user?.login || 'unknown'}: ${text}`)
  }
  const text=updates.join('\n\n')
  const context=initial.slice(-15).reverse().reduce((out,line)=>out.length+line.length+2<=12288 ? [line,out].filter(Boolean).join('\n\n') : out,'')
  return {seen, count:updates.length, text, oversized:text.length>65536, initial:context}
}

export function feedbackFields(rec) {
  const feedback = rec.issueFeedback
  if (!nativeFeedback(rec) || !feedback || feedback.closed) return {}
  if (Number.isSafeInteger(feedback.pending) && feedback.pending > 0) return {pendingFeedback:feedback.pending}
  return feedback.batch && rec.solverHostSnapshot?.execution && rec.solverHostSnapshot.runId === rec.revision ? {feedbackSynced:true} : {}
}

export function completedFeedback(rec) {
  if (!nativeFeedback(rec) || rec.phase !== 'done' || !feedbackFields(rec).pendingFeedback || rec.mergeIntent || rec.finishPending ||
      !rec.revision || rec.solverSnapshot?.runId!==rec.revision || !isDeepStrictEqual(rec.solverSnapshot,rec.solverHostSnapshot)) return false
  if (rec.mergeReceipt) return rec.mergeReceipt.solverPinned === true && rec.mergeReceipt.revision===rec.revision &&
    rec.mergeReceipt.headSha===rec.solverSnapshot.result?.headSha && rec.mergeReceipt.headSha===rec.review?.headSha && rec.solverSnapshot.result?.status==='candidate_ready'
  return rec.solverNoChangeRun === rec.revision && rec.solverSnapshot.result?.status === 'no_change'
}

// Observation never edits the bound request, starts a writer, or advances consumed hashes.
export async function observeFeedback(e, repo, issue, rec) {
  const prior = rec.issueFeedback
  const closed = issue.state !== 'open'
  const data = closed ? null : await readFeedback(e,repo.repo,issue,rec)
  const current = e.state.getIssue(repo.repo,issue.number)
  if (e.stopped || current?.revision !== rec.revision || current.issueFeedback !== prior ||
      (e.queue.has(e.key(repo,issue.number)) && !activeWriter(current))) return false
  const pending = data?.count ?? 0
  if (!prior && data && rec.phase==='working') {
    // Establish a baseline for older tasks, without replaying historic activity.
    e.state.putIssue(repo.repo,issue.number,{issueFeedback:{seen:data.seen,pending:0}})
    return true
  }
  if (pending !== (prior?.pending ?? 0) || closed !== !!prior?.closed) {
    e.state.putIssue(repo.repo,issue.number,{issueFeedback:{...prior,pending,closed}})
  }
  return true
}

export const activeWriter = rec => rec.phase==='working' && rec.solverHostSnapshot?.state==='running' && !rec.solverPublishing
