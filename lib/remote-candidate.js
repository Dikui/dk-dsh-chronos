import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { boundedCommitDiff } from './review-diff.js'

const messages = {
  REMOTE_NO_CANDIDATE: 'No new reviewable fix branch is available.',
  REMOTE_CANDIDATE_CHANGED: 'The remote candidate or its binding changed. Refresh the review.',
  REMOTE_WORKTREE_CONFLICT: 'The issue worktree cannot be aligned without risking local changes.',
}
const conflict = code => Object.assign(new Error(messages[code]), { code, status: 409 })
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
const run = (engine, cwd, ...args) => engine.git.git(cwd, ['--no-replace-objects', '--no-optional-locks', ...args])

async function boundTarget(engine, repoCfg, rec) {
  const target = await engine.checkTarget(repoCfg, rec)
  if (!['awaiting-approval', 'needs-decision', 'failed'].includes(rec.phase) || rec.mergeIntent || rec.mergeReceipt ||
      rec.worktree !== target.dir || rec.branch !== target.branch || target.baseBranch === target.branch) throw conflict('REMOTE_CANDIDATE_CHANGED')
  await engine.checkWorktree(target)
  return target
}

// One advertisement for both refs. Ref names come only from the verified target.
export async function remoteTips(engine, target) {
  const refs = [target.branch, target.baseBranch].map(branch => `refs/heads/${branch}`)
  const lines = typeof engine.git.remoteRefs === 'function'
    ? await engine.git.remoteRefs(target.checkout, target.remote, refs)
    : await run(engine, target.checkout, 'ls-remote', '--refs', '--', target.remote, ...refs)
  const found = new Map()
  for (const line of lines.split('\n').filter(Boolean)) {
    const [sha, ref] = line.split('\t')
    if (!refs.includes(ref) || !oid(sha) || found.has(ref)) throw conflict('REMOTE_CANDIDATE_CHANGED')
    found.set(ref, sha)
  }
  return refs.map(ref => found.get(ref))
}

async function pinnedCandidate(engine, target, rec) {
  const [headSha, baseSha] = await remoteTips(engine, target)
  const published = rec.publishedSha ?? rec.review?.publishedSha ?? ''
  if (!headSha || !baseSha || headSha === baseSha || (published === headSha && rec.review?.remoteCandidate !== true)) throw conflict('REMOTE_NO_CANDIDATE')
  const git = (...args) => run(engine, target.checkout, ...args)
  // Fetch precisely those advertised objects, not a moving ref. No destination,
  // implicit refmap, tags, pruning, FETCH_HEAD, or submodule/maintenance side effects.
  await git('fetch', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-auto-maintenance', '--no-write-commit-graph',
    '--recurse-submodules=no', '--refmap=', '--', target.remote, headSha, baseSha)
  const commitsAhead = Number(await git('rev-list', '--count', `${baseSha}..${headSha}`))
  if (!(commitsAhead > 0)) throw conflict('REMOTE_NO_CANDIDATE')
  try {
    await git('merge-base', baseSha, headSha)
    const protectedTips = published === '' ? [] : [published]
    if (rec.review?.commitsAhead > 0) protectedTips.push(rec.review.headSha)
    for (const sha of new Set(protectedTips)) {
      if (!oid(sha)) throw new Error()
      await git('merge-base', '--is-ancestor', sha, headSha)
    }
  } catch { throw conflict('REMOTE_NO_CANDIDATE') }
  const names = await records(engine, target.checkout, 'ls-tree', '--name-only', '-z', headSha)
  if (names.some(name => name.toLowerCase() === '.chronos')) throw conflict('REMOTE_NO_CANDIDATE')
  return { headSha, baseSha, branch: target.branch, baseBranch: target.baseBranch, commitsAhead }
}

/** Inspect actual remote objects; never rely on a possibly stale tracking ref or the worktree index. */
export async function inspectRemoteCandidate(engine, repoCfg, rec, { includeDiff = true } = {}) {
  try {
    const target = await boundTarget(engine, repoCfg, rec)
    const c = await pinnedCandidate(engine, target, rec)
    return includeDiff ? { ...c, ...await boundedCommitDiff(target.checkout, c.baseSha, c.headSha) } : c
  } catch (err) { throw Object.hasOwn(messages, err.code) ? err : conflict('REMOTE_CANDIDATE_CHANGED') }
}

