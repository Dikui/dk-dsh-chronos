import { isDeepStrictEqual } from 'node:util'
import { validateMessage } from './solver-wire.js'
import { conflict, reviewError, safeFailure } from './review-error.js'
import { carriedBaseline } from './pstack-candidate.js'
import { checkOutcome, compareChecks, confirmedRegression, currentHealth, decideNextAction, investigateBaseline, retryPlan, retryWaiting, verificationProfile } from './issue-coordinator.js'

const NETWORK_ERROR_CODES = new Set([
  'CHRONOS_GIT_READ_UNAVAILABLE', 'CHRONOS_GITHUB_NETWORK_UNAVAILABLE',
  'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
])
function isNetworkError(err) {
  const code = err?.code || err?.cause?.code
  return NETWORK_ERROR_CODES.has(code) || err?.name === 'TimeoutError' ||
    (typeof err?.githubStatus === 'number' && err.githubStatus >= 500 && err.githubStatus < 600)
}
import { remoteTips } from './remote-candidate.js'
import { checkRoundEndpoint, continueFeedback, matchesOwnerDispatchPolicy, matchesSolverPolicy, nativeSolverContainer, nonVerificationPin, recoverUnpublishedBaseline, routePolicyPin, solverVerificationCommand, verificationRepairNote } from './pstack-dispatch.js'

const requireFact = (value,msg) => { if (!value) throw conflict(msg) }
const stale = '候选、派工或目标已变化；必须重新核对。'
// A saved edit can precede watcher handover. Check the live owner's policy
// after slow reads, including just before each external write.
export function assertDeliveryPolicy(e,repo,rec) {
  if (!simpleDelivery(rec)) return
  requireFact(!e.stopped && matchesSolverPolicy(repo,rec) && (!e.readSavedDispatchConfig ||
    matchesOwnerDispatchPolicy(e.config,e.readSavedDispatchConfig(),repo,rec)),stale)
}
export function candidateEvidence(request,snapshot,carriedHead) {
  validateMessage(request); validateMessage(snapshot)
  const task=request.task, r=snapshot.result, actual=snapshot.execution?.confirmedModel
  requireFact(request.op==='start' && snapshot.kind==='snapshot' && snapshot.runId===request.runId && snapshot.state==='finished' && r.status==='candidate_ready',stale)
  requireFact(task.target.baseSha===snapshot.baseSha && task.target.startHeadSha===snapshot.startHeadSha && (r.headSha!==snapshot.startHeadSha || carriedHead===r.headSha && r.headSha!==snapshot.baseSha),stale)
  requireFact(actual && ['provider','model',...(task.modelSelection.reasoningEffort ? ['reasoningEffort']:[])].every(k=>actual[k]===task.modelSelection[k]),stale)
  requireFact(r.acceptanceEvidence.length===task.acceptance.length && r.checks.length===task.checks.length && task.checks.every(c=>r.checks.some(e=>e.id===c.id && e.headSha===r.headSha && e.exitCode===0)),'验收或检查证据不完整。')
  requireFact(task.review==='solver' ? r.review.status==='passed' && r.review.headSha===r.headSha && r.review.baseSha===snapshot.baseSha && r.review.reviewerRef!==snapshot.execution.sessionRef : r.review.status==='not_run','独立审查与本轮候选不匹配。')
  requireFact(r.classification==='bug' ? r.reproduction.status==='reproduced' : r.reproduction.status!=='not_reproduced','候选所依据的问题未能复现')
  requireFact(r.publicApiChanged!==null,'尚未核验候选对公开契约的影响')
  return r
}

// Only a single current check run from the configured GitHub App can attest each name.
export function classifyChecks(required,rows,sha) {
  if (!Array.isArray(required) || !required.length || !Array.isArray(rows)) return {status:'blocked',names:[],details:[]}
  const groups={pending:[],blocked:[],failed:[]}, details=[]
  for (const key of required) {
    const matches=rows.filter(r=>r?.head_sha===sha && `${r.app?.id}:${r.name}`===key)
    if (!matches.length) {groups.pending.push(key); continue}
    if (matches.length!==1) {groups.blocked.push(key);continue}
    const [r]=matches
    if (r.status!=='completed') groups.pending.push(key)
    else if (r.conclusion==='failure') {
      groups.failed.push(key)
      const detail=[r.output?.title,r.output?.summary].filter(x=>typeof x==='string' && x.trim()).map(x=>x.trim().slice(0,200)).join(': ')
      if (detail) details.push(`${key}: ${detail}`)
    }
    else if (r.conclusion!=='success') groups.blocked.push(key)
  }
  for(const status of ['blocked','pending','failed']) if(groups[status].length) return {status,names:groups[status],details}
  return {status:'passed',names:[],details:[]}
}
// These contracts affect callers or persisted data even when the candidate reports compatibility.
const dataContractPath = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|db\/changelog)(?:\/|$)|(?:^|\/)(?:db\/(?:schema\.(?:rb|sql)|structure\.sql)|schema\.prisma|(?:openapi|swagger)\.(?:json|ya?ml))$|\.(?:proto|graphqls)$/i
const nonRuntimePath = /(?:^|\/)(?:tests?|__tests__|docs?)(?:\/|$)|\.(?:test|spec)\.[^/]+$|\.md$/i
const repositoryRule = (path, protectedPaths = []) => protectedPaths.find(item=>path===item || path.startsWith(`${item.replace(/\/$/,'')}/`))
export const sensitiveChange = (path, protectedPaths = []) => !!repositoryRule(path, protectedPaths) || (!nonRuntimePath.test(path) && (dataContractPath.test(path) || /(?:^|\/)(?:Jenkinsfile(?:\..*)?|\.circleci|\.gitlab-ci\.yml|azure-pipelines[^/]*\.ya?ml|\.buildkite|\.travis\.yml|ci|\.drone\.yml)(?:\/|$)/i.test(path) || /(?:^|\/)(?:\.github|\.git[^/]*|\.dsh|\.chronos|infra(?:structure)?|terraform|deploy(?:ment)?s?|release|publish|security|auth(?:entication|orization)?|permissions?|credentials?|secrets?|\.env|id_(?:rsa|ed25519)|CODEOWNERS)(?:[./_-]|$)|\.(?:pem|p12|pfx|key|tf)$/i.test(path)))
// Build manifests and runner configuration can redefine what a green check or a release means.
const executionContractPath = /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.py|Cargo\.toml|build\.rs|pom\.xml|build\.gradle(?:\.kts)?|CMakeLists\.txt|(?:GNU)?Makefile|Dockerfile(?:\.[^/]+)?|(?:vite|vitest|jest|webpack|rollup)\.config\.[^/]+|(?:\.npmrc|\.yarnrc(?:\.yml)?|pnpm-workspace\.yaml)|scripts\/(?:build|test|check|verify|package|deploy)(?:[./_-].*)?)$/i
// Never infer an expanded grant from today's config, a solver message, or an old approval.
export const simpleDelivery = rec => rec?.workflowVersion==='simple-v1' && rec.solverRoute==='host' &&
  rec.reviewTarget?.baseBranch==='main' && ['direct','pr'].includes(rec.reviewTarget.mergeMode)
