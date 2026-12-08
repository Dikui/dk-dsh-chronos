import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { RESULT_DIR } from './git.js'
import { clearResult, readInstructionResult } from './policy.js'
import { buildInstructionPrompt } from './prompt.js'
import { inspectRemoteCandidate, alignRemoteCandidate, remoteTips } from './remote-candidate.js'
import { conflict, fullSha, remoteError, safeFailure, sessionInUse } from './review-error.js'
import { publicModelError } from './model-runtime.js'

const pending = ['awaiting-approval', 'needs-decision', 'failed']
const changed = () => conflict('议题、原会话或工作树已变化，请刷新。')
const session = /^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

function bound(engine, repo, number, revision, sessionId, phases) {
  const rec = engine.state.getIssue(repo.repo, number)
  if (engine.stopped || !engine.repos().includes(repo) || !rec || !phases.includes(rec.phase) || rec.revision !== revision ||
      rec.mergeIntent || rec.mergeReceipt || rec.sessionBackend !== 'cli' || engine.config.sessionBackend !== 'cli' ||
      !session.test(rec.sessionId) || (sessionId && rec.sessionId !== sessionId) || engine.state.sessionRecords(rec.sessionId).length !== 1 ||
      rec.worktree !== rec.reviewTarget?.dir || rec.branch !== rec.reviewTarget?.branch) throw changed()
  engine.assertSessionNotWorking(rec)
  return rec
}

async function checkTips(engine, t, s) {
  const [fix, base] = await remoteTips(engine, t)
  if ((fix ?? '') !== s.publishedSha || base !== s.baseSha) throw remoteError('REMOTE_CANDIDATE_CHANGED')
}

/** Capture evidence BEFORE entering the work queue, including when the owner hasn't opened a diff. */
export async function captureInstruction(engine, repo, { number, revision, headSha, baseSha }) {
  const rec = bound(engine, repo, number, revision, null, pending)
  const t = await engine.checkTarget(repo, rec)
  const expectedLocal = rec.review?.remoteCandidate ? null : rec.review?.headSha
  await engine.checkWorktree(t, expectedLocal)
  const localHead = await engine.git.head(t.dir)
  if (!fullSha(localHead) || (expectedLocal && localHead !== expectedLocal)) throw changed()
  const [fix, base] = await remoteTips(engine, t), publishedSha = fix ?? ''
  if (!fullSha(base)) throw changed()
  let candidate
  if (publishedSha !== (rec.publishedSha ?? rec.review?.publishedSha ?? '') || rec.review?.remoteCandidate) {
    // An unseen external fix is a different proposal, not a new target for an opinion about the local diff.
    if (!headSha && !(rec.review?.remoteCandidate && rec.review.headSha === fix && rec.review.baseSha === base)) {
      throw Object.assign(conflict('远端修复分支已变化；请核对远端候选后再发送意见。'), {code:'REMOTE_FIX_CONFLICT'})
    }
    candidate = await inspectRemoteCandidate(engine, repo, rec, { includeDiff:false })
    if (candidate.headSha !== fix || candidate.baseSha !== base) throw remoteError('REMOTE_CANDIDATE_CHANGED')
  } else {
    // Fetch by object, not branch; HEAD and the tracking ref must not move for a question.
    await engine.git.git(t.checkout, ['fetch','--no-tags','--no-prune','--no-write-fetch-head','--refmap=','--recurse-submodules=no','--',t.remote,base])
  }
  const start = candidate?.headSha ?? localHead
  if (headSha && (headSha !== start || baseSha !== base)) throw remoteError('REMOTE_CANDIDATE_CHANGED')
  return { t, localHead, start, publishedSha, baseSha:base, candidate, sessionId:rec.sessionId }
}

const makeReview = async (engine, repo, s, headSha) => ({ repo:repo.repo, branch:s.t.branch, remote:s.t.remote, baseBranch:s.t.baseBranch,
  mergeMode:s.t.mergeMode, baseSha:s.baseSha, headSha, publishedSha:s.publishedSha,
  commitsAhead:await engine.git.commitsAhead(s.t.dir, s.baseSha), verification:engine.verification(headSha,repo.testCommand,null) })

/** Observe committed progress on failure/restart, never interpret its report or repeat a side effect. */
export async function recoverInstruction(engine, repo, rec, reason) {
  const { number, revision, sessionId } = rec
  let review = rec.review
  try {
    bound(engine,repo,number,revision,sessionId,['working','queued'])
    const t = await engine.checkTarget(repo,rec)
    await engine.checkWorktree(t); await checkTips(engine,t,review)
    const head = await engine.git.head(t.dir)
    if (!(await engine.git.tryGit(t.dir,['--no-replace-objects','merge-base','--is-ancestor',review.headSha,head])).ok) throw changed()
    if (head !== review.headSha) review = await makeReview(engine,repo,{t,...review},head)
    await engine.checkWorktree(t,head)
  } catch { reason += ' 无法验证当前版本，请人工核对工作树。'; review = rec.review }
  const latest = engine.state.getIssue(repo.repo,number)
  if (latest?.revision !== revision || latest.mergeIntent || latest.mergeReceipt) return
  await engine.setPhase(repo,number,'needs-decision',{review, instructionPending:false, decision:'needs-decision', reviewFailure:reason,reasons:[reason]})
}

