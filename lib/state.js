import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MAX_RUNS = 200

export class StateStore {
  constructor(storageDir) {
    this.storageDir = storageDir
    this.filePath = join(storageDir, 'state.json')
    this.data = this._load()
  }

  _load() {
    if (!existsSync(this.filePath)) return { version: 1, runs: [], fleetSweep: null }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (parsed && Array.isArray(parsed.runs)) {
        return { version: 1, runs: parsed.runs, fleetSweep: parsed.fleetSweep ?? null }
      }
    } catch {
      // Corrupt state falls back cleanly instead of crashing startup.
    }
    return { version: 1, runs: [], fleetSweep: null }
  }

  getFleetSweep() {
    return this.data.fleetSweep ? structuredClone(this.data.fleetSweep) : null
  }

  saveFleetSweep(report) {
    this.data.fleetSweep = report ? structuredClone(report) : null
    this._save()
    return this.getFleetSweep()
  }

  _save() {
    mkdirSync(this.storageDir, { recursive: true })
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
    writeFileSync(tmpPath, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, this.filePath)
  }

  listRuns(pluginId) {
    const runs = pluginId
      ? this.data.runs.filter(r => r.pluginId === pluginId)
      : this.data.runs
    return runs.map(r => structuredClone(r))
  }

  getRun(id) {
    const found = this.data.runs.find(r => r.id === id)
    return found ? structuredClone(found) : null
  }

  upsertRun(run) {
    const idx = this.data.runs.findIndex(r => r.id === run.id)
    const copy = structuredClone(run)
    if (idx >= 0) {
      this.data.runs[idx] = copy
    } else {
      this.data.runs.unshift(copy)
      if (this.data.runs.length > MAX_RUNS) {
        this.data.runs.length = MAX_RUNS
      }
    }
    this._save()
    return structuredClone(copy)
  }

  activeRunForPlugin(pluginId) {
    const found = this.data.runs.find(r => r.pluginId === pluginId && (r.status === 'running' || r.status === 'paused'))
    return found ? structuredClone(found) : null
  }

  queuedRunsForPlugin(pluginId) {
    return this.data.runs
      .filter(r => r.pluginId === pluginId && r.status === 'queued')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .map(r => structuredClone(r))
  }

  markInterruptedOnBoot(now = new Date().toISOString()) {
    let changed = 0
    for (const run of this.data.runs) {
      if (run.status === 'running') {
        run.status = 'paused'
        run.pauseReason = '上次运行因宿主重启中断，请核对后重跑或继续。'
        run.updatedAt = now
        if (run.artifacts?.[run.stage]) {
          run.artifacts[run.stage].status = 'paused'
          run.artifacts[run.stage].summary = run.pauseReason
          run.artifacts[run.stage].finishedAt = now
        }
        run.events = Array.isArray(run.events) ? [...run.events, { type: 'INTERRUPTED', message: run.pauseReason, at: now }].slice(-40) : []
        changed += 1
      }
    }
    if (changed > 0) this._save()
    return changed
  }
}
