import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/
const STABLE_SEMVER_RE = /^\d+\.\d+\.\d+$/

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

export function applyPlannedVersion(dir, plannedVersion) {
  if (typeof plannedVersion !== 'string' || !STABLE_SEMVER_RE.test(plannedVersion)) {
    throw new Error(`Expected stable X.Y.Z version, got: ${String(plannedVersion)}`)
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

  const lockPath = join(dir, 'package-lock.json')
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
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
      writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8')
      filesUpdated.push('package-lock.json')
    }
  }

  return {
    changed: filesUpdated.length > 0,
    previousVersion,
    version: plannedVersion,
    filesUpdated,
  }
}
