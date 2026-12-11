import { registerAnalysisWorkspace } from './analysis-workspace.js'
import { registerBoundInstruction } from './bound-approval.js'
import { normalizeConfig } from './config.js'
import { issueSessionWorking } from './host-session.js'
import { createRepositoryIssueAction } from './issue-actions.js'
import { registerIssueSessionHistory } from './issue-session-history.js'
import { registerManagement, savedDecisionConfig } from './management.js'
import { createPstackHostSession } from './pstack-host-session.js'
import { pstackHostStatus } from './pstack-host-backend.js'
import { registerReviews } from './reviews.js'
import { buildIssuePage, buildStatus } from './status.js'
import { registerWatcher } from './watcher-lifecycle.js'

export { Config } from './schema.js'
export { Chronos } from './chronos.js'

export const name = 'dk-dsh-chronos'
export const inject = []

/** Volatile/boxed config values from the host unwrap to plain JSON. */
function plain(raw) {
  try { return JSON.parse(JSON.stringify(raw || {})) } catch { return {} }
}

function makeLogger(ctx) {
  const l = typeof ctx.logger === 'function' ? ctx.logger('chronos') : ctx.logger
  const pick = (lvl) => (l && typeof l[lvl] === 'function' ? l[lvl].bind(l) : console[lvl === 'info' ? 'log' : lvl].bind(console))
  return { info: pick('info'), warn: pick('warn'), error: pick('error') }
}

export function apply(ctx, rawConfig) {
  const logger = makeLogger(ctx)
  let config = null
  let configError = ''
  let watcher = () => ({ phase: 'stopped', error: '', startedAt: null, engine: undefined })
  // Status is observational: the list response still works when the watcher
  // never started, and a broken status probe cannot take settings offline.
  const isSessionWorking = rec => issueSessionWorking(ctx, rec)
  const statusSource = () => ({ config, configError, watcher: watcher(), isSessionWorking })
  const issueAction = createRepositoryIssueAction(statusSource)
  const pstackHostSession = createPstackHostSession(ctx)
  registerManagement(ctx, () => buildStatus(statusSource()), (...args) => buildIssuePage(statusSource(), ...args), issueAction,
    (config, { presetId }) => pstackHostStatus(pstackHostSession, config, presetId))
  registerBoundInstruction(ctx, statusSource, issueAction)
  registerIssueSessionHistory(ctx, statusSource)
  registerAnalysisWorkspace(ctx, statusSource)
  try {
    config = normalizeConfig(plain(rawConfig))
  } catch (err) {
    configError = 'Invalid plugin configuration. Check the plugin settings file.'
    logger.error(`[chronos] invalid config: ${err.message}`)
    return
  }
  for (const repo of config.repos) if (!repo.modelSelection) {
    logger.warn(`[chronos] ${repo.repo}: 未指定有效处理模型；请在仓库设置中选择，当前不会运行。`)
  }
  const enabled = config.repos.some(r => r.enabled)
  const entry = ctx.fiber.entry
  if (enabled) watcher = registerWatcher(ctx, config, logger, undefined, pstackHostSession, () => savedDecisionConfig(entry))
  registerReviews(ctx, config, watcher, isSessionWorking)
  if (!enabled) logger.info('[chronos] no enabled repositories; idle')
}
