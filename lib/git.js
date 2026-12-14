import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const RESULT_DIR = '.chronos'
const RESULT_NAME = `${RESULT_DIR}/result.json`

// Resolve existing prefix before creating anything (including a configured path via symlink).
function physicalLocation(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path)
  return join(physicalLocation(dirname(path)), basename(path))
}

function contains(parent, path) {
  const rel = relative(parent, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function fixBranch(number) { return `fix/issue-${number}` }

// Match transport diagnostics, not Git's generic "Could not read from remote
// repository" (which also covers authentication and missing repositories).
function disconnected(error) {
  if (error?.killed && error.signal === 'SIGKILL' && error.code == null) return true // our read deadline
  const stderr = String(error?.stderr ?? '')
  return /^(?:(?:kex_exchange_identification|ssh_exchange_identification): (?:read: )?)?Connection (?:closed|reset) by [^\n]+$|^ssh: connect to host \S+ port \d+: (?:Connection timed out|Connection refused|No route to host)$|^fatal: unable to access '[^'\n]+': (?:Recv failure: Connection reset by peer|Failed to connect to [^\n]+|Connection timed out[^\n]*|Could not resolve (?:host|proxy):[^\n]+|Proxy CONNECT aborted[^\n]*|Received HTTP code 5\d\d from proxy[^\n]*|Empty reply from server[^\n]*|(?:OpenSSL|LibreSSL) SSL_connect:[^\n]+|SSL_ERROR_SYSCALL[^\n]*|GnuTLS recv error[^\n]*|HTTP\/2 stream[^\n]*|unexpected disconnect[^\n]*)$/im.test(stderr)
}

function githubReadUrl(fetch, id, urls) {
  const path = id?.match(/^github\.com\/([\w.-]+\/[\w.-]+)$/)?.[1]
  if (!path || path.split('/').some(part => part === '.' || part === '..')) return
  if (![path, `${path}.git`].some(p => fetch === `git@github.com:${p}` || fetch === `ssh://git@github.com/${p}`)) return
  const https = `https://github.com/${path}.git`
  if (urls.includes(https)) return https
}

export class Git {
  // Shared by linked worktrees only after remoteIdentity checked GitHub's URLs.
  #verifiedReads = new Map()
  constructor({ exec = run } = {}) { this.exec = exec }

  async #readRemote(dir, remote, command, beforeWrite) {
    const read = async args => {
      beforeWrite?.()
      return (await this.exec('git', args, { cwd: dir, maxBuffer: 32 * 1024 * 1024, timeout: 30_000, killSignal: 'SIGKILL',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never' } })).stdout
    }
    try { return await read(command(remote)) } catch (error) {
      if (!disconnected(error)) throw error
      const key = JSON.stringify([await this.commonDir(dir), remote])
      const proof = this.#verifiedReads.get(key)
      if (proof) {
        const current = await this.git(dir, ['remote', 'get-url', '--all', remote])
        const push = await this.git(dir, ['remote', 'get-url', '--push', '--all', remote])
        if (current !== proof.fetch || push !== proof.push ||
            await this.git(dir, ['ls-remote', '--get-url', proof.https]) !== proof.https) {
          throw new Error('Git remote no longer matches the verified GitHub repository.')
        }
        try { return await read(['-c', `http.${proof.https}.followRedirects=false`, ...command(proof.https, true)]) } catch (retry) {
          if (!disconnected(retry)) throw retry
          error = retry
        }
      }
      throw Object.assign(new Error('Git remote read is temporarily unavailable.', { cause: error }), { code: 'CHRONOS_GIT_READ_UNAVAILABLE' })
    }
  }

  async git(cwd, args) {
    const { stdout } = await this.exec('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 })
    return stdout.trim()
  }

  async tryGit(cwd, args) {
    try { return { ok: true, out: await this.git(cwd, args) } } catch (err) { return { ok: false, out: String(err.stderr || err.message || err) } }
  }

  // A narrowly scoped grant: compare raw committed bytes, not parsed objects
  // (JSON.parse alone silently drops duplicate keys and normalizes numbers).
  async onlyRootPatchBump(cwd, base, head) {
    try {
      const manifest=async sha=>{
        const entry=await this.git(cwd,['--no-replace-objects','ls-tree',sha,'--','package.json'])
        if (!/^100644 blob [a-f\d]{40}\tpackage\.json$/.test(entry)) throw Error('not a regular manifest')
        const {stdout}=await this.exec('git',['--no-replace-objects','cat-file','blob',`${sha}:package.json`],
          {cwd,encoding:'buffer',maxBuffer:256*1024,timeout:5000})
        const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(stdout)
        const {version}=JSON.parse(text)
        if (typeof version!=='string' || !/^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/.test(version) ||
            /\\u[0-9a-f]{4}/i.test(text) || text.match(/"version"\s*:/g)?.length!==1) throw Error('ambiguous version')
        return {text,version}
      }
      const before=await manifest(base), after=await manifest(head)
      const [major,minor,patch]=before.version.split('.')
      return after.version===`${major}.${minor}.${Number(patch)+1}` &&
        before.text.replace(/("version"\s*:\s*")[\d.]+"/,`$1${after.version}"`)===after.text
    } catch { return false }
  }

  commonDir(repoPath) { return this.git(repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']) }

  /** Keeps the session's result file out of `git status` and out of commits. */
  excludeResultDir(commonDir) {
    const file = join(commonDir, 'info', 'exclude')
    mkdirSync(join(commonDir, 'info'), { recursive: true })
    const cur = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (!cur.split('\n').includes(`/${RESULT_DIR}/`)) appendFileSync(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}/${RESULT_DIR}/\n`)
  }

  async issueLocation(repoCfg, number, worktreeRoot, existing) {
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('invalid issue number')
    if (![repoCfg.owner, repoCfg.name].every(s => typeof s === 'string' && /^[\w.-]+$/.test(s))) throw new Error('invalid worktree owner/name')
    if (!isAbsolute(repoCfg.path) || !isAbsolute(worktreeRoot)) throw new Error('repo and worktreeRoot must be absolute')
    const repoPath = realpathSync(repoCfg.path)
    const commonDir = realpathSync(await this.commonDir(repoPath))
    if (commonDir !== join(repoPath, '.git') || !lstatSync(commonDir).isDirectory()) throw new Error('expected a local .git directory for the writable metadata grant')
    if (realpathSync(await this.git(repoPath, ['rev-parse', '--show-toplevel'])) !== repoPath ||
        realpathSync(await this.git(repoPath, ['rev-parse', '--absolute-git-dir'])) !== commonDir) throw new Error('expected the main repo checkout')
    const dir = join(physicalLocation(resolve(worktreeRoot)), `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}`)
    if ([repoPath, commonDir].some(path => contains(path, dir) || contains(dir, path))) throw new Error('worktree overlaps main checkout or git metadata')
    const branch = fixBranch(number)
    if (existing?.sessionId || existing?.worktree || existing?.branch || existing?.repoPath || existing?.commonDir) {
      if (!existing.worktree || !isAbsolute(existing.worktree) || existing.branch !== branch ||
          realpathSync(existing.worktree) !== realpathSync(dir) ||
          (existing.repoPath !== undefined && existing.repoPath !== repoPath) ||
          (existing.commonDir !== undefined && existing.commonDir !== commonDir)) throw new Error('recorded repo/worktree/branch identity mismatch')
    }
    return { repoPath, dir, branch, commonDir, base: `${repoCfg.remote}/${repoCfg.baseBranch}` }
  }

  /** Read-only checks; do not trust a .git marker, a process cwd, or a saved branch name alone. */
  async verifyWorktree(repoCfg, number, worktreeRoot, { existing } = {}) {
    const wt = await this.issueLocation(repoCfg, number, worktreeRoot, existing)
    const dir = realpathSync(wt.dir)
    const root = realpathSync(worktreeRoot)
    if (dir !== join(root, `${repoCfg.owner}__${repoCfg.name}`, `issue-${number}`) ||
        dir === wt.repoPath || !lstatSync(join(dir, '.git')).isFile()) throw new Error('invalid linked worktree location')
    if (realpathSync(await this.git(dir, ['rev-parse', '--show-toplevel'])) !== dir ||
        realpathSync(await this.commonDir(dir)) !== wt.commonDir) throw new Error('worktree belongs to another repo')
    if (await this.git(dir, ['symbolic-ref', '-q', 'HEAD']) !== `refs/heads/${wt.branch}`) throw new Error('worktree branch mismatch')
    const admin = realpathSync(await this.git(dir, ['rev-parse', '--absolute-git-dir']))
    if (dirname(admin) !== join(wt.commonDir, 'worktrees') ||
        realpathSync(readFileSync(join(admin, 'gitdir'), 'utf8').trimEnd()) !== join(dir, '.git')) throw new Error('worktree registration mismatch')
    await this.verifyResultSlot(dir)
    return { ...wt, dir, reused: true }
  }

  async verifyResultSlot(dir) {
    const resultDir = join(dir, RESULT_DIR)
    const parent = lstatSync(resultDir, { throwIfNoEntry: false })
    if (parent && !parent.isDirectory()) throw new Error('invalid result directory')
    const report = lstatSync(join(resultDir, 'result.json'), { throwIfNoEntry: false })
    if (report && (!report.isFile() || report.nlink !== 1)) throw new Error('invalid result file')
    // Include the commit as well as the index: `rm --cached` can leave a
    // tracked file in place, where clearResult must never unlink it.
    if (await this.git(dir, ['ls-files', '--cached', '--with-tree=HEAD', '--', RESULT_NAME])) throw new Error('tracked result path belongs to the repository')
  }

  async prepareWorktree(repoCfg, number, worktreeRoot, { existing, beforeWrite } = {}) {
    const wt = await this.issueLocation(repoCfg, number, worktreeRoot, existing)
    // Do not prune orphaned registrations or reset a branch to make a stale path fit.
    const found = lstatSync(wt.dir, { throwIfNoEntry: false }) !== undefined
    if (found) {
      if (beforeWrite && !existing?.worktree) throw new Error('unowned worktree appeared before owner dispatch')
      await this.verifyWorktree(repoCfg, number, worktreeRoot, { existing })
      if (!existing?.worktree && existsSync(join(wt.dir, RESULT_NAME))) throw new Error('stale result in an unowned worktree')
    } else {
      beforeWrite?.()
      mkdirSync(worktreeRoot, { recursive: true })
      const parent = dirname(wt.dir)
      const info = lstatSync(parent, { throwIfNoEntry: false })
      if (info && !info.isDirectory()) throw new Error('invalid linked worktree parent')
      mkdirSync(parent, { recursive: true })
    }
    await this.#fetchBase(wt.repoPath, repoCfg.remote, repoCfg.baseBranch, beforeWrite)
    if (!found) {
      // An owner request starts at the freshly fetched commit, not a tracking ref
      // which a custom refspec or a concurrent fetch may have left elsewhere.
      const start = beforeWrite ? await this.git(wt.repoPath, ['rev-parse','FETCH_HEAD^{commit}']) : wt.base
      if (beforeWrite && lstatSync(wt.dir,{throwIfNoEntry:false})) throw new Error('unowned worktree appeared before owner dispatch')
      beforeWrite?.()
      await this.git(wt.repoPath, ['worktree', 'add', '-b', wt.branch, wt.dir, start])
    }
    const checked = await this.verifyWorktree(repoCfg, number, worktreeRoot, { existing })
    beforeWrite?.()
    this.excludeResultDir(checked.commonDir)
    return { ...checked, reused: found }
  }

  async commitsAhead(dir, base) {
    return Number(await this.git(dir, ['rev-list', '--count', `${base}..HEAD`])) || 0
  }

  async dirtyFiles(dir) {
    const out = await this.git(dir, ['status', '--porcelain', '-uall', '--ignore-submodules=none'])
    return out ? out.split('\n') : []
  }

  /** Preserve a failed round's uncommitted work so a new round can start from a clean tree. */
  async stash(dir, message, beforeWrite) {
    const head = await this.head(dir)
    beforeWrite?.()
    await this.git(dir, ['stash', 'push', '--include-untracked', '--message', message])
    // The stack is shared by all worktrees; use this operation's unique message, not its position.
    const entries = await this.git(dir, ['stash', 'list', '--format=%gd%x09%H%x09%gs'])
    const [entry] = entries.split('\n').map(line => line.split('\t')).filter(([, , subject]) => subject?.endsWith(`: ${message}`))
    if (!entry) throw new Error('Could not identify the saved worktree changes.')
    const [ref, sha] = entry
    return { ref, sha, head, at: new Date().toISOString() }
  }

  async head(dir) { return this.git(dir, ['rev-parse', 'HEAD']) }

  async log(dir, base) { return this.git(dir, ['log', '--oneline', `${base}..HEAD`]) }

  /** Rebase in a private detached worktree; preserve the user's reviewed tree even on failure. */
  async withMergeCandidate(checkout, headSha, fn) {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-merge-'))), dir = join(parent, 'candidate')
    try {
      await this.git(checkout, ['worktree', 'add', '--detach', dir, headSha])
      try { return await fn(dir) } finally { await this.tryGit(checkout, ['worktree', 'remove', '--force', dir]) }
    } finally { try { rmdirSync(parent) } catch { /* interrupted cleanup: never remove unrelated data */ } }
  }

  #fetchBase(dir, remote, branch, beforeWrite, {noHooks=false} = {}) {
    // A URL fetch has no named remote's refspec. Bind the source and tracking
    // ref explicitly, so worktree add never starts from stale origin/<base>.
    const src = `refs/heads/${branch}`
    return this.#readRemote(dir, remote, (from, fallback) => [...(noHooks ? ['-c','core.hooksPath=/dev/null'] : []), 'fetch', '--no-tags', from,
      fallback ? `+${src}:refs/remotes/${remote}/${branch}` : src], beforeWrite)
  }

  async remoteBase(dir, remote, branch, beforeWrite, options) {
    await this.#fetchBase(dir, remote, branch, beforeWrite, options)
    return this.git(dir, ['rev-parse', 'FETCH_HEAD^{commit}'])
  }

  async rebaseOnBase(dir, repoCfg) {
    const base = await this.remoteBase(dir, repoCfg.remote, repoCfg.baseBranch)
    const r = await this.tryGit(dir, ['rebase', base])
    return r.ok ? base : null
  }

  branch(dir) { return this.git(dir, ['symbolic-ref', '--short', 'HEAD']) }

  async remoteIdentity(dir, remote, urls) {
    const identity = (url) => {
      // GitHub advertises HTTPS + SSH clone URLs. Strip transport/userinfo,
      // never persist credentials; exact local paths support offline remotes.
      if (url.startsWith('/')) return url
      const scp = /^[\w.-]+@([\w.-]+):([^?#]+)$/.exec(url)
      if (scp) return `${scp[1].toLowerCase()}/${scp[2]}`.replace(/\.git$/, '')
      try {
        const u = new URL(url)
        if (['https:', 'ssh:', 'git:', 'http:'].includes(u.protocol)) return `${u.host.toLowerCase()}${u.pathname}`.replace(/\.git$/, '')
      } catch { /* unrecognised URL */ }
      return null
    }
    const known = urls.map(identity).filter(Boolean)
    const single = (url) => /[\r\n]/.test(url) ? null : identity(url)
    const key = JSON.stringify([await this.commonDir(dir), remote])
    this.#verifiedReads.delete(key)
    const fetchUrl = await this.git(dir, ['remote', 'get-url', '--all', remote])
    const pushUrl = await this.git(dir, ['remote', 'get-url', '--push', '--all', remote])
    const fetch = single(fetchUrl), push = single(pushUrl)
    if (!fetch || !push || !known.includes(fetch) || !known.includes(push)) throw new Error('Git remote does not match the configured repository.')
    const https = githubReadUrl(fetchUrl, fetch, urls)
    if (https && fetch === push) this.#verifiedReads.set(key, { fetch: fetchUrl, push: pushUrl, https })
    return push
  }

  async remoteHead(dir, remote, branch) {
    const ref = `refs/heads/${branch}`
    const out = await this.#readRemote(dir, remote, from => ['ls-remote', '--refs', from, ref])
    if (out === '') return ''
    const match = /^([\da-f]{40})\t([^\t\r\n]+)$/.exec(out.replace(/\r?\n$/, ''))
    if (!match || match[2] !== ref) throw new Error('Invalid remote ref response.')
    return match[1]
  }

  remoteRefs(dir, remote, refs) {
    return this.#readRemote(dir, remote, from => ['--no-replace-objects', '--no-optional-locks', 'ls-remote', '--refs', '--', from, ...refs])
  }

  pushBranch(dir, remote, branch, sha, expectedRemote) {
    const ref = `refs/heads/${branch}`
    return this.git(dir, ['-c', 'push.followTags=false', 'push', `--force-with-lease=${ref}:${expectedRemote}`, remote, `${sha}:${ref}`])
  }

  /** Fast-forward only, with an atomic lease on the exact target the owner reviewed. */
  async pushPinnedBase(dir, remote, branch, sha, baseSha) {
    if (![sha, baseSha].every(s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s)) || sha === baseSha ||
        !(await this.tryGit(dir, ['--no-replace-objects', 'merge-base', '--is-ancestor', baseSha, sha])).ok) throw new Error('Not a verified fast-forward.')
    const ref = `refs/heads/${branch}`
    const args = ['--no-replace-objects', '-c','push.followTags=false','push','--porcelain',`--force-with-lease=${ref}:${baseSha}`,remote,`${sha}:${ref}`]
    try { await this.git(dir,args); return { rejected:false } } catch (err) {
      return { rejected:String(err.stdout ?? '').split('\n').some(line => line.startsWith(`!\t${sha}:${ref}\t`)) }
    }
  }

  async pushToBase(dir, remote, baseBranch, sha) {
    const ref = `refs/heads/${baseBranch}`
    const args = ['-c', 'push.followTags=false', 'push', '--porcelain', remote, `${sha}:${ref}`]
    try { await this.git(dir, args); return { rejected: false } } catch (err) {
      // Git's machine-readable (!) ref status is a definitive rejection.
      // Network errors have unknown outcome and must never be submitted again.
      return { rejected: String(err.stdout ?? '').split('\n').some(line => line.startsWith(`!\t${sha}:${ref}\t`)) }
    }
  }

  /** Observe the actual remote ref, including a fast-forward after our push. */
  async remoteContains(dir, remote, branch, sha) {
    const tip = await this.remoteHead(dir, remote, branch)
    if (tip === sha) return true
    if (!tip) return false
    await this.git(dir, ['fetch', '--no-tags', remote, `refs/heads/${branch}`])
    return (await this.tryGit(dir, ['merge-base', '--is-ancestor', sha, tip])).ok
  }

  deleteRemoteBranch(dir, remote, branch, expectedSha) {
    const ref = `refs/heads/${branch}`
    return this.tryGit(dir, ['-c', 'push.followTags=false', 'push', `--force-with-lease=${ref}:${expectedSha}`, remote, `:${ref}`])
  }

  async gitRecords(cwd, args) {
    const { stdout } = await this.exec('git', [...args, '-z'], { cwd, maxBuffer: 32 * 1024 * 1024 })
    return stdout.split('\0').filter(Boolean) // preserve literal whitespace in paths
  }

  async branchCheckouts(repoPath, ref) {
    const fields = await this.gitRecords(repoPath, ['worktree', 'list', '--porcelain'])
    let checkout
    const owners = []
    for (const field of fields) {
      if (field.startsWith('worktree ')) checkout = field.slice(9)
      else if (field === `branch ${ref}`) owners.push(checkout)
    }
    return owners
  }

  /** Prove dir is the only checkout of the reviewed issue branch and holds nothing the user added. */
  async checkCleanCheckout(repoPath, dir, branch, reviewedHead, { allowStashable = false } = {}) {
    const ref = `refs/heads/${branch}`
    if (!/^fix\/issue-[1-9]\d*$/.test(branch) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(reviewedHead) ||
        await this.git(dir, ['symbolic-ref', '-q', 'HEAD']) !== ref || await this.head(dir) !== reviewedHead) throw new Error('reviewed issue branch or HEAD changed')
    const owners = await this.branchCheckouts(repoPath, ref)
    if (owners.length !== 1 || owners[0] !== realpathSync(dir)) throw new Error('issue branch checkout mismatch')
    await this.verifyResultSlot(dir)
    if ((await this.gitRecords(dir, ['ls-files', '-v'])).some(name => /^[a-zS] /.test(name))) throw new Error('index flags may conceal user edits')
    if (!allowStashable && (await this.dirtyFiles(dir)).length) throw new Error('preserving dirty worktree')
    // A stash with --include-untracked cannot preserve ignored files. Keep
    // NUL-delimited paths untrimmed so a lookalike cannot match the reserved slot.
    const other = ['ls-files', '--others', ...(allowStashable ? ['--ignored','--exclude-standard'] : [])]
    if ((await this.gitRecords(dir, other)).some(name => name !== RESULT_NAME)) throw new Error('preserving untracked or ignored files in worktree')
    return ref
  }

  async checkIdleCheckout(dir) {
    const admin = await this.git(dir, ['rev-parse', '--absolute-git-dir'])
    for (const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_START','index.lock']) {
      if (lstatSync(join(admin,marker), { throwIfNoEntry:false })) throw new Error('another Git operation is in progress')
    }
  }

  async fastForwardIssueCheckout(target, oldHead, baseSha, beforeWrite) {
    const {checkout,dir,branch} = target
    await this.checkIdleCheckout(dir)
    await this.checkCleanCheckout(checkout,dir,branch,oldHead)
    if (oldHead === baseSha) return
    await this.git(dir, ['--no-replace-objects','merge-base','--is-ancestor',oldHead,baseSha])
    beforeWrite?.()
    await this.git(dir, ['--no-replace-objects','-c','core.hooksPath=/dev/null','-c','merge.autoStash=false','merge','--ff-only','--no-overwrite-ignore',baseSha])
    await this.checkCleanCheckout(checkout,dir,branch,baseSha)
  }

  /** Keep an abandoned tip reachable under a private ref; never a user-visible branch. */
  async preserveTip(dir, ref, sha, beforeWrite, {noHooks=false} = {}) {
    if (!/^refs\/chronos\/preserved\/[A-Za-z0-9._\/-]+$/.test(ref) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new Error('invalid preservation ref')
    // The private ref is content-addressed. Never follow a symbolic ref or replace a different tip.
    const current = await this.tryGit(dir, ['show-ref','--verify','--hash',ref])
    beforeWrite?.()
    await this.git(dir, [...(noHooks ? ['-c','core.hooksPath=/dev/null'] : []),'update-ref','--no-deref',ref,sha,current.ok ? sha : '0'.repeat(sha.length)])
    return ref
  }

  /**
   * Realign a clean issue checkout with the base after its own failed-round tip
   * was preserved. Explicit rerun only: the tip stays reachable via preserveRef,
   * so a non-fast-forward move never discards a commit.
   */
  async rewriteIssueCheckout(target, oldHead, baseSha, preserveRef, beforeWrite) {
    const {checkout,dir,branch} = target
    await this.checkIdleCheckout(dir)
    await this.checkCleanCheckout(checkout,dir,branch,oldHead)
    if (oldHead === baseSha) return
    await this.preserveTip(dir, preserveRef, oldHead, beforeWrite)
    await this.checkIdleCheckout(dir)
    await this.checkCleanCheckout(checkout,dir,branch,oldHead)
    beforeWrite?.()
    await this.git(dir, ['--no-replace-objects','-c','core.hooksPath=/dev/null','reset','--keep','--quiet',baseSha])
    await this.checkCleanCheckout(checkout,dir,branch,baseSha)
  }

  /** Remove a verified issue checkout but keep its branch ref: a close is not proof of a merge. */
  async removeCheckout(repoPath, dir, branch, reviewedHead) {
    const ref = await this.checkCleanCheckout(repoPath, dir, branch, reviewedHead)
    await this.git(repoPath, ['worktree', 'remove', dir])
    if ((await this.branchCheckouts(repoPath, ref)).length) throw new Error('issue branch has a new checkout')
    return ref
  }

  /** Remove only a verified issue checkout. A failed removal never deletes the ref. */
  async removeWorktree(repoPath, dir, branch, reviewedHead) {
    const ref = await this.removeCheckout(repoPath, dir, branch, reviewedHead)
    await this.git(repoPath, ['update-ref', '--no-deref', '-d', ref, reviewedHead])
  }
}