// A legacy publish-only button must never become consent to landing a candidate.
export function solverApprovalOperation(rec) {
  const publish=!!rec.solverPublishHold && rec.solverPublishHold===rec.revision && rec.solverPublishGrant!==rec.revision
  if(simpleDelivery(rec)) return publish && !rec.solverDeliveryGrant ? 'publish-merge' : null
  return publish ? 'publish' : 'merge'
}
function deliveryGrant(c) {
  const {rec,snap,r,t}=c
  return {stage:'publish-merge',source:'gui',actor:'local',workflowVersion:rec.workflowVersion,revision:snap.runId,
    repo:t.repo,number:t.number,branch:t.branch,baseBranch:t.baseBranch,remote:t.remote,remoteId:t.remoteId,mergeMode:t.mergeMode,
    policyPin:rec.solverPolicyPin,endpointPin:rec.solverBinding,headSha:r.headSha,baseSha:snap.baseSha}
}
const hasDeliveryGrant = c => simpleDelivery(c.rec) && isDeepStrictEqual(c.rec.solverDeliveryGrant,deliveryGrant(c))
// Same pinned grant as the delivery gate; this offline query only describes the recorded decision.
export function recordedDeliveryGrant(rec) {
  const snap=rec.solverSnapshot, grant=rec.solverDeliveryGrant
  return !!grant && !!rec.solverBinding && !!rec.solverPolicyPin && !!rec.reviewTarget?.remoteId &&
    snap?.runId===rec.revision && snap?.result?.status==='candidate_ready' &&
    hasDeliveryGrant({rec,snap,r:snap.result,t:rec.reviewTarget})
}
// Broad impact means a genuine architectural sweep across many production components.
const broadChange = (paths, simple = false) => {
  const checked = simple ? paths.filter(p => !nonRuntimePath.test(p)) : paths
  const dirs = new Set(checked.filter(p => p.includes('/')).map(p => p.split('/').slice(0, -1).slice(0, 2).join('/')))
  return simple ? checked.length >= 30 && dirs.size >= 6 : checked.length >= 12 && dirs.size >= 4
}
function stamp(e,repo,n,runId) {
  const rec=e.state.getIssue(repo.repo,n)
  requireFact(!e.stopped && e.repos().includes(repo) && matchesSolverPolicy(repo,rec) && !rec.solverQuarantined && !rec.solverCancel && rec.revision===runId && rec.solverTask?.runId===runId && rec.solverSnapshot?.runId===runId && !rec.mergeIntent && !rec.mergeReceipt,stale)
  assertDeliveryPolicy(e,repo,rec)
  return rec
}
async function context(e,repo,n,id) {
  const rec=stamp(e,repo,n,id)
  await checkRoundEndpoint(e,repo,rec)
  const req=rec.solverTask, snap=rec.solverSnapshot, task=req.task, r=candidateEvidence(req,snap,carriedBaseline(rec)), t=await e.checkTarget(repo,rec)
  requireFact(task.issue.repo===repo.repo && task.issue.number===n && ['checkout','baseBranch','branch'].every(k=>t[k]===task.target[k]) && t.dir===task.target.worktree,stale)
  if(simpleDelivery(rec)) {
    requireFact(isDeepStrictEqual(rec.solverHostSnapshot,snap) && rec.solverHostLocalHead===r.headSha &&
      snap.execution.sessionRef===rec.sessionId && task.review==='solver' &&
      r.review.reviewerRef===rec.solverHostReviewer && isDeepStrictEqual(task.checks,repo.solverChecks),'原生独立审查或配置的检查未绑定本轮候选。')
  }
  await e.checkWorktree(t,r.headSha)
  requireFact(!(await e.git.dirtyFiles(t.dir)).length,stale)
  const tips=await remoteTips(e,t)
  if(tips[1]!==snap.baseSha) throw Object.assign(conflict(stale),{code:'CHRONOS_BASE_ADVANCED'})
  for (const start of new Set([snap.baseSha,snap.startHeadSha])) requireFact((await e.git.tryGit(t.dir,['--no-replace-objects','merge-base','--is-ancestor',start,r.headSha])).ok,stale)
  const paths=await e.git.gitRecords(t.dir,['--no-replace-objects','diff','--no-ext-diff','--no-renames','--name-only',snap.baseSha,r.headSha])
  requireFact(paths.length && !paths.some(p=>/^\.chronos(?:\/|$)/i.test(p)),'候选没有可交付的实际变更，或提交了控制文件。')
  const issue=await e.github.getIssue(t.repo,n)
  requireFact(issue?.state==='open' && !issue.pull_request && issue.number===n,'议题已关闭或不匹配。')
  stamp(e,repo,n,id)
  // Only examine net changes in the final diff for simpleDelivery; reverted
  // intermediate experiments in private commits do not poison the final candidate.
  const simple=simpleDelivery(rec), scope=new Set(paths)
  let patchBump=false
  if(simple) {
    const history=await e.git.gitRecords(t.dir,['--no-replace-objects','log','--format=','-m','--no-renames','--no-ext-diff','--name-only',`${snap.baseSha}..${r.headSha}`])
    requireFact(!history.some(p=>/^\.chronos(?:\/|$)/i.test(p)),'提交历史含有控制文件，不能发布。')
    if (repo.solverAllowPatchBump===true && repo.solverSensitivePaths.includes('package.json') &&
        scope.has('package.json') && history.filter(p=>p==='package.json').length===1) {
      patchBump=await e.git.onlyRootPatchBump(t.dir,snap.baseSha,r.headSha)
    }
  }
  const affected=[...scope], explicit=affected.find(p=>!(patchBump && p==='package.json') && repositoryRule(p,repo.solverSensitivePaths))
  const guardPath=explicit ?? affected.find(p=>sensitiveChange(p) || (!simple && executionContractPath.test(p)))
  const guard=explicit ? 'repository-policy' : guardPath ? 'sensitive-change' : undefined
  return {t,r,task,snap,rec,issue,guard,guardPath,patchBump,guardRule:explicit && repositoryRule(explicit,repo.solverSensitivePaths),
    sensitive:!!guard,broad:simple && broadChange(affected,true),remoteFix:tips[0]??''}
}
function reviewGate(e,repo,c) {
  const major=[], policy=[], simple=simpleDelivery(c.rec)
  // The frozen intake marker selects which non-hard categories need a human.
  // It never relaxes sensitive paths, review, verification or required CI.
  // A missing marker is a pre-upgrade round: keep the 0.0.44 conservative gate
  // instead of consulting live maintainers or repository ownership at delivery.
  const maintainerInitiated = simple && c.rec.solverInitiatorMaintainer === true
  if(c.sensitive) major.push(c.guard==='repository-policy' ? '仓库要求人工审核此类改动' : '此改动涉及受保护的功能，需要维护者确认')
  if(c.r.publicApiChanged && !maintainerInitiated) major.push('外部提报人的改动涉及公开接口或行为约定')
  if(simple) {
    if(c.broad && !maintainerInitiated) major.push('外部提报人的改动横跨多处组件，需要维护者确认整体影响')
    if(major.length) return {msg:major.join('；'),kind:'major'}
    if(c.rec.solverCarriedWip) return {msg:'迁移了未提交的旧改动，发布前需确认',kind:'policy'}
    return c.rec.reviewRequested ? {msg:'维护者要求审核本轮修改',kind:'policy'} : null
  }
  if(c.r.classification!=='bug') {
    // An Issue's proposed criteria, including a convincing template, are not repository authority.
    const scoped=c.rec.solverExploratory===false && c.rec.solverPolicyPin && repo.solverAcceptance?.length && repo.solverChecks?.length &&
      isDeepStrictEqual(c.task.acceptance,repo.solverAcceptance) && isDeepStrictEqual(c.task.checks,repo.solverChecks)
    if(!scoped) policy.push('非缺陷改动未绑定仓库预设的验收范围和检查，不能自动合入')
  }
  if(!e.isTrusted(repo,c.issue.user?.login)) policy.push('议题作者不在信任名单')
  if(c.rec.reviewRequested || repo.mergeMode==='branch') policy.push('本轮必须经维护者审批')
  if(c.task.review!=='solver') policy.push('需要维护者完成独立审查')
  if(repo.solverCiMode !== 'local-only' && !repo.solverRequiredChecks?.length) policy.push('未配置可独立核对的必需 CI')
  const msg=[...major,...policy].join('；')
  return msg ? {msg,kind:major.length?'major':'policy'} : null
}
async function hold(e,repo,n,msg,attentionKind='blocked') {
  const cur=e.state.getIssue(repo.repo,n)
  if(e.stopped || cur.mergeReceipt || cur.mergeIntent)return
  const approval=attentionKind!=='blocked', phase=approval?'awaiting-approval':'needs-decision'
  if(cur.phase===phase && cur.attentionKind===attentionKind && cur.reviewFailure===msg)return
  await e.setPhase(repo,n,phase,{attentionKind,reviewFailure:msg,reasons:[msg],decision:phase,reviewCommentId:null})
  await e.comment(repo,n,`${msg}。${approval?'请在本机 Chronos 审核绑定的候选。':'未放行；请在本机 Chronos 中核对原因并处理。'}GitHub 评论不能代为审批。`).catch(()=>{})
}
export async function deliver(e,repo,n,{task,snapshot}) {
  const rec=e.state.getIssue(repo.repo,n)
  // Retrying intake or a stale queued event is not authority to resubmit an uncertain write.
  if(simpleDelivery(rec) && (rec.phase!=='working' || rec.solverPublishing || rec.mergeIntent || rec.mergeReceipt || retryWaiting(rec,e.now().getTime()))) return
  return deliverCandidate(e,repo,n,{task,snapshot},false)
}
async function requestVerificationRepair(e,repo,c,proof) {
  const {snap,r,t}=c, rec=stamp(e,repo,t.number,snap.runId)
  requireFact(simpleDelivery(rec) && confirmedRegression(repo,e.config,rec) && rec.phase==='working' && !rec.reviewRequested && !rec.solverPublishHold && !rec.solverPublishGrant &&
    !rec.solverDeliveryGrant && !rec.solverPublishing && c.remoteFix!==r.headSha && c.remoteFix===(rec.publishedSha??'') &&
    (rec.solverRepairCount??0)<(repo.solverMaxRepairs??3) && repo.solverMaxRepairs<=5,'独立复验未通过；不能安全发起新的自动修复轮。')
  if(rec.solverVerificationFailure) requireFact(isDeepStrictEqual(rec.solverVerificationFailure,proof),stale)
  else e.state.putIssue(repo.repo,t.number,{solverVerificationFailure:proof})
  // If no writer slot is available, keep the failed version. A later poll can request only this repair.
  await e.processIssue(repo,t.number,{source:'verification',parentRunId:snap.runId,baseSha:snap.baseSha,headSha:r.headSha,
    note:verificationRepairNote(rec.solverDiagnosis.check)})
}

