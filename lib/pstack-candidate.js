import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { isPstackSourcePath } from './pstack-workspace.js'

const gitBin = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'
const reject = () => { throw Object.assign(new Error('Target changed'), { code: 'target_changed' }) }
const gitArgs = ['--no-pager', '--no-replace-objects', '--literal-pathspecs',
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false', '-c', 'rerere.enabled=false', '-c', 'core.splitIndex=false', '-c', 'core.sparseCheckout=false',
  '-c', 'user.name=Pstack Solver', '-c', 'user.email=noreply@users.noreply.github.com', '-c', 'commit.gpgSign=false']
const gitEnv = { PATH: '/usr/bin:/bin', HOME: '/var/empty', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
function git(cwd, args, input, allowNoMatch = false, index) {
  try {
    return execFileSync(gitBin, [...gitArgs, ...args], {
      cwd, input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
      env: index ? {...gitEnv,GIT_INDEX_FILE:index} : gitEnv,
    }).replace(/\n$/, '')
  } catch (error) {
    if (allowNoMatch && error.status === 1) return ''
    return reject()
  }
}
// Reserve the exact branch before any index or worktree write. The transaction
// releases its ref lock on EOF, even when the caller cannot finish the move.
async function withBranchCAS(cwd, ref, from, to, apply) {
  const proc=spawn(gitBin,[...gitArgs,'update-ref','--stdin'],{cwd,env:gitEnv,stdio:['pipe','pipe','ignore'],timeout:30_000,killSignal:'SIGKILL'})
  const exited=once(proc,'close').catch(()=>[-1])
  proc.stdin.on('error',()=>{})
  const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]()
  async function command(input,expected) {
    proc.stdin.write(`${input}\n`)
    if ((await lines.next()).value!==`${expected}: ok`) return reject()
  }
  try {
    await command(`start\noption no-deref\nupdate ${ref} ${to} ${from}\nprepare`,'start')
    if ((await lines.next()).value!=='prepare: ok') return reject()
    apply()
    await command('commit','commit')
    proc.stdin.end()
    if ((await exited)[0]!==0) return reject()
  } finally {
    proc.stdin.destroy()
    await exited
  }
}

// Process-private evidence: only a fresh run bound to the immediately preceding
// migration may submit the clean checkpoint without adding a fake file change.
export function recoveredRound(rec) {
  const request=rec?.solverTask, task=request?.task, recovery=rec?.solverHistory?.at(-1)?.baselineRecovery
  if (rec?.solverRoute!=='host' || rec.workflowVersion!=='simple-v1' || !recovery || !task?.target ||
      request.runId!==rec.revision || recovery.runId!==task.followUp?.parentRunId ||
      recovery.headSha!==task.target.startHeadSha || recovery.baseSha!==task.target.baseSha) return null
  return recovery
}

export function carriedBaseline(rec) {
  const parent=rec?.solverHistory?.at(-1), task=rec?.solverTask?.task
  if (rec?.solverRoute==='host' && rec.workflowVersion==='simple-v1' && rec.issueFeedback?.batch &&
      rec.solverTask?.runId===rec.revision && task?.followUp?.parentRunId && parent?.task?.runId===task.followUp.parentRunId &&
      parent.snapshot?.runId===parent.task.runId && parent.snapshot.state==='finished' && parent.snapshot.result?.status==='candidate_ready' &&
      parent.binding===rec.solverBinding && parent.snapshot.baseSha===task.target.baseSha &&
      parent.snapshot.result.headSha===task.target.startHeadSha && task.target.startHeadSha!==task.target.baseSha) return task.target.startHeadSha
  const recovery=recoveredRound(rec), marker=rec?.solverCarriedBaseline
  if (!recovery || !marker || marker.runId!==rec.revision || marker.headSha!==recovery.headSha ||
      marker.baseSha!==recovery.baseSha || recovery.headSha===recovery.baseSha) return null
  return recovery.headSha
}

