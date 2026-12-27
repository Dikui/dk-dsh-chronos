import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkOwnerAdmission, handlePipelineAction } from '../lib/api.js'
import { normalizeConfig, resolveStageModel } from '../lib/config.js'
import { isSupportedDshVersion, registerWorktreeTools } from '../lib/host-session.js'
import { apply } from '../lib/index.js'
import { createPipelineRunner } from '../lib/runner.js'
import { Config } from '../lib/schema.js'
import { StateStore } from '../lib/state.js'

test('schema and normalizeConfig reject null managementAccess and resolve stage models', () => {
  assert.throws(() => Config({ managementAccess: null }))
  assert.throws(() => normalizeConfig({ managementAccess: null }))
  assert.equal(normalizeConfig({}).managementAccess, 'local')

  const cfg = normalizeConfig({
    defaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
    stageModels: { review: { provider: 'claude', model: 'claude-sonnet-4' } },
  })
  assert.equal(resolveStageModel(cfg, 'plan').model, 'deepseek-chat')
  assert.equal(resolveStageModel(cfg, 'review').model, 'claude-sonnet-4')
})

test('plugin registration keeps the running pipeline, storage changes restart it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-config-'))
  try {
    const initial = { storageDir: root }
    let update
    apply({
      fiber: { entry: { options: { config: initial } } },
      on(event, handler) { if (event === 'internal/update') update = handler },
      inject() {},
      logger: { info() {} },
    }, Config(initial))
    const plugins = [{ name: 'dk-new', path: join(root, 'new') }]
    let restarts = 0
    const restart = () => { restarts++ }
    update(Config({ ...initial, plugins }), restart)
    assert.equal(restarts, 0)
    update(Config({ storageDir: join(root, 'other'), plugins }), restart)
    assert.equal(restarts, 1)

    const state = new StateStore(root)
    const runner = createPipelineRunner({ state, configProvider: () => normalizeConfig(initial) })
    await runner.stop()
    await assert.rejects(runner.startNewPlugin({ ...plugins[0], requirement: 'new task' }), { status: 409 })
    assert.deepEqual(state.listRuns(), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkOwnerAdmission enforces loopback, CSRF marker, and rejects forwarded headers', () => {
  const peer = { principal: { kind: 'owner' } }
  const makeCtx = (host = '127.0.0.1') => ({
    connection: { allowsRemoteAuthorities: false, browserPeer: peer, admit: () => ({ peer }) },
    webServer: { protocol: 'http:', host, port: 3000 },
  })
  const baseReq = {
    headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'x-dk-chronos': '1' },
    socket: { remoteAddress: '127.0.0.1' },
  }

  assert.equal(checkOwnerAdmission(baseReq, makeCtx(), false), null)
  assert.equal(checkOwnerAdmission({ ...baseReq, headers: { ...baseReq.headers, 'x-dk-chronos': '0' } }, makeCtx(), false), 'CSRF_MARKER_REQUIRED')
  assert.equal(checkOwnerAdmission({ ...baseReq, headers: { ...baseReq.headers, 'x-forwarded-for': '1.2.3.4' } }, makeCtx(), true), 'FORWARDED_HEADERS')
  assert.equal(checkOwnerAdmission({ ...baseReq, socket: { remoteAddress: '203.0.113.5' } }, makeCtx(), false), 'REMOTE_PEER')
  assert.equal(checkOwnerAdmission({ ...baseReq, socket: { remoteAddress: '203.0.113.5' } }, makeCtx(), true), null)
})

test('isSupportedDshVersion allows 0.3.x and 0.4.x while rejecting older versions', () => {
  assert.equal(isSupportedDshVersion('0.3.0-rc.5'), true)
  assert.equal(isSupportedDshVersion('0.4.0-rc.1'), true)
  assert.equal(isSupportedDshVersion('0.4.0-rc.2'), true)
  assert.equal(isSupportedDshVersion('0.4.0'), true)
  assert.equal(isSupportedDshVersion('0.2.2-rc.5'), false)
  assert.equal(isSupportedDshVersion('invalid'), false)
})

test('normalizeConfig validates pushPolicy', () => {
  assert.equal(normalizeConfig({}).pushPolicy, 'auto')
  assert.equal(normalizeConfig({ pushPolicy: 'confirm-t2' }).pushPolicy, 'confirm-t2')
  assert.throws(() => normalizeConfig({ pushPolicy: 'force' }))
})