const safeConfig = ['--no-replace-objects', '--no-optional-locks', '-c', 'core.filemode=true', '-c', 'core.symlinks=true',
  '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.splitIndex=false']

const unsafe = () => conflict('REMOTE_WORKTREE_CONFLICT')

// Preserve path whitespace. An unrepresentable filename is not safe to act on.
async function records(engine, dir, ...args) {
  const { stdout } = await engine.git.exec('git', [...safeConfig, ...args], { cwd: dir, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 })
  return new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(stdout).split('\0').filter(Boolean)
}

async function treeEntries(engine, dir, sha) {
  const entries = new Map()
  for (const record of await records(engine, dir, 'ls-tree', '-r', '-z', sha)) {
    const tab = record.indexOf('\t'), [mode, type, hash] = record.slice(0, tab).split(' '), path = record.slice(tab + 1)
    if (tab < 0 || type !== 'blob' || !['100644', '100755', '120000'].includes(mode) || !oid(hash) ||
        path.split('/').some(p => !p || ['.', '..', '.git'].includes(p.toLowerCase()))) throw unsafe()
    entries.set(path, { mode, hash })
  }
  return entries
}

// Git compares filtered blobs and can trust stat-cache bits; neither proves byte-for-byte equality.
async function onDisk(dir, path, algorithm) {
  let file = dir
  const parts = path.split('/')
  try {
    for (const part of parts.slice(0, -1)) {
      file = join(file, part)
      if (!(await lstat(file)).isDirectory()) return null // never follow an ancestor symlink
    }
    file = join(file, parts.at(-1))
    const stat = await lstat(file)
    if (stat.isDirectory()) return null // directory/file transitions are checked through their leaf paths
    if (!stat.isFile() && !stat.isSymbolicLink()) throw unsafe()
    const link = stat.isSymbolicLink() ? await readlink(file, { encoding: 'buffer' }) : null
    const hash = createHash(algorithm).update(`blob ${link?.length ?? stat.size}\0`)
    if (link) hash.update(link)
    else for await (const chunk of createReadStream(file)) hash.update(chunk)
    return { mode: link ? '120000' : (stat.mode & 0o100) ? '100755' : '100644', hash: hash.digest('hex') }
  } catch (err) { if (['ENOENT', 'ENOTDIR'].includes(err.code)) return null; throw err }
}

