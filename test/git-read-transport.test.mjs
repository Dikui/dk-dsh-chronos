import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Git } from '../lib/git.js'

// Regression: archive-manager #2/#3. Substitute only the external transport;
// real Git handles reference discovery, fetch, tracking refs and linked worktrees.
const run = promisify(execFile)
const ssh = 'git@github.com:sample/project.git'
const https = 'https://github.com/sample/project.git'
const urls = [https, ssh]
const disconnect = 'Connection closed by 192.0.2.1 port 443\nfatal: Could not read from remote repository.'
const failure = stderr => Object.assign(new Error('transport failed'), { code: 128, stderr })
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-read-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'checkout'), bare = join(root, 'upstream.git'), trees = join(root, 'trees')
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file' }
  const git = async (dir, ...args) => (await run('git', args, { cwd: dir, env })).stdout.trim()
  await git(root, 'init', '-q', '--bare', '-b', 'main', bare)
  await git(root, 'init', '-q', '-b', 'main', repo)
  await git(repo, '-c', 'user.name=Tester', '-c', 'user.email=noreply@example.invalid', 'commit', '--allow-empty', '-qm', 'base')
  const head = await git(repo, 'rev-parse', 'HEAD')
  await git(repo, 'push', bare, 'HEAD:refs/heads/main', 'HEAD:refs/heads/fix/issue-1')
  await git(repo, 'remote', 'add', 'origin', ssh)
  const net = { sshError: disconnect, httpsError: null, reads: [], options: [] }
  const client = new Git({ exec: async (exe, args, options) => {
    if (['ls-remote', 'fetch', 'push'].some(op => args.includes(op)) && !args.includes('--get-url')) {
      const via = args.includes(https) ? 'https' : 'ssh'
      net.reads.push(via)
      net.options.push(options)
      if (net[via + 'Error'] instanceof Error) throw net[via + 'Error']
      if (net[via + 'Error']) throw failure(net[via + 'Error'])
      if (via === 'https' && net.checkHttpPolicy) {
        const cmd = args.findIndex(a => a === 'fetch' || a === 'ls-remote')
        const policy = await git(options.cwd, ...args.slice(0, cmd), 'config', '--get-urlmatch', 'http.followRedirects', https)
        assert.equal(policy, 'false', 'the verified endpoint must not redirect, including repository-specific Git config')
      }
      if (via === 'https' && net.stdout !== undefined) return { stdout: net.stdout }
      if (via === 'https') args = args.map(a => a === https ? bare : a)
    }
    return run(exe, args, { ...options, env })
  } })
  return { root, repo, trees, bare, head, git, client, net, cfg: { path: repo, owner: 'sample', name: 'project', remote: 'origin', baseBranch: 'main' } }
}

test('a verified GitHub SSH disconnect reads the exact published fix ref over HTTPS', async t => {
  const { repo, client, head } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  assert.equal(await client.remoteHead(repo, 'origin', 'fix/issue-1'), head)
  assert.equal(await client.remoteHead(repo, 'origin', 'fix/issue-2'), '')
})

test('a worktree fetch tracks the verified base and a linked checkout can refresh it without changing origin', async t => {
  const { cfg, repo, bare, trees, git, client, head } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  const { dir } = await client.prepareWorktree(cfg, 2, trees)
  assert.equal(await client.head(dir), head)
  assert.equal(await git(dir, 'rev-parse', 'refs/remotes/origin/main'), head)
  await git(repo, '-c', 'user.name=Tester', '-c', 'user.email=noreply@example.invalid', 'commit', '--allow-empty', '-qm', 'advance')
  await git(repo, 'push', bare, 'HEAD:refs/heads/main')
  const next = await git(repo, 'rev-parse', 'HEAD')
  assert.notEqual(next, head)
  assert.equal(await client.remoteBase(dir, 'origin', 'main'), next)
  assert.equal(await git(dir, 'rev-parse', 'refs/remotes/origin/main'), next)
  assert.equal(await git(dir, 'remote', 'get-url', '--all', 'origin'), ssh)
  assert.equal(await git(dir, 'remote', 'get-url', '--push', '--all', 'origin'), ssh)
})

test('both reads have a deadline, are noninteractive, and timeout is not evidence of an absent ref', async t => {
  const { repo, client, head, net } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  net.sshError = Object.assign(new Error('timed out'), { killed: true, code: null, signal: 'SIGKILL' })
  assert.equal(await client.remoteHead(repo, 'origin', 'fix/issue-1'), head)
  assert.ok(net.options.every(o => o.timeout > 0 && o.timeout <= 60_000 && o.env.GIT_TERMINAL_PROMPT === '0'))
  net.httpsError = net.sshError
  await assert.rejects(client.remoteHead(repo, 'origin', 'fix/issue-2'), { code: 'CHRONOS_GIT_READ_UNAVAILABLE' })
})

test('malformed HTTPS ref evidence is neither an absent ref nor an exact match', async t => {
  const { repo, client, net, head } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  for (net.stdout of [' \n', `${head}\trefs/heads/other\n`, `${head}\trefs/heads/fix/issue-2\tunrequested\n`, `${head}\trefs/heads/fix/issue-2\n${head}\trefs/heads/fix/issue-2\n`]) {
    await assert.rejects(client.remoteHead(repo, 'origin', 'fix/issue-2'), /Invalid remote ref response/)
  }
})

