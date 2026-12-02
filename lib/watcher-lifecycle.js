import { resolve } from 'node:path'
import { Chronos } from './chronos.js'
import { Git } from './git.js'
import { GitHub, resolveToken } from './github.js'
import { JobQueue } from './queue.js'
import { runSession, runTests } from './session.js'
import { StateStore } from './state.js'

// StateStore caches its file in memory. On a config reload the next watcher
// must not even open it until the disposed watcher's last job has finished.
const owners = new Map()

async function createWatcher(config, logger) {
  const token = await resolveToken(config.githubToken)
  const queue = new JobQueue({
    concurrency: config.concurrency,
    onError: (err, key) => logger.error(`[chronos] job ${key} failed: ${err?.stack || err}`),
  })
  return new Chronos({ config, github: new GitHub({ token, apiUrl: config.githubApiUrl }),
    git: new Git(), state: new StateStore(config.storageDir), queue, runSession, runTests, logger })
}

export function registerWatcher(ctx, config, logger, create = createWatcher) {
  ctx.effect(() => {
    const key = resolve(config.storageDir)
    const previous = owners.get(key)
    let release
    const ownership = new Promise((done) => { release = done })
    owners.set(key, ownership)
    let watcher, stopped = false
    const started = (async () => {
      await previous
      if (stopped) return
      watcher = await create(config, logger)
      if (stopped) return
      await watcher.start()
      if (!stopped) logger.info(`[chronos] watching ${config.repos.filter(r => r.enabled).map(r => r.repo).join(', ')}`)
    })().catch((err) => logger.error(`[chronos] start failed: ${err.message}`))

    return () => {
      stopped = true
      // Signal synchronously, but do not block a user's config save on a DSH
      // job. Only the replacement watcher waits for the handover.
      Promise.allSettled([started, watcher?.stop()]).then(() => {
        if (owners.get(key) === ownership) owners.delete(key)
        release()
      })
    }
  }, 'dk-dsh-chronos: issue watcher')
}
