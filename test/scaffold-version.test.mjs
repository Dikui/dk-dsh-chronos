import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { scaffoldPlugin } from '../lib/scaffold.js'
import { applyPlannedVersion, bumpSemver, readPackageVersion } from '../lib/version.js'

test('scaffoldPlugin creates valid backend and with-ui plugins with local git only', () => {
  const root = mkdtempSync(join(tmpdir(), 'chronos-scaffold-'))
  try {
    for (const template of ['backend', 'with-ui']) {
      const name = `dk-dsh-sample-${template}`
      const dir = join(root, name)
      const res = scaffoldPlugin({ name, targetDir: dir, template, description: `Sample ${template}` })
      assert.equal(res.branch, 'main')
      assert.equal(res.version, '0.1.0')
      assert.match(res.initialCommit, /^[a-f0-9]{40}$/)

      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      assert.equal(pkg.name, name)
      assert.equal(pkg.version, '0.1.0')
      assert.ok(pkg.dsh?.bundle?.patch)
      if (template === 'with-ui') {
        assert.equal(pkg.exports['./client'], './client.js')
        assert.ok(pkg.dsh?.client?.platform === 'web')
      } else {
        assert.equal(pkg.exports['./client'], undefined)
      }

      // Must have NO git remote configured.
      const remotes = execFileSync('git', ['remote'], { cwd: dir, encoding: 'utf8' }).trim()
      assert.equal(remotes, '')

      // Generated test suite must pass cleanly.
      execFileSync(process.execPath, ['--test', 'test/basic.test.mjs'], { cwd: dir, stdio: 'pipe' })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('applyPlannedVersion idempotently updates package.json and package-lock.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chronos-ver-'))
  try {
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'dk-ver', version: '0.2.8' }, null, 2)}\n`)
    writeFileSync(join(dir, 'package-lock.json'), `${JSON.stringify({ name: 'dk-ver', version: '0.2.8', lockfileVersion: 3, packages: { '': { name: 'dk-ver', version: '0.2.8' } } }, null, 2)}\n`)
    assert.equal(readPackageVersion(dir), '0.2.8')
    assert.equal(bumpSemver('0.2.8', 'patch'), '0.2.9')

    const first = applyPlannedVersion(dir, '0.2.9')
    assert.equal(first.changed, true)
    assert.deepEqual(first.filesUpdated.sort(), ['package-lock.json', 'package.json'])
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'))
    assert.equal(pkg.version, '0.2.9')
    assert.equal(lock.version, '0.2.9')
    assert.equal(lock.packages[''].version, '0.2.9')

    // Second invocation must be a clean no-op.
    const second = applyPlannedVersion(dir, '0.2.9')
    assert.equal(second.changed, false)
    assert.deepEqual(second.filesUpdated, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
