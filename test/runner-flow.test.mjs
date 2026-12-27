import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPipelineRunner } from '../lib/runner.js'
import { StateStore } from '../lib/state.js'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function makeFixture(root, name, { withRemote = true, version = '0.2.0' } = {}) {
  const repoDir = join(root, name)
  const remoteDir = join(root, `${name}.git`)
  mkdirSync(repoDir, { recursive: true })
  git(repoDir, 'init', '-b', 'main')
  writeFileSync(join(repoDir, 'package.json'), `${JSON.stringify({ name, version, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`)
  writeFileSync(join(repoDir, 'package-lock.json'), `${JSON.stringify({ name, version, lockfileVersion: 3, packages: { '': { name, version } } }, null, 2)}\n`)
  writeFileSync(join(repoDir, 'index.js'), 'export const v = 1\n')
  git(repoDir, 'add', '-A')
  git(repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'init')
  if (withRemote) {
    git(root, 'init', '--bare', '-b', 'main', remoteDir)
    git(repoDir, 'remote', 'add', 'origin', remoteDir)
    git(repoDir, 'push', '-u', 'origin', 'main')
  }
  return { repoDir, remoteDir }
}

test('runner executes review rework, single version bump, verify, deliver, and serial queueing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-runner-'))
  try {
    const p1 = makeFixture(root, 'dk-plugin-a', { version: '0.2.0' })
    const storageDir = join(root, 'storage')
    const worktreeRoot = join(root, 'worktrees')
    const state = new StateStore(storageDir)
    const config = {
      plugins: [{ id: 'dk-plugin-a', name: 'dk-plugin-a', path: p1.repoDir, remote: 'origin', baseBranch: 'main' }],
      defaultModel: { provider: 'deepseek', model: 'deepseek-reasoner' },
      stageModels: {},
      maxRework: 2,
      executionPreset: 'standard',
      dshDevCommand: '/usr/bin/true',
      managementAccess: 'local',
      storageDir,
      worktreeRoot,
    }

    let reviewCalls = 0
    let verifyCalls = 0
    const runner = createPipelineRunner({
      configProvider: () => config,
      state,
      hostSession: {
        async runStage({ cwd, role, prompt }) {
          if (role === 'readonly' && prompt.includes('【规划】')) {
            return { sessionRef: 's-plan', text: '```json\n{"summary":"计划完成","filesToChange":["index.js"],"checklist":["ok"]}\n```', modelConfirmed: config.defaultModel }
          }
          if (role === 'writer') {
            writeFileSync(join(cwd, 'index.js'), `export const v = ${reviewCalls === 0 ? 2 : 3}\n`)
            return { sessionRef: 's-impl', text: '```json\n{"summary":"实现完成","testsSummary":"pass","changedFiles":["index.js"]}\n```', modelConfirmed: config.defaultModel }
          }
          reviewCalls += 1
          if (reviewCalls === 1) {
            return { sessionRef: 's-rev-1', text: '```json\n{"approved":false,"summary":"需补保护","findings":["missing guard"]}\n```', modelConfirmed: config.defaultModel }
          }
          return { sessionRef: 's-rev-2', text: '```json\n{"approved":true,"summary":"审查通过","findings":[]}\n```', modelConfirmed: config.defaultModel }
        },
      },
      verifier: {
        async runPluginVerification({ worktreeDir }) {
          verifyCalls += 1
          const pkg = JSON.parse(readFileSync(join(worktreeDir, 'package.json'), 'utf8'))
          return { ok: true, exitCode: 0, durationMs: 50, outputTail: `PASS ${pkg.version}`, summary: `PASS ${pkg.version}` }
        },
      },
    })

    const [first, second] = await Promise.all([
      runner.startExisting({ pluginId: 'dk-plugin-a', requirement: 'First\nchange', versionBump: 'patch' }),
      runner.startExisting({ pluginId: 'dk-plugin-a', requirement: 'Second change', versionBump: 'patch' }),
    ])
    assert.equal(first.status, 'running')
    assert.equal(second.status, 'queued')

    await runner.waitIdle()
    const doneFirst = state.getRun(first.id)
    const doneSecond = state.getRun(second.id)
    assert.equal(doneFirst.status, 'completed')
    assert.equal(doneFirst.reworkCount, 1)
    assert.equal(doneFirst.deliveredTag, 'v0.2.1')
    assert.equal(doneFirst.pushedRemote, true)
    assert.ok(doneFirst.artifacts.implement.details.filesChanged.includes('index.js'))

    // Second run was auto-promoted after first completed and bumped to 0.2.2!
    assert.equal(doneSecond.status, 'completed')
    assert.equal(doneSecond.baseVersion, '0.2.1')
    assert.equal(doneSecond.plannedVersion, '0.2.2')
    assert.equal(doneSecond.deliveredTag, 'v0.2.2')
    assert.ok(verifyCalls >= 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runner pauses at max rework, recovers via retryWithInstruction and manualContinue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-pause-'))
  try {
    const p1 = makeFixture(root, 'dk-plugin-b', { withRemote: false, version: '0.1.0' })
    const state = new StateStore(join(root, 'storage'))
    const config = {
      plugins: [{ id: 'dk-plugin-b', name: 'dk-plugin-b', path: p1.repoDir, remote: 'origin', baseBranch: 'main' }],
      defaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
      stageModels: {},
      maxRework: 1,
      executionPreset: 'standard',
      dshDevCommand: '/usr/bin/true',
      managementAccess: 'local',
      storageDir: join(root, 'storage'),
      worktreeRoot: join(root, 'worktrees'),
    }

    let shouldPassVerify = false
    let verifyCount = 0
    const runner = createPipelineRunner({
      configProvider: () => config,
      state,
      hostSession: {
        async runStage({ cwd, role, prompt }) {
          if (role === 'readonly' && prompt.includes('【规划】')) {
            return { sessionRef: 'p', text: '```json\n{"summary":"ok","filesToChange":[],"checklist":[]}\n```', modelConfirmed: config.defaultModel }
          }
          if (role === 'writer') {
            writeFileSync(join(cwd, 'extra.js'), 'export const x = 1\n')
            return { sessionRef: 'w', text: '```json\n{"summary":"ok","testsSummary":"ok","changedFiles":["extra.js"]}\n```', modelConfirmed: config.defaultModel }
          }
          return { sessionRef: 'r', text: '```json\n{"approved":true,"summary":"ok","findings":[]}\n```', modelConfirmed: config.defaultModel }
        },
      },
      verifier: {
        async runPluginVerification() {
          verifyCount += 1
          return shouldPassVerify
            ? { ok: true, exitCode: 0, durationMs: 20, outputTail: 'PASS', summary: 'PASS' }
            : { ok: false, exitCode: 1, durationMs: 20, outputTail: 'ERR', summary: 'missing export' }
        },
      },
    })

    const run = await runner.startExisting({ pluginId: 'dk-plugin-b', requirement: 'Add extra', versionBump: 'patch' })
    await runner.waitIdle()
    const paused = state.getRun(run.id)
    assert.equal(paused.status, 'paused')
    assert.equal(paused.stage, 'verify')
    assert.equal(paused.reworkCount, 1)

    // Retry with instruction while still failing pauses immediately (keeps cap at 1).
    runner.retryWithInstruction({ runId: run.id, instruction: 'check exports' })
    await runner.waitIdle()
    const pausedAgain = state.getRun(run.id)
    assert.equal(pausedAgain.status, 'paused')
    assert.equal(pausedAgain.reworkCount, 1)

    // Manual continue commits uncommitted manual edits, forces verify, and delivers them to main.
    writeFileSync(join(pausedAgain.worktreeDir, 'manual-fix.js'), 'export const manual = true\n')
    shouldPassVerify = true
    const beforeVerify = verifyCount
    runner.manualContinue({ runId: run.id })
    await runner.waitIdle()
    const finished = state.getRun(run.id)
    assert.equal(finished.status, 'completed')
    assert.equal(finished.pushedRemote, false)
    assert.equal(verifyCount, beforeVerify + 1)
    assert.equal(readFileSync(join(p1.repoDir, 'manual-fix.js'), 'utf8'), 'export const manual = true\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('verifier environment errors pause immediately without consuming rework budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-env-'))
  try {
    const p1 = makeFixture(root, 'dk-plugin-env', { withRemote: false, version: '0.1.0' })
    const state = new StateStore(join(root, 'storage'))
    const config = {
      plugins: [{ id: 'dk-plugin-env', name: 'dk-plugin-env', path: p1.repoDir, remote: 'origin', baseBranch: 'main' }],
      defaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
      stageModels: {},
      maxRework: 2,
      executionPreset: 'standard',
      dshDevCommand: '/nonexistent/dsh-dev',
      managementAccess: 'local',
      storageDir: join(root, 'storage'),
      worktreeRoot: join(root, 'worktrees'),
    }
    const runner = createPipelineRunner({
      configProvider: () => config,
      state,
      hostSession: {
        async runStage({ cwd, role, prompt }) {
          if (role === 'readonly' && prompt.includes('【规划】')) {
            return { sessionRef: 'p', text: '```json\n{"summary":"ok","filesToChange":[],"checklist":[]}\n```', modelConfirmed: config.defaultModel }
          }
          if (role === 'writer') {
            writeFileSync(join(cwd, 'newfile.js'), 'export const created = 1\n')
            return { sessionRef: 'w', text: '```json\n{"summary":"ok","testsSummary":"ok","changedFiles":["newfile.js"]}\n```', modelConfirmed: config.defaultModel }
          }
          return { sessionRef: 'r', text: '```json\n{"approved":true,"summary":"ok","findings":[]}\n```', modelConfirmed: config.defaultModel }
        },
      },
      verifier: {
        async runPluginVerification() {
          return { ok: false, code: 'VERIFIER_MISSING', exitCode: -1, durationMs: 5, outputTail: 'missing', summary: '隔离验收工具不可用。' }
        },
      },
    })
    const run = await runner.startExisting({ pluginId: 'dk-plugin-env', requirement: 'Add newfile', versionBump: 'patch' })
    await runner.waitIdle()
    const paused = state.getRun(run.id)
    assert.equal(paused.status, 'paused')
    assert.equal(paused.stage, 'verify')
    assert.equal(paused.reworkCount, 0)
    // Newly created file must appear in implement diff summary after commit-before-diff fix.
    assert.ok(paused.artifacts.implement.details.filesChanged.includes('newfile.js'))
    assert.match(paused.artifacts.implement.details.diffExcerpt, /newfile\.js/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('new plugin scaffolds, runs local loop to v0.1.0, and interrupted runs pause on boot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-new-'))
  try {
    const targetDir = join(root, 'dk-dsh-fresh')
    const storageDir = join(root, 'storage')
    const state = new StateStore(storageDir)
    const config = {
      plugins: [],
      defaultModel: { provider: 'deepseek', model: 'deepseek-reasoner' },
      stageModels: {},
      maxRework: 2,
      executionPreset: 'standard',
      dshDevCommand: '/usr/bin/true',
      managementAccess: 'local',
      storageDir,
      worktreeRoot: join(root, 'worktrees'),
    }

    const runner = createPipelineRunner({
      configProvider: () => config,
      state,
      hostSession: {
        async runStage({ cwd, role, prompt }) {
          if (role === 'readonly' && prompt.includes('【规划】')) {
            return { sessionRef: 'p', text: '```json\n{"summary":"ok","filesToChange":["lib/index.js"],"checklist":["works"]}\n```', modelConfirmed: config.defaultModel }
          }
          if (role === 'writer') {
            writeFileSync(join(cwd, 'lib', 'feature.js'), 'export const fresh = true\n')
            return { sessionRef: 'w', text: '```json\n{"summary":"ok","testsSummary":"pass","changedFiles":["lib/feature.js"]}\n```', modelConfirmed: config.defaultModel }
          }
          return { sessionRef: 'r', text: '```json\n{"approved":true,"summary":"ok","findings":[]}\n```', modelConfirmed: config.defaultModel }
        },
      },
      verifier: {
        async runPluginVerification() {
          return { ok: true, exitCode: 0, durationMs: 30, outputTail: 'PASS', summary: 'PASS' }
        },
      },
    })

    const created = await runner.startNewPlugin({ name: 'dk-dsh-fresh', path: targetDir, template: 'backend', requirement: 'Fresh plugin' })
    await runner.waitIdle()
    const done = state.getRun(created.id)
    assert.equal(done.status, 'completed')
    assert.equal(done.deliveredTag, 'v0.1.0')
    assert.equal(done.pushedRemote, false)
    // Main plugin directory MUST survive delivery and contain the implemented file on main!
    assert.equal(existsSync(targetDir), true)
    assert.equal(readFileSync(join(targetDir, 'lib', 'feature.js'), 'utf8'), 'export const fresh = true\n')
    assert.equal(git(targetDir, 'rev-parse', 'refs/tags/v0.1.0^{commit}'), done.deliveredCommit)
    assert.equal(existsSync(done.worktreeDir), false)

    // Simulate interrupted run left in running state across restart.
    state.upsertRun({ ...done, id: 'run-stale', status: 'running', stage: 'implement' })
    const reloaded = new StateStore(storageDir)
    assert.equal(reloaded.markInterruptedOnBoot(), 1)
    assert.equal(reloaded.getRun('run-stale').status, 'paused')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
