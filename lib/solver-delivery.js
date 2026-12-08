import { isDeepStrictEqual } from 'node:util'
import { validateMessage } from './solver-wire.js'
import { conflict, safeFailure } from './review-error.js'
import { remoteTips } from './remote-candidate.js'
import { checkRoundEndpoint, matchesSolverPolicy } from './pstack-dispatch.js'

const requireFact = (value,msg) => { if (!value) throw conflict(msg) }
const stale = '候选、派工或目标已变化；必须重新核对。'
export function candidateEvidence(request,snapshot) {
  validateMessage(request); validateMessage(snapshot)
  const task=request.task, r=snapshot.result, actual=snapshot.execution?.confirmedModel
  requireFact(request.op==='start' && snapshot.kind==='snapshot' && snapshot.runId===request.runId && snapshot.state==='finished' && r.status==='candidate_ready',stale)
  requireFact(task.target.baseSha===snapshot.baseSha && task.target.startHeadSha===snapshot.startHeadSha && r.headSha!==snapshot.startHeadSha,stale)
  requireFact(actual && ['provider','model',...(task.modelSelection.reasoningEffort ? ['reasoningEffort']:[])].every(k=>actual[k]===task.modelSelection[k]),stale)
  requireFact(r.acceptanceEvidence.length===task.acceptance.length && r.checks.length===task.checks.length && task.checks.every(c=>r.checks.some(e=>e.id===c.id && e.headSha===r.headSha && e.exitCode===0)),'验收或检查证据不完整。')
  requireFact(task.review==='solver' ? r.review.status==='passed' && r.review.headSha===r.headSha && r.review.baseSha===snapshot.baseSha && r.review.reviewerRef!==snapshot.execution.sessionRef : r.review.status==='not_run','独立审查与本轮候选不匹配。')
  requireFact(r.classification==='bug' ? r.reproduction.status==='reproduced' : r.reproduction.status!=='not_reproduced','候选所依据的问题未能复现')
  requireFact(r.publicApiChanged!==null,'尚未核验候选对公开契约的影响')
  return r
}

