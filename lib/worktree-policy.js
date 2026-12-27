import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const files = ['package.json', 'package-lock.json', 'VERSION', 'docs/agents/push-rules.md']

function read(dir, path) {
  const file = join(dir, path)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Invalid protected file: ${path}`)
  return readFileSync(file, 'utf8')
}

// Anchor every attempt to the original commit, including after a review rejection.
export function worktreePolicy(cwd, baseSha) {
  const baseline = new Map()
  let usesPnpm = false
  if (baseSha) {
    if (!/^[0-9a-f]{40,64}$/.test(baseSha)) throw new Error('Invalid pipeline base commit.')
    const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 8 * 1024 * 1024,
    })
    for (const file of git('ls-tree', '--name-only', '-z', baseSha, '--', ...files, 'pnpm-lock.yaml').split('\0').filter(Boolean)) {
      if (file === 'pnpm-lock.yaml') { usesPnpm = true; continue }
      baseline.set(file, git('cat-file', 'blob', baseSha + ':' + file))
    }
  } else {
    for (const file of files) baseline.set(file, read(cwd, file))
    usesPnpm = Boolean(lstatSync(join(cwd, 'pnpm-lock.yaml'), { throwIfNoEntry: false }))
  }

  function validate(path, text) {
    if (path.toLowerCase() === 'pnpm-lock.yaml' && (text !== undefined) !== usesPnpm) {
      throw new Error('The package manager must match the base commit.')
    }
    const file = files.find(f => f.toLowerCase() === path.toLowerCase())
    if (!file || text === baseline.get(file)) return
    const original = baseline.get(file)
    if (text === undefined || original === undefined || !file.endsWith('.json')) {
      throw new Error(`Pipeline-managed file: ${file}`)
    }
    const before = JSON.parse(original)
    const after = JSON.parse(text)
    if (file === 'package.json' && (!isDeepStrictEqual(before.scripts, after.scripts) || before.packageManager !== after.packageManager)) {
      throw new Error('package.json scripts and packageManager must match the base commit.')
    }
    if (before.version !== after.version || before.packages?.['']?.version !== after.packages?.['']?.version) {
      throw new Error(`Only Chronos can update the release version in ${file}.`)
    }
  }

  return {
    validate,
    check(dir) {
      for (const file of [...files, 'pnpm-lock.yaml']) validate(file, read(dir, file))
    },
  }
}
