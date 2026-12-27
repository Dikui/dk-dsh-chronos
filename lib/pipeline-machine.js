export const STAGES = Object.freeze(['scaffold', 'plan', 'arch_review', 'implement', 'review', 'verify', 'deliver'])
export const VERSION_BUMPS = Object.freeze(['patch', 'minor', 'none'])
export const TEMPLATES = Object.freeze(['backend', 'ui-light', 'with-ui'])
export const TIERS = Object.freeze(['T0', 'T1', 'T2'])

export function inferTaskTier({ mode = 'existing', tier } = {}) {
  if (TIERS.includes(tier)) return tier
  return mode === 'new' ? 'T2' : 'T1'
}

const MAX_EVENTS = 40

export function computePlannedVersion(currentVersion, mode, bump = 'patch') {
  if (mode === 'new') return '0.1.0'
  const match = String(currentVersion || '0.1.0').trim().match(/^(\d+)\.(\d+)\.(\d+)/)
  const major = match ? Number(match[1]) : 0
  const minor = match ? Number(match[2]) : 1
  const patch = match ? Number(match[3]) : 0
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`
  return `${major}.${minor}.${patch}`
}

function emptyArtifacts() {
  const out = {}
  for (const stage of STAGES) {
    out[stage] = {
      status: 'pending',
      model: null,
      sessionRef: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      summary: '',
      details: null,
    }
  }
  return out
}

function pushEvent(events, type, message, at) {
  const next = [...events, { type, message, at }]
  return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next
}

function cloneRun(run) {
  const artifacts = {}
  for (const stage of STAGES) {
    artifacts[stage] = { ...run.artifacts[stage] }
  }
  return {
    ...run,
    artifacts,
    events: [...run.events],
  }
}

export function createRunRecord({
  id,
  pluginId,
  pluginName,
  pluginPath,
  mode = 'existing',
  tier,
  template = null,
  requirement,
  baseBranch = 'main',
  remote = 'origin',
  hasRemote = false,
  baseVersion = '0.1.0',
  versionBump = 'patch',
  baseSha = null,
  worktreeDir = null,
  branchName = null,
  maxRework = 2,
  queued = false,
  now = new Date().toISOString(),
}) {
  const isNew = mode === 'new'
  const resolvedTier = inferTaskTier({ mode: isNew ? 'new' : 'existing', tier })
  const normalizedBump = isNew ? 'none' : (VERSION_BUMPS.includes(versionBump) ? versionBump : 'patch')
  const normalizedTemplate = isNew ? (TEMPLATES.includes(template) ? template : 'backend') : null
  const plannedVersion = computePlannedVersion(baseVersion, isNew ? 'new' : 'existing', normalizedBump)
  const initialStage = isNew ? 'scaffold' : 'plan'
  const artifacts = emptyArtifacts()
  if (!isNew) {
    artifacts.scaffold.status = 'skipped'
    artifacts.scaffold.summary = '已有插件，跳过骨架初始化。'
  }
  if (resolvedTier !== 'T2') {
    artifacts.arch_review.status = 'skipped'
    artifacts.arch_review.summary = `${resolvedTier} 任务跳过前置架构预审。`
  }
  if (!queued) {
    artifacts[initialStage].status = 'running'
    artifacts[initialStage].startedAt = now
  }

  return {
    id,
    pluginId,
    pluginName,
    pluginPath,
    mode: isNew ? 'new' : 'existing',
    tier: resolvedTier,
    template: normalizedTemplate,
    requirement: String(requirement || '').trim(),
    baseBranch,
    remote,
    hasRemote: Boolean(hasRemote),
    baseVersion,
    versionBump: normalizedBump,
    plannedVersion,
    baseSha,
    worktreeDir,
    branchName,
    status: queued ? 'queued' : 'running',
    stage: initialStage,
    reviewPassed: false,
    verifyPassed: false,
    manualReviewOverride: false,
    pushApproved: false,
    reworkCount: 0,
    maxRework: Math.max(1, Math.min(3, Number(maxRework) || 2)),
    reworkFeedback: '',
    lastInstruction: '',
    pauseReason: '',
    planData: null,
    deliveredCommit: null,
    deliveredTag: null,
    pushedRemote: false,
    worktreeCleaned: false,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    artifacts,
    events: [{
      type: queued ? 'QUEUED' : 'STARTED',
      message: queued
        ? `同插件正在处理其他任务，已排入串行队列（${resolvedTier}）。`
        : (isNew ? `已创建新建插件任务（${normalizedTemplate === 'backend' ? '纯后台' : normalizedTemplate === 'ui-light' ? '轻量界面' : '带界面'}骨架，${resolvedTier}，首版 v0.1.0）。` : `已启动迭代任务（${resolvedTier}，v${baseVersion} → v${plannedVersion}）。`),
      at: now,
    }],
  }
}

function finishStage(run, stage, status, patch, now) {
  const cur = run.artifacts[stage]
  const startedMs = cur.startedAt ? Date.parse(cur.startedAt) : NaN
  const nowMs = Date.parse(now)
  const durationMs = patch.durationMs !== undefined
    ? patch.durationMs
    : (Number.isFinite(startedMs) && Number.isFinite(nowMs) ? Math.max(0, nowMs - startedMs) : null)
  run.artifacts[stage] = {
    ...cur,
    ...patch,
    status,
    finishedAt: now,
    durationMs,
  }
}

function startStage(run, stage, now) {
  const cur = run.artifacts[stage]
  run.stage = stage
  run.artifacts[stage] = {
    ...cur,
    status: 'running',
    startedAt: now,
    finishedAt: null,
    durationMs: null,
  }
}

function reject(run, message) {
  return { run, accepted: false, message }
}

export function transitionRun(run, event, opts = {}) {
  const now = opts.now || new Date().toISOString()
  const type = event?.type
  const next = cloneRun(run)

  if (type === 'PROMOTE') {
    if (run.status !== 'queued') return reject(run, '仅排队中的任务可以启动。')
    next.status = 'running'
    if (event.baseSha !== undefined) next.baseSha = event.baseSha
    if (event.baseVersion !== undefined) {
      next.baseVersion = event.baseVersion
      next.plannedVersion = computePlannedVersion(event.baseVersion, next.mode, next.versionBump)
    }
    if (event.hasRemote !== undefined) next.hasRemote = Boolean(event.hasRemote)
    if (event.worktreeDir !== undefined) next.worktreeDir = event.worktreeDir
    if (event.branchName !== undefined) next.branchName = event.branchName
    startStage(next, next.stage, now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '前序任务已结束，已从串行队列自动启动。', now)
    return { run: next, accepted: true, message: '已启动排队任务。' }
  }

  if (type === 'STAGE_META') {
    const stage = event.stage || next.stage
    if (!STAGES.includes(stage)) return reject(run, `未知阶段：${String(stage)}`)
    const cur = next.artifacts[stage]
    next.artifacts[stage] = {
      ...cur,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
      ...(event.summary !== undefined ? { summary: event.summary } : {}),
      ...(event.details !== undefined ? { details: event.details } : {}),
    }
    next.updatedAt = now
    return { run: next, accepted: true, message: '已记录阶段元数据。' }
  }

  if (type === 'SCAFFOLD_DONE') {
    if (run.status !== 'running' || run.stage !== 'scaffold') return reject(run, '仅新建插件的生成骨架阶段可用。')
    if (event.baseSha) next.baseSha = event.baseSha
    if (event.worktreeDir) next.worktreeDir = event.worktreeDir
    finishStage(next, 'scaffold', 'done', {
      summary: event.summary || '已完成最小标准骨架与本地 Git 初始化。',
      details: event.details ?? null,
      model: event.model ?? '内置骨架生成器',
    }, now)
    startStage(next, 'plan', now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '骨架生成完毕，进入规划阶段。', now)
    return { run: next, accepted: true, message: '已进入规划阶段。' }
  }

  if (type === 'PLAN_DONE') {
    if (run.status !== 'running' || run.stage !== 'plan') return reject(run, '仅规划阶段执行中可用。')
    if (event.worktreeDir) next.worktreeDir = event.worktreeDir
    if (event.branchName) next.branchName = event.branchName
    next.planData = event.planData ?? null
    next.reworkFeedback = ''
    next.lastInstruction = ''
    finishStage(next, 'plan', 'done', {
      summary: event.summary || '规划完成。',
      details: event.details ?? event.planData ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
    }, now)
    if (next.tier === 'T2') {
      startStage(next, 'arch_review', now)
      next.updatedAt = now
      next.events = pushEvent(next.events, type, '规划完成，T2 任务进入独立架构预审。', now)
      return { run: next, accepted: true, message: '已进入架构预审阶段。' }
    }
    startStage(next, 'implement', now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '规划完成，进入实现与测试阶段。', now)
    return { run: next, accepted: true, message: '已进入实现与测试阶段。' }
  }

  if (type === 'ARCH_REVIEW_PASS') {
    if (run.status !== 'running' || run.stage !== 'arch_review') return reject(run, '仅架构预审阶段执行中可用。')
    finishStage(next, 'arch_review', 'done', {
      summary: event.summary || '架构预审通过。',
      details: event.details ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
    }, now)
    startStage(next, 'implement', now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '架构预审通过，进入实现与测试阶段。', now)
    return { run: next, accepted: true, message: '已进入实现与测试阶段。' }
  }

  if (type === 'ARCH_REVIEW_REJECT') {
    if (run.status !== 'running' || run.stage !== 'arch_review') return reject(run, '仅架构预审阶段执行中可用。')
    const reason = String(event.reason || '架构预审发现边界风险。').trim()
    if (next.reworkCount < next.maxRework) {
      next.reworkCount += 1
      next.reworkFeedback = `架构预审打回：${reason}`
      finishStage(next, 'arch_review', 'rework', {
        summary: `架构预审打回（自动返工 ${next.reworkCount}/${next.maxRework}）：${reason}`,
        details: event.details ?? null,
        ...(event.model !== undefined ? { model: event.model } : {}),
        ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
      }, now)
      startStage(next, 'plan', now)
      next.updatedAt = now
      next.events = pushEvent(next.events, type, `架构预审打回，自动回到规划（${next.reworkCount}/${next.maxRework}）。`, now)
      return { run: next, accepted: true, message: `架构预审打回，自动返工（${next.reworkCount}/${next.maxRework}）。` }
    }
    next.status = 'paused'
    next.pauseReason = `架构预审未通过：${reason}（已达自动返工上限 ${next.reworkCount}/${next.maxRework}）。`
    finishStage(next, 'arch_review', 'paused', {
      summary: next.pauseReason,
      details: event.details ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
    }, now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '架构预审达返工上限，暂停等待接管。', now)
    return { run: next, accepted: true, message: next.pauseReason }
  }

  if (type === 'IMPLEMENT_DONE') {
    if (run.status !== 'running' || run.stage !== 'implement') return reject(run, '仅实现与测试阶段执行中可用。')
    next.reviewPassed = false
    next.verifyPassed = false
    next.reworkFeedback = ''
    next.lastInstruction = ''
    finishStage(next, 'implement', 'done', {
      summary: event.summary || '代码改动与测试已提交至独立工作树。',
      details: event.details ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
    }, now)
    startStage(next, 'review', now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '实现完成，进入独立审查阶段。', now)
    return { run: next, accepted: true, message: '已进入独立审查阶段。' }
  }

  if (type === 'REVIEW_PASS') {
    if (run.status !== 'running' || run.stage !== 'review') return reject(run, '仅独立审查阶段执行中可用。')
    next.reviewPassed = true
    finishStage(next, 'review', 'done', {
      summary: event.summary || '独立审查通过。',
      details: event.details ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
    }, now)
    startStage(next, 'verify', now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, `独立审查通过，进入隔离验收（目标 v${next.plannedVersion}）。`, now)
    return { run: next, accepted: true, message: '已进入隔离验收阶段。' }
  }

  if (type === 'REVIEW_REJECT' || type === 'VERIFY_FAIL') {
    const isReview = type === 'REVIEW_REJECT'
    const expectedStage = isReview ? 'review' : 'verify'
    if (run.status !== 'running' || run.stage !== expectedStage) {
      return reject(run, `仅${isReview ? '独立审查' : '隔离验收'}阶段执行中可用。`)
    }
    const reason = String(event.reason || (isReview ? '独立审查发现问题。' : '隔离插件验收失败。')).trim()
    if (next.reworkCount < next.maxRework) {
      next.reworkCount += 1
      next.reviewPassed = false
      next.verifyPassed = false
      next.reworkFeedback = reason
      finishStage(next, expectedStage, 'rework', {
        summary: `${isReview ? '审查打回' : '验收失败'}（自动返工 ${next.reworkCount}/${next.maxRework}）：${reason}`,
        details: event.details ?? null,
        ...(event.model !== undefined ? { model: event.model } : {}),
        ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
      }, now)
      startStage(next, 'implement', now)
      next.updatedAt = now
      next.events = pushEvent(next.events, type, `${isReview ? '审查打回' : '验收失败'}，自动返工 ${next.reworkCount}/${next.maxRework}。`, now)
      return { run: next, accepted: true, message: `已自动返工（${next.reworkCount}/${next.maxRework}）。` }
    }
    next.status = 'paused'
    next.pauseReason = `${isReview ? '审查未通过' : '隔离验收失败'}：${reason}（已达自动返工上限 ${next.reworkCount}/${next.maxRework}）。`
    finishStage(next, expectedStage, 'paused', {
      summary: next.pauseReason,
      details: event.details ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    }, now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, `已达返工上限，暂停在「${expectedStage}」等待接管。`, now)
    return { run: next, accepted: true, message: next.pauseReason }
  }

  if (type === 'VERIFY_PASS') {
    if (run.status !== 'running' || run.stage !== 'verify') return reject(run, '仅隔离验收阶段执行中可用。')
    next.verifyPassed = true
    finishStage(next, 'verify', 'done', {
      summary: event.summary || '隔离插件验收通过（dsh-dev test）。',
      details: event.details ?? null,
      model: event.model ?? 'dsh-dev test',
      ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    }, now)
    startStage(next, 'deliver', now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, '隔离验收通过，进入交付阶段。', now)
    return { run: next, accepted: true, message: '已进入交付阶段。' }
  }

  if (type === 'STAGE_ERROR') {
    if (run.status !== 'running' && run.status !== 'queued') return reject(run, '仅运行中或排队中的任务可因异常暂停。')
    const reason = String(event.reason || '当前阶段执行失败，请检查后重试。').trim()
    next.status = 'paused'
    next.pauseReason = reason
    finishStage(next, next.stage, 'paused', {
      summary: reason,
      details: event.details ?? null,
      ...(event.model !== undefined ? { model: event.model } : {}),
      ...(event.sessionRef !== undefined ? { sessionRef: event.sessionRef } : {}),
    }, now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, `阶段「${next.stage}」暂停：${reason}`, now)
    return { run: next, accepted: true, message: reason }
  }

  if (type === 'DELIVER_BLOCKED') {
    if (run.status !== 'running' || run.stage !== 'deliver') return reject(run, '仅交付阶段执行中可用。')
    const reason = String(event.reason || '交付受阻，请处理后重试。').trim()
    next.status = 'paused'
    next.pauseReason = reason
    finishStage(next, 'deliver', 'paused', {
      summary: reason,
      details: event.details ?? null,
      model: 'Git 交付器',
    }, now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, `交付暂停：${reason}`, now)
    return { run: next, accepted: true, message: reason }
  }

  if (type === 'DELIVER_DONE') {
    if (run.status !== 'running' || run.stage !== 'deliver') return reject(run, '仅交付阶段执行中可完成交付。')
    if (!run.reviewPassed || !run.verifyPassed) {
      return reject(run, '硬门禁拦截：缺少独立审查或隔离验收通过回执，禁止完成交付。')
    }
    next.status = 'completed'
    next.pauseReason = ''
    next.deliveredCommit = event.commit || null
    next.deliveredTag = event.tag || null
    next.pushedRemote = Boolean(event.pushedRemote)
    next.worktreeCleaned = Boolean(event.worktreeCleaned)
    next.completedAt = now
    finishStage(next, 'deliver', 'done', {
      summary: event.summary || (next.pushedRemote ? '已合入主分支、打标签并推送远端。' : '已在本地合入主分支并打标签（无远端，仅本地闭环）。'),
      details: event.details ?? null,
      model: 'Git 交付器',
    }, now)
    next.updatedAt = now
    next.events = pushEvent(next.events, type, next.artifacts.deliver.summary, now)
    return { run: next, accepted: true, message: '交付完成。' }
  }

  if (type === 'RETRY_WITH_INSTRUCTION') {
    if (run.status !== 'paused') return reject(run, '仅暂停待接管的任务可补指示重跑。')
    const instruction = String(event.instruction || '').trim()
    if (!instruction) return reject(run, '请先输入补充指示。')
    next.status = 'running'
    next.pauseReason = ''
    next.lastInstruction = instruction
    if (next.stage === 'review' || next.stage === 'verify') {
      next.reviewPassed = false
      next.verifyPassed = false
      next.reworkFeedback = `维护者补充指示：${instruction}`
      startStage(next, 'implement', now)
      next.events = pushEvent(next.events, type, `已附带补充指示回到实现阶段重跑（返工计数保持 ${next.reworkCount}/${next.maxRework}）。`, now)
    } else if (next.stage === 'arch_review') {
      next.reworkFeedback = `架构预审维护者补充指示：${instruction}`
      startStage(next, 'plan', now)
      next.events = pushEvent(next.events, type, `已附带补充指示回到规划阶段修订方案（返工计数保持 ${next.reworkCount}/${next.maxRework}）。`, now)
    } else {
      startStage(next, next.stage, now)
      next.events = pushEvent(next.events, type, `已附带补充指示重跑「${next.stage}」阶段。`, now)
    }
    next.updatedAt = now
    return { run: next, accepted: true, message: '已携带补充指示重新启动。' }
  }

  if (type === 'MANUAL_CONTINUE') {
    if (run.status !== 'paused') return reject(run, '仅暂停待接管的任务可确认手调继续。')
    next.status = 'running'
    next.pauseReason = ''
    if (next.stage === 'deliver') {
      if (event.approvePush === true) next.pushApproved = true
      startStage(next, 'deliver', now)
      next.events = pushEvent(next.events, type, next.pushApproved ? '已确认推送远端，继续交付。' : '已确认人工处理，继续执行「deliver」。', now)
    } else if (next.stage === 'implement' || next.stage === 'review' || next.stage === 'verify') {
      if (event.acknowledgeSkipReview === true) {
        next.manualReviewOverride = true
        next.reviewPassed = true
        next.verifyPassed = false
        next.artifacts.review = {
          ...next.artifacts.review,
          status: 'done',
          summary: '维护者已确认跳过手调后自动补审（审计记录）。',
          finishedAt: now,
        }
        startStage(next, 'verify', now)
        next.events = pushEvent(next.events, type, '维护者显式确认跳过补审，直接重跑隔离验收门禁。', now)
      } else {
        next.manualReviewOverride = false
        next.reviewPassed = false
        next.verifyPassed = false
        startStage(next, 'review', now)
        next.events = pushEvent(next.events, type, '已确认手调完成，先补跑独立差异审查再进入隔离验收。', now)
      }
    } else {
      startStage(next, next.stage, now)
      next.events = pushEvent(next.events, type, `已确认人工处理，继续执行「${next.stage}」。`, now)
    }
    next.updatedAt = now
    return { run: next, accepted: true, message: '已继续执行。' }
  }

  if (type === 'CANCEL') {
    if (!['queued', 'running', 'paused'].includes(run.status)) return reject(run, '已结束的任务无法取消。')
    next.status = 'cancelled'
    next.pauseReason = ''
    if (run.status === 'running' || run.status === 'paused') {
      finishStage(next, next.stage, 'cancelled', { summary: '任务已取消。' }, now)
    }
    next.updatedAt = now
    next.completedAt = now
    next.events = pushEvent(next.events, type, '任务已取消。', now)
    return { run: next, accepted: true, message: '任务已取消。' }
  }

  return reject(run, `未知事件类型：${String(type)}`)
}