// Only a single current check run from the configured GitHub App can attest each name.
export function classifyChecks(required,rows,sha) {
  if (!Array.isArray(required) || !required.length || !Array.isArray(rows)) return {status:'blocked',names:[]}
  const groups={pending:[],blocked:[],failed:[]}
  for (const key of required) {
    const matches=rows.filter(r=>r?.head_sha===sha && `${r.app?.id}:${r.name}`===key)
    if (!matches.length) {groups.pending.push(key); continue}
    if (matches.length!==1) {groups.blocked.push(key);continue}
    const [r]=matches
    if (r.status!=='completed') groups.pending.push(key)
    else if (r.conclusion==='failure') groups.failed.push(key)
    else if (r.conclusion!=='success') groups.blocked.push(key)
  }
  for(const status of ['blocked','pending','failed']) if(groups[status].length) return {status,names:groups[status]}
  return {status:'passed',names:[]}
}
// These contracts affect callers or persisted data even when the candidate reports compatibility.
const dataContractPath = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|db\/changelog)(?:\/|$)|(?:^|\/)(?:db\/(?:schema\.(?:rb|sql)|structure\.sql)|schema\.prisma|(?:openapi|swagger)\.(?:json|ya?ml))$|\.(?:proto|graphqls)$/i
const protectedByRepository = (path, protectedPaths = []) => protectedPaths.some(item=>path===item || path.startsWith(`${item.replace(/\/$/,'')}/`))
export const sensitiveChange = (path, protectedPaths = []) => dataContractPath.test(path) || protectedByRepository(path, protectedPaths) || /(?:^|\/)(?:Jenkinsfile(?:\..*)?|\.circleci|\.gitlab-ci\.yml|azure-pipelines[^/]*\.ya?ml|\.buildkite|\.travis\.yml|ci|\.drone\.yml)(?:\/|$)/i.test(path) || /(?:^|\/)(?:\.github|\.git[^/]*|\.dsh|\.chronos|infra(?:structure)?|terraform|deploy(?:ment)?s?|release|publish|security|auth(?:entication|orization)?|permissions?|credentials?|secrets?|\.env|id_(?:rsa|ed25519)|CODEOWNERS)(?:[./_-]|$)|\.(?:pem|p12|pfx|key|tf)$/i.test(path)
function stamp(e,repo,n,runId) {
  const rec=e.state.getIssue(repo.repo,n)
  requireFact(!e.stopped && e.repos().includes(repo) && matchesSolverPolicy(repo,rec) && !rec.solverQuarantined && !rec.solverCancel && rec.revision===runId && rec.solverTask?.runId===runId && rec.solverSnapshot?.runId===runId && !rec.mergeIntent && !rec.mergeReceipt,stale)
  return rec
}
async function context(e,repo,n,id) {
  const rec=stamp(e,repo,n,id)
  await checkRoundEndpoint(e,repo,rec)
  const req=rec.solverTask, snap=rec.solverSnapshot, task=req.task, r=candidateEvidence(req,snap), t=await e.checkTarget(repo,rec)
  requireFact(task.issue.repo===repo.repo && task.issue.number===n && ['checkout','baseBranch','branch'].every(k=>t[k]===task.target[k]) && t.dir===task.target.worktree,stale)
  await e.checkWorktree(t,r.headSha)
  requireFact(!(await e.git.dirtyFiles(t.dir)).length,stale)
  const tips=await remoteTips(e,t)
  requireFact(tips[1]===snap.baseSha,stale)
  for (const start of new Set([snap.baseSha,snap.startHeadSha])) requireFact((await e.git.tryGit(t.dir,['--no-replace-objects','merge-base','--is-ancestor',start,r.headSha])).ok,stale)
  const paths=await e.git.gitRecords(t.dir,['--no-replace-objects','diff','--no-ext-diff','--no-renames','--name-only',snap.baseSha,r.headSha])
  requireFact(paths.length && !paths.some(p=>/^\.chronos(?:\/|$)/i.test(p)),'候选没有可交付的实际变更，或提交了控制文件。')
  const issue=await e.github.getIssue(t.repo,n)
  requireFact(issue?.state==='open' && !issue.pull_request && issue.number===n,'议题已关闭或不匹配。')
  stamp(e,repo,n,id)
  const guard=paths.some(p=>protectedByRepository(p,repo.solverSensitivePaths)) ? 'repository-policy'
    : paths.some(p=>sensitiveChange(p)) ? 'sensitive-change' : undefined
  return {t,r,task,snap,rec,issue,guard,sensitive:!!guard,remoteFix:tips[0]??''}
}
function reviewGate(e,repo,c) {
  const major=[], policy=[]
  if(c.sensitive) major.push(c.guard==='repository-policy' ? '仓库要求人工审核此类改动' : '此改动涉及受保护的功能，需要维护者确认')
  if(c.r.publicApiChanged) major.push('改动涉及公开接口或行为约定')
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
  return deliverCandidate(e,repo,n,{task,snapshot},false)
}
async function deliverCandidate(e,repo,n,{task,snapshot},localPublishApproval) {
  const {runId:id}=snapshot
  try {
    const c=await context(e,repo,n,id)
    requireFact(isDeepStrictEqual(task,c.task) && isDeepStrictEqual(snapshot,c.snap),stale)
    requireFact(repo.testCommand?.trim(),'缺少平台独立复验命令')
    // No ordinary shell with the watcher's environment sees the candidate.
    const verify=await e.verifySolverCommit({checkout:c.t.checkout,headSha:c.r.headSha,command:repo.testCommand,timeoutMs:120_000})
    const verification=e.verification(c.r.headSha,repo.testCommand,verify)
    stamp(e,repo,n,id);requireFact(verify?.ok===true,'平台对候选提交的独立复验未通过')
    const pub=c.rec.publishedSha??c.rec.review?.publishedSha??''
    // Persist intent BEFORE publishing. Lost response may be reconciled at the exact tip only.
    requireFact(c.remoteFix===pub || (c.rec.solverPublishing===c.r.headSha && c.remoteFix===c.r.headSha),stale)
    const review={...(c.guard && {guard:c.guard}),repo:c.t.repo,remote:c.t.remote,baseBranch:c.t.baseBranch,mergeMode:c.t.mergeMode,branch:c.t.branch,baseSha:c.snap.baseSha,headSha:c.r.headSha,publishedSha:c.remoteFix,commitsAhead:await e.git.commitsAhead(c.t.dir,c.snap.baseSha),verification}
    stamp(e,repo,n,id)
    e.state.putIssue(repo.repo,n,{review,result:{summary:c.r.summary,testsPassed:c.r.checks.length?true:null},solverPublishing:c.r.headSha,confirmedModel:snapshot.execution.confirmedModel})
    if(c.sensitive && c.remoteFix!==c.r.headSha && !localPublishApproval) {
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
  } catch(err) {await hold(e,repo,n,safeFailure(err,'无法确认候选或交付状态'))}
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

async function inspectCI(e,repo,c) {
  let pr
  if(c.t.mergeMode==='pr'){
    pr=await e.openPull(repo,c.rec.review,c.rec.review.prNumber)
    requireFact(pr.base.sha===c.snap.baseSha && !pr.draft,'PR 草稿或目标版本已变化')
  }
  const local=repo.solverCiMode==='local-only', checks=repo.solverRequiredChecks
  if(local) requireFact(pr && Array.isArray(checks) && !checks.length,'本地复验策略仅适用于未配置必需检查的 PR')
  const ci=local ? {status:'not-required',mode:'local-only',names:[]} : checks?.length
    ? classifyChecks(checks,await e.github.checkRuns(repo.repo,c.r.headSha),c.r.headSha)
    : {status:pr?'unconfigured':'none',names:[]}
  const {number}=c.task.issue, {runId,baseSha}=c.snap
  stamp(e,repo,number,runId)
  e.state.putIssue(repo.repo,number,{solverCi:{...ci,runId,headSha:c.r.headSha,baseSha}})
  if(local) assertLocalPullReady(pr)
  return ci
}
async function evaluate(e,repo,n,id) {
  try { await evaluateCandidate(e,repo,n,id) } catch (err) {
    // No write was attempted. Retry this exact PR in the normal poll, not as a CI repair.
    if (err.code!=='CHRONOS_PR_PENDING') throw err
    const rec=stamp(e,repo,n,id)
    if(Date.now()-rec.solverCiSince>24*3600_000) await hold(e,repo,n,'等待 GitHub 确认 PR 可合入超时')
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
    if(!gate && !c.rec.solverCancel && (c.rec.solverRepairCount??0)<Math.min(3,repo.solverMaxRepairs??3)) {
      await e.processIssue(repo,n,{source:'ci',parentRunId:id,headSha:c.r.headSha,baseSha:c.snap.baseSha,note:`修复当前提交未通过的必需检查：${ci.names.join('、')}`});return
    }
    return hold(e,repo,n,'必需 CI 未通过；已到自动修复上限或本轮需要人工处理')
  }
  if(!['passed','none','not-required'].includes(ci.status))return hold(e,repo,n,'无法确认全部必需 CI 已通过')
  if(gate)return hold(e,repo,n,gate.msg,gate.kind)
  await land(e,repo,n,id,{trigger:'auto',source:'policy',actor:'chronos'})
}
async function observePublication(e,repo,n,id) {
  const c=await context(e,repo,n,id), {rec,r,snap}=c
  requireFact(rec.solverPublishing===r.headSha && c.remoteFix===r.headSha && rec.review?.headSha===r.headSha && rec.review.baseSha===snap.baseSha && rec.review.verification?.status==='passed','发布回执不确定；请先核对远端修复分支，不会再次推送')
  requireFact(!c.sensitive || rec.solverPublishGrant===id,'敏感候选发布缺少当前轮授权')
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
export function pollDeliveries(e,repo) {
  for(const rec of e.state.records(repo.repo))if(rec.solver==='pstack' && (rec.solverPublishing || rec.phase==='awaiting-ci') && !rec.mergeIntent && !rec.mergeReceipt)
    e.queue.push(e.key(repo,rec.number),async()=>{try{
      if(rec.solverPublishing)await observePublication(e,repo,rec.number,rec.solverTask.runId)
      else await evaluate(e,repo,rec.number,rec.solverTask.runId)
    }catch(err){await hold(e,repo,rec.number,safeFailure(err,'无法确认 CI 或候选版本'))}})
}
export async function approveCandidate(e,repo,n,{revision,actor,source,commentId,stage,headSha,baseSha}) {
  const rec=e.state.getIssue(repo.repo,n)
  requireFact(rec?.revision===revision && rec.phase==='awaiting-approval' && source==='gui' && actor==='local' && commentId==null,stale)
  const id=rec.solverTask.runId
  const checkGrant = current => {
    requireFact(current.phase==='awaiting-approval' && current.attentionKind!=='blocked' && !current.solverCancel && !current.solverPublishing && current.revision===revision && current.review?.baseSha===baseSha && current.review?.headSha===headSha && current.solverSnapshot?.baseSha===baseSha && current.solverSnapshot?.result?.headSha===headSha,stale)
    requireFact(stage===(current.solverPublishHold===id && current.solverPublishGrant!==id ? 'publish' : 'merge'),stale)
  }
  checkGrant(rec)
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
    requireFact(c.remoteFix===r.headSha && rec.review?.headSha===r.headSha && rec.review.baseSha===snap.baseSha && rec.review.verification?.status==='passed' && rec.review.verification?.command===repo.testCommand && rec.review.verification.headSha===r.headSha,stale)
    requireFact(decision.trigger==='manual' || !reviewGate(e,repo,c),'此变更要求人工审批')
    const local=repo.solverCiMode==='local-only'
    if(local) requireFact(boundLocalCi(rec) && !rec.solverCancel && !rec.solverPublishing &&
      (!c.sensitive || rec.solverPublishGrant===id),'本地策略或发布授权与本轮候选不符')
    const ci=await inspectCI(e,repo,c)
    requireFact(local ? ci.status==='not-required' : ci.status==='passed' || (decision.trigger==='manual' && repo.mergeMode!=='pr' && ci.status==='none'),'必需 CI 仍未确认，不允许合入')
    const intent={...decision,solverPinned:true,revision:rec.revision,number:n,repo:t.repo,baseBranch:t.baseBranch,baseSha:snap.baseSha,headSha:r.headSha,publishedSha:r.headSha,verifiedTree:await e.git.git(t.dir,['--no-replace-objects','rev-parse',`${r.headSha}^{tree}`]),verification:rec.review.verification,method:repo.mergeMode==='pr'?'pr':'direct'}
    await e.assertRemotePins(repo,rec,intent);checkGrant(stamp(e,repo,n,id))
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
