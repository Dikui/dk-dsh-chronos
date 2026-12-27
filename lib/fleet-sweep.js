import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkDailyEnvIsolation as defaultIsolation, inspectRepo as defaultInspect } from './git.js'
import { loadPushRules } from './push-rules.js'
import { runStaticAndPackChecks as defaultStaticCheck } from './smoke.js'
import { runPluginVerification as defaultRunL2 } from './verifier.js'

function parseSemver(ver) {
  if (typeof ver !== 'string') return null
  const m = ver.trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] || '',
  }
}

function parsePartialSemver(raw) {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  let m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (m) {
    return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] || '', parts: 3, isWildcard: false }
  }
  m = s.match(/^(\d+)\.(\d+)\.(?:x|X|\*)$/)
  if (m) {
    return { major: Number(m[1]), minor: Number(m[2]), patch: 0, pre: '', parts: 2, isWildcard: true }
  }
  m = s.match(/^(\d+)\.(\d+)$/)
  if (m) {
    return { major: Number(m[1]), minor: Number(m[2]), patch: 0, pre: '', parts: 2, isWildcard: false }
  }
  m = s.match(/^(\d+)\.(?:x|X|\*)(?:\.(?:x|X|\*))?$/)
  if (m) {
    return { major: Number(m[1]), minor: 0, patch: 0, pre: '', parts: 1, isWildcard: true }
  }
  m = s.match(/^(\d+)$/)
  if (m) {
    return { major: Number(m[1]), minor: 0, patch: 0, pre: '', parts: 1, isWildcard: false }
  }
  return null
}

function comparePre(a, b) {
  if (a === b) return 0
  if (!a) return 1
  if (!b) return -1
  const pa = a.split('.')
  const pb = b.split('.')
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    if (pa[i] === undefined) return -1
    if (pb[i] === undefined) return 1
    const na = /^\d+$/.test(pa[i])
    const nb = /^\d+$/.test(pb[i])
    if (na && nb) {
      const diff = Number(pa[i]) - Number(pb[i])
      if (diff !== 0) return diff > 0 ? 1 : -1
    } else if (na !== nb) {
      return na ? -1 : 1
    } else if (pa[i] !== pb[i]) {
      return pa[i] > pb[i] ? 1 : -1
    }
  }
  return 0
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  return comparePre(a.pre, b.pre)
}

function sameTuple(a, b) {
  return a.major === b.major && a.minor === b.minor && a.patch === b.patch
}

function matchesSingleTerm(target, term) {
  const t = term.trim()
  if (!t || t === '*' || t === 'x' || t === 'X') return true
  if (t.startsWith('>=')) {
    const min = parsePartialSemver(t.slice(2))
    if (!min) return false
    if (target.pre && !min.pre && sameTuple(target, min)) return false
    return compareSemver(target, min) >= 0
  }
  if (t.startsWith('>')) {
    const min = parsePartialSemver(t.slice(1))
    if (!min) return false
    if (min.parts === 1) return target.major > min.major
    if (min.parts === 2) return target.major > min.major || (target.major === min.major && target.minor > min.minor)
    return compareSemver(target, min) > 0
  }
  if (t.startsWith('<=')) {
    const max = parsePartialSemver(t.slice(2))
    if (!max) return false
    if (max.parts === 1) return target.major <= max.major
    if (max.parts === 2) return target.major < max.major || (target.major === max.major && target.minor <= max.minor)
    if (target.pre && !max.pre && sameTuple(target, max)) return false
    return compareSemver(target, max) <= 0
  }
  if (t.startsWith('<')) {
    const max = parsePartialSemver(t.slice(1))
    if (!max) return false
    if (target.pre && !max.pre && sameTuple(target, max)) return false
    return compareSemver(target, max) < 0
  }
  if (t.startsWith('^')) {
    const base = parsePartialSemver(t.slice(1))
    if (!base) return false
    if (compareSemver(target, base) < 0) return false
    if (base.parts === 1 || base.major > 0) return target.major === base.major
    if (base.parts === 2 || base.minor > 0) return target.major === 0 && target.minor === base.minor
    return target.major === 0 && target.minor === 0 && target.patch === base.patch
  }
  if (t.startsWith('~')) {
    const base = parsePartialSemver(t.slice(1))
    if (!base) return false
    if (compareSemver(target, base) < 0) return false
    if (base.parts === 1) return target.major === base.major
    return target.major === base.major && target.minor === base.minor
  }
  const exact = parsePartialSemver(t)
  if (!exact) return false
  if (exact.isWildcard || exact.parts < 3) {
    if (exact.parts === 1) return target.major === exact.major
    return target.major === exact.major && target.minor === exact.minor
  }
  return compareSemver(target, exact) === 0
}

export function satisfiesSimpleRange(version, range) {
  if (typeof range !== 'string' || !range.trim() || range.trim() === '*') return true
  const target = parseSemver(version)
  if (!target) return true
  const branches = range.split('||')
  return branches.some(branch => {
    const terms = branch.trim().split(/\s+/).filter(Boolean)
    return terms.length > 0 && terms.every(term => matchesSingleTerm(target, term))
  })
}