test('the read fallback requires a currently verified same-repository fetch and push identity', async t => {
  const { repo, git, client, net } = await fixture(t)
  const probe = () => client.remoteHead(repo, 'origin', 'fix/issue-1')
  await assert.rejects(probe) // no call to remoteIdentity yet
  await client.remoteIdentity(repo, 'origin', urls)
  await git(repo, 'remote', 'set-url', 'origin', 'git@github.com:sample/other.git')
  await assert.rejects(probe, /no longer matches/)
  await assert.rejects(client.remoteIdentity(repo, 'origin', urls), /does not match/)
  await git(repo, 'remote', 'set-url', 'origin', ssh)
  await assert.rejects(probe) // a failed verification invalidates the old proof
  await client.remoteIdentity(repo, 'origin', urls)
  await git(repo, 'remote', 'set-url', '--push', 'origin', 'git@github.com:sample/other.git')
  await assert.rejects(probe, /no longer matches/)
  assert.ok(!net.reads.includes('https'))
})

test('enterprise, lookalike hosts and rewritten HTTPS URLs are not fallback destinations', async t => {
  const { repo, git, client, net } = await fixture(t)
  for (const host of ['git.example.org', 'github.com.example.org']) {
    const url = `git@${host}:sample/project.git`
    await git(repo, 'remote', 'set-url', 'origin', url)
    await client.remoteIdentity(repo, 'origin', [url, `https://${host}/sample/project.git`])
    await assert.rejects(client.remoteHead(repo, 'origin', 'fix/issue-1'))
  }
  await git(repo, 'remote', 'set-url', 'origin', ssh)
  await client.remoteIdentity(repo, 'origin', urls)
  await git(repo, 'config', 'url.https://other.example/.insteadOf', 'https://github.com/')
  await assert.rejects(client.remoteHead(repo, 'origin', 'fix/issue-1'), /no longer matches/)
  assert.ok(!net.reads.includes('https'))
})

test('authentication, host-key and repository errors are not transient or evidence of a missing ref', async t => {
  const { repo, client, net } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  const probe = () => client.remoteHead(repo, 'origin', 'fix/issue-1')
  for (net.sshError of ['Host key verification failed.', 'Permission denied (publickey).', 'ERROR: Repository not found.\nfatal: Could not read from remote repository.']) {
    await assert.rejects(probe, { code: 128 })
  }
  assert.ok(!net.reads.includes('https'))
  net.sshError = disconnect
  for (net.httpsError of ['fatal: Authentication failed', 'fatal: repository not found', 'fatal: bad pack data']) {
    await assert.rejects(probe, { code: 128 })
  }
  for (net.httpsError of [
    "fatal: unable to access 'https://github.com/sample/project.git/': Recv failure: Connection reset by peer",
    "fatal: unable to access 'https://github.com/sample/project.git/': Proxy CONNECT aborted",
    "fatal: unable to access 'https://github.com/sample/project.git/': OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443",
  ]) {
    await assert.rejects(probe, { code: 'CHRONOS_GIT_READ_UNAVAILABLE' })
  }
})

test('remoteRefs reads multiple refs over the verified HTTPS fallback and classifies disconnects', async t => {
  const { repo, client, net, head } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  const out = await client.remoteRefs(repo, 'origin', ['refs/heads/fix/issue-1', 'refs/heads/main'])
  assert.match(out, new RegExp(`${head}\\trefs/heads/fix/issue-1`))
  assert.match(out, new RegExp(`${head}\\trefs/heads/main`))
  net.httpsError = "fatal: unable to access 'https://github.com/sample/project.git/': Proxy CONNECT aborted"
  await assert.rejects(client.remoteRefs(repo, 'origin', ['refs/heads/main']), { code: 'CHRONOS_GIT_READ_UNAVAILABLE' })
})

test('neither a push nor a missing fetch source uses an alternate write or stale base', async t => {
  const { repo, git, bare, cfg, trees, client, net, head } = await fixture(t)
  await client.remoteIdentity(repo, 'origin', urls)
  await assert.rejects(client.pushBranch(repo, 'origin', 'fix/issue-2', head, ''), { code: 128 })
  assert.deepEqual(net.reads, ['ssh'])
  await git(repo, 'update-ref', 'refs/remotes/origin/gone', head)
  await assert.rejects(client.prepareWorktree({ ...cfg, baseBranch: 'gone' }, 3, trees), /remote ref/)
  assert.equal(await git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/fix/issue-2'), '')
  assert.equal(await git(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads/fix/issue-3'), '')
})

test('HTTPS fallback stays on the verified URL even with a URL-specific redirect preference', async t => {
  const { repo, client, git, net, head } = await fixture(t)
  await git(repo, 'config', `http.${https}.followRedirects`, 'true')
  await client.remoteIdentity(repo, 'origin', urls)
  net.checkHttpPolicy = true
  assert.equal(await client.remoteHead(repo, 'origin', 'fix/issue-1'), head)
  assert.equal(await git(repo, 'config', '--get-urlmatch', 'http.followRedirects', https), 'true')
})
