import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { hasIssueSolverRoute, newIssueMode } from './config.js'
import { isDeepStrictEqual as same } from 'node:util'
import { loadSolverEndpoint } from './pstack-cli.js'
import { validateMessage } from './solver-wire.js'
import { conflict } from './review-error.js'

const protocol = 'issue-solver/v1'
const hadRound = rec => !!(rec?.solverTask || rec?.solverBinding || rec?.solverSnapshot || rec?.worktree || rec?.sessionBackend || rec?.attempt || rec?.phase==='working')
const changed = () => conflict('派工依据已变化，请核对当前轮和工作树。')
// Cache only administrator-derived file references, never the private control contents. Each RPC reopens them.
const managedPaths = new WeakMap()
async function endpoint(e, repo, rec, intake = false) {
  if (!e.repos().includes(repo) || !hasIssueSolverRoute(repo, rec)) throw changed()
  let source = repo
  if (rec.solverRoute === 'managed') {
    let paths = managedPaths.get(repo)
    if (!paths || paths.engine !== e) {
      const {solverCommand,solverConfigFile} = await e.ensureGlobalEndpoint(e.config, repo, {existingOnly:!intake})
      managedPaths.set(repo, paths = { engine:e, solverCommand, solverConfigFile })
    }
    source = { path:repo.path, solverCommand:paths.solverCommand, solverConfigFile:paths.solverConfigFile }
  } else if (intake || (rec.solverRoute === undefined && !hadRound(rec))) {
    // Pre-upgrade queues could precede creation of the shared worktree root.
    mkdirSync(e.config.worktreeRoot, {recursive:true, mode:0o700})
  }
  const ep = loadSolverEndpoint(source, e.config.worktreeRoot, e.config.repos)
  if (rec.solverEndpointPin && ep.binding !== rec.solverEndpointPin) throw changed()
  return ep
}

// Digest the normalized policy, not the whole config (which also contains credentials and the *new issue* mode).
const policyPin = r => createHash('sha256').update(JSON.stringify([r.repo, r.path, r.remote, r.baseBranch, r.mergeMode, r.testCommand,
  r.trustedAuthors, r.modelSelection, r.solverReview, r.solverChecks, r.solverDeadlineSec, r.solverMaxRepairs, r.solverRequiredChecks,
  r.solverSensitivePaths, r.solverPlan, r.solverAcceptance])).digest('hex')

export function matchesSolverPolicy(repo, rec) {
  if (!hasIssueSolverRoute(repo, rec)) return false
  if (rec.solverRoute === undefined) return rec.solverEndpointPin === undefined && rec.solverPolicyPin === undefined
  return /^[a-f0-9]{64}$/.test(rec.solverEndpointPin) && rec.solverPolicyPin === policyPin(repo)
}

// A sealed candidate still belongs to the provider which produced its evidence.
// This checks the private control file locally; it never dispatches or prepares a replacement.
export async function checkRoundEndpoint(e, repo, rec) {
  try {
    if (!rec.solverBinding || (await endpoint(e, repo, rec)).binding !== rec.solverBinding) throw changed()
  } catch { throw changed() }
}

export async function newIssueBinding(e, repo) {
  const solver = newIssueMode(e.config, repo)
  if (solver !== 'pstack') return {solver}
  const record = {solver, solverRoute:repo.solver === 'pstack' ? 'repository' : 'managed', solverPolicyPin:policyPin(repo)}
  const ep = await endpoint(e, repo, record, true)
  return {...record, solverEndpointPin:ep.binding}
}
const live = (e,r,n,rec) => {
  const cur = e.state.getIssue(r.repo,n)
  return !e.stopped && cur?.revision === rec.revision && cur?.solverTask?.runId === rec.solverTask?.runId && !cur?.mergeIntent && !cur?.mergeReceipt && !cur?.solverPublishing
}

