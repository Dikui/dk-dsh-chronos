import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

test('client.js parses cleanly and replays twice without global declaration conflicts', () => {
  const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  new Function(code)

  const loaded = []
  const ctx = vm.createContext({
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded.push(mod)
        },
      },
    },
    console,
    setInterval: () => 1,
    clearInterval: () => {},
  })

  // Simulate DSH replaying client.js in the same page context.
  vm.runInContext(code, ctx)
  vm.runInContext(code, ctx)
  assert.equal(loaded.length, 2)
  assert.equal(loaded[0].id, 'dk-dsh-chronos')

  const plugin = loaded[0].factory(name => {
    assert.equal(name, 'react')
    return {
      createElement: () => null,
      useCallback: fn => fn,
      useEffect: () => {},
      useRef: v => ({ current: v }),
      useState: v => [typeof v === 'function' ? v() : v, () => {}],
    }
  })
  assert.equal(plugin.name, 'dk-dsh-chronos')
  assert.deepEqual([...plugin.inject], ['locale', 'slots'])
  assert.equal(typeof plugin.apply, 'function')

  // Verify DSH 0.3 workspace handoff signature and localization hygiene.
  assert.match(code, /workspaceCatalog:\s*ctx\.get\('workspaces'\)/)
  assert.match(code, /startSession\(res\.workspaceId,\s*\{\s*prompt:\s*res\.prompt,\s*whenDraftExists:\s*'keep'\s*\}\)/)
  assert.ok(!code.includes('review / verify → implement'))
})

test('manifest, locales, and cordis patch are valid and aligned', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(pkg.bin, undefined)
  assert.equal(lock.packages[''].bin, undefined)
  assert.ok(zh.meta?.title && zh.meta?.description)
  assert.ok(en.meta?.title && en.meta?.description)
  assert.match(patch, /dk-dsh-chronos/)
})
