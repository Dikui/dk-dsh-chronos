import { existsSync } from 'node:fs'
import { normalizeConfig } from './config.js'
import { PanelError, registerManagement } from './management.js'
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
  const statusSource = () => ({ config, configError, watcher: watcher() })
  // A single failed issue from the repository page: only the recorded CLI
  // session is resumed, never a silent new one. Issues without a resumable
  // session stay reachable through the issue-comment /retry channel.
  const retryIssue = async ({ repo: name, number, revision, note }) => {
    const engine = watcher().engine
    if (!engine || engine.stopped) throw new PanelError(503, 'Watcher is not running.')
    const repoCfg = config?.repos.find(r => r.repo === name)
    if (!repoCfg) throw new PanelError(404, 'Repository not found.')
    if (!repoCfg.enabled) throw new PanelError(409, 'This repository is paused.')
    const rec = engine.state.getIssue(name, number)
    if (!rec) throw new PanelError(404, 'Issue not found.')
    if (rec.sessionBackend && rec.sessionBackend !== 'cli') throw new PanelError(409, 'This issue was not processed by the CLI session backend.')
    if (!rec.sessionId) throw new PanelError(409, 'This issue has no resumable session; comment /retry on the issue instead.')
    // A recreated worktree would silently start a new session; refuse instead.
    if (!rec.worktree || !existsSync(rec.worktree)) throw new PanelError(409, 'The original worktree is gone; comment /retry on the issue instead.')
    try {
      return await engine.reviewAction(repoCfg, { number, action: 'retry', revision, note }, 'local')
    } catch (err) {
      if (err?.status) throw new PanelError(err.status, err.message)
      throw new PanelError(503, 'Could not verify the current review.')
    }
  }
  registerManagement(ctx, () => buildStatus(statusSource()), (repo, page) => buildIssuePage(statusSource(), repo, page), retryIssue)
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
  if (enabled) watcher = registerWatcher(ctx, config, logger)
  registerReviews(ctx, config, watcher)
  if (!enabled) logger.info('[chronos] no enabled repositories; idle')
}
