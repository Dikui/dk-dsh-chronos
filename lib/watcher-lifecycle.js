import { resolve } from 'node:path'
import { Chronos } from './chronos.js'
import { Git } from './git.js'
import { GitHub, resolveToken } from './github.js'
import { JobQueue } from './queue.js'
import { preflightCliResume, runSession, runTests } from './session.js'
import { assertHostSessionSupported, issueSessionWorking } from './host-session.js'
import { StateStore } from './state.js'

// StateStore caches its file in memory. On a config reload the next watcher
// must not even open it until the disposed watcher's last job has finished.
const owners = new Map()

async function createWatcher(config, logger, ctx, pstackHostSession, readSavedDispatchConfig) {
  // Refuse before credentials, scheduler, and GitHub side effects.
  if (config.sessionBackend === 'host') assertHostSessionSupported()
  const token = await resolveToken(config.githubToken)
  const queue = new JobQueue({
    onError: (err, key) => logger.error(`[chronos] job ${key} failed: ${err?.stack || err}`),
  })
  const preflightResume = (id, cwd) => preflightCliResume(ctx.get('sessionQuery'), id, cwd)
  return new Chronos({ config, profileContext: ctx.get?.('profileContext'), pstackHostSession, github: new GitHub({ token, apiUrl: config.githubApiUrl }),
    git: new Git(), state: new StateStore(config.storageDir), queue, runTests, logger, preflightResume,
    isSessionWorking: rec => issueSessionWorking(ctx, rec), readSavedDispatchConfig,
    isOwnerDispatchSessionWorking: rec => rec.sessionBackend === 'pstack' && !!rec.sessionId &&
      ctx.get('agents')?.get(rec.sessionId)?.status === 'running',
    runSession: opts => runSession({ ...opts, preflightResume }) })
}

export function registerWatcher(ctx, config, logger, create = createWatcher, pstackHostSession, readSavedDispatchConfig) {
  // Publish lifecycle observations without asking management to await startup.
  const status = { phase: 'starting', error: '', startedAt: null, waitingForPrevious: false }
  let live
  ctx.effect(() => {
    status.phase = 'starting'
    status.error = ''
    status.startedAt = null
    const key = resolve(config.storageDir)
    const previous = owners.get(key)
    status.waitingForPrevious = previous !== undefined
    let release
    const ownership = new Promise((done) => { release = done })
    owners.set(key, ownership)
    let watcher, stopped = false
    const started = (async () => {
      await previous
      if (stopped) return
      status.waitingForPrevious = false
      watcher = await create(config, logger, ctx, pstackHostSession, readSavedDispatchConfig)
      if (stopped) return
      await watcher.start()
      if (stopped) return
      live = watcher
      status.phase = 'running'
      status.startedAt = typeof watcher.startedAt === 'string' ? watcher.startedAt : null
      logger.info(`[chronos] watching ${config.repos.filter(r => r.enabled).map(r => r.repo).join(', ')}`)
    })().catch((err) => {
      if (stopped) return
      status.phase = 'error'
      status.error = typeof err?.message === 'string' && err.message ? err.message.slice(0, 500) : 'The watcher failed to start.'
      logger.error(`[chronos] start failed: ${err.message}`)
    })

    return () => {
      stopped = true
      live = undefined
      status.phase = 'stopped'
      status.waitingForPrevious = false
      // Signal synchronously, but do not block a user's config save on a DSH
      // job. Only the replacement watcher waits for the handover.
      Promise.allSettled([started, watcher?.stop()]).then(() => {
        if (owners.get(key) === ownership) owners.delete(key)
        release()
      })
    }
  }, 'dk-dsh-chronos: issue watcher')
  return () => ({ ...status, engine: live })
}