export function checkCompatRange(pkg, targetDshVersion) {
  const reasons = []
  if (!targetDshVersion || !pkg || typeof pkg !== 'object') {
    return { compatible: true, reasons }
  }
  const eng = pkg.engines?.dsh
  if (typeof eng === 'string' && eng.trim() && !satisfiesSimpleRange(targetDshVersion, eng)) {
    reasons.push(`engines.dsh="${eng}" 不覆盖 ${targetDshVersion}`)
  }
  const peers = pkg.peerDependencies && typeof pkg.peerDependencies === 'object' ? pkg.peerDependencies : {}
  for (const [dep, range] of Object.entries(peers)) {
    if (!dep.startsWith('@deepseek-ai/dsh-')) continue
    if (typeof range === 'string' && range.trim() && !satisfiesSimpleRange(targetDshVersion, range)) {
      reasons.push(`peer ${dep}="${range}" 不覆盖 ${targetDshVersion}`)
    }
  }
  return { compatible: reasons.length === 0, reasons }
}

async function mapWithConcurrency(items, limit, fn) {
  const out = new Array(items.length)
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      out[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return out
}

export async function runFleetSweep({
  plugins = [],
  targetDshVersion = '',
  dshDevCommand = '',
  runL2 = false,
  concurrency = 3,
  deps = {},
}) {
  const inspectRepo = deps.inspectRepo || defaultInspect
  const checkDailyEnvIsolation = deps.checkDailyEnvIsolation || defaultIsolation
  const runStaticAndPackChecks = deps.runStaticAndPackChecks || defaultStaticCheck
  const runPluginVerification = deps.runPluginVerification || defaultRunL2

  const items = await mapWithConcurrency(plugins, concurrency, async plugin => {
    const reasons = []
    let status = 'green'
    let recommendedTier = null
    let recommendedRequirement = ''
    let version = null
    let sync = { ahead: 0, behind: 0, diverged: false, syncError: '' }
    let clean = true
    let isolated = true

    try {
      const iso = checkDailyEnvIsolation(plugin.path)
      isolated = iso.isolated
      if (!iso.isolated) {
        status = 'red_blocked'
        reasons.push(`日常 DSH 存在源码软链/路径关联：${iso.conflicts.slice(0, 2).join('；')}`)
      }

      const info = await inspectRepo(plugin.path, plugin.remote || 'origin', plugin.baseBranch || 'main', { fetchRemote: true })
      version = info.version
      clean = info.clean
      sync = {
        ahead: info.ahead || 0,
        behind: info.behind || 0,
        diverged: Boolean(info.diverged),
        syncError: info.syncError || '',
      }

      if (!info.clean) {
        status = 'red_blocked'
        reasons.push('本地工作区存在未提交改动')
      } else if (info.diverged) {
        status = 'red_blocked'
        reasons.push(`本地与远端分叉（领先 ${info.ahead} / 落后 ${info.behind}）`)
      } else if (info.behind > 0 && status === 'green') {
        status = 'yellow_sync_or_range'
        reasons.push(`本地落后远端 ${info.behind} 个提交，需先同步基线`)
      }
      if (info.syncError) {
        reasons.push(`远端检查提示：${info.syncError.split('\n')[0]}`)
      }

      const pkgPath = join(plugin.path, 'package.json')
      const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : null
      const compat = checkCompatRange(pkg, targetDshVersion)
      const pushRules = loadPushRules(plugin.path)
      const l1 = await runStaticAndPackChecks(plugin.path, { pushRules })
      const l2 = runL2 && dshDevCommand
        ? await runPluginVerification({ worktreeDir: plugin.path, dshDevCommand })
        : null

      if (!l1.ok) {
        if (status !== 'red_blocked') status = 'yellow_api_or_test'
        reasons.push(...l1.issues.slice(0, 2))
        recommendedTier = recommendedTier || 'T1'
        recommendedRequirement = `修复 L1 静态或打包问题以适配 DSH ${targetDshVersion || '当前版本'}：${l1.issues[0]}`
      }
      if (l2 && !l2.ok) {
        if (status !== 'red_blocked') status = 'yellow_api_or_test'
        reasons.push(`L2 隔离验收失败：${l2.summary}`)
        recommendedTier = 'T1'
        recommendedRequirement = `适配 DSH ${targetDshVersion || '当前版本'} 并修复隔离验收失败：${l2.summary}`
      }
      if (!compat.compatible) {
        if (status === 'green') status = 'yellow_sync_or_range'
        reasons.push(...compat.reasons)
        if (!recommendedTier) {
          recommendedTier = 'T0'
          recommendedRequirement = `放宽兼容范围以支持 DSH ${targetDshVersion}（${compat.reasons.join('；')}）`
        }
      }
    } catch (err) {
      status = 'red_blocked'
      reasons.push(err?.message || '检查失败')
    }

    if (status === 'red_blocked') {
      recommendedTier = null
      recommendedRequirement = ''
    }

    return {
      pluginId: plugin.id || plugin.name,
      name: plugin.name,
      path: plugin.path,
      version,
      clean,
      isolated,
      sync,
      status,
      reasons,
      recommendedTier,
      recommendedRequirement,
    }
  })

  const summary = {
    total: items.length,
    green: items.filter(i => i.status === 'green').length,
    yellowRange: items.filter(i => i.status === 'yellow_sync_or_range').length,
    yellowApi: items.filter(i => i.status === 'yellow_api_or_test').length,
    red: items.filter(i => i.status === 'red_blocked').length,
  }

  return {
    ranAt: new Date().toISOString(),
    targetDshVersion,
    runL2: Boolean(runL2),
    summary,
    items,
  }
}