function objective(repo, body) {
  const sections = {}; let current
  for (const line of body.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) {
      const title=line.replace(/^#+\s*/, '').trim().toLowerCase()
      current = ['plan','计划'].includes(title) ? 'plan' : ['acceptance','acceptance criteria','验收标准'].includes(title) ? 'acceptance' : null
      if (current) sections[current] ??= []
    } else if (current) sections[current].push(line)
  }
  const acceptance = sections.acceptance?.map(s=>s.replace(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/, '').trim()).filter(Boolean) ?? repo.solverAcceptance
  const plan = sections.plan?.join('\n').trim() || repo.solverPlan || '复现 Issue 描述的行为，进行最小修改；按以下标准独立验证结果。'
  if (!acceptance?.length) throw new Error('missing acceptance')
  return {plan,acceptance}
}

async function pause(e,r,n,message,patch={}) {
  await e.setPhase(r,n,'needs-decision',{...patch,error:message,reviewFailure:message})
}

function followUp(r,opts,rec) {
  const {solverTask:req,solverSnapshot:snap}=rec, ci=opts.source==='ci'
  if (!['ci','maintainer','retry'].includes(opts.source) || !opts.note?.trim() || !req || snap?.state!=='finished' ||
      req.runId!==opts.parentRunId || snap.runId!==req.runId || rec.revision!==req.runId ||
      opts.baseSha!==req.task.target.baseSha || opts.headSha!==(snap.result.headSha ?? req.task.target.startHeadSha) ||
      (ci ? rec.phase!=='awaiting-ci' || snap.result.status!=='candidate_ready' || (rec.solverRepairCount ?? 0)>=r.solverMaxRepairs :
        !['needs-decision','failed','awaiting-approval'].includes(rec.phase))) throw changed()
  return {parentRunId:req.runId,source:opts.source,note:opts.note}
}

async function startRound(e,r,n,opts,prior,next) {
  const issue = await e.github.getIssue(r.repo,n)
  if (issue?.state !== 'open' || issue.pull_request) { if (!prior.solverTask) e.state.putIssue(r.repo,n,{phase:'done'}); return }
  const { plan, acceptance } = objective(r,issue.body ?? '')
  // Receipts/solver notes are private; use only the public Issue and accepted maintainer note as task input.
  const t = prior.reviewTarget ? await e.checkTarget(r,prior) : await e.target(r,n)
  if (!prior.worktree && existsSync(t.dir)) throw changed()
  await e.checkPublication(t,prior.publishedSha ?? '')
  const ep=await endpoint(e,r,prior)
  const wt=await e.git.prepareWorktree(r,n,e.config.worktreeRoot,{existing:prior})
  const baseSha=await e.git.remoteBase(wt.dir,r.remote,r.baseBranch), startHeadSha=await e.git.head(wt.dir)
  await e.checkWorktree(t,startHeadSha)
  if ((await e.git.dirtyFiles(wt.dir)).length || (next ? ep.binding!==prior.solverBinding || baseSha!==opts.baseSha || startHeadSha!==opts.headSha : startHeadSha!==baseSha)) throw changed()
  const runId=randomUUID(), task={issue:{repo:r.repo,number:n,title:issue.title,body:issue.body ?? ''},
    target:{checkout:t.checkout,worktree:wt.dir,branch:t.branch,baseBranch:t.baseBranch,baseSha,startHeadSha},
    ...(next && {followUp:next}),plan,acceptance,modelSelection:r.modelSelection,checks:r.solverChecks,review:r.solverReview,deadlineMs:e.now().getTime()+r.solverDeadlineSec*1000}
  const request=validateMessage({protocol,op:'start',runId,task})
  if (!live(e,r,n,prior)) return
  const rec=e.state.putIssue(r.repo,n,{solver:'pstack',phase:'working',revision:runId,solverTask:request,solverSnapshot:null,solverBinding:ep.binding,
    solverHistory:next?[...(prior.solverHistory??[]),{task:prior.solverTask,snapshot:prior.solverSnapshot,binding:prior.solverBinding,review:prior.review}]:[],
    solverRepairCount:(prior.solverRepairCount??0)+(opts.source==='ci'?1:0),
    reviewRequested:prior.reviewRequested===true || (next && opts.source!=='ci') || false,
    solverCi:null,solverCiRun:null,solverCiSince:null,solverPublishHold:null,solverPublishGrant:null,
    mergeVerification:null,solverCancel:false,solverAnnounced:false,solverQuarantined:false,attempt:(prior.attempt||0)+1,author:issue.user?.login,trusted:e.isTrusted(r,issue.user?.login),title:issue.title,
    workspacePath:t.checkout,repoPath:t.checkout,commonDir:t.commonDir,reviewTarget:t,worktree:t.dir,branch:t.branch,
    requestedModel:r.modelSelection,confirmedModel:null,review:null,reviewCommentId:null,result:null,reviewFailure:'',error:'',reasons:[],decision:'',sessionId:'',sessionBackend:'pstack'})
  await e.setPhase(r,n,'working')
  await announce(e,r,n,rec)
  if (live(e,r,n,rec)) await exchange(e,r,n,rec,e.state.getIssue(r.repo,n).solverCancel?'cancel':'start')
}