function prefixes(path) {
  const parts = path.split('/'); return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

async function checkIgnored(engine, dir, next) {
  const canonical = p => p.normalize('NFD').toLowerCase(), paths = new Map()
  for (const leaf of next.keys()) for (const path of prefixes(leaf)) {
    const key = canonical(path)
    if (!paths.has(key)) paths.set(key, new Set())
    paths.get(key).add(path)
  }
  const ignored = await records(engine, dir, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z')
  for (const raw of ignored) {
    const leaf = raw.replace(/\/$/, '')
    for (const path of prefixes(leaf)) for (const alias of paths.get(canonical(path)) ?? []) {
      if (path !== leaf && !next.has(alias)) continue // unrelated siblings in the same directory
      if (path === alias) throw unsafe()
      // Distinct spellings may name one file on a case/normalization-insensitive mount, regardless of Git config.
      const actual = await lstat(join(dir, path), { bigint: true })
      try {
        const other = await lstat(join(dir, alias), { bigint: true })
        if (actual.ino === other.ino && actual.dev === other.dev) throw unsafe()
      } catch (err) { if (!['ENOENT', 'ENOTDIR'].includes(err.code)) throw err }
    }
  }
}

async function inspectDisk(engine, dir, oldHead, headSha) {
  const old = await treeEntries(engine, dir, oldHead), next = await treeEntries(engine, dir, headSha)
  await checkIgnored(engine, dir, next)
  const untracked = await records(engine, dir, 'ls-files', '--others', '--exclude-standard', '-z')
  const matches = (a, b) => a?.mode === b?.mode && a?.hash === b?.hash
  let was = untracked.every(p => old.has(p)), willBe = untracked.every(p => next.has(p))
  for (const path of new Set([...old.keys(), ...next.keys()])) {
    const actual = await onDisk(dir, path, headSha.length === 40 ? 'sha1' : 'sha256')
    was &&= matches(actual, old.get(path)); willBe &&= matches(actual, next.get(path))
    if (!was && !willBe) break
  }
  return { was, willBe }
}

async function verifyIndex(engine, t, git) {
  const owners = await engine.git.branchCheckouts(t.checkout, `refs/heads/${t.branch}`)
  if (owners.length !== 1 || owners[0] !== t.dir) throw unsafe()
  const flags = await records(engine, t.dir, 'ls-files', '-v', '-z')
  if (flags.some(record => !record.startsWith('H '))) throw unsafe()
  const admin = await git('rev-parse', '--absolute-git-dir')
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START']) {
    try { await lstat(join(admin, marker)) } catch (err) { if (err.code === 'ENOENT') continue; throw err }
    throw unsafe()
  }
}

async function fastForward(engine, t, c, expectedLocalHead) {
  const git = (...args) => engine.git.git(t.dir, [...safeConfig, ...args])
  await verifyIndex(engine, t, git)
  const oldHead = await git('rev-parse', 'HEAD')
  if (expectedLocalHead && oldHead !== expectedLocalHead) throw conflict('REMOTE_CANDIDATE_CHANGED')
  await git('merge-base', '--is-ancestor', oldHead, c.headSha)
  const oldTree = await git('rev-parse', `${oldHead}^{tree}`), newTree = await git('rev-parse', `${c.headSha}^{tree}`)
  const indexTree = await git('write-tree')
  if (indexTree !== oldTree && indexTree !== newTree) throw conflict('REMOTE_WORKTREE_CONFLICT')
  const { was, willBe } = await inspectDisk(engine, t.dir, oldHead, c.headSha)
  // Disk verification can be lengthy. Do not start checkout against an expired remote decision.
  const [head, base] = await remoteTips(engine, t)
  if (head !== c.headSha || base !== c.baseSha) throw conflict('REMOTE_CANDIDATE_CHANGED')
  await engine.checkWorktree(t, oldHead)
  if (willBe) {
    // Index-only two-tree update. In particular, never rewrite matching untracked files.
    if (indexTree !== newTree) await git('read-tree', '-m', '-i', oldHead, c.headSha)
  } else if (was && indexTree === oldTree) {
    // Two-tree checkout, only after independently checking obstructions (including ignored files).
    await git('read-tree', '-m', '-u', '--no-recurse-submodules', oldHead, c.headSha)
  } else throw conflict('REMOTE_WORKTREE_CONFLICT')
  // CAS, not a branch switch, merge or push. After interruption an already-aligned
  // index/worktree with the original HEAD is a valid input to the same operation.
  if (await git('write-tree') !== newTree || await git('symbolic-ref', '-q', 'HEAD') !== `refs/heads/${t.branch}`) throw unsafe()
  if (oldHead !== c.headSha) await git('update-ref', '--no-deref', `refs/heads/${t.branch}`, c.headSha, oldHead)
}

/** Called only after an explicit owner decision. Recheck the remote pair before touching the issue checkout. */
export async function alignRemoteCandidate(engine, repoCfg, rec, candidate, expectedLocalHead) {
  let target, current
  try {
    target = await boundTarget(engine, repoCfg, rec)
    current = await pinnedCandidate(engine, target, rec)
    if (['headSha', 'baseSha', 'branch', 'baseBranch'].some(k => current[k] !== candidate?.[k])) throw new Error()
  } catch { throw conflict('REMOTE_CANDIDATE_CHANGED') }
  try { await fastForward(engine, target, current, expectedLocalHead) } catch (err) {
    throw err.code === 'REMOTE_CANDIDATE_CHANGED' ? err : unsafe()
  }
}
