import { Chronos } from './chronos.js'
import { normalizeConfig } from './config.js'
import { GitHub, resolveToken } from './github.js'
import { Git } from './git.js'
import { JobQueue } from './queue.js'
import { runSession, runTests } from './session.js'
import { StateStore } from './state.js'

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
  let config
  try {
    config = normalizeConfig(plain(rawConfig))
  } catch (err) {
    logger.error(`[chronos] invalid config: ${err.message}`)
    return
  }
  if (!config.repos.length) {
    logger.info('[chronos] no repos configured; idle')
    return
  }

  ctx.effect(() => {
    let chronos = null
    let stopped = false
    ;(async () => {
      const token = await resolveToken(config.githubToken)
      if (stopped) return
      const queue = new JobQueue({
        concurrency: config.concurrency,
        onError: (err, key) => logger.error(`[chronos] job ${key} failed: ${err && err.stack || err}`),
      })
      chronos = new Chronos({
        config,
        github: new GitHub({ token, apiUrl: config.githubApiUrl }),
        git: new Git(),
        state: new StateStore(config.storageDir),
        queue,
        runSession,
        runTests,
        logger,
      })
      await chronos.start()
      logger.info(`[chronos] watching ${config.repos.map((r) => r.repo).join(', ')}`)
    })().catch((err) => logger.error(`[chronos] start failed: ${err && err.message || err}`))
    return () => {
      stopped = true
      if (chronos) chronos.stop()
    }
  }, 'dk-dsh-chronos: issue watcher')
}