async function announce(e,r,n,rec) {
  const {task,runId}=rec.solverTask
  // Quote as literal code, not mentions, commands, remote images or authorization.
  const quote=s=>s.split('\n').map(line=>`    ${line}`).join('\n')
  await e.comment(r,n,`本地派工 \`${runId}\`\n\n计划：\n\n${quote(task.plan)}\n\n验收标准：\n\n${quote(task.acceptance.map((s,i)=>`${i+1}. ${s}`).join('\n'))}\n\n维护者可回复 \`/cancel ${runId}\` 请求停止本轮。`)
  if (live(e,r,n,rec)) e.state.putIssue(r.repo,n,{solverAnnounced:true})
}

async function exchange(e,r,n,rec,op) {
  const request=rec.solverTask, ep=await endpoint(e,r,rec)
  if (!live(e,r,n,rec)) return
  if (ep.binding!==rec.solverBinding || request.runId!==rec.revision || request.task.issue.repo!==r.repo || request.task.issue.number!==n) throw changed()
  validateMessage(request)
  let response
  try { response=validateMessage(await e.invokeSolver(op==='start'?structuredClone(request):{protocol,op,runId:request.runId},ep)) } catch {
    // Broken, truncated or oversized RPC: acceptance is unknown. Do not mint a run or treat it as failure.
    if (live(e,r,n,rec)) e.state.putIssue(r.repo,n,{error:'执行器通信结果未知，保留工作树并核对原轮。'})
    return
  }
  if (!live(e,r,n,rec)) return
  const cur=e.state.getIssue(r.repo,n)
  if (response.runId!==request.runId) throw changed()
  if (response.kind==='error') {
    if (response.code==='unavailable') return
    if (response.code==='not_found' && !cur.solverSnapshot && (op==='get' || op==='cancel')) {
      if (cur.solverCancel || request.task.deadlineMs<=e.now().getTime()) {
        e.state.putIssue(r.repo,n,{solverCancel:true,error:'取消中，尚不能证明执行器没有受理；工作树已隔离。'})
        return
      }
      return exchange(e,r,n,cur,'start')
    }
    throw changed()
  }
  if (response.kind!=='snapshot' || response.baseSha!==request.task.target.baseSha || response.startHeadSha!==request.task.target.startHeadSha) throw changed()
  const previous=cur.solverSnapshot
  if (previous && previous.revision>response.revision) return
  if (previous && ((previous.revision===response.revision || previous.state==='finished') && !same(previous,response))) throw changed()
  if (previous?.execution && !same(previous.execution,response.execution)) throw changed()
  if (response.execution && cur.solverHistory?.some(row => row.snapshot?.execution?.sessionRef===response.execution.sessionRef)) throw changed()
  const model=response.execution?.confirmedModel
  if (model && Object.entries(request.task.modelSelection).some(([k,v])=>model[k]!==v)) throw changed()
  if (previous?.state==='stopping' && !(response.state==='stopping' || response.result?.status==='failed')) throw changed()
  const current=e.state.putIssue(r.repo,n,{solverSnapshot:response,confirmedModel:model ?? null,error:''})
  if (response.state==='finished') await finishRound(e,r,n,current)
}

