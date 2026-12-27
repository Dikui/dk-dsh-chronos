import { isDeepStrictEqual } from 'node:util'
import { registerPipelineApi } from './api.js'
import { normalizeConfig } from './config.js'
import { createHostSessionRunner } from './host-session.js'
import { createPipelineRunner } from './runner.js'
import { StateStore } from './state.js'

export { Config } from './schema.js'
export { normalizeConfig } from './config.js'

export const name = 'dk-dsh-chronos'
export const inject = []

function unwrap(raw) {
  try { return JSON.parse(JSON.stringify(raw || {})) } catch { return {} }
}

function makeLogger(ctx) {
  const l = typeof ctx?.logger === 'function' ? ctx.logger('chronos') : ctx?.logger
  const pick = lvl => (l && typeof l[lvl] === 'function' ? l[lvl].bind(l) : console[lvl === 'info' ? 'log' : lvl].bind(console))
  return { info: pick('info'), warn: pick('warn'), error: pick('error') }
}

export function apply(ctx, rawConfig) {
  const logger = makeLogger(ctx)
  const entry = ctx.fiber?.entry

  const readConfig = () => {
    const live = entry?.options?.config ?? rawConfig
    return normalizeConfig(unwrap(live))
  }

  let initialConfig
  try {
    initialConfig = readConfig()
  } catch (err) {
    logger.error(`[chronos] invalid config: ${err.message}`)
    initialConfig = normalizeConfig({})
  }

  const state = new StateStore(initialConfig.storageDir)
  const interrupted = state.markInterruptedOnBoot()
  if (interrupted > 0) {
    logger.info(`[chronos] paused ${interrupted} interrupted run(s) from previous session`)
  }

  const hostSession = createHostSessionRunner(ctx)
  const runner = createPipelineRunner({
    configProvider: readConfig,
    state,
    hostSession,
    logger,
  })

  // The registry is read from the live entry. Restarting here would leave the
  // pending start-new request holding a disposed runner and a stale StateStore.
  ctx.on?.('internal/update', (config, next) => {
    if (!isDeepStrictEqual({ ...rawConfig, plugins: undefined }, { ...config, plugins: undefined })) {
      return next()
    }
  })
  ctx.effect?.(() => () => runner.stop(), 'chronos.pipeline-runner')
  registerPipelineApi(ctx, { state, runner, hostSession })
  logger.info(`[chronos] DSH plugin pipeline ready (${initialConfig.plugins.length} plugin(s))`)
}
