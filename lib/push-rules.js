import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

const DEFAULT_VERSION_FILES = Object.freeze(['package.json', 'package-lock.json'])
const SHELL_META_RE = /[;&|`$><\r\n]/
const SAFE_SCRIPT_NAME_RE = /^[A-Za-z0-9:._-]+$/
const SAFE_REL_PATH_RE = /^[A-Za-z0-9._/-]+$/
const SAFE_FLAG_RE = /^--?[A-Za-z0-9._=-]+$/
const EXCERPT_LIMIT = 16 * 1024

function isCleanRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/') || relPath.includes('\\')) return false
  return relPath.split('/').every(seg => seg && seg !== '.' && seg !== '..')
}

function normalizeRelPath(raw) {
  return String(raw || '').trim().replace(/^\.\//, '').replace(/^\/+/, '')
}

function looksLikeFilePath(token) {
  if (typeof token !== 'string' || !token) return false
  if (/[\s[\]"'()*{}]|:/.test(token)) return false
  if (!isCleanRelPath(token)) return false
  if (token === 'VERSION' || token.endsWith('/VERSION')) return true
  if (/(?:^|\/)[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}$/.test(token)) return true
  return token.includes('/')
}

function extractPathsFromText(line, rulesDir = '', repoDir = '') {
  const found = []
  for (const m of line.matchAll(/`([^`]+)`/g)) {
    const candidate = normalizeRelPath(m[1])
    if (looksLikeFilePath(candidate)) found.push(candidate)
  }
  for (const m of line.matchAll(/\]\(([^)]+)\)/g)) {
    const rawHref = String(m[1] || '').trim()
    if (!rawHref || /^(?:https?:\/\/|mailto:|#)/i.test(rawHref)) continue
    const cleanHref = rawHref.split('#')[0].split('?')[0].trim()
    if (!cleanHref) continue
    if (rulesDir && repoDir && (cleanHref.startsWith('../') || cleanHref.startsWith('./'))) {
      const abs = resolve(rulesDir, cleanHref)
      const rel = relative(repoDir, abs).replaceAll('\\', '/')
      if (rel && !rel.startsWith('..') && !isAbsolute(rel) && isCleanRelPath(rel)) {
        found.push(rel)
      }
      continue
    }
    if (rulesDir && repoDir) {
      const absFromRules = resolve(rulesDir, cleanHref)
      if (existsSync(absFromRules)) {
        const rel = relative(repoDir, absFromRules).replaceAll('\\', '/')
        if (rel && !rel.startsWith('..') && !isAbsolute(rel) && isCleanRelPath(rel)) {
          found.push(rel)
          continue
        }
      }
    }
    const candidate = normalizeRelPath(cleanHref)
    if (candidate && isCleanRelPath(candidate)) found.push(candidate)
  }
  return found
}

export function isSafeBuildCommand(cmd) {
  if (typeof cmd !== 'string') return false
  const trimmed = cmd.trim()
  if (!trimmed || trimmed.length > 256 || SHELL_META_RE.test(trimmed)) return false
  const parts = trimmed.split(/\s+/)
  const bin = parts[0]
  if (bin === 'npm') {
    return parts.length === 3 && parts[1] === 'run' && SAFE_SCRIPT_NAME_RE.test(parts[2])
  }
  if (bin === 'pnpm') {
    if (parts.length === 3 && parts[1] === 'run') return SAFE_SCRIPT_NAME_RE.test(parts[2])
    return parts.length === 2 && SAFE_SCRIPT_NAME_RE.test(parts[1]) && !parts[1].startsWith('-')
  }
  if (bin === 'node') {
    if (parts.length < 2) return false
    const script = parts[1]
    if (!SAFE_REL_PATH_RE.test(script) || !isCleanRelPath(script)) return false
    return parts.slice(2).every(arg => SAFE_FLAG_RE.test(arg) || (SAFE_REL_PATH_RE.test(arg) && isCleanRelPath(arg)))
  }
  return false
}

function parseAllowBlock(blockText, allowRules, parseWarnings) {
  for (const rawLine of blockText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const sepIdx = line.search(/\s+/)
    if (sepIdx <= 0) {
      parseWarnings.push(`Invalid safe-push-allow entry (missing regex): ${line.slice(0, 80)}`)
      continue
    }
    const pathPattern = normalizeRelPath(line.slice(0, sepIdx))
    const regexSource = line.slice(sepIdx).trim()
    if (!pathPattern || !regexSource) {
      parseWarnings.push(`Invalid safe-push-allow entry: ${line.slice(0, 80)}`)
      continue
    }
    try {
      allowRules.push({ pathPattern, regex: new RegExp(regexSource), source: regexSource })
    } catch (err) {
      parseWarnings.push(`Invalid safe-push-allow regex for ${pathPattern}: ${err.message}`)
    }
  }
}

export function loadPushRules(repoDir) {
  const rulesPath = join(repoDir, 'docs', 'agents', 'push-rules.md')
  const defaults = {
    found: false,
    path: rulesPath,
    versionFiles: [...DEFAULT_VERSION_FILES],
    buildCommand: null,
    buildArtifacts: [],
    allowRules: [],
    parseWarnings: [],
  }
  if (!existsSync(rulesPath)) return defaults

  const content = readFileSync(rulesPath, 'utf8')
  const versionFiles = []
  const buildArtifacts = []
  const allowRules = []
  const parseWarnings = []
  let buildCommand = null

  // Parse fenced safe-push-allow blocks anywhere in the file.
  for (const m of content.matchAll(/```safe-push-allow[^\n]*\n([\s\S]*?)```/g)) {
    parseAllowBlock(m[1], allowRules, parseWarnings)
  }

  const rulesDir = dirname(rulesPath)
  // Split by ## headings.
  const sections = content.split(/^##\s+/m)
  for (const sec of sections.slice(1)) {
    const nl = sec.indexOf('\n')
    const heading = (nl >= 0 ? sec.slice(0, nl) : sec).trim()
    const body = nl >= 0 ? sec.slice(nl + 1) : ''
    const lines = body.split(/\r?\n/)

    if (heading.includes('版本文件')) {
      for (const line of lines) {
        const trimmed = line.trim()
        if (!/^[-*]\s+/.test(trimmed)) continue
        for (const p of extractPathsFromText(trimmed, rulesDir, repoDir)) {
          if (!versionFiles.includes(p)) versionFiles.push(p)
        }
      }
    }

    if (heading.includes('构建产物') || heading.includes('必须提交')) {
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed.includes('构建命令')) {
          const cmdMatch = trimmed.match(/`([^`]+)`/)
          if (cmdMatch && isSafeBuildCommand(cmdMatch[1])) {
            buildCommand = cmdMatch[1].trim()
          } else if (cmdMatch) {
            parseWarnings.push(`Ignored unsafe or unsupported build command: ${cmdMatch[1]}`)
          }
          continue
        }
        if (/^[-*]\s+/.test(trimmed)) {
          for (const p of extractPathsFromText(trimmed, rulesDir, repoDir)) {
            if (!buildArtifacts.includes(p)) buildArtifacts.push(p)
          }
        }
      }
      if (!buildCommand) {
        const directMatch = body.match(/`(npm run [A-Za-z0-9:._-]+|pnpm (?:run )?[A-Za-z0-9:._-]+|node [A-Za-z0-9._/-]+(?:\s+[A-Za-z0-9._=-]+)*)`/)
        if (directMatch && isSafeBuildCommand(directMatch[1])) {
          buildCommand = directMatch[1].trim()
        }
      }
    }
  }

  return {
    found: true,
    path: rulesPath,
    versionFiles: versionFiles.length ? versionFiles : [...DEFAULT_VERSION_FILES],
    buildCommand,
    buildArtifacts,
    allowRules,
    parseWarnings,
  }
}

const SAFE_SCRIPT_ENV_KEYS = Object.freeze([
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'NODE_ENV',
  'NO_COLOR',
  'FORCE_COLOR',
  'TERM',
])

export function buildSafeScriptEnv() {
  const pathParts = (process.env.PATH || '').split(':').filter(Boolean)
  for (const extra of ['/opt/homebrew/bin', '/usr/local/bin']) {
    if (!pathParts.includes(extra)) pathParts.push(extra)
  }
  const env = { PATH: pathParts.join(':'), CI: 'true' }
  for (const key of SAFE_SCRIPT_ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return env
}

export function isMatchAllowedByPushRules(relPath, matchedText, allowRules = []) {
  const norm = normalizeRelPath(relPath)
  const target = String(matchedText || '')
  if (!target) return false
  for (const rule of allowRules) {
    const pat = rule.pathPattern
    const pathMatch = pat.endsWith('/*')
      ? norm.startsWith(pat.slice(0, -1))
      : norm === pat
    if (pathMatch && rule.regex.test(target)) return true
  }
  return false
}

export function isAllowedByPushRules(relPath, lineText, allowRules = []) {
  return isMatchAllowedByPushRules(relPath, lineText, allowRules)
}

export function runDeclaredBuild(worktreeDir, buildCommand, { signal, timeoutMs = 120_000 } = {}) {
  if (!buildCommand) {
    return Promise.resolve({
      ok: true,
      skipped: true,
      command: null,
      exitCode: 0,
      durationMs: 0,
      outputTail: '',
      summary: 'No declared build command.',
    })
  }
  if (!isSafeBuildCommand(buildCommand)) {
    return Promise.resolve({
      ok: false,
      skipped: false,
      command: buildCommand,
      exitCode: -1,
      durationMs: 0,
      outputTail: `Refused unsafe build command: ${buildCommand}`,
      summary: `构建命令未通过白名单校验：${buildCommand}`,
    })
  }
  const parts = buildCommand.trim().split(/\s+/)
  const bin = parts[0]
  const args = parts.slice(1)
  const startedAt = Date.now()
  return new Promise(resolve => {
    let tail = Buffer.alloc(0)
    let finished = false
    let timedOut = false
    let cancelled = false
    const child = spawn(bin, args, {
      cwd: worktreeDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildSafeScriptEnv(),
    })
    const finish = (code, extraErr = '') => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      const outputTail = (tail.toString('utf8') + (extraErr ? `\n${extraErr}` : '')).trim()
      const ok = !timedOut && !cancelled && code === 0
      resolve({
        ok,
        skipped: false,
        command: buildCommand,
        exitCode: code ?? -1,
        durationMs: Date.now() - startedAt,
        outputTail,
        summary: ok
          ? `声明构建通过：${buildCommand}`
          : timedOut
            ? `构建超时：${buildCommand}`
            : cancelled
              ? `构建已取消：${buildCommand}`
              : `构建失败（退出码 ${code}）：${buildCommand}`,
      })
    }
    const onAbort = signal ? () => {
      cancelled = true
      child.kill('SIGTERM')
      setTimeout(() => { if (!finished) child.kill('SIGKILL') }, 2000).unref?.()
    } : null
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => { if (!finished) child.kill('SIGKILL') }, 2000).unref?.()
    }, timeoutMs)
    timer.unref?.()
    const append = chunk => {
      const merged = Buffer.concat([tail, chunk])
      tail = merged.length > EXCERPT_LIMIT ? merged.subarray(merged.length - EXCERPT_LIMIT) : merged
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.on('error', err => finish(-1, err.message))
    child.on('close', code => finish(code))
  })
}
