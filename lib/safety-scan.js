import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isMatchAllowedByPushRules } from './push-rules.js'

const execFileAsync = promisify(execFile)
const GIT_BIN = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const WARN_FILE_BYTES = 1024 * 1024
const BLOCK_FILE_BYTES = 50 * 1024 * 1024
const TEXT_SCAN_LIMIT = 2 * 1024 * 1024

const FORBIDDEN_FILE_RE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.credentials\.yaml|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$|\.(?:pem|key|p12|pfx|jks|kdbx)$/i
const NON_CORE_PREFIX_RE = /^(?:\.scratch|\.archify|node_modules|\.dsh|\.dsh-dev)(?:\/|$)/i
const NON_CORE_FILE_RE = /(?:^|\/)(?:\.DS_Store|\.env(?:\.[^/]*)?)$|\.(?:tgz|log)$/i

const SECRET_PATTERNS = [
  { id: 'openai-style-key', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'github-token', regex: /\bghp_[A-Za-z0-9]{20,}\b/g },
  { id: 'github-pat', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { id: 'aws-access-key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'private-key-header', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { id: 'slack-token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
]

const PERSONAL_PATH_PATTERNS = [
  { id: 'personal-dsh-path', regex: /\/Users\/[^/\s"'`]+\/\.dsh(?:\/|$|["'`\s])/g },
  { id: 'personal-harness-path', regex: /\/Users\/[^/\s"'`]+\/Documents\/deepseek-harness(?:\/|$|["'`\s])/g },
  { id: 'windows-dsh-path', regex: /[A-Za-z]:\\Users\\[^\\\s"'`]+\\\.dsh(?:\\|$|["'`\s])/g },
]

function maskToken(value) {
  const s = String(value || '')
  if (s.length <= 4) return '***'
  return `${s.slice(0, 4)}***`
}

function normPath(relPath) {
  return String(relPath || '').replaceAll('\\', '/').replace(/^\.\//, '')
}

export function isNonCorePath(relPath) {
  const norm = normPath(relPath)
  if (!norm) return true
  if (NON_CORE_PREFIX_RE.test(norm)) return true
  return NON_CORE_FILE_RE.test(norm)
}

export function classifyChangedPaths(paths, { buildArtifacts = [] } = {}) {
  const artifactSet = new Set((buildArtifacts || []).map(normPath))
  const core = []
  const nonCore = []
  const seen = new Set()
  for (const raw of paths || []) {
    const p = normPath(raw)
    if (!p || seen.has(p)) continue
    seen.add(p)
    if (artifactSet.has(p) || !isNonCorePath(p)) core.push(p)
    else nonCore.push(p)
  }
  return { core, nonCore }
}

async function tryGit(cwd, args) {
  try {
    const { stdout } = await execFileAsync(GIT_BIN, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    })
    return { ok: true, out: stdout }
  } catch {
    return { ok: false, out: '' }
  }
}

function parseAddedLinesFromDiff(diffText) {
  const entries = []
  let currentFile = null
  let nextLine = 0
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      currentFile = normPath(line.slice(6))
      continue
    }
    if (line.startsWith('+++ /dev/null')) {
      currentFile = null
      continue
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      nextLine = Number(hunk[1])
      continue
    }
    if (!currentFile) continue
    if (line.startsWith('+') && !line.startsWith('+++')) {
      entries.push({ file: currentFile, line: nextLine, text: line.slice(1) })
      nextLine += 1
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      nextLine += 1
    }
  }
  return entries
}

function scanLine({ file, line, text }, allowRules, blockers, seenSet, { fromHistory = false } = {}) {
  const historySuffix = fromHistory ? '（存在于工作树提交历史中，请重建/压缩历史后再交付）' : ''
  const record = (patId, matchText, message) => {
    if (isMatchAllowedByPushRules(file, matchText, allowRules)) return
    const key = `${patId}:${file}:${line}:${maskToken(matchText)}`
    if (seenSet.has(key)) return
    seenSet.add(key)
    blockers.push({
      level: 'block',
      code: patId,
      file,
      line,
      ...(fromHistory ? { fromHistory: true } : {}),
      message: `${message}${historySuffix}`,
    })
  }
  for (const pat of SECRET_PATTERNS) {
    pat.regex.lastIndex = 0
    let m
    while ((m = pat.regex.exec(text)) !== null) {
      record(pat.id, m[0], `检测到疑似敏感凭据（${pat.id}：${maskToken(m[0])}）`)
      if (m[0].length === 0) pat.regex.lastIndex += 1
    }
  }
  for (const pat of PERSONAL_PATH_PATTERNS) {
    pat.regex.lastIndex = 0
    let m
    while ((m = pat.regex.exec(text)) !== null) {
      record(pat.id, m[0], `检测到个人本机 DSH/Harness 绝对路径（${pat.id}）`)
      if (m[0].length === 0) pat.regex.lastIndex += 1
    }
  }
}

export async function scanWorktreeForDelivery(worktreeDir, baseSha, pushRules = null) {
  const allowRules = pushRules?.allowRules || []
  const buildArtifacts = new Set((pushRules?.buildArtifacts || []).map(normPath))
  const blockers = []
  const warnings = []
  const seenMatches = new Set()
  const forbiddenFilesReported = new Set()

  const trackedRes = baseSha ? await tryGit(worktreeDir, ['diff', '--name-only', baseSha]) : { ok: false, out: '' }
  const untrackedRes = await tryGit(worktreeDir, ['ls-files', '--others', '--exclude-standard'])
  const changedSet = new Set([
    ...trackedRes.out.split('\n').map(normPath).filter(Boolean),
    ...untrackedRes.out.split('\n').map(normPath).filter(Boolean),
  ])
  const scannedFiles = [...changedSet].sort()

  for (const rel of scannedFiles) {
    if (FORBIDDEN_FILE_RE.test(rel)) {
      forbiddenFilesReported.add(rel)
      blockers.push({
        level: 'block',
        code: 'forbidden-file',
        file: rel,
        line: 0,
        message: `禁止提交敏感凭据或密钥文件：${rel}`,
      })
      continue
    }
    if (!buildArtifacts.has(rel) && isNonCorePath(rel)) {
      warnings.push({
        level: 'warn',
        code: 'non-core-file',
        file: rel,
        line: 0,
        message: `非核心/临时文件将被跳过暂存：${rel}`,
      })
    }
    const abs = join(worktreeDir, rel)
    if (!existsSync(abs)) continue
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    if (!st.isFile()) continue
    if (st.size > BLOCK_FILE_BYTES) {
      blockers.push({
        level: 'block',
        code: 'file-too-large',
        file: rel,
        line: 0,
        message: `文件超过 50 MiB 硬阻断上限（${Math.round(st.size / (1024 * 1024))} MiB）：${rel}`,
      })
    } else if (st.size > WARN_FILE_BYTES && !buildArtifacts.has(rel)) {
      warnings.push({
        level: 'warn',
        code: 'large-file',
        file: rel,
        line: 0,
        message: `文件超过 1 MiB（未声明为构建产物）：${rel}`,
      })
    }
  }

  // Scan added lines from tracked diff against baseSha.
  if (baseSha) {
    const diffRes = await tryGit(worktreeDir, ['diff', '--no-ext-diff', '--no-textconv', '--unified=0', baseSha])
    if (diffRes.ok && diffRes.out) {
      for (const entry of parseAddedLinesFromDiff(diffRes.out)) {
        if (!FORBIDDEN_FILE_RE.test(entry.file)) {
          scanLine(entry, allowRules, blockers, seenMatches)
        }
      }
    }

    // Scan commit history in baseSha..HEAD so committed-then-removed secrets or files cannot slip through.
    const histFilesRes = await tryGit(worktreeDir, ['log', '--name-only', '--pretty=format:', `${baseSha}..HEAD`])
    if (histFilesRes.ok && histFilesRes.out) {
      for (const raw of histFilesRes.out.split('\n')) {
        const rel = normPath(raw.trim())
        if (!rel || !FORBIDDEN_FILE_RE.test(rel) || forbiddenFilesReported.has(rel)) continue
        forbiddenFilesReported.add(rel)
        blockers.push({
          level: 'block',
          code: 'forbidden-file-in-history',
          file: rel,
          line: 0,
          fromHistory: true,
          message: `提交历史中包含禁止提交的敏感凭据或密钥文件：${rel}（请重建/压缩历史后再交付）`,
        })
      }
    }

    const histDiffRes = await tryGit(worktreeDir, ['log', '-p', '--no-ext-diff', '--no-textconv', '--unified=0', '--pretty=format:', `${baseSha}..HEAD`])
    if (histDiffRes.ok && histDiffRes.out) {
      for (const entry of parseAddedLinesFromDiff(histDiffRes.out)) {
        if (!FORBIDDEN_FILE_RE.test(entry.file)) {
          scanLine(entry, allowRules, blockers, seenMatches, { fromHistory: true })
        }
      }
    }
  }

  // Scan untracked text files that aren't already caught by forbidden filename.
  for (const rel of untrackedRes.out.split('\n').map(normPath).filter(Boolean)) {
    if (FORBIDDEN_FILE_RE.test(rel) || isNonCorePath(rel)) continue
    const abs = join(worktreeDir, rel)
    if (!existsSync(abs)) continue
    let st
    try { st = statSync(abs) } catch { continue }
    if (!st.isFile() || st.size === 0 || st.size > TEXT_SCAN_LIMIT) continue
    let buf
    try { buf = readFileSync(abs) } catch { continue }
    if (buf.includes(0)) continue
    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      scanLine({ file: rel, line: i + 1, text: lines[i] }, allowRules, blockers, seenMatches)
    }
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    scannedFiles,
  }
}