async function finishRound(e,r,n,rec) {
  const request=rec.solverTask, snapshot=rec.solverSnapshot, result=snapshot.result, {task}=request
  if (result.status==='failed' && result.code==='check_failed' && !task.checks.some(c=>c.id===result.checkId)) throw changed()
  if (result.status!=='failed' && (rec.solverCancel || e.now().getTime()>=task.deadlineMs)) throw changed()
  const target=await e.checkTarget(r,rec)
  if (['candidate_ready','no_change'].includes(result.status)) {
    await e.checkWorktree(target,result.headSha ?? task.target.startHeadSha)
    if ((await e.git.dirtyFiles(target.dir)).length) throw changed()
  }
  if (!live(e,r,n,rec)) return
  if (result.status==='candidate_ready') {
    if (result.acceptanceEvidence.length!==task.acceptance.length || result.checks.length!==task.checks.length ||
        !task.checks.every(c=>result.checks.some(e=>e.id===c.id && e.headSha===result.headSha)) ||
        (task.review==='downstream' ? result.review.status!=='not_run' : result.review.status!=='passed' ||
        result.review.baseSha!==task.target.baseSha || result.review.headSha!==result.headSha || result.review.reviewerRef===snapshot.execution.sessionRef)) throw changed()
    return e.deliverSolver(r,n,{task,snapshot})
  }
  const message = result.status==='failed' ? `本轮执行失败：${result.code}；未自动重试。` : result.status==='needs_input'
    ? '执行器需要维护者决定；请在本机议题详情查看具体问题，再回复 /retry 及补充说明。' : `本轮没有可交付改动（${result.reason}）；没有新建 PR 或关闭 Issue。`
  // Free-form worker text is only shown on the local owner panel, never copied to GitHub or interpreted as authority.
  await e.setPhase(r,n,result.status==='failed'?'failed':'needs-decision',{review:null,reviewFailure:message,
    result:result.status==='needs_input'?{summary:result.question}:null})
  await e.comment(r,n,message).catch(()=>{})
}

export async function processSolver(e,r,n,opts={}) {
  const rec=e.state.getIssue(r.repo,n) ?? {}
  if (rec.mergeIntent || rec.mergeReceipt || rec.solverPublishing || rec.solverQuarantined || e.stopped) return
  const next = opts.source ? followUp(r,opts,rec) : null // reject stale triggers without mutating current evidence
  try {
    if (!matchesSolverPolicy(r,rec) || (!rec.solverTask && hadRound(rec))) throw changed()
    if (next || !rec.solverTask) return await e.queue.withLock('pstack:reserve',async () => {
      // Count accepted AND unknown writers, including disabled repos. RPC completion is not slot release.
      const busy=Object.values(e.state.data.repos).flatMap(row=>Object.values(row.issues)).filter(row=>row.solverTask && row.solverSnapshot?.state!=='finished').length
      if (busy>=e.config.concurrency || !live(e,r,n,rec)) return
      return startRound(e,r,n,opts,rec,next)
    })
    if (rec.phase !== 'working') return
    if (rec.solverTask.task.deadlineMs <= e.now().getTime() && !rec.solverCancel) e.state.putIssue(r.repo,n,{solverCancel:true})
    const cur=e.state.getIssue(r.repo,n)
    if (!cur.solverAnnounced && !cur.solverCancel) await announce(e,r,n,cur)
    if (live(e,r,n,cur)) await exchange(e,r,n,cur,cur.solverCancel?'cancel':'get')
  } catch {
    const latest=e.state.getIssue(r.repo,n)
    if (!e.stopped && !latest?.mergeIntent && !latest?.mergeReceipt) {
      const message = '未能核验计划、验收标准、执行器或工作树。请维护者核对配置，并在 Issue 的 ## Acceptance 或 ## 验收标准 下列出可观察标准。'
      await pause(e,r,n,message,{solver:'pstack',revision:latest?.revision ?? randomUUID(),solverQuarantined:hadRound(latest)})
      await e.comment(r,n,message).catch(()=>{})
    }
  }
}
