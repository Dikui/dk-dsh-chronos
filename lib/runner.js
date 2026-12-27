import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isPluginName, isSafeLocalPath, resolveStageModel } from './config.js'
import * as defaultGit from './git.js'
import { createRunRecord, inferTaskTier, transitionRun } from './pipeline-machine.js'
import { buildArchReviewPrompt, buildImplementPrompt, buildPlanPrompt, buildReviewPrompt, parseStageJson } from './prompts.js'
import { loadPushRules, runDeclaredBuild } from './push-rules.js'
import { scanWorktreeForDelivery } from './safety-scan.js'
import { scaffoldPlugin as defaultScaffold } from './scaffold.js'
import { runLayeredVerification as defaultLayeredVerify, runPluginVerification as defaultVerify } from './verifier.js'
import { worktreePolicy } from './worktree-policy.js'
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
  verifier = { runPluginVerification: defaultVerify, runLayeredVerification: defaultLayeredVerify },
  scaffold = { scaffoldPlugin: defaultScaffold },
  logger = console,
}) {
  const activeControllers = new Map()
  const activeLoops = new Map()
  const pendingPromotions = new Set()
  const startingPlugins = new Set()
  let stopped = false

  function assertActive() {
    if (stopped) throw taggedError('流水线实例已停止，请刷新后重试。', 409)
  }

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
        summary: `已生成${run.template === 'with-ui' ? '带界面' : run.template === 'ui-light' ? '轻量界面' : '纯后台'}最小骨架（${result.filesCreated.length} 个文件）并初始化本地 main 分支。`,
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
        tier: current.tier || 'T1',
        baseVersion: current.baseVersion,
        plannedVersion: current.plannedVersion,
        reworkFeedback: current.reworkFeedback,
        ownerInstruction: current.lastInstruction,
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
      const parsed = parseStageJson(res.text, { summary: res.text.slice(0, 300), filesToChange: [], invariants: [], checklist: [], needsClarification: [] })
      const needsClarification = Array.isArray(parsed.needsClarification)
        ? parsed.needsClarification.map(String).map(s => s.trim()).filter(Boolean)
        : []
      if (needsClarification.length > 0) {
        return applyEvent(current, {
          type: 'STAGE_ERROR',
          model: formatModel(res.modelConfirmed || modelSelection),
          sessionRef: res.sessionRef,
          reason: `需求待澄清：${needsClarification.join('；')}`,
          details: { needsClarification },
        })
      }
      const planData = {
        summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : '已完成规划。',
        filesToChange: Array.isArray(parsed.filesToChange) ? parsed.filesToChange.map(String) : [],
        invariants: Array.isArray(parsed.invariants) ? parsed.invariants.map(String) : [],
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

    if (run.stage === 'arch_review') {
      let current = await ensureWorktree(config, run)
      const modelSelection = resolveStageModel(config, 'review') || resolveStageModel(config, 'plan')
      if (!modelSelection) {
        return applyEvent(current, { type: 'STAGE_ERROR', reason: '未配置架构预审模型或全局默认模型，请先在设置中选择模型。' })
      }
      const prompt = buildArchReviewPrompt({
        plannedVersion: current.plannedVersion,
        pluginName: current.pluginName,
        requirement: current.requirement,
        plan: current.planData,
        isNew,
      })
      current = applyEvent(current, { type: 'STAGE_META', stage: 'arch_review', model: formatModel(modelSelection) })
      const res = await hostSession.runStage({
        cwd: current.worktreeDir,
        role: 'readonly',
        modelSelection,
        presetId: config.executionPreset,
        prompt,
        signal,
      })
      const parsed = parseStageJson(res.text, null)
      const approved = parsed !== null && parsed.approved === true
      const findings = Array.isArray(parsed?.findings) ? parsed.findings.map(String).filter(Boolean) : []
      const summary = typeof parsed?.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : (approved ? '架构预审通过。' : '架构预审缺少有效通过结论。')
      if (approved) {
        return applyEvent(current, {
          type: 'ARCH_REVIEW_PASS',
          model: formatModel(res.modelConfirmed || modelSelection),
          sessionRef: res.sessionRef,
          summary,
          details: { approved: true, findings },
        })
      }
      const reason = findings.length ? findings.join('；') : summary
      return applyEvent(current, {
        type: 'ARCH_REVIEW_REJECT',
        model: formatModel(res.modelConfirmed || modelSelection),
        sessionRef: res.sessionRef,
        reason,
        details: { approved: false, findings: findings.length ? findings : [reason] },
      })
    }

    if (run.stage === 'implement') {
      let current = await ensureWorktree(config, run)
      const modelSelection = resolveStageModel(config, 'implement')
      if (!modelSelection) {
        return applyEvent(current, { type: 'STAGE_ERROR', reason: '未配置实现阶段模型或全局默认模型，请先在设置中选择模型。' })
      }
      const prompt = buildImplementPrompt({
        plannedVersion: current.plannedVersion,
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
        baseSha: current.baseSha,
        plannedVersion: current.plannedVersion,
        modelSelection,
        presetId: config.executionPreset,
        prompt,
        signal,
      })
      const parsed = parseStageJson(res.text, { summary: res.text.slice(0, 300), testsSummary: '', changedFiles: res.changedPaths || [] })
      const pushRules = loadPushRules(current.worktreeDir)
      worktreePolicy(current.worktreeDir, current.baseSha).check(current.worktreeDir)
      const subject = current.requirement.replace(/\s+/g, ' ').trim().slice(0, 56)
      await git.commitWorktreeChanges(current.worktreeDir, `feat(${current.pluginName}): ${subject}`, {
        buildArtifacts: pushRules.buildArtifacts,
      })
      const diff = await git.worktreeDiffSummary(current.worktreeDir, current.baseSha, {
        buildArtifacts: pushRules.buildArtifacts,
      })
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
      const pushRules = loadPushRules(current.worktreeDir)
      const diff = await git.worktreeDiffSummary(current.worktreeDir, current.baseSha, {
        buildArtifacts: pushRules.buildArtifacts,
      })
      const prompt = buildReviewPrompt({
        plannedVersion: current.plannedVersion,
        pluginName: current.pluginName,
        requirement: current.requirement,
        plan: current.planData,
        diffSummary: diff,
        tier: current.tier || 'T1',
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
      // Fail closed: require explicit boolean approved === true, plus full file coverage whenever files changed.
      const parsed = parseStageJson(res.text, null)
      const filesReviewed = Array.isArray(parsed?.filesReviewed)
        ? [...new Set(parsed.filesReviewed.map(String).map(s => s.trim()).filter(Boolean))]
        : null
      const missingCoverage = diff.filesChanged.length > 0
        ? (!filesReviewed
          ? diff.filesChanged
          : diff.filesChanged.filter(f => !filesReviewed.includes(f)))
        : []
      const approved = parsed !== null && parsed.approved === true && missingCoverage.length === 0
      const findings = Array.isArray(parsed?.findings) ? parsed.findings.map(String).filter(Boolean) : []
      if (missingCoverage.length > 0) {
        findings.push(`审查未覆盖改动文件：${missingCoverage.slice(0, 6).join(', ')}`)
      }
      const summary = typeof parsed?.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : (approved ? '独立审查通过。' : '审查输出缺少有效通过结论，请人工核对或补充说明。')
      if (approved) {
        return applyEvent(current, {
          type: 'REVIEW_PASS',
          model: formatModel(res.modelConfirmed || modelSelection),
          sessionRef: res.sessionRef,
          summary,
          details: { approved: true, findings: [], filesChanged: diff.filesChanged, filesReviewed: filesReviewed || diff.filesChanged },
        })
      }
      const rejectReason = findings.length ? findings.join('；') : summary
      return applyEvent(current, {
        type: 'REVIEW_REJECT',
        model: formatModel(res.modelConfirmed || modelSelection),
        sessionRef: res.sessionRef,
        reason: rejectReason,
        details: { approved: false, findings: findings.length ? findings : [rejectReason], filesChanged: diff.filesChanged, filesReviewed: filesReviewed || [] },
      })
    }

    if (run.stage === 'verify') {
      const current = await ensureWorktree(config, run)
      const pushRules = loadPushRules(current.worktreeDir)
      worktreePolicy(current.worktreeDir, current.baseSha).check(current.worktreeDir)
      const preCommitRes = await git.commitWorktreeChanges(
        current.worktreeDir,
        'chore(chronos): commit pending changes before verification',
        { buildArtifacts: pushRules.buildArtifacts },
      )

      const verRes = applyPlannedVersion(current.worktreeDir, current.plannedVersion, {
        versionFiles: pushRules.versionFiles,
      })
      const rollbackVersionFiles = async () => {
        if (verRes.filesUpdated.length && typeof git.restoreWorktreePaths === 'function') {
          await git.restoreWorktreePaths(current.worktreeDir, verRes.filesUpdated)
        }
      }

      let buildRes = null
      if (pushRules.buildCommand) {
        buildRes = await runDeclaredBuild(current.worktreeDir, pushRules.buildCommand, { signal })
        if (!buildRes.ok) {
          await rollbackVersionFiles()
          return applyEvent(current, {
            type: 'VERIFY_FAIL',
            model: 'build',
            durationMs: buildRes.durationMs,
            reason: buildRes.summary,
            details: {
              version: current.plannedVersion,
              exitCode: buildRes.exitCode,
              outputTail: buildRes.outputTail,
            },
          })
        }
      }

      const scan = await scanWorktreeForDelivery(current.worktreeDir, current.baseSha, pushRules)
      if (!scan.ok) {
        await rollbackVersionFiles()
        return applyEvent(current, {
          type: 'STAGE_ERROR',
          model: 'safe-push scan',
          reason: `安全扫描阻断：${scan.blockers.slice(0, 3).map(b => `${b.file}:${b.line} ${b.message}`).join('；')}`,
          details: {
            code: 'SAFETY_SCAN_BLOCKED',
            blockers: scan.blockers,
            warnings: scan.warnings,
            skippedNonCore: preCommitRes?.skippedNonCore || [],
          },
        })
      }

      const useLayered = typeof verifier.runLayeredVerification === 'function'
      const check = useLayered
        ? await verifier.runLayeredVerification({
          worktreeDir: current.worktreeDir,
          dshDevCommand: config.dshDevCommand,
          tier: current.tier || 'T1',
          pushRules,
          signal,
        })
        : await verifier.runPluginVerification({
          worktreeDir: current.worktreeDir,
          dshDevCommand: config.dshDevCommand,
          signal,
        })

      const layerMeta = check.layers
        ? {
          l1: check.layers.l1?.ok ?? null,
          l2: check.layers.l2?.ok ?? null,
          l3: check.layers.l3 ? check.layers.l3.ok : 'skipped',
        }
        : null

      if (check.ok) {
        const releaseCommitRes = await git.commitWorktreeChanges(
          current.worktreeDir,
          verRes.changed
            ? `chore(release): bump version to ${current.plannedVersion}`
            : 'chore(chronos): commit build artifacts before delivery',
          { buildArtifacts: pushRules.buildArtifacts },
        )
        const skippedNonCore = [...new Set([
          ...(preCommitRes?.skippedNonCore || []),
          ...(releaseCommitRes?.skippedNonCore || []),
        ])]
        return applyEvent(current, {
          type: 'VERIFY_PASS',
          model: useLayered ? 'L1+L2+L3' : 'dsh-dev test',
          durationMs: check.durationMs,
          summary: check.summary,
          details: {
            version: current.plannedVersion,
            versionFilesUpdated: verRes.filesUpdated,
            exitCode: check.exitCode,
            outputTail: check.outputTail,
            layers: layerMeta,
            safetyWarnings: scan.warnings,
            skippedNonCore,
          },
        })
      }
      await rollbackVersionFiles()
      if (check.code && !['VERIFY_FAILED', 'L1_STATIC_FAILED'].includes(check.code)) {
        return applyEvent(current, {
          type: 'STAGE_ERROR',
          model: 'dsh-dev test',
          reason: check.summary,
          details: {
            code: check.code,
            version: current.plannedVersion,
            exitCode: check.exitCode,
            outputTail: check.outputTail,
            layers: layerMeta,
          },
        })
      }
      return applyEvent(current, {
        type: 'VERIFY_FAIL',
        model: useLayered ? 'L1+L2+L3' : 'dsh-dev test',
        durationMs: check.durationMs,
        reason: check.summary,
        details: {
          code: check.code,
          version: current.plannedVersion,
          exitCode: check.exitCode,
          outputTail: check.outputTail,
          layers: layerMeta,
          safetyWarnings: scan.warnings,
        },
      })
    }

    if (run.stage === 'deliver') {
      const current = await ensureWorktree(config, run)
      const pushRules = loadPushRules(current.worktreeDir)
      const finalScan = await scanWorktreeForDelivery(current.worktreeDir, current.baseSha, pushRules)
      if (!finalScan.ok) {
        return applyEvent(current, {
          type: 'DELIVER_BLOCKED',
          reason: `安全扫描阻断：${finalScan.blockers.slice(0, 3).map(b => `${b.file}:${b.line} ${b.message}`).join('；')}`,
          details: { code: 'SAFETY_SCAN_BLOCKED', blockers: finalScan.blockers },
        })
      }

      const needsPushApproval = current.hasRemote && !current.pushApproved && (
        config.pushPolicy === 'manual' || (config.pushPolicy === 'confirm-t2' && current.tier === 'T2')
      )
      if (needsPushApproval) {
        return applyEvent(current, {
          type: 'DELIVER_BLOCKED',
          reason: `当前推送策略（${config.pushPolicy}）要求人工确认后才推送远端 ${current.remote}/${current.baseBranch}。`,
          details: { code: 'AWAIT_PUSH_CONFIRM' },
        })
      }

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
        pushRemote: current.hasRemote,
        buildArtifacts: pushRules.buildArtifacts,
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

  async function runPreflightGuards(plugin, { enforceCleanAndSync = true } = {}) {
    if (typeof git.checkDailyEnvIsolation === 'function') {
      const iso = git.checkDailyEnvIsolation(plugin.path)
      if (!iso.isolated) {
        throw taggedError(`日常 DSH 环境存在源码软链/路径关联，已拒绝启动：${iso.conflicts.slice(0, 2).join('；')}`, 409)
      }
    }
    const info = await git.inspectRepo(plugin.path, plugin.remote, plugin.baseBranch, { fetchRemote: enforceCleanAndSync })
    if (enforceCleanAndSync && info.behind > 0) {
      throw taggedError(`远端 ${plugin.remote}/${plugin.baseBranch} 领先本地 ${info.behind} 个提交，请先同步后再启动流水线。`, 409)
    }
    if (enforceCleanAndSync && info.currentBranch === plugin.baseBranch && !info.clean) {
      throw taggedError(`插件主检出目录有未提交改动，请先提交或清理后再启动。`, 409)
    }
    return info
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
      const info = await runPreflightGuards(plugin, { enforceCleanAndSync: true })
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

  async function startExisting({ pluginId, requirement, versionBump = 'patch', tier }) {
    const cleanReq = String(requirement || '').trim()
    if (!cleanReq) throw taggedError('请输入需求描述。', 400)
    const config = getConfig()
    const plugin = config.plugins.find(p => p.id === pluginId)
    if (!plugin) throw taggedError(`未找到已登记的插件：${pluginId}`, 404)

    const busy = Boolean(state.activeRunForPlugin(plugin.id) || activeControllers.has(plugin.id) || startingPlugins.has(plugin.id))
    if (!busy) startingPlugins.add(plugin.id)
    try {
      const info = await runPreflightGuards(plugin, { enforceCleanAndSync: !busy })
      assertActive()
      const runId = `run-${randomUUID().slice(0, 8)}`
      const run = createRunRecord({
        id: runId,
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginPath: plugin.path,
        mode: 'existing',
        tier: inferTaskTier({ mode: 'existing', tier }),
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

  async function startNewPlugin({ name, path, template = 'backend', requirement, tier }) {
    assertActive()
    const cleanName = String(name || '').trim()
    const cleanPath = String(path || '').trim()
    const cleanReq = String(requirement || '').trim()
    if (!isPluginName(cleanName)) throw taggedError('插件名格式无效（仅支持小写字母、数字、点、短横线或 @scope/name）。', 400)
    if (!isSafeLocalPath(cleanPath)) throw taggedError('目标目录必须是合法的本地绝对路径。', 400)
    if (template !== 'backend' && template !== 'ui-light' && template !== 'with-ui') {
      throw taggedError('请选择纯后台或带界面骨架。', 400)
    }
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
        tier: inferTaskTier({ mode: 'new', tier }),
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

  function manualContinue({ runId, acknowledgeSkipReview = false, approvePush = false }) {
    const run = state.getRun(runId)
    if (!run) throw taggedError('未找到对应的流水线任务。', 404)
    try {
      const updated = applyEvent(run, {
        type: 'MANUAL_CONTINUE',
        acknowledgeSkipReview: Boolean(acknowledgeSkipReview),
        approvePush: Boolean(approvePush),
      })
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
    get stopped() { return stopped },
    startExisting,
    startNewPlugin,
    retryWithInstruction,
    manualContinue,
    cancelRun,
    waitIdle,
    stop,
  }
}
