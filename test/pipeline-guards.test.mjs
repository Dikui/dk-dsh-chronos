import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runFleetSweep, satisfiesSimpleRange } from '../lib/fleet-sweep.js'
import { checkDailyEnvIsolation, commitWorktreeChanges } from '../lib/git.js'
import { buildSafeScriptEnv, isSafeBuildCommand, loadPushRules } from '../lib/push-rules.js'
import { scanWorktreeForDelivery } from '../lib/safety-scan.js'
import { scaffoldPlugin } from '../lib/scaffold.js'
import { runHeadlessSmoke, runStaticAndPackChecks } from '../lib/smoke.js'
import { applyPlannedVersion } from '../lib/version.js'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

test('loadPushRules parses version files, build command, artifacts, and allow rules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-rules-'))
  try {
    mkdirSync(join(dir, 'docs/agents'), { recursive: true })
    writeFileSync(join(dir, 'docs/agents/push-rules.md'), `# 推送规则

## 版本文件

- 根目录 \`package.json\`
- \`VERSION\`

## 必须提交的构建产物

- 构建命令：\`node scripts/build.mjs\`
- 产物：\`lib/client.js\`

\`\`\`safe-push-allow
test/fixture.test.js fake-placeholder-token
\`\`\`
`)
    const rules = loadPushRules(dir)
    assert.equal(rules.found, true)
    assert.deepEqual(rules.versionFiles, ['package.json', 'VERSION'])
    assert.equal(rules.buildCommand, 'node scripts/build.mjs')
    assert.deepEqual(rules.buildArtifacts, ['lib/client.js'])
    assert.equal(rules.allowRules.length, 1)
    assert.equal(isSafeBuildCommand('node scripts/build.mjs'), true)
    assert.equal(isSafeBuildCommand('npm run build; rm -rf /'), false)

    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dk-v', version: '0.1.0' }))
    writeFileSync(join(dir, 'VERSION'), '0.1.0\n')
    const ver = applyPlannedVersion(dir, '0.1.1', { versionFiles: rules.versionFiles })
    assert.deepEqual(ver.filesUpdated.sort(), ['VERSION', 'package.json'])
    assert.equal(readFileSync(join(dir, 'VERSION'), 'utf8').trim(), '0.1.1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scanWorktreeForDelivery blocks secrets/personal paths, honors exemptions, and commit skips non-core', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-scan-'))
  try {
    git(dir, 'init', '-b', 'main')
    writeFileSync(join(dir, 'index.js'), 'export const a = 1\n')
    mkdirSync(join(dir, 'docs/agents'), { recursive: true })
    const allowedSecret = 'sk-' + 'allowedplaceholder1234567890'
    const realSecret = 'sk-' + 'realblockedsecret1234567890ab'
    writeFileSync(join(dir, 'docs/agents/push-rules.md'), `\`\`\`safe-push-allow\ntest/ok.test.js sk-allowedplaceholder\n\`\`\`\n`)
    git(dir, 'add', '-A')
    git(dir, '-c', 'user.name=T', '-c', 'user.email=t@l', 'commit', '-m', 'init')
    const baseSha = git(dir, 'rev-parse', 'HEAD')

    mkdirSync(join(dir, '.scratch'), { recursive: true })
    mkdirSync(join(dir, 'test'), { recursive: true })
    writeFileSync(join(dir, '.scratch/notes.md'), 'temp\n')
    writeFileSync(join(dir, 'test/ok.test.js'), `const k = '${allowedSecret}'\n`)
    const fakePersonalPath = ['', 'Users', 'alice', '.dsh', 'secret'].join('/')
    writeFileSync(join(dir, 'leak.js'), `const k = '${realSecret}'\nconst p = '${fakePersonalPath}'\n`)

    const rules = loadPushRules(dir)
    const scan = await scanWorktreeForDelivery(dir, baseSha, rules)
    assert.equal(scan.ok, false)
    assert.ok(scan.blockers.some(b => b.file === 'leak.js' && b.code === 'openai-style-key'))
    assert.ok(scan.blockers.some(b => b.file === 'leak.js' && b.code === 'personal-dsh-path'))
    assert.ok(!scan.blockers.some(b => b.file === 'test/ok.test.js'))
    assert.ok(!JSON.stringify(scan.blockers).includes(realSecret))
    assert.ok(scan.warnings.some(w => w.file === '.scratch/notes.md' && w.code === 'non-core-file'))

    rmSync(join(dir, 'leak.js'))
    const commitRes = await commitWorktreeChanges(dir, 'feat: test selective staging', { buildArtifacts: [] })
    assert.equal(commitRes.committed, true)
    assert.ok(commitRes.stagedPaths.includes('test/ok.test.js'))
    assert.ok(!commitRes.stagedPaths.includes('.scratch/notes.md'))
    assert.ok(commitRes.skippedNonCore.includes('.scratch/notes.md'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('smoke catches client double-load conflict and passes valid plugin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-smoke-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'dk-smoke',
      version: '0.1.0',
      type: 'module',
      exports: { '.': './index.js', './client': './client.js', './cordis.patch.yml': './cordis.patch.yml' },
      files: ['index.js', 'client.js', 'cordis.patch.yml'],
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    }))
    writeFileSync(join(dir, 'cordis.patch.yml'), '- insert:\n    - id: dk-smoke\n      name: dk-smoke\n')
    writeFileSync(join(dir, 'index.js'), `export async function apply(ctx) {
      await ctx.sessionProjections.register({ name: 'preview' })
      const domain = await ctx.storageDomain.open({ name: 'preview', tables: { docs: {} } })
      domain.table('docs').entries()
      ctx.effect(() => ctx.connection.fetch.register({ path: '/preview' }))
      return () => domain.close()
    }\n`)
    writeFileSync(join(dir, 'client.js'), 'const BAD_GLOBAL = 1;\nwindow.__ModuleLoader__.load({ id: "dk-smoke", factory: () => ({ apply() {} }) });\n')

    const l1 = await runStaticAndPackChecks(dir)
    assert.equal(l1.ok, true)
    const badSmoke = await runHeadlessSmoke(dir)
    assert.equal(badSmoke.ok, false)
    assert.equal(badSmoke.client.status, 'failed')

    writeFileSync(join(dir, 'client.js'), `;(() => {
      window.__ModuleLoader__.load({ id: 'dk-smoke', factory: () => ({ apply(ctx) {
        const listener = () => {}
        window.addEventListener('focus', listener)
        ctx.inject(['sidebarRightTabs'], scope => {
          scope.effect(() => scope.sidebarRightTabs.register({ id: 'preview' }))
          scope.slots.entriesOfSlot('conversation.session.header')
          scope.effect(() => () => window.removeEventListener('focus', listener))
        })
      } }) })
    })()\n`)
    const goodSmoke = await runHeadlessSmoke(dir)
    assert.equal(goodSmoke.ok, true)
    assert.equal(goodSmoke.client.status, 'passed')
    assert.equal(goodSmoke.host.status, 'passed')

    writeFileSync(join(dir, 'index.js'), 'export function apply() { process.exit(0) }\n')
    const silentHost = await runHeadlessSmoke(dir)
    assert.equal(silentHost.host.status, 'failed')
    assert.equal(silentHost.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkDailyEnvIsolation detects symlinks and runFleetSweep classifies green/yellow/red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-fleet-'))
  try {
    const repoOk = join(root, 'repo-ok')
    const repoRange = join(root, 'repo-range')
    const repoDirty = join(root, 'repo-dirty')
    for (const r of [repoOk, repoRange, repoDirty]) mkdirSync(r, { recursive: true })
    writeFileSync(join(repoOk, 'package.json'), JSON.stringify({ name: 'ok', version: '0.1.0', engines: { dsh: '>=0.3.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(repoRange, 'package.json'), JSON.stringify({ name: 'range', version: '0.1.0', engines: { dsh: '>=0.3.0 <0.4.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(repoDirty, 'package.json'), JSON.stringify({ name: 'dirty', version: '0.1.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))

    const fakeDsh = join(root, 'fake-dsh')
    const nm = join(fakeDsh, 'profiles/desktop/node_modules')
    mkdirSync(nm, { recursive: true })
    symlinkSync(repoDirty, join(nm, 'dirty'))
    assert.equal(checkDailyEnvIsolation(repoOk, { dshHome: fakeDsh }).isolated, true)
    assert.equal(checkDailyEnvIsolation(repoDirty, { dshHome: fakeDsh }).isolated, false)

    const report = await runFleetSweep({
      plugins: [
        { id: 'ok', name: 'ok', path: repoOk },
        { id: 'range', name: 'range', path: repoRange },
        { id: 'dirty', name: 'dirty', path: repoDirty },
      ],
      targetDshVersion: '0.4.0-rc.1',
      deps: {
        checkDailyEnvIsolation: p => ({ isolated: p !== repoDirty, conflicts: p === repoDirty ? ['linked'] : [] }),
        inspectRepo: async p => ({ version: '0.1.0', clean: p !== repoDirty, ahead: 0, behind: 0, diverged: false, syncError: '' }),
        runStaticAndPackChecks: async () => ({ ok: true, issues: [] }),
      },
    })
    assert.equal(report.summary.green, 1)
    assert.equal(report.summary.yellowRange, 1)
    assert.equal(report.summary.red, 1)
    const dirtyItem = report.items.find(i => i.pluginId === 'dirty')
    assert.equal(dirtyItem.recommendedRequirement, '')
    assert.equal(dirtyItem.recommendedTier, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('loadPushRules resolves relative markdown links, ignores prose tokens, and parses scaffold template', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-rules-real-'))
  try {
    scaffoldPlugin({ name: 'dk-dsh-rules-check', targetDir: dir, template: 'backend', description: 'demo' })
    const scaffoldRules = loadPushRules(dir)
    assert.deepEqual(scaffoldRules.versionFiles, ['package.json', 'package-lock.json'])

    writeFileSync(join(dir, 'docs/agents/push-rules.md'), `# 推送规则

## 版本文件

- 根目录 [package.json](../../package.json)（\`version\` 字段）
- 根目录 [package-lock.json](../../package-lock.json)（顶层及 \`packages[""]\` 两处 \`version\` 字段）
`)
    const realRules = loadPushRules(dir)
    assert.deepEqual(realRules.versionFiles, ['package.json', 'package-lock.json'])

    writeFileSync(join(dir, 'VERSION'), '0.1.0\n')
    writeFileSync(join(dir, 'docs/agents/push-rules.md'), '每次发版同步根目录 `VERSION`、`package.json` 和 `package-lock.json`。')
    const { versionFiles } = loadPushRules(dir)
    assert.ok(versionFiles.includes('VERSION'))
    const bump = applyPlannedVersion(dir, '0.1.1', { versionFiles })
    assert.ok(bump.filesUpdated.includes('VERSION'))
    assert.equal(readFileSync(join(dir, 'VERSION'), 'utf8'), '0.1.1\n')
    assert.equal(applyPlannedVersion(dir, '0.1.1', { versionFiles }).changed, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scanWorktreeForDelivery catches history-only leaks and prevents whole-line allowlist bypass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-scan-hist-'))
  try {
    git(dir, 'init', '-b', 'main')
    writeFileSync(join(dir, 'index.js'), 'export const a = 1\n')
    const allowed = 'sk-' + 'allowedplaceholder123456'
    mkdirSync(join(dir, 'docs/agents'), { recursive: true })
    writeFileSync(join(dir, 'docs/agents/push-rules.md'), `\`\`\`safe-push-allow\ntest/mix.test.js ${allowed}\n\`\`\`\n`)
    git(dir, 'add', '-A')
    git(dir, '-c', 'user.name=T', '-c', 'user.email=t@l', 'commit', '-m', 'init')
    const baseSha = git(dir, 'rev-parse', 'HEAD')

    const histSecret = 'sk-' + 'historyleakedsecret1234567890'
    writeFileSync(join(dir, 'temp-leak.js'), `export const k = '${histSecret}'\n`)
    writeFileSync(join(dir, '.env'), 'FOO=bar\n')
    git(dir, 'add', '-A')
    git(dir, '-c', 'user.name=T', '-c', 'user.email=t@l', 'commit', '-m', 'oops secret')
    rmSync(join(dir, 'temp-leak.js'))
    rmSync(join(dir, '.env'))
    git(dir, 'add', '-A')
    git(dir, '-c', 'user.name=T', '-c', 'user.email=t@l', 'commit', '-m', 'remove secret')

    mkdirSync(join(dir, 'test'), { recursive: true })
    const real = 'sk-' + 'realblockedonthesameline123456'
    writeFileSync(join(dir, 'test/mix.test.js'), `const a = '${allowed}', b = '${real}'\n`)

    const rules = loadPushRules(dir)
    const scan = await scanWorktreeForDelivery(dir, baseSha, rules)
    assert.equal(scan.ok, false)
    assert.ok(scan.blockers.some(b => b.file === 'temp-leak.js' && b.fromHistory === true))
    assert.ok(scan.blockers.some(b => b.file === '.env' && b.code === 'forbidden-file-in-history'))
    assert.ok(scan.blockers.some(b => b.file === 'test/mix.test.js' && b.code === 'openai-style-key'))
    assert.ok(!JSON.stringify(scan.blockers).includes(real))
    assert.ok(!JSON.stringify(scan.blockers).includes(histSecret))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runHeadlessSmoke supports expanded React APIs, satisfiesSimpleRange handles partial/invalid ranges, and buildSafeScriptEnv strips secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-smoke-ext-'))
  const secretVar = ['DSH', 'SECRET', 'TOKEN'].join('_')
  const apiKeyVar = ['OPENAI', 'API', 'KEY'].join('_')
  const savedEnvA = process.env[secretVar]
  const savedEnvB = process.env[apiKeyVar]
  try {
    process.env[secretVar] = 'dummy'
    process.env[apiKeyVar] = 'dummy'
    const env = buildSafeScriptEnv()
    assert.equal(env.CI, 'true')
    assert.equal(env[secretVar], undefined)
    assert.equal(env[apiKeyVar], undefined)

    assert.equal(satisfiesSimpleRange('0.4.0-rc.1', '>=0.3'), true)
    assert.equal(satisfiesSimpleRange('0.4.0-rc.1', '<0.4'), false)
    assert.equal(satisfiesSimpleRange('0.3.9', '^0.3'), true)
    assert.equal(satisfiesSimpleRange('0.4.0-rc.1', '^0.3'), false)
    assert.equal(satisfiesSimpleRange('0.3.9', '0.3.x'), true)
    assert.equal(satisfiesSimpleRange('0.4.0-rc.1', '0.3.x'), false)
    assert.equal(satisfiesSimpleRange('0.4.0-rc.1', 'garbage-range'), false)

    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'dk-smoke-react',
      version: '0.1.0',
      type: 'module',
      main: './index.js',
      exports: { '.': './index.js', './client': './client.js', './cordis.patch.yml': './cordis.patch.yml' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    }))
    writeFileSync(join(dir, 'cordis.patch.yml'), '- insert:\n    - id: dk-smoke-react\n      name: dk-smoke-react\n')
    writeFileSync(join(dir, 'index.js'), 'export function apply() {}\n')
    writeFileSync(join(dir, 'client.js'), `;(() => {
      window.__ModuleLoader__.load({
        id: 'dk-smoke-react',
        factory(require) {
          const React = require('react')
          const { createPortal } = require('react-dom')
          const Ctx = React.createContext('ok')
          const Comp = React.forwardRef((props, _ref) => {
            const v = React.useContext(Ctx)
            React.useLayoutEffect(() => {})
            return createPortal(React.createElement('div', null, v), {})
          })
          return {
            apply(ctx) {
              ctx.slots.inject('main', () => ctx.slots.register({ name: 'main' }, Comp))
            },
          }
        },
      })
    })()\n`)
    const res = await runHeadlessSmoke(dir)
    assert.equal(res.ok, true)
    assert.equal(res.client.status, 'passed')
  } finally {
    if (savedEnvA === undefined) delete process.env[secretVar]
    else process.env[secretVar] = savedEnvA
    if (savedEnvB === undefined) delete process.env[apiKeyVar]
    else process.env[apiKeyVar] = savedEnvB
    rmSync(dir, { recursive: true, force: true })
  }
})