test('handlePipelineAction handles plugin CRUD, settings revision conflicts, and workspace handoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-api-'))
  try {
    const entry = { options: { config: {} } }
    const editor = {
      async edit(target, fn) {
        target.options.config = fn(target.options.config || {})
      },
    }
    const state = new StateStore(root)
    const deps = {
      entry,
      webCtx: { configEditor: editor },
      state,
      runner: {
        startExisting: async payload => ({ id: 'r1', ...payload }),
        startNewPlugin: async payload => ({ id: 'r2', ...payload }),
        retryWithInstruction: () => { throw Object.assign(new Error('missing'), { status: 404 }) },
        cancelRun: async () => { throw Object.assign(new Error('missing'), { status: 404 }) },
      },
      hostSession: {
        listPresets: async () => [{ id: 'standard', name: 'Standard' }],
        openTakeoverWorkspace: async () => 'ws-1',
      },
    }

    const initial = await handlePipelineAction({ action: 'overview' }, deps)
    const added = await handlePipelineAction({
      action: 'plugin-add',
      revision: initial.revision,
      name: 'dk-demo',
      path: root,
    }, deps)
    assert.equal(added.config.plugins.length, 1)

    await assert.rejects(
      () => handlePipelineAction({ action: 'plugin-add', revision: initial.revision, name: 'dk-stale', path: root }, deps),
      err => err.status === 409 && err.code === 'CONFIG_CONFLICT',
    )

    // start-new passes ui-light template and rolls back plugin config when startNewPlugin fails.
    const seenTemplates = []
    let failNew = false
    const newDeps = {
      ...deps,
      runner: {
        ...deps.runner,
        startNewPlugin: async payload => {
          seenTemplates.push(payload.template)
          if (failNew) throw Object.assign(new Error('boom'), { status: 400 })
          return { id: 'r-new', ...payload }
        },
      },
    }
    const emptyLight = join(root, 'empty-light')
    const lightRes = await handlePipelineAction({
      action: 'start-new',
      revision: added.revision,
      name: 'dk-light',
      path: emptyLight,
      template: 'ui-light',
      requirement: 'light ui',
    }, newDeps)
    assert.equal(seenTemplates[0], 'ui-light')
    assert.equal(lightRes.run.template, 'ui-light')

    const snapAfterLight = await handlePipelineAction({ action: 'overview' }, newDeps)
    failNew = true
    await assert.rejects(
      () => handlePipelineAction({
        action: 'start-new',
        revision: snapAfterLight.revision,
        name: 'dk-rollback',
        path: join(root, 'empty-rollback'),
        template: 'backend',
        requirement: 'should rollback',
      }, newDeps),
      err => err.status === 400 && err.message === 'boom',
    )
    assert.ok(!entry.options.config.plugins.some(p => p.name === 'dk-rollback'))

    // Invalid targetDshVersion must fail with 400.
    await assert.rejects(
      () => handlePipelineAction({ action: 'fleet-sweep', targetDshVersion: '0.4.0; rm -rf /', runL2: false }, newDeps),
      err => err.status === 400,
    )

    // Re-read current revision after start-new added dk-light.
    const afterNew = await handlePipelineAction({ action: 'overview' }, deps)
    await handlePipelineAction({ action: 'plugin-remove', revision: afterNew.revision, id: 'dk-light' }, deps)
    const afterRemoveLight = await handlePipelineAction({ action: 'overview' }, deps)
    added.revision = afterRemoveLight.revision

    // start-new on non-empty directory or duplicate name must fail with 4xx without polluting config.
    writeFileSync(join(root, 'occupied.txt'), 'x')
    await assert.rejects(
      () => handlePipelineAction({ action: 'start-new', revision: added.revision, name: 'dk-nonempty', path: root, template: 'backend', requirement: 'x' }, deps),
      err => err.status === 400,
    )
    assert.equal(entry.options.config.plugins.length, 1)
    await assert.rejects(
      () => handlePipelineAction({ action: 'start-new', revision: added.revision, name: 'dk-demo', path: join(root, 'empty-new'), template: 'backend', requirement: 'x' }, deps),
      err => err.status === 409,
    )
    await assert.rejects(
      () => handlePipelineAction({ action: 'retry-instruction', runId: 'nope', instruction: 'hi' }, deps),
      err => err.status === 404,
    )
    await assert.rejects(
      () => handlePipelineAction({ action: 'cancel-run', runId: 'nope' }, deps),
      err => err.status === 404,
    )

    const saved = await handlePipelineAction({
      action: 'save-settings',
      revision: added.revision,
      maxRework: 3,
      executionPreset: 'standard',
      pushPolicy: 'confirm-t2',
      defaultModel: { provider: 'deepseek', model: 'deepseek-reasoner' },
      stageModels: { review: { provider: 'claude', model: 'claude-sonnet-4' } },
    }, deps)
    assert.equal(saved.config.maxRework, 3)
    assert.equal(saved.config.pushPolicy, 'confirm-t2')

    const sweepRes = await handlePipelineAction({ action: 'fleet-sweep', targetDshVersion: '0.4.0-rc.1', runL2: false }, deps)
    assert.equal(sweepRes.fleetSweep.summary.total, 1)
    assert.equal(state.getFleetSweep().summary.total, 1)

    const removed = await handlePipelineAction({ action: 'plugin-remove', revision: saved.revision, id: 'dk-demo' }, deps)
    assert.equal(removed.config.plugins.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('registerWorktreeTools jails paths and restricts writes on readonly role', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-jail-'))
  try {
    writeFileSync(join(root, 'hello.txt'), 'hi')
    const makeRegistry = () => {
      const map = new Map()
      return {
        tools: { register: def => map.set(def.name, def) },
        map,
      }
    }

    const ro = makeRegistry()
    const roNames = registerWorktreeTools(ro, { cwd: root, role: 'readonly' })
    assert.ok(!roNames.includes('chronos_write'))
    assert.ok(!roNames.includes('chronos_run_tests'))
    assert.equal(await ro.map.get('chronos_read').execute({ path: 'hello.txt' }), 'hi')
    await assert.rejects(() => ro.map.get('chronos_read').execute({ path: '../secret.txt' }))
    await assert.rejects(() => ro.map.get('chronos_read').execute({ path: '.env' }))
    await assert.rejects(() => ro.map.get('chronos_read').execute({ path: '.git/config' }))

    // chronos_run_check enforces allowlist and refuses dangerous scripts.
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      name: 'dk-check-demo',
      version: '0.1.0',
      scripts: {
        check: 'node -e "process.exit(process.env.npm_package_version === \'0.1.1\' ? 0 : 1)"',
        test: 'node --version',
        deploy: 'npm publish',
        lint: 'git push origin main',
      },
    }))
    const rw = makeRegistry()
    const rwNames = registerWorktreeTools(rw, { cwd: root, role: 'writer', plannedVersion: '0.1.1' })
    assert.ok(rwNames.includes('chronos_write'))
    assert.ok(rwNames.includes('chronos_run_tests'))
    assert.ok(rwNames.includes('chronos_run_check'))

    for (const { parameters } of rw.map.values()) {
      assert.equal(parameters.type, 'object')
      assert.equal(parameters.additionalProperties, false)
      for (const key of parameters.required) assert.ok(Object.hasOwn(parameters.properties, key))
    }
    assert.deepEqual(rw.map.get('chronos_grep').parameters.required, ['pattern'])
    assert.equal(rw.map.get('chronos_glob').parameters.properties.pattern.type, 'string')
    const checkOut = await rw.map.get('chronos_run_check').execute({ script: 'check' })
    assert.match(checkOut, /\[check\] exit 0/)
    await assert.rejects(() => rw.map.get('chronos_run_check').execute({ script: 'deploy' }))
    await assert.rejects(() => rw.map.get('chronos_run_check').execute({ script: 'lint' }))

    const path = 'package.json'
    const original = readFileSync(join(root, path), 'utf8')
    assert.equal(JSON.parse(original).version, '0.1.0')
    await assert.rejects(rw.map.get('chronos_patch').execute({ path, old: '0.1.0', replacement: '0.1.1' }), /version/)
    const changed = original.replace('node --version', 'node --help')
    await assert.rejects(rw.map.get('chronos_write').execute({ path, text: changed }), /scripts/)
    await assert.rejects(rw.map.get('chronos_delete').execute({ path }), /managed/)
    assert.equal(readFileSync(join(root, path), 'utf8'), original)
    writeFileSync(join(root, path), changed)
    await assert.rejects(rw.map.get('chronos_run_tests').execute({}), /base scripts/)
    await assert.rejects(rw.map.get('chronos_run_check').execute({}), /base scripts/)

    // Symlinked root directory (e.g. macOS /tmp -> /private/tmp) must work while staying jailed.
    const linkRoot = `${root}-link`
    symlinkSync(root, linkRoot)
    try {
      const sym = makeRegistry()
      registerWorktreeTools(sym, { cwd: linkRoot, role: 'readonly' })
      assert.equal(await sym.map.get('chronos_read').execute({ path: 'hello.txt' }), 'hi')
      await assert.rejects(() => sym.map.get('chronos_read').execute({ path: '../secret.txt' }))
    } finally {
      rmSync(linkRoot, { force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