export function gitWorkspace({ worktree, checkout, branch, baseBranch, startHeadSha, baseSha }) {
  // Provider owns identity/registered-worktree verification and physical lock.
  // Repeat mutable branch/HEAD and executable-config gates before Git effects.
  const run = (...args) => git(worktree, args)
  if (branch === baseBranch || run('symbolic-ref', 'HEAD') !== `refs/heads/${branch}` ||
    run('rev-parse', '--show-toplevel') !== worktree || run('rev-parse', '--path-format=absolute', '--git-common-dir') !== `${checkout}/.git`) return reject()
  const checkConfig = (recovery = false) => {
    const names = run('config', '--local', '--name-only', '--no-includes', '--null', '--list').toLowerCase().split('\0')
    if (names.some(k => /^(?:include(?:if)?\.|filter\.|diff\..*\.(?:command|textconv)$|extensions\.(?!objectformat$)|remote\..*\.(?:promisor|partialclonefilter)$|core\.(?:worktree|fsmonitor|hookspath|alternaterefscommand)$)/u.test(k) ||
        recovery && /^merge\..*\.driver$/u.test(k))) return reject()
  }
  checkConfig()
  const status = () => run('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all')
  function assertAt(head, clean = true) {
    if (run('symbolic-ref', 'HEAD') !== `refs/heads/${branch}` || run('rev-parse', 'HEAD') !== head || (clean && status())) return reject()
  }
  const diff = head => run('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', baseSha, head, '--')
  const sha = value => /^[a-f0-9]{40}$/.test(value)
  const tree = ref => run('rev-parse', `${ref}^{tree}`)
  const rawDiff = (...rev) => run('diff', '--raw', '-z', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', ...rev, '--')
  const verifyDiff = raw => {
    const fields = raw ? raw.split('\0').slice(0,-1) : []
    if (fields.length > 2048 || fields.length % 2) return reject()
    for (let i=0; i<fields.length; i+=2) {
      const path = fields[i+1]
      if (!/^:(000000|100644|100755) (000000|100644|100755) [a-f\d]+ [a-f\d]+ [AMD]$/u.test(fields[i]) ||
          path.includes('\ufffd') || !isPstackSourcePath(path) || /(?:^|\/)\.git(?:attributes|ignore|modules)$/i.test(path)) return reject()
    }
    return new Set(fields.filter((_,i)=>i%2===1))
  }
  function checkRecoverySlot(head) {
    const dir=join(worktree,'.chronos'), parent=lstatSync(dir,{throwIfNoEntry:false})
    if (parent && !parent.isDirectory()) return reject()
    const report=lstatSync(join(dir,'result.json'),{throwIfNoEntry:false})
    if (report && (!report.isFile() || report.nlink!==1)) return reject()
    if (run('ls-tree','--name-only','-z',head).split('\0').some(path=>path.toLowerCase()==='.chronos')) return reject()
  }
  function checkRecoveryCheckout(head) {
    checkConfig(true); assertAt(head,false); checkRecoverySlot(head)
    const owners=run('worktree','list','--porcelain','-z').split('\0').reduce((state,field)=>{
      if (field.startsWith('worktree ')) state.path=field.slice(9)
      else if (field===`branch refs/heads/${branch}`) state.owners.push(state.path)
      return state
    },{path:'',owners:[]}).owners
    if (owners.length!==1 || owners[0]!==worktree) return reject()
    if (run('ls-files','--unmerged','-z') || run('ls-files','--others','-z').split('\0').some(p=>p && p!=='.chronos/result.json') ||
        run('ls-files','-v','-z').split('\0').some(p=>/^[a-zS] /.test(p))) return reject()
    verifyDiff(rawDiff('--cached',head)); verifyDiff(rawDiff())
  }
  function planRecovery(head, latest, {sealedCandidate=false}={}) {
    if (![head,baseSha,latest].every(sha)) return reject()
    run('merge-base','--is-ancestor',baseSha,latest)
    run('merge-base','--is-ancestor',baseSha,head)
    checkRecoverySlot(latest); checkRecoveryCheckout(head)
    const wipSha=run('stash','create','Chronos failed writer recovery'), content=wipSha || head
    if (sealedCandidate && wipSha) return reject()
    if (wipSha && (!sha(wipSha) || run('rev-parse',`${wipSha}^1`)!==head)) return reject()
    verifyDiff(rawDiff(baseSha,head))
    const work=verifyDiff(rawDiff(head,content))
    // If the staged change is entirely absent in the working copy, neither
    // choosing the staged version nor forgetting it is a safe automatic guess.
    if (wipSha && [...verifyDiff(rawDiff(head,`${wipSha}^2`))].some(path=>!work.has(path))) return reject()
    const mergeBase=run('merge-base','--all',latest,content)
    const merged = git(worktree,['merge-tree','--write-tree','--no-messages',
      ...(mergeBase===baseSha ? [] : [`--merge-base=${baseSha}`]),latest,content],undefined,sealedCandidate)
    // Only for a sealed, clean candidate: on a genuine merge conflict preserve
    // the original tip and let a fresh round implement on the new base.
    if (sealedCandidate && merged==='') return {from:head,baseSha:latest,headSha:latest,wipSha,conflict:true}
    if (!sha(merged)) return reject()
    verifyDiff(rawDiff(latest,merged))
    const headSha = merged===tree(latest) ? latest : run('commit-tree',merged,'-p',latest,'-m','Carry stopped Chronos writer changes')
    if (!sha(headSha)) return reject()
    return {from:head,baseSha:latest,headSha,wipSha}
  }
  async function moveRecovery({from,headSha,wipSha}, beforeWrite) {
    const ref=`refs/heads/${branch}`, content=wipSha || from
    const admin=run('rev-parse','--absolute-git-dir'), index=join(admin,'index'), lock=`${index}.lock`
    const fromIndex=tree(wipSha ? `${wipSha}^2` : from), toTree=tree(headSha)
    checkRecoveryCheckout(from); checkRecoverySlot(headSha)
    beforeWrite()
    await withBranchCAS(worktree,ref,from,headSha,()=>{
      beforeWrite(); checkRecoveryCheckout(from)
      const indexLock=openSync(lock,'wx',0o600)
      let moved=false, scratch
      try {
        const ownLock=fstatSync(indexLock)
        const assertIndexLock=()=>{
          const actual=lstatSync(lock,{throwIfNoEntry:false})
          if (actual?.ino!==ownLock.ino || actual.dev!==ownLock.dev) return reject()
        }
        scratch=mkdtempSync(join(admin,'chronos-index-'))
        const tmpIndex=join(scratch,'index'), trial=(...args)=>git(worktree,args,undefined,false,tmpIndex)
        writeFileSync(tmpIndex,readFileSync(index),{mode:0o600})
        const current=trial('write-tree')
        if (current!==fromIndex && current!==toTree) return reject()
        const matches=rev=>{
          trial('read-tree','--reset',rev)
          try { trial('update-index','--refresh') } catch { return false }
          return !trial('diff-files','--raw','-z','--no-renames','--ignore-submodules=none','--') &&
            !trial('ls-files','--others','-z').split('\0').some(p=>p && p!=='.chronos/result.json')
        }
        if (!matches(headSha)) {
          if (current!==fromIndex || !matches(content)) return reject()
          beforeWrite(); assertIndexLock()
          // Two-tree checkout refuses out-of-date paths and obstructions. Unlike
          // stash push/reset --hard it cannot silently clean newly added files.
          trial('read-tree','-m','-u','--no-recurse-submodules',content,headSha)
          if (!matches(headSha)) return reject()
        }
        beforeWrite(); assertIndexLock()
        writeFileSync(indexLock,readFileSync(tmpIndex)); fsyncSync(indexLock)
        renameSync(lock,index); moved=true
      } finally {
        closeSync(indexLock)
        if (!moved) unlinkSync(lock)
        if (scratch) rmSync(scratch,{recursive:true,force:true})
      }
    })
    assertAt(headSha)
  }
  return { assertAt, diff, planRecovery, moveRecovery, checkRecoveryConfig: () => checkConfig(true), dirty: () => Boolean(status()),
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
