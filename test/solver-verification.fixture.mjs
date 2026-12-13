// medium/spec: independent solver verification, using a real local repository and shell.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifySolverCommit } from '../lib/solver-verification.js'

const probe = ['--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session']
for (const dir of ['/bin', '/lib', '/lib64', '/usr/lib', '/usr/lib64']) probe.push('--ro-bind-try', dir, dir)
const linuxUnavailable = process.platform === 'linux' && spawnSync('/usr/bin/bwrap', [...probe, '--', '/bin/true'], { stdio: 'ignore' }).status !== 0
const isolated = ['linux', 'darwin'].includes(process.platform) && !linuxUnavailable
async function fixture(t) {
  const checkout = await mkdtemp(join(tmpdir(), 'chronos-verify-test-'))
  t.after(() => rm(checkout, { recursive: true, force: true }))
  const git = (...args) => execFileSync('/usr/bin/git', ['-c', 'user.name=Verifier', '-c', 'user.email=noreply@example.invalid', ...args], {
    cwd: checkout, env: { PATH: '/usr/bin:/bin', HOME: checkout, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8',
  }).trim()
  git('init', '-q'); await writeFile(join(checkout, 'check.txt'), 'committed\n'); git('add', '--', 'check.txt'); git('commit', '-qm', 'fixture')
  const headSha = git('rev-parse', 'HEAD')
  const run = (command, options) => verifySolverCommit({ checkout, headSha, command, timeoutMs: 5000, ...options })
  return { checkout, headSha, git, run }
}

export { isolated, fixture }
