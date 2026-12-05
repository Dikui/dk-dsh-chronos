import { normalizeConfig } from './config.js'
import { registerManagement } from './management.js'
import { registerReviews } from './reviews.js'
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
  registerManagement(ctx)
  let config
  try {
    config = normalizeConfig(plain(rawConfig))
  } catch (err) {
    logger.error(`[chronos] invalid config: ${err.message}`)
    return
  }
  for (const repo of config.repos) if (!repo.modelSelection) {
    logger.warn(`[chronos] ${repo.repo}: 未指定有效处理模型；请在仓库设置中选择，当前不会运行。`)
  }
  const enabled = config.repos.some(r => r.enabled)
  const watcher = enabled ? registerWatcher(ctx, config, logger) : () => undefined
  registerReviews(ctx, config, watcher)
  if (!enabled) logger.info('[chronos] no enabled repositories; idle')
}
