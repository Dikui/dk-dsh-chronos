import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/
const STABLE_SEMVER_RE = /^\d+\.\d+\.\d+$/

// Some bundles list VERSION in release instructions rather than a Markdown list.
// Only infer a plain root version file, never create one or follow a symlink.
export function defaultVersionFiles(dir) {
  const files = ['package.json', 'package-lock.json']
  const path = join(dir, 'VERSION')
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() && SEMVER_RE.test(readFileSync(path, 'utf8').trim())) {
    files.push('VERSION')
  }
  return files
}

function isSafeVersionRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || isAbsolute(relPath) || relPath.includes('\\')) return false
  return relPath.split('/').every(seg => seg && seg !== '.' && seg !== '..')
}

export function bumpSemver(version, bump = 'patch') {
  const match = String(version || '0.1.0').trim().match(SEMVER_RE)
  if (!match) throw new Error(`Invalid semver version: ${version}`)
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`
  return `${major}.${minor}.${patch}`
}

export function readPackageVersion(dir) {
  const pkgPath = join(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version.trim())) {
    throw new Error(`Invalid package.json version in ${dir}`)
  }
  return pkg.version.trim()
}

export function applyPlannedVersion(dir, plannedVersion, opts = {}) {
  if (typeof plannedVersion !== 'string' || !STABLE_SEMVER_RE.test(plannedVersion)) {
    throw new Error(`Expected stable X.Y.Z version, got: ${String(plannedVersion)}`)
  }
  const declared = Array.isArray(opts.versionFiles) ? opts.versionFiles : []
  const targets = [...new Set([...defaultVersionFiles(dir), ...declared])]
  for (const rel of targets) {
    if (!isSafeVersionRelPath(rel)) {
      throw new Error(`Unsafe version file path: ${String(rel)}`)
    }
  }

  const filesUpdated = []
  const pkgPath = join(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const previousVersion = String(pkg.version || '')
  if (previousVersion !== plannedVersion) {
    pkg.version = plannedVersion
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
    filesUpdated.push('package.json')
  }

  for (const rel of targets) {
    if (rel === 'package.json') continue
    const fullPath = join(dir, rel)
    if (!existsSync(fullPath)) continue
    if (rel === 'package-lock.json' || rel.endsWith('/package-lock.json')) {
      const lock = JSON.parse(readFileSync(fullPath, 'utf8'))
      let lockChanged = false
      if (lock.version !== plannedVersion) {
        lock.version = plannedVersion
        lockChanged = true
      }
      if (lock.packages && lock.packages[''] && lock.packages[''].version !== plannedVersion) {
        lock.packages[''].version = plannedVersion
        lockChanged = true
      }
      if (lockChanged) {
        writeFileSync(fullPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8')
        filesUpdated.push(rel)
      }
    } else if (rel === 'VERSION' || rel.endsWith('/VERSION')) {
      const cur = readFileSync(fullPath, 'utf8').trim()
      if (cur !== plannedVersion) {
        writeFileSync(fullPath, `${plannedVersion}\n`, 'utf8')
        filesUpdated.push(rel)
      }
    } else if (rel.endsWith('.json')) {
      const json = JSON.parse(readFileSync(fullPath, 'utf8'))
      if (typeof json?.version === 'string' && json.version !== plannedVersion) {
        json.version = plannedVersion
        writeFileSync(fullPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
        filesUpdated.push(rel)
      }
    }
  }

  return {
    changed: filesUpdated.length > 0,
    previousVersion,
    version: plannedVersion,
    filesUpdated,
  }
}