export async function applyInstruction(engine, repo, { number, revision, note }, s, accept) {
  const { t, start, sessionId } = s
  const rec = bound(engine, repo, number, revision, sessionId, pending)
  await engine.checkTarget(repo, rec)
  const issue = await engine.github.getIssue(t.repo, number)
  if (issue?.state !== 'open' || issue.pull_request) throw conflict('Issue is not open.')
  await engine.checkWorktree(t,s.localHead); await checkTips(engine,t,s)
  try { await engine.preflightResume?.(sessionId, t.dir) }
  catch (err) { if (err?.code === 'CHRONOS_SESSION_IN_USE') throw sessionInUse(); throw err }
  bound(engine,repo,number,revision,sessionId,pending)
  if (s.candidate) await alignRemoteCandidate(engine,repo,rec,s.candidate,s.localHead)
  const review = await makeReview(engine,repo,s,start)
  await engine.checkWorktree(t,start); await checkTips(engine,t,s)
  bound(engine,repo,number,revision,sessionId,pending)
  const turnId = randomUUID(), live = () => bound(engine,repo,number,turnId,sessionId,['working'])
  const resultPath = join(t.dir, RESULT_DIR, 'result.json')
  const prompt = buildInstructionPrompt({ repoCfg:repo, number, note, turnId, branch:t.branch, headSha:start, baseSha:s.baseSha, resultPath })
  const requestedModel = repo.modelSelection
  // No owner phrase/request is stored for later reuse. Recovery returns to review, never legacy policy.
  await engine.setPhase(repo,number,'working',{ instructionPending:true, revision:turnId, attempt:(rec.attempt || 0)+1,
    review, publishedSha:s.publishedSha, reviewRequested:true, reviewCommentId:null, mergeVerification:null, error:'', reviewFailure:'',
    result:null, reasons:[], decision:'', retryNote:'', exitCode:null, requestedModel, confirmedModel:null })
  let accepted = false
  const onSessionOpened = () => {
    accepted = true
    accept({ok:true, action:'instruction', number})
  }
  try {
    await engine.checkWorktree(t,start); await checkTips(engine,t,s); live()
    clearResult(resultPath)
    const run = await engine.runSession({ dshCommand:engine.config.dshCommand, profile:repo.sessionProfile, modelSelection:requestedModel,
      permissionMode:repo.permissionMode, cwd:t.dir, addDirs:[t.commonDir], sessionId, prompt, onSessionOpened,
      onModelConfirmed:confirmedModel => engine.state.putIssue(t.repo,number,{confirmedModel}),
      logFile:join(engine.config.storageDir,'logs',`${repo.owner}__${repo.name}`,`issue-${number}.ndjson`) })
    engine.state.putIssue(t.repo,number,{exitCode:run.code})
    if (!accepted || run.code !== 0 || run.sessionId !== sessionId) throw conflict('原会话未成功完成本轮意见。')
    live(); await engine.checkWorktree(t)
    const headSha = await engine.git.head(t.dir)
    if (!fullSha(headSha) || !(await engine.git.tryGit(t.dir,['--no-replace-objects','merge-base','--is-ancestor',start,headSha])).ok) throw changed()
    const {result,error,mergeRequest,functionalChange} = readInstructionResult(resultPath,turnId,headSha)
    const next = await makeReview(engine,repo,s,headSha)
    if (!error && next.commitsAhead > 0 && result.testsPassed === true && functionalChange && Object.keys(functionalChange).length > 0 &&
        !(await engine.git.dirtyFiles(t.dir)).length) next.functionalChange = {revision:turnId,headSha,...functionalChange}
    await engine.checkWorktree(t,headSha); live()
    engine.state.putIssue(t.repo,number,{review:next,result:result ?? null})
    if (error) throw conflict('无法核验原会话的本轮答复或合入请求。')
    if (mergeRequest) {
      if (!next.commitsAhead) throw conflict('修复分支上没有新的提交。')
      if (mergeRequest.requiresPassingTests && !repo.testCommand) throw conflict('未配置可独立验证测试条件的命令，未合入。')
      return await engine.mergeInstruction(repo,live(),{headSha,baseSha:s.baseSha,publishedSha:s.publishedSha})
    }
    await engine.setPhase(repo,number,'needs-decision',{instructionPending:false, decision:'needs-decision'})
  } catch (err) {
    const current = engine.state.getIssue(t.repo,number)
    if (current?.revision !== turnId || current.mergeReceipt) return
    if (current.mergeIntent) {
      const reason = '待核对远端合入结果；不会重复合入。'
      await engine.setPhase(repo,number,'needs-decision',{instructionPending:false, reviewFailure:reason,reasons:[reason]})
    } else {
      const failure = !accepted && err?.code === 'CHRONOS_SESSION_IN_USE' ? sessionInUse() : err
      const reason = publicModelError(failure?.code) ?? safeFailure(failure,'本轮未能完成；请核对原会话、工作树与版本。')
      await recoverInstruction(engine,repo,current,reason)
      if (!accepted) throw failure?.code === 'CHRONOS_SESSION_IN_USE' ? failure : conflict(reason)
    }
  }
}