async function diagnoseCheck(e,repo,c,options,candidate,localApproval,check,pin) {
  const {snap,r,t}=c, n=t.number, id=snap.runId
  const current=stamp(e,repo,n,id)
  const pins={runId:id,baseSha:snap.baseSha,headSha:r.headSha}
  const checking=e.state.putIssue(repo.repo,n,{
    solverLastVerification:{...pins,status:candidate==='failed'?'failed':'not-run'},
    solverDiagnosis:{...pins,pin,check,candidate,kind:'comparing'},
  })
  const health=e.state.repo(repo.repo).verificationHealth
  let baseline, reused=false
  if (candidate==='failed' && !localApproval) {
    reused=currentHealth(health,pin,snap.baseSha,e.now().getTime()) && health.check===check && health.status==='failed'
    baseline=reused ? 'failed' : checkOutcome(await e.verifySolverCommit({...options,headSha:snap.baseSha}))
  }
  requireFact(stamp(e,repo,n,id)===checking && isDeepStrictEqual(current.solverSnapshot,snap) &&
    verificationProfile(repo,e.config).pin===pin,stale)
  const kind=compareChecks(candidate,baseline)
  if (baseline && !reused && health?.status!=='unconfirmed') e.state.putVerificationHealth(repo.repo,
    {pin,baseSha:snap.baseSha,at:e.now().getTime(),check,status:baseline,source:'comparison'})
  const diagnosis={...pins,pin,check,candidate,baseline,kind,at:e.now().getTime(),
    ...(reused && {baselineObservedAt:health.at}),
    authority:nonVerificationPin(e.config,repo,current),policy:current.solverPolicyPin}
  const retry=!localApproval && (candidate==='timeout' || baseline==='timeout') && retryPlan(checking,'verification-timeout',diagnosis.at)
  const observed=e.state.putIssue(repo.repo,n,{solverDiagnosis:diagnosis,...(retry && {solverRetry:retry})})
  if (retry) return
  if (kind==='regression') return requestVerificationRepair(e,repo,c,{...pins,command:solverVerificationCommand(repo,current),code:'check_failed'})
  if (kind==='baseline-failed') {
    const advice=reused ? health.advice : await investigateBaseline(e,repo,observed,diagnosis)
    if (stamp(e,repo,n,id)!==observed) return
    if (advice) {
      e.state.putIssue(repo.repo,n,{solverDiagnosis:{...diagnosis,advice}})
      if (!reused && health?.status!=='unconfirmed') e.state.putVerificationHealth(repo.repo,{...e.state.repo(repo.repo).verificationHealth,advice})
    }
    return hold(e,repo,n,'候选和原始基线的同一项独立复验均失败，无法归因于本次改动。已保留候选，请核对仓库验收规则或基线')
  }
  if (localApproval) throw conflict('平台对候选提交的独立复验未通过')
  return hold(e,repo,n,kind==='baseline-unavailable' ? '原始基线的独立复验未能完成，不能确定是否由候选引入。请核对验收环境' : '独立复验未能完成，请核对仓库验收环境')
}
async function deliverCandidate(e,repo,n,{task,snapshot},localPublishApproval) {
  const {runId:id}=snapshot
  let writeAttempted = false
  try {
    let c
    try { c=await context(e,repo,n,id) } catch (err) {
      if (err.code==='CHRONOS_BASE_ADVANCED' && !localPublishApproval && await recoverUnpublishedBaseline(e,repo,n,id)) return
      throw err
    }
    requireFact(isDeepStrictEqual(task,c.task) && isDeepStrictEqual(snapshot,c.snap),stale)
    const command=solverVerificationCommand(repo,c.rec)
    requireFact(command?.trim(),'缺少平台独立复验命令')
    const proof={code:'check_failed',runId:id,baseSha:c.snap.baseSha,headSha:c.r.headSha,command}
    if(simpleDelivery(c.rec) && c.rec.solverVerificationFailure) return await requestVerificationRepair(e,repo,c,proof)
    // No ordinary shell with the watcher's environment sees the candidate.
    const container=c.rec.solverRoute==='host' ? nativeSolverContainer(repo,c.rec.workflowVersion) : undefined
    const profile=simpleDelivery(c.rec) ? verificationProfile(repo,e.config) : {checks:[{id:'primary',command}]}
    for (const check of profile.checks) {
      const options={checkout:c.t.checkout,headSha:c.r.headSha,command:check.command,timeoutMs:120_000,...(container && {container})}
      const outcome=checkOutcome(await e.verifySolverCommit(options))
      stamp(e,repo,n,id)
      if (!localPublishApproval && await recoverUnpublishedBaseline(e,repo,n,id)) return
      if (profile.pin && outcome!=='passed') return await diagnoseCheck(e,repo,c,options,outcome,localPublishApproval,check.id,profile.pin)
      requireFact(outcome==='passed','平台对候选提交的独立复验未通过')
    }
    if (profile.pin) requireFact(verificationProfile(repo,e.config).pin===profile.pin,stale)
    const verification=e.verification(c.r.headSha,command,{ok:true})
    if (profile.pin) Object.assign(verification,{profile:profile.pin,checks:profile.checks.map(check=>check.id)})
    if (!localPublishApproval && await continueFeedback(e,repo,stamp(e,repo,n,id))) return
    const pub=c.rec.publishedSha??c.rec.review?.publishedSha??''
    // Persist intent BEFORE publishing. Lost response may be reconciled at the exact tip only.
    requireFact(c.remoteFix===pub || (c.rec.solverPublishing===c.r.headSha && c.remoteFix===c.r.headSha),stale)
    // Path evidence stays in the local review record; public hold messages carry only the category.
    const review={...(c.guard && {guard:c.guard,guardPath:c.guardPath,...(c.guardRule && {guardRule:c.guardRule})}),repo:c.t.repo,remote:c.t.remote,baseBranch:c.t.baseBranch,mergeMode:c.t.mergeMode,branch:c.t.branch,baseSha:c.snap.baseSha,headSha:c.r.headSha,publishedSha:c.remoteFix,commitsAhead:await e.git.commitsAhead(c.t.dir,c.snap.baseSha),verification}
    const latest=stamp(e,repo,n,id), simple=simpleDelivery(c.rec)
    if (c.patchBump) review.authorizedPatchBump=true
    const evidence={review,result:{summary:c.r.summary,testsPassed:c.r.checks.length?true:null},confirmedModel:snapshot.execution.confirmedModel,
      ...(simple && {solverLastVerification:null,solverDiagnosis:null,solverRetry:null})}
    let grant
    if(simple) {
      const alreadyPublished = c.remoteFix===c.r.headSha && latest.publishedSha===c.r.headSha && latest.issueFeedback?.batch && carriedBaseline(latest)===c.r.headSha
      requireFact(simpleDelivery(latest) && !latest.solverPublishing && isDeepStrictEqual(latest.solverSnapshot,c.snap) && (c.remoteFix!==c.r.headSha || alreadyPublished),stale)
      const gate=reviewGate(e,repo,c)
      if(localPublishApproval) {
        requireFact(gate && typeof localPublishApproval==='function',stale)
        localPublishApproval(latest)
        grant=deliveryGrant(c)
      } else {
        requireFact(latest.phase==='working' && !latest.solverPublishHold,stale)
        if(gate) {
          e.state.putIssue(repo.repo,n,{...evidence,solverPublishing:null,solverDeliveryGrant:null,solverPublishHold:id,solverPublishGrant:null})
          return hold(e,repo,n,`${gate.msg}。同意后将发布此候选，通过检查后合入 main。`,gate.kind)
        }
      }
      try { await e.assertRemotePins(repo,latest,review) } catch (err) {
        if (!localPublishApproval && await recoverUnpublishedBaseline(e,repo,n,id)) return
        throw err
      }
      requireFact(stamp(e,repo,n,id)===latest,stale)
    }
    // For a combined decision the exact grant and its single publication attempt share one journal write.
    writeAttempted = true
    e.state.putIssue(repo.repo,n,{...evidence,solverPublishing:c.r.headSha,...(simple && {solverDeliveryGrant:grant??null,solverPublishHold:null})})
    if(!simple && c.sensitive && c.remoteFix!==c.r.headSha && !localPublishApproval) {
      // A push may trigger workflows. A saved run ID (possibly granted by GitHub
      // before the upgrade) is evidence for observation only, never a new write.
      e.state.putIssue(repo.repo,n,{solverPublishing:null,solverPublishHold:id,solverPublishGrant:null})
      const reason=c.guard==='repository-policy' ? '仓库要求此类改动先经人工审核' : '此改动涉及受保护的功能，需要维护者确认'
      return hold(e,repo,n,`${reason}。本次同意只发布候选供验证，不会改动目标分支。`,'major')
    }
    await e.publishFix(repo,n);stamp(e,repo,n,id)
    if(repo.mergeMode==='pr')await e.ensurePull(repo,n,c.t)
    e.state.putIssue(repo.repo,n,{solverPublishing:null,solverCiSince:e.state.getIssue(repo.repo,n).solverCiRun===id ? c.rec.solverCiSince : Date.now(),solverCiRun:id,phase:'awaiting-ci',attentionKind:null,reviewFailure:'',reasons:[]})
    await evaluate(e,repo,n,id)
  } catch(err) {
    const uncertain = err?.stopUnconfirmed ? '无法确认隔离复验已停止；已暂停交付。' : null
    const network = !uncertain && isNetworkError(err)
    const current = e.state.getIssue(repo.repo,n)
    if (typeof localPublishApproval === 'function' && network && !writeAttempted &&
        current?.revision === id && current.phase === 'awaiting-approval' && !current.solverPublishing && !current.mergeIntent) {
      throw Object.assign(reviewError(503, '连接 GitHub 或远端仓库失败（网络或代理异常），未提交发布；请稍后重试。'), { code: 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE' })
    }
    const fallback = network
      ? (writeAttempted
          ? '发布或合入时连接 GitHub 或远端仓库失败（网络或代理异常）；结果未确认，请先核对远端状态，不会自动重试'
          : '连接 GitHub 或远端仓库失败（网络或代理异常），无法确认候选或交付状态')
      : '无法确认候选或交付状态'
    if(current?.revision===id) {
      if (network && !writeAttempted && !localPublishApproval && !e.stopped && matchesSolverPolicy(repo,current)) {
        const retry=retryPlan(current,'remote-read',e.now().getTime())
        if (retry) {
          e.state.putIssue(repo.repo,n,{solverRetry:retry})
          return
        }
      }
      if(uncertain) e.state.putIssue(repo.repo,n,{solverQuarantined:true})
      await hold(e,repo,n,uncertain ?? safeFailure(err,fallback))
    }
    if(typeof localPublishApproval==='function') {
      throw uncertain ? conflict(uncertain) : (network ? Object.assign(reviewError(503, fallback), { code: 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE' }) : err)
    }
  }
}
// This is a forge decision, not a CI result. Unknown is common immediately after
// opening a PR. Never use an admin-capable token to override a non-clean result.
export function assertLocalPullReady(pr) {
  if (pr.draft !== false || pr.mergeable === false || (pr.mergeable_state != null && !['unknown','clean'].includes(pr.mergeable_state))) {
    throw conflict('GitHub PR 草稿、冲突或分支规则阻止合入。')
  }
  if (pr.mergeable !== true || pr.mergeable_state !== 'clean') {
    throw Object.assign(conflict('GitHub 尚未确认 PR 可合入。'), {code:'CHRONOS_PR_PENDING'})
  }
}

export function boundLocalCi(rec) {
  const ci=rec.solverCi, snap=rec.solverSnapshot
  return !!rec.solverRoute && !!rec.solverPolicyPin && ci?.mode==='local-only' && ci.status==='not-required' &&
    typeof rec.revision==='string' && !!rec.revision && ci.runId===rec.revision && ci.runId===rec.solverTask?.runId && ci.runId===snap?.runId &&
    snap?.state==='finished' && snap.result?.status==='candidate_ready' && /^[a-f0-9]{40}$/.test(ci.headSha) && /^[a-f0-9]{40}$/.test(ci.baseSha) &&
    ci.headSha===snap.result.headSha && ci.baseSha===snap.baseSha
}

const usesLocalCi = (repo,rec) => repo.solverCiMode==='local-only' || (simpleDelivery(rec) && Array.isArray(repo.solverRequiredChecks) && !repo.solverRequiredChecks.length)
async function inspectCI(e,repo,c) {
  let pr
  if(c.t.mergeMode==='pr'){
    pr=await e.openPull(repo,c.rec.review,c.rec.review.prNumber)
    requireFact(pr.base.sha===c.snap.baseSha && !pr.draft,'PR 草稿或目标版本已变化')
  }
  const checks=repo.solverRequiredChecks, simple=simpleDelivery(c.rec)
  const local=usesLocalCi(repo,c.rec)
  if(local) requireFact((simple || pr) && Array.isArray(checks) && !checks.length,'本地复验策略与目标或配置的必需检查不符')
  const ci=local ? {status:'not-required',mode:'local-only',names:[]} : checks?.length
    ? classifyChecks(checks,await e.github.checkRuns(repo.repo,c.r.headSha),c.r.headSha)
    : {status:pr?'unconfigured':'none',names:[]}
  const {number}=c.task.issue, {runId,baseSha}=c.snap
  stamp(e,repo,number,runId)
  e.state.putIssue(repo.repo,number,{solverCi:{...ci,runId,headSha:c.r.headSha,baseSha}})
  if(pr && (local || (simple && ci.status==='passed'))) assertLocalPullReady(pr)
  return ci
}
async function evaluate(e,repo,n,id) {
  try { await evaluateCandidate(e,repo,n,id) } catch (err) {
    // No write was attempted. Retry this exact PR in the normal poll, not as a CI repair.
    if (err.code==='CHRONOS_PR_PENDING') {
      const rec=stamp(e,repo,n,id)
      if(Date.now()-rec.solverCiSince>24*3600_000) await hold(e,repo,n,'等待 GitHub 确认 PR 可合入超时')
      return
    }
    throw err
  }
}
async function evaluateCandidate(e,repo,n,id) {
  const c=await context(e,repo,n,id);requireFact(c.remoteFix===c.r.headSha,stale)
  const ci=await inspectCI(e,repo,c)
  const gate=reviewGate(e,repo,c)
  if(ci.status==='pending') {
    if(Date.now()-c.rec.solverCiSince>24*3600_000)return hold(e,repo,n,'必需 CI 超时或缺失')
    return
  }
  if(ci.status==='failed') {
    if(!gate && !c.rec.solverCancel && (c.rec.solverRepairCount??0)<Math.min(5,repo.solverMaxRepairs??3)) {
      const detail = ci.details?.length ? `\n\n失败详情：\n${ci.details.join('\n').slice(0, 800)}` : ''
      await e.processIssue(repo,n,{source:'ci',parentRunId:id,headSha:c.r.headSha,baseSha:c.snap.baseSha,note:`修复当前提交未通过的必需检查：${ci.names.join('、')}${detail}`});return
    }
    return hold(e,repo,n,'必需 CI 未通过；已到自动修复上限或本轮需要人工处理')
  }
  if(!['passed','none','not-required'].includes(ci.status))return hold(e,repo,n,'无法确认全部必需 CI 已通过')
  if (!gate && !usesLocalCi(repo,c.rec) && await continueFeedback(e,repo,stamp(e,repo,n,id))) return
  if(simpleDelivery(c.rec)) {
    requireFact(!gate || hasDeliveryGrant(c),'已发布的候选缺少本轮发布及合入授权，不能合入。')
  } else if(gate) return hold(e,repo,n,gate.msg,gate.kind)
  await land(e,repo,n,id,gate ? {trigger:'manual',source:'gui',actor:'local'} : {trigger:'auto',source:'policy',actor:'chronos'})
}
async function observePublication(e,repo,n,id) {
  const c=await context(e,repo,n,id), {rec,r,snap}=c
  requireFact(rec.solverPublishing===r.headSha && c.remoteFix===r.headSha && rec.review?.headSha===r.headSha && rec.review.baseSha===snap.baseSha && rec.review.verification?.status==='passed','发布回执不确定；请先核对远端修复分支，不会再次推送')
  requireFact(simpleDelivery(rec) ? !reviewGate(e,repo,c) || hasDeliveryGrant(c) : !c.sensitive || rec.solverPublishGrant===id,'候选发布缺少当前轮授权')
  let review={...rec.review,publishedSha:r.headSha}
  if(repo.mergeMode==='pr') {
    const pr=await e.github.findOpenPull(repo.repo,repo.owner,c.t.branch)
    requireFact(pr?.number,'发布结果待核对：请人工检查或建立目标 PR，不会重发创建请求')
    const bound=await e.openPull(repo,review,pr.number)
    requireFact(bound.base.sha===snap.baseSha,stale)
    review={...review,prNumber:bound.number,prUrl:bound.html_url}
  }
  stamp(e,repo,n,id)
  e.state.putIssue(repo.repo,n,{review,publishedSha:r.headSha,solverPublishing:null,phase:'awaiting-ci',attentionKind:null,solverCiSince:Date.now(),solverCiRun:id,reviewFailure:'',reasons:[]})
}
function recheckPrivateCandidate(e,repo,rec) {
  const d=rec.solverDiagnosis, snap=rec.solverSnapshot, n=rec.number
  if (!simpleDelivery(rec) || rec.phase!=='needs-decision' || rec.attentionKind!=='blocked' || !d ||
      rec.review || rec.solverCancel || rec.solverQuarantined || rec.solverVerificationFailure ||
      rec.solverPublishHold || rec.solverPublishGrant || rec.solverDeliveryGrant || rec.solverPublishing || rec.solverCiRun ||
      rec.publishedSha || rec.prNumber || rec.mergeIntent || rec.mergeReceipt || rec.instructionPending || rec.queuedRetry ||
      rec.solverResetIntent || rec.queuedOwnerDispatch || rec.solverBaselineRecovery || rec.solverBaselineHold ||
      d.policy!==rec.solverPolicyPin || d.authority!==nonVerificationPin(e.config,repo,rec) ||
      d.runId!==rec.revision || d.runId!==snap?.runId || d.baseSha!==snap.baseSha || d.headSha!==snap.result?.headSha ||
      !Number.isFinite(rec.solverHostFinishedAt) || !isDeepStrictEqual(snap,rec.solverHostSnapshot) ||
      e.pstackHostBackend?.hasActive(rec.revision) || e.isSessionWorking?.(rec) || e.isOwnerDispatchSessionWorking?.(rec)) return
  const solverPolicyPin=routePolicyPin(repo,rec.solverRoute,rec.workflowVersion)
  if (!matchesOwnerDispatchPolicy(e.config,e.readSavedDispatchConfig?.(),repo,{...rec,solverPolicyPin})) return
  // This is a new check, not a new attempt or a grant. Delivery repeats the
  // normal worktree, remote, feedback, review and publication gates.
  e.state.putIssue(repo.repo,n,{phase:'working',attentionKind:null,reviewFailure:'',reasons:[],decision:'',solverPolicyPin,
    solverVerificationHistory:[...(rec.solverVerificationHistory??[]).slice(-7),d],solverDiagnosis:null,solverRetry:null})
  return deliver(e,repo,n,{task:rec.solverTask.task,snapshot:snap})
}

export function pollDeliveries(e,repo) {
  const {pin}=verificationProfile(repo,e.config)
  for(const rec of e.state.records(repo.repo)) {
    if(rec.solver!=='pstack') continue
    const {action}=decideNextAction(rec,e.now().getTime(),pin)
    if(!['observe-publication','inspect-ci','reverify'].includes(action)) continue
    e.queue.push(e.key(repo,rec.number),async()=>{try{
      if(e.stopped || e.state.getIssue(repo.repo,rec.number)!==rec) return
      if(action==='reverify')await recheckPrivateCandidate(e,repo,rec)
      else if(action==='observe-publication')await observePublication(e,repo,rec.number,rec.solverTask.runId)
      else await evaluate(e,repo,rec.number,rec.solverTask.runId)
    }catch(err){await hold(e,repo,rec.number,safeFailure(err,isNetworkError(err)?'连接 GitHub 或远端仓库失败（网络或代理异常），无法确认 CI 或候选版本':'无法确认 CI 或候选版本'))}},
    // An uncertain publication can re-enter automatic delivery. Don't let that
    // happen while a later issue owns the repository slot.
     ()=>rec.phase==='working' || rec.phase==='awaiting-ci' || !e.solverBusy(repo,rec.number))
  }
}
export async function approveCandidate(e,repo,n,{revision,actor,source,commentId,stage,headSha,baseSha}) {
  const rec=e.state.getIssue(repo.repo,n)
  requireFact(rec?.revision===revision && rec.phase==='awaiting-approval' && source==='gui' && actor==='local' && commentId==null,stale)
  const id=rec.solverTask.runId
  const checkGrant = current => {
    requireFact(current.phase==='awaiting-approval' && current.attentionKind!=='blocked' && !current.solverCancel && !current.solverPublishing && current.revision===revision && current.review?.baseSha===baseSha && current.review?.headSha===headSha && current.solverSnapshot?.baseSha===baseSha && current.solverSnapshot?.result?.headSha===headSha,stale)
    requireFact(stage && stage===solverApprovalOperation(current),stale)
  }
  checkGrant(rec)
  if(stage==='publish-merge') return deliverCandidate(e,repo,n,{task:rec.solverTask.task,snapshot:rec.solverSnapshot},checkGrant)
  if(stage==='publish') {
    const c=await context(e,repo,n,id)
    requireFact(c.sensitive && rec.review?.headSha===c.r.headSha && rec.review?.baseSha===c.snap.baseSha,stale)
    checkGrant(stamp(e,repo,n,id))
    e.state.putIssue(repo.repo,n,{solverPublishGrant:id,solverPublishHold:null,reviewRequested:true})
    return deliverCandidate(e,repo,n,{task:c.task,snapshot:c.snap},true)
  }
  return land(e,repo,n,id,{trigger:'manual',source,actor},checkGrant)
}
async function land(e,repo,n,id,decision,checkGrant=()=>{}) {
  await e.queue.withLock(`merge:${repo.repo}`,async()=>{
    const c=await context(e,repo,n,id),{t,r,snap,rec}=c
    requireFact(c.remoteFix===r.headSha && rec.review?.headSha===r.headSha && rec.review.baseSha===snap.baseSha && rec.review.verification?.status==='passed' && rec.review.verification?.command===solverVerificationCommand(repo,rec) && rec.review.verification.headSha===r.headSha,stale)
    const simple=simpleDelivery(rec), gate=reviewGate(e,repo,c)
    if (simple && (repo.solverVerificationChecks?.length || rec.review.verification.profile)) {
      const profile=verificationProfile(repo,e.config)
      requireFact(rec.review.verification.profile===profile.pin && isDeepStrictEqual(rec.review.verification.checks,profile.checks.map(c=>c.id)),stale)
    }
    if(simple) requireFact(rec.phase==='awaiting-ci' && !rec.solverPublishing &&
      (gate ? decision.trigger==='manual' && hasDeliveryGrant(c) : decision.trigger==='auto'),stale)
    else requireFact(decision.trigger==='manual' || !gate,'此变更要求人工审批')
    const local=usesLocalCi(repo,rec)
    if(local) requireFact(boundLocalCi(rec) && !rec.solverCancel && !rec.solverPublishing &&
      (simple || !c.sensitive || rec.solverPublishGrant===id),'本地策略或发布授权与本轮候选不符')
    const ci=await inspectCI(e,repo,c)
    requireFact(local ? ci.status==='not-required' : ci.status==='passed' || (decision.trigger==='manual' && repo.mergeMode!=='pr' && ci.status==='none'),'必需 CI 仍未确认，不允许合入')
    const intent={...decision,...(simple && {workflowVersion:rec.workflowVersion}),solverPinned:true,revision:rec.revision,number:n,repo:t.repo,baseBranch:t.baseBranch,baseSha:snap.baseSha,headSha:r.headSha,publishedSha:r.headSha,verifiedTree:await e.git.git(t.dir,['--no-replace-objects','rev-parse',`${r.headSha}^{tree}`]),verification:rec.review.verification,method:repo.mergeMode==='pr'?'pr':'direct'}
    await e.assertRemotePins(repo,rec,intent)
    const latest=stamp(e,repo,n,id)
    if(simple) requireFact(simpleDelivery(latest) && latest.phase==='awaiting-ci' && !latest.solverPublishing &&
      isDeepStrictEqual(latest.solverSnapshot,snap) && (!gate || hasDeliveryGrant({...c,rec:latest})),stale)
    checkGrant(latest)
    if(intent.method==='pr')return e.mergePull(repo,rec,t,intent)
    e.state.putIssue(repo.repo,n,{mergeIntent:{...intent,sha:r.headSha}})
    const pushed=await e.git.pushPinnedBase(t.dir,t.remote,t.baseBranch,r.headSha,snap.baseSha)
    if(!(await e.git.remoteContains(t.checkout,t.remote,t.baseBranch,r.headSha))){
      if(pushed?.rejected)e.state.putIssue(repo.repo,n,{mergeIntent:null})
      throw conflict('远端未确认同一候选已合入')
    }
    e.recordReceipt(repo,n,intent,r.headSha)
  })
  await e.finish(repo,n)
}
