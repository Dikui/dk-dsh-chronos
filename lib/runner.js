import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isPluginName, isSafeLocalPath, resolveStageModel } from './config.js'
import * as defaultGit from './git.js'
import { createRunRecord, transitionRun } from './pipeline-machine.js'
import { buildImplementPrompt, buildPlanPrompt, buildReviewPrompt, parseStageJson } from './prompts.js'
import { scaffoldPlugin as defaultScaffold } from './scaffold.js'
import { runPluginVerification as defaultVerify } from './verifier.js'
import { applyPlannedVersion } from './version.js'

function formatModel(sel) {
  if (!sel) return null
  return sel.reasoningEffort ? `${sel.provider} / ${sel.model} (${sel.reasoningEffort})` : `${sel.provider} / ${sel.model}`
}

function makeBranchName(runId) {
  return `chronos/${runId.slice(0, 12)}`
}

function taggedError(message, status) {
  const err = new Error(message)
  err.status = status
  return err
}

export function createPipelineRunner({
  configProvider,
  state,
  hostSession,
  git = defaultGit,
  verifier = { runPluginVerification: defaultVerify },
  scaffold = { scaffoldPlugin: defaultScaffold },
  logger = console,
}) {
  const activeControllers = new Map()
  const activeLoops = new Map()
  const pendingPromotions = new Set()
  const startingPlugins = new Set()
  let stopped = false

  function getConfig() {
    return configProvider()
  }

  function persist(run) {
    return state.upsertRun(run)
  }

  function applyEvent(run, event) {
    const res = transitionRun(run, event)
    if (!res.accepted) throw new Error(res.message)
    return persist(res.run)
  }

  function isAbortError(err, signal) {
    return Boolean(signal?.aborted) || err?.name === 'AbortError' || err?.code === 'ABORT_ERR'
  }

  async function ensureWorktree(config, run) {
    if (run.worktreeDir && run.branchName && run.branchName !== run.baseBranch) return run
    const branchName = run.branchName && run.branchName !== run.baseBranch ? run.branchName : makeBranchName(run.id)
    const targetDir = join(config.worktreeRoot, run.pluginName.replace(/[@/]/g, '__'), run.id)
    const created = await git.createWorktree({
      repoPath: run.pluginPath,
      worktreeDir: targetDir,
      branchName,
      baseSha: run.baseSha,
    })
    const worktreeDir = created?.worktreeDir || targetDir
    return persist({ ...run, worktreeDir, branchName, updatedAt: new Date().toISOString() })
  }

  async function runSingleStage(run, signal) {
    const config = getConfig()
    const isNew = run.mode === 'new'

    if (run.stage === 'scaffold') {
      const result = scaffold.scaffoldPlugin({
        name: run.pluginName,
        targetDir: run.pluginPath,
        template: run.template || 'backend',
        description: run.requirement,
      })
      return applyEvent(run, {
        type: 'SCAFFOLD_DONE',
        baseSha: result.initialCommit,
        model: '内置骨架生成器',
        summary: `已生成${run.template === 'with-ui' ? '带界面' : '纯后台'}最小骨架（${result.filesCreated.length} 个文件）并初始化本地 main 分支。`,
        details: {
          filesCreated: result.filesCreated,
          initialCommit: result.initialCommit,
          template: run.template,
        },
      })
    }

    if (run.stage === 'plan') {
      let current = await ensureWorktree(config, run)
      const modelSelection = resolveStageModel(config, 'plan')
      if (!modelSelection) {
        return applyEvent(current, { type: 'STAGE_ERROR', reason: '未配置规划阶段模型或全局默认模型，请先在设置中选择模型。' })
      }
      const prompt = buildPlanPrompt({
        pluginName: current.pluginName,
        requirement: current.requirement,
        isNew,
        baseVersion: current.baseVersion,
        plannedVersion: current.plannedVersion,
      })
      current = applyEvent(current, { type: 'STAGE_META', stage: 'plan', model: formatModel(modelSelection) })
      const res = await hostSession.runStage({
        cwd: current.worktreeDir,
        role: 'readonly',
        modelSelection,
        presetId: config.executionPreset,
        prompt,
        signal,
      })
      const parsed = parseStageJson(res.text, { summary: res.text.slice(0, 300), filesToChange: [], checklist: [] })
      const planData = {
        summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : '已完成规划。',
        filesToChange: Array.isArray(parsed.filesToChange) ? parsed.filesToChange.map(String) : [],
        checklist: Array.isArray(parsed.checklist) ? parsed.checklist.map(String) : [],
      }
      return applyEvent(current, {
        type: 'PLAN_DONE',
        model: formatModel(res.modelConfirmed || modelSelection),
        sessionRef: res.sessionRef,
        planData,
        summary: planData.summary,
        details: planData,
        worktreeDir: current.worktreeDir,
        branchName: current.branchName,
      })
    }

    if (run.stage === 'implement') {
      let current = await ensureWorktree(config, run)
      const modelSelection = resolveStageModel(config, 'implement')
      if (!modelSelection) {
        return applyEvent(current, { type: 'STAGE_ERROR', reason: '未配置实现阶段模型或全局默认模型，请先在设置中选择模型。' })
      }
      const prompt = buildImplementPrompt({
        pluginName: current.pluginName,
        requirement: current.requirement,
        plan: current.planData,
        reworkFeedback: current.reworkFeedback,
        ownerInstruction: current.lastInstruction,
        isNew,
      })
      current = applyEvent(current, { type: 'STAGE_META', stage: 'implement', model: formatModel(modelSelection) })
      const res = await hostSession.runStage({
        cwd: current.worktreeDir,
        role: 'writer',
        modelSelection,
        presetId: config.executionPreset,
        prompt,
        signal,
      })
      const parsed = parseStageJson(res.text, { summary: res.text.slice(0, 300), testsSummary: '', changedFiles: res.changedPaths || [] })
      const subject = current.requirement.replace(/\s+/g, ' ').trim().slice(0, 56)
      await git.commitWorktreeChanges(current.worktreeDir, `feat(${current.pluginName}): ${subject}`)
      const diff = await git.worktreeDiffSummary(current.worktreeDir, current.baseSha)
      const summary = typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : '已完成编码与本地测试。'
      return applyEvent(current, {
        type: 'IMPLEMENT_DONE',
        model: formatModel(res.modelConfirmed || modelSelection),
        sessionRef: res.sessionRef,
        summary,
        details: {
          testsSummary: typeof parsed.testsSummary === 'string' ? parsed.testsSummary : '',
          filesChanged: diff.filesChanged,
          stat: diff.stat,
          diffExcerpt: diff.diffExcerpt,
        },
      })
    }

    if (run.stage === 'review') {
      let current = await ensureWorktree(config, run)
      const modelSelection = resolveStageModel(config, 'review')
      if (!modelSelection) {
        return applyEvent(current, { type: 'STAGE_ERROR', reason: '未配置审查阶段模型或全局默认模型，请先在设置中选择模型。' })
      }
      const diff = await git.worktreeDiffSummary(current.worktreeDir, current.baseSha)
      const prompt = buildReviewPrompt({
        pluginName: current.pluginName,
        requirement: current.requirement,
        plan: current.planData,
        diffSummary: diff,
      })
      current = applyEvent(current, { type: 'STAGE_META', stage: 'review', model: formatModel(modelSelection) })
      const res = await hostSession.runStage({
        cwd: current.worktreeDir,
        role: 'readonly',
        modelSelection,
        presetId: config.executionPreset,
        prompt,
        signal,
      })
      // Fail closed: require an explicit boolean approved === true in parsed JSON.
      const parsed = parseStageJson(res.text, null)
      const approved = parsed !== null && parsed.approved === true
      const findings = Array.isArray(parsed?.findings) ? parsed.findings.map(String).filter(Boolean) : []
      const summary = typeof parsed?.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : (approved ? '独立审查通过。' : '审查输出缺少有效通过结论，请人工核对或补充说明。')
      if (approved) {
        return applyEvent(current, {
          type: 'REVIEW_PASS',
          model: formatModel(res.modelConfirmed || modelSelection),
          sessionRef: res.sessionRef,
          summary,
          details: { approved: true, findings, filesChanged: diff.filesChanged },
        })
      }
      const rejectReason = findings.length ? findings.join('；') : summary
      return applyEvent(current, {
        type: 'REVIEW_REJECT',
        model: formatModel(res.modelConfirmed || modelSelection),
        sessionRef: res.sessionRef,
        reason: rejectReason,
        details: { approved: false, findings: findings.length ? findings : [rejectReason] },
      })
    }

    if (run.stage === 'verify') {
      const current = await ensureWorktree(config, run)
      const verRes = applyPlannedVersion(current.worktreeDir, current.plannedVersion)
      await git.commitWorktreeChanges(
        current.worktreeDir,
        verRes.changed
          ? `chore(release): bump version to ${current.plannedVersion}`
          : 'chore(chronos): commit pending changes before verification',
      )
      const check = await verifier.runPluginVerification({
        worktreeDir: current.worktreeDir,
        dshDevCommand: config.dshDevCommand,
        signal,
      })
      if (check.ok) {
        return applyEvent(current, {
          type: 'VERIFY_PASS',
          model: 'dsh-dev test',
          durationMs: check.durationMs,
          summary: check.summary,
          details: {
            version: current.plannedVersion,
            versionFilesUpdated: verRes.filesUpdated,
            exitCode: check.exitCode,
            outputTail: check.outputTail,
          },
        })
      }
      if (check.code && check.code !== 'VERIFY_FAILED') {
        return applyEvent(current, {
          type: 'STAGE_ERROR',
          model: 'dsh-dev test',
          reason: check.summary,
          details: {
            code: check.code,
            version: current.plannedVersion,
            exitCode: check.exitCode,
            outputTail: check.outputTail,
          },
        })
      }
      return applyEvent(current, {
        type: 'VERIFY_FAIL',
        model: 'dsh-dev test',
        durationMs: check.durationMs,
        reason: check.summary,
        details: {
          version: current.plannedVersion,
          exitCode: check.exitCode,
          outputTail: check.outputTail,
        },
      })
    }

    if (run.stage === 'deliver') {
      const current = await ensureWorktree(config, run)
      const shouldTag = current.mode === 'new' || current.plannedVersion !== current.baseVersion
      const versionTag = shouldTag ? `v${current.plannedVersion}` : null
      const delivery = await git.deliverWorktree({
        repoPath: current.pluginPath,
        worktreeDir: current.worktreeDir,
        branchName: current.branchName || current.baseBranch,
        baseBranch: current.baseBranch,
        baseSha: current.baseSha,
        remote: current.remote,
        versionTag,
      })
      if (!delivery.ok) {
        return applyEvent(current, {
          type: 'DELIVER_BLOCKED',
          reason: delivery.reason,
          details: { code: delivery.code },
        })
      }
      const summary = delivery.pushedRemote
        ? `已合入 ${current.baseBranch}${delivery.tag ? `，打标签 ${delivery.tag}` : ''} 并推送至 ${current.remote}。`
        : `已在本地合入 ${current.baseBranch}${delivery.tag ? ` 并打标签 ${delivery.tag}` : ''}（无远端仓库，仅本地闭环）。`
      return applyEvent(current, {
        type: 'DELIVER_DONE',
        commit: delivery.commit,
        tag: delivery.tag,
        pushedRemote: delivery.pushedRemote,
        worktreeCleaned: delivery.worktreeCleaned,
        summary,
        details: delivery,
      })
    }

    return run
  }

  async function promoteNextQueued(pluginId) {
    if (stopped) return null
    if (activeControllers.has(pluginId)) return null
    if (state.activeRunForPlugin(pluginId)) return null
    const nextQueued = state.queuedRunsForPlugin(pluginId)[0]
    if (!nextQueued) return null
    const config = getConfig()
    const plugin = config.plugins.find(p => p.id === pluginId)
    if (!plugin) return null
    try {
      const info = await git.inspectRepo(plugin.path, plugin.remote, plugin.baseBranch)
      if (stopped) return null
      const promoted = applyEvent(nextQueued, {
        type: 'PROMOTE',
        baseSha: info.baseSha,
        baseVersion: info.version,
        hasRemote: info.hasRemote,
      })
      launchLoop(promoted.id, promoted.pluginId)
      return promoted
    } catch (err) {
      if (stopped) return null
      const paused = applyEvent(nextQueued, { type: 'STAGE_ERROR', reason: `队列任务启动失败：${err.message}` })
      return paused
    }
  }

  function schedulePromotion(pluginId) {
    if (stopped) return
    const p = promoteNextQueued(pluginId).catch(err => {
      logger.error?.(`[chronos] promote queued run failed: ${err.message}`)
    }).finally(() => {
      pendingPromotions.delete(p)
    })
    pendingPromotions.add(p)
  }

  function launchLoop(runId, pluginId) {
    if (activeControllers.has(pluginId)) return
    const controller = new AbortController()
    activeControllers.set(pluginId, controller)
    const loopPromise = (async () => {
      try {
        while (!controller.signal.aborted) {
          const current = state.getRun(runId)
          if (!current || current.status !== 'running') break
          try {
            await runSingleStage(current, controller.signal)
          } catch (err) {
            if (isAbortError(err, controller.signal)) break
            const latest = state.getRun(runId)
            if (latest && latest.status === 'running') {
              logger.error?.(`[chronos] stage ${latest.stage} failed: ${err.message}`)
              applyEvent(latest, { type: 'STAGE_ERROR', reason: err.message || '阶段执行异常。' })
            }
            break
          }
        }
      } finally {
        activeControllers.delete(pluginId)
        activeLoops.delete(runId)
        const latest = state.getRun(runId)
        if (latest && (latest.status === 'completed' || latest.status === 'cancelled')) {
          schedulePromotion(pluginId)
        }
      }
    })()
    activeLoops.set(runId, loopPromise)
  }

  async function startExisting({ pluginId, requirement, versionBump = 'patch' }) {
    const cleanReq = String(requirement || '').trim()
    if (!cleanReq) throw taggedError('请输入需求描述。', 400)
    const config = getConfig()
    const plugin = config.plugins.find(p => p.id === pluginId)
    if (!plugin) throw taggedError(`未找到已登记的插件：${pluginId}`, 404)

    const busy = Boolean(state.activeRunForPlugin(plugin.id) || activeControllers.has(plugin.id) || startingPlugins.has(plugin.id))
    if (!busy) startingPlugins.add(plugin.id)
    try {
      const info = await git.inspectRepo(plugin.path, plugin.remote, plugin.baseBranch)
      const runId = `run-${randomUUID().slice(0, 8)}`
      const run = createRunRecord({
        id: runId,
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginPath: plugin.path,
        mode: 'existing',
        requirement: cleanReq,
        baseBranch: plugin.baseBranch,
        remote: plugin.remote,
        hasRemote: info.hasRemote,
        baseVersion: info.version,
        versionBump,
        baseSha: info.baseSha,
        maxRework: config.maxRework,
        queued: busy,
      })
      const saved = persist(run)
      if (!busy) launchLoop(saved.id, saved.pluginId)
      return saved
    } finally {
      if (!busy) startingPlugins.delete(plugin.id)
    }
  }

  async function startNewPlugin({ name, path, template = 'backend', requirement }) {
    const cleanName = String(name || '').trim()
    const cleanPath = String(path || '').trim()
    const cleanReq = String(requirement || '').trim()
    if (!isPluginName(cleanName)) throw taggedError('插件名格式无效（仅支持小写字母、数字、点、短横线或 @scope/name）。', 400)
    if (!isSafeLocalPath(cleanPath)) throw taggedError('目标目录必须是合法的本地绝对路径。', 400)
    if (template !== 'backend' && template !== 'with-ui') throw taggedError('请选择纯后台或带界面骨架。', 400)
    if (!cleanReq) throw taggedError('请填写首版需求描述。', 400)

    const config = getConfig()
    if (state.activeRunForPlugin(cleanName) || activeControllers.has(cleanName) || startingPlugins.has(cleanName)) {
      throw taggedError(`插件 ${cleanName} 当前已有运行中的任务。`, 409)
    }
    startingPlugins.add(cleanName)
    try {
      const runId = `run-${randomUUID().slice(0, 8)}`
      const run = createRunRecord({
        id: runId,
        pluginId: cleanName,
        pluginName: cleanName,
        pluginPath: cleanPath,
        mode: 'new',
        template,
        requirement: cleanReq,
        baseBranch: 'main',
        remote: 'origin',
        hasRemote: false,
        baseVersion: '0.1.0',
        versionBump: 'none',
        worktreeDir: null,
        branchName: null,
        maxRework: config.maxRework,
        queued: false,
      })
      const saved = persist(run)
      launchLoop(saved.id, saved.pluginId)
      return saved
    } finally {
      startingPlugins.delete(cleanName)
    }
  }

  function retryWithInstruction({ runId, instruction }) {
    const run = state.getRun(runId)
    if (!run) throw taggedError('未找到对应的流水线任务。', 404)
    try {
      const updated = applyEvent(run, { type: 'RETRY_WITH_INSTRUCTION', instruction })
      launchLoop(updated.id, updated.pluginId)
      return updated
    } catch (err) {
      throw taggedError(err.message, 409)
    }
  }

  function manualContinue({ runId }) {
    const run = state.getRun(runId)
    if (!run) throw taggedError('未找到对应的流水线任务。', 404)
    try {
      const updated = applyEvent(run, { type: 'MANUAL_CONTINUE' })
      launchLoop(updated.id, updated.pluginId)
      return updated
    } catch (err) {
      throw taggedError(err.message, 409)
    }
  }

  async function cancelRun({ runId }) {
    const run = state.getRun(runId)
    if (!run) throw taggedError('未找到对应的流水线任务。', 404)
    const controller = activeControllers.get(run.pluginId)
    if (controller) controller.abort()
    const loop = activeLoops.get(runId)
    if (loop) await loop.catch(() => {})
    const latest = state.getRun(runId) || run
    let updated
    try {
      updated = applyEvent(latest, { type: 'CANCEL' })
    } catch (err) {
      throw taggedError(err.message, 409)
    }
    if (updated.worktreeDir && updated.branchName && updated.branchName !== updated.baseBranch) {
      await git.cleanupWorktree({
        repoPath: updated.pluginPath,
        worktreeDir: updated.worktreeDir,
        branchName: updated.branchName,
        baseBranch: updated.baseBranch,
      })
    }
    schedulePromotion(updated.pluginId)
    return updated
  }

  async function waitIdle() {
    while (activeLoops.size > 0 || pendingPromotions.size > 0) {
      await Promise.allSettled([...activeLoops.values(), ...pendingPromotions])
    }
  }

  async function stop() {
    stopped = true
    for (const c of activeControllers.values()) c.abort()
    await waitIdle()
  }

  return {
    startExisting,
    startNewPlugin,
    retryWithInstruction,
    manualContinue,
    cancelRun,
    waitIdle,
    stop,
  }
}
