import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'

const gitBin = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const reject = () => { throw Object.assign(new Error('Target changed'), { code: 'target_changed' }) }
function git(cwd, args, input, allowNoMatch = false) {
  try {
    return execFileSync(gitBin, ['--no-pager', '--no-replace-objects', '--literal-pathspecs',
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
      '-c', 'user.name=Pstack Solver', '-c', 'user.email=noreply@users.noreply.github.com', '-c', 'commit.gpgSign=false', ...args], {
      cwd, input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    }).replace(/\n$/, '')
  } catch (error) {
    if (allowNoMatch && error.status === 1) return ''
    return reject()
  }
}
export function gitWorkspace({ worktree, checkout, branch, baseBranch, startHeadSha, baseSha }) {
  // Provider owns identity/registered-worktree verification and physical lock.
  // Repeat mutable branch/HEAD and executable-config gates before Git effects.
  const run = (...args) => git(worktree, args)
  if (branch === baseBranch || run('symbolic-ref', 'HEAD') !== `refs/heads/${branch}` ||
    run('rev-parse', '--show-toplevel') !== worktree || run('rev-parse', '--path-format=absolute', '--git-common-dir') !== `${checkout}/.git`) return reject()
  const names = run('config', '--local', '--name-only', '--no-includes', '--null', '--list').toLowerCase().split('\0')
  if (names.some(k => /^(?:include(?:if)?\.|filter\.|diff\..*\.(?:command|textconv)$|extensions\.(?!objectformat$)|remote\..*\.(?:promisor|partialclonefilter)$|core\.(?:worktree|fsmonitor|hookspath|alternaterefscommand)$)/u.test(k))) return reject()
  const status = () => run('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all')
  function assertAt(head, clean = true) {
    if (run('symbolic-ref', 'HEAD') !== `refs/heads/${branch}` || run('rev-parse', 'HEAD') !== head || (clean && status())) return reject()
  }
  const diff = head => run('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', baseSha, head, '--')
  return { assertAt, diff, dirty: () => Boolean(status()),
    sourcePaths: () => run('ls-files', '--cached', '-z').split('\0').filter(Boolean),
    // check-ignore handles NUL-separated pathnames, not pathspecs, and
    // rejects --literal-pathspecs. Never let a leading colon introduce magic.
    ignored(path) {
      if (!path || path.startsWith(':') || path.includes('\0')) return reject()
      return Boolean(git(worktree, ['--no-literal-pathspecs','check-ignore','-z','--stdin'], `${path}\0`, true))
    },
    commit(paths, parent = startHeadSha, message = 'Implement delegated issue') {
    assertAt(parent, false)
    if (!paths?.size || paths.size > 1024 || run('diff', '--cached', '--no-ext-diff', '--no-textconv', '--name-only', '-z', '--')) return reject()
    const tracked = new Set(run('ls-files', '--cached', '-z').split('\0').filter(Boolean))
    const stageable = [...paths].filter(p => tracked.has(p) || !!lstatSync(join(worktree, p), { throwIfNoEntry: false }))
    if (!stageable.length) return reject()
    // Never stage unrelated or ignored preexisting files. These names came from
    // the private tool observer, not the model's final message or git status.
    git(worktree, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], stageable.join('\0') + '\0')
    const tree = run('write-tree')
    if (tree === run('rev-parse', `${parent}^{tree}`) || tree === run('rev-parse', `${baseSha}^{tree}`)) return reject()
    const subject = String(message || '').replace(/[\r\n\p{Cc}]+/gu, ' ').trim().slice(0, 120) || 'Implement delegated issue'
    const head = run('commit-tree', tree, '-p', parent, '-m', subject)
    assertAt(parent, false); run('update-ref', `refs/heads/${branch}`, head, parent); assertAt(head); return head
  } }
}
