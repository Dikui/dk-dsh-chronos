// Opt-in against the actual installed DSH artifacts; never mount a profile,
// HTTP/WebSocket listener, provider adapter, client, or model tools.
// env -i PATH="$PATH" ELECTRON_RUN_AS_NODE=1 DSH_INSTALL_DIR="$DSH_INSTALL_DIR" \
//   CHRONOS_INSTALLED_CONTRACT=1 "$DSH_NODE_EXECUTABLE" test/host-session-installed-contract.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { preflightCliResume } from '../lib/session.js'

async function compose(req, home) {
  const { Context } = req('@deepseek-ai/cordis')
  const ctx = new Context()
  const fibers = []
  const dispose = async () => { for (const f of fibers.reverse()) await f.dispose() }
  try {
    const mount = async (plugin, options) => {
      const f = ctx.plugin(plugin, options)
      fibers.push(f)
      await f
    }
    const rows = [
      ['storage'], ['storage-json', { root: join(home, 'kv') }], ['storage-domain', { backend: 'json' }],
      ['session-persistence-jsonl', { root: join(home, 'sessions'), compression: 'none' }],
      ['session'], ['session-query'], ['workspace'], ['session-projection'], ['llm'],
      ['system-prompt'], ['tools'], ['agent'], ['agent-loop'], ['fs-local', { cwd: home }],
      ['working-directory', { defaultDirectory: home }], ['sandbox-policy', { mode: 'workspace-write' }],
      ['agent-default-model', { provider: 'absent', model: 'absent' }],
      ['typert-registry'], ['api-remote-access'], ['api-gateway'], ['attachment-local', { dshHome: home }],
    ]
    for (const [name, options] of rows) {
      const module = req(`@deepseek-ai/dsh-${name}`)
      await mount(module.default ?? module, options)
    }
    // Only this unused transport boundary is stubbed: composing fileUploads itself
    // would require a Client connection/credentials. No RPC or upload occurs here.
    await mount({ name: 'unreachable-upload', apply(c) { c.provide('fileUploads', { registerAgentResolver: () => () => {} }) } })
    await mount(req('@deepseek-ai/dsh-api-session-controller').default, { nativeOpen: false })
    assert.ok(ctx.get('sessionController'), 'installed Session Controller did not mount')
    return { ctx, dispose }
  } catch (err) { await dispose(); throw err }
}

test('installed Host: membership and writable root cannot be separated (including cold resume)', {
  skip: process.env.CHRONOS_INSTALLED_CONTRACT !== '1' && 'opt-in installed DSH only',
}, async () => {
  const req = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-host-contract-')))
  const repo = join(home, 'repo'), worktree = join(home, 'issue-1')
  process.env.HOME = home
  process.env.DSH_HOME = home
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  const git = (...args) => execFileSync('git', args, { cwd: home, stdio: 'pipe' })
  let host
  try {
    git('init', '-b', 'main', repo)
    git('-C', repo, '-c', 'user.name=test', '-c', 'user.email=test', 'commit', '--allow-empty', '-m', 'seed')
    git('-C', repo, 'worktree', 'add', '-b', 'fix/issue-1', worktree)
    host = await compose(req, home)
    const workspace = await host.ctx.workspaceRegistry.create(repo)
    const controller = host.ctx.sessionController
    await assert.rejects(controller.create({ workspaceId: workspace.id, cwd: worktree }), /not both/)
    const { sessionId } = await controller.create({ workspaceId: workspace.id })
    assert.ok(workspace.sessionIds.includes(sessionId))
    const agent = (await controller.resolveAgent(sessionId)).agent
    assert.equal(agent.session.header.cwd, repo)
    assert.equal(await host.ctx.workingDirectory.set(agent, worktree), worktree)
    assert.equal(host.ctx.workingDirectory.get(agent.session), worktree)
    const policy = host.ctx.sandboxPolicy.resolve({ session: agent.session })
    assert.equal(policy.mode, 'workspace-write')
    assert.equal(policy.workspaceRoot, repo)
    const separate = await controller.create({ cwd: worktree })
    await assert.rejects(workspace.attachSession(separate.sessionId))
    assert.ok(!workspace.sessionIds.includes(separate.sessionId))
    // Materialize an ordinary worktree-rooted Session for the positive cold check.
    const separateAgent = (await controller.resolveAgent(separate.sessionId)).agent
    await host.ctx.workingDirectory.set(separateAgent, repo)
    await host.ctx.workingDirectory.set(separateAgent, worktree)
    await host.ctx.sessions.flush(separateAgent.session)
    await assert.rejects(preflightCliResume(host.ctx.sessionQuery, separate.sessionId, worktree), /cold/)
    const workspaceId = workspace.id
    await host.dispose(); host = undefined
    host = await compose(req, home)
    await assert.rejects(preflightCliResume(host.ctx.sessionQuery, sessionId, repo), /effective/)
    await preflightCliResume(host.ctx.sessionQuery, separate.sessionId, worktree)
    const resumed = (await host.ctx.sessionController.resolveAgent(sessionId)).agent
    assert.equal(resumed.id, sessionId)
    assert.ok(host.ctx.workspaceRegistry.get(workspaceId).sessionIds.includes(sessionId))
    assert.equal(host.ctx.workingDirectory.get(resumed.session), worktree)
    assert.equal(host.ctx.sandboxPolicy.resolve({ session: resumed.session }).workspaceRoot, repo)
    // Disappearing worktrees trigger the installed cwd service's fallback.
    const parked = join(home, 'parked')
    assert.equal(realpathSync(worktree), join(home, 'issue-1'))
    assert.equal(dirname(parked), home)
    renameSync(worktree, parked)
    await host.ctx.workingDirectory.ensure(resumed)
    assert.equal(host.ctx.workingDirectory.get(resumed.session), repo)
    // No prompt: policy demonstrably includes the main checkout.
  } finally {
    if (host) await host.dispose()
    if (dirname(home) === realpathSync(tmpdir()) && realpathSync(home) === home) rmSync(home, { recursive: true, force: true })
  }
})
