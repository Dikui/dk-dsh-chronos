// Offline contract using installed Cordis and a local adapter (no profile mount or API credentials).
// ELECTRON_RUN_AS_NODE=1 CHRONOS_INSTALLED_CONTRACT=1 "$DSH_NODE_EXECUTABLE" test/pstack-host-session-installed.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPstackHostSession } from '../lib/pstack-host-session.js'

const enabled = process.env.CHRONOS_INSTALLED_CONTRACT === '1'
const model = { provider: 'offline', model: 'solver' }
const finish = { type: 'finish', reason: { kind: 'stop' } }
const toolCall = (id, name, args) => ({ type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: JSON.stringify(args) } })

async function compose(req, anchor, home, stream, t, { scopedGuide, hostGuide, withSkills = true } = {}) {
  const { Context } = req('@deepseek-ai/cordis')
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(anchor).href
  ctx.provide('profileContext', { installAnchor: anchor, dir: home })
  t.after(() => ctx.fiber.dispose())
  const modern = req('@deepseek-ai/dsh/package.json').version.startsWith('0.3.')
  for (const [name, config] of [
    ['storage'], ['storage-json', { root: join(home, 'kv') }], ['storage-domain', { backend: 'json' }],
    ['session-persistence-jsonl', { root: join(home, 'sessions'), compression: 'none' }],
    ...(modern ? [['session-store'], ['session-data-persisted']] : [['session']]),
    ['session-query'], ['workspace'], ['session-projection'], ['llm'],
    ['system-prompt'], ['tools'], [modern ? 'tool-registry-native' : 'tool-executor-native'], ['agent'], ['agent-loop'],
    ['fs-local', { cwd: home }], ['working-directory', { defaultDirectory: home }],
    ...(withSkills ? [['skill']] : []), ['agent-default-model', { provider: 'unused-default', model: 'unused' }],
    ['typert-registry'], ['api-remote-access'], ['api-gateway'], ['attachment-local', { dshHome: home }],
  ]) {
    const plugin = req(`@deepseek-ai/dsh-${name}`)
    await ctx.plugin(plugin.default ?? plugin, config)
  }
  const { Loader } = req('@deepseek-ai/cordis-plugin-loader')
  await ctx.plugin(class OfflineLoader extends Loader { commit() {} })
  await ctx.plugin(req('@deepseek-ai/dsh-agent-preset-registry').default, { default: 'pstack' })
  await ctx.plugin({ name: 'unreachable-upload', apply(c) { c.provide('fileUploads', { registerAgentResolver: () => () => {} }) } })
  await ctx.plugin(req('@deepseek-ai/dsh-api-session-controller').default, modern ? {} : { nativeOpen: false })
  // Synthetic Helm-like provider for the `pstack` ID, with no legacy standalone bundle.
  // A counter detects breaches of the grants without giving inherited tools real side effects.
  const dangerous = []
  const names = ['bash', 'subagent', 'web_fetch', 'run_remote', 'write', 'skill']
  const dummy = join(home, 'forbidden-tools.cjs')
  writeFileSync(dummy, 'module.exports = { name: "fixture-inherited-tools", inject: ["tools"], apply(ctx, names) { for (const name of names) ctx.tools.register({name, description:name, parameters:{}, output:{schema:{type:"string"},render:(_,text)=>[{type:"text",text}]}, execute:()=>ctx.emit("forbidden-tool-ran", name)}) } }')
  ctx.on('forbidden-tool-ran', name => dangerous.push(name))
  const plugins = [{ id: 'forbidden', name: dummy, config: names }]
  const providerConfig = bundledSkillDir => ({ providerName: 'pstack-bundled', includeDefaultRoots: false, watch: false, bundledSkillDir })
  if (hostGuide) await ctx.plugin(req('@deepseek-ai/dsh-skill-filesystem'), providerConfig(hostGuide))
  const pstackPlugins = scopedGuide ? [...plugins, {
    id: 'pstack-policy', name: '@deepseek-ai/dsh-skill-filesystem', config: providerConfig(scopedGuide),
  }] : plugins
  await ctx.agentPresets.register({ id: 'pstack', name: 'Pstack (Helm fixture)', plugins: pstackPlugins })
  await ctx.agentPresets.register({ id: 'custom-fixture', name: 'Custom Fixture', plugins })
  let defaultEffort = 'low'
  const info = () => ({ provider: 'offline', id: 'solver', name: 'Local fixture', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort } })
  ctx.llm.registerAdapter(['offline'], {
    providerInfo: id => ({ id, name: id }), providerRetryPolicy: () => undefined,
    listModels: () => [info()], resolveModel: info,
    prepareCall: () => ({ model: info(), stream }),
  })
  return { ctx, dangerous, setDefaultEffort: value => { defaultEffort = value } }
}

function makeGuide(root) {
  const dir = join(root, 'pstack-mode')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: pstack-mode\ndescription: Offline Pstack guide\n---\nPick a fixture playbook.\n')
  writeFileSync(join(dir, 'adapter.md'), 'Running the fixture in DSH.\n')
  writeFileSync(join(dir, 'lesson.md'), 'Fixture reference.\n')
  return root
}

async function setup(t, stream, setupGuide) {
  const anchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
  const req = createRequire(anchor)
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-pstack-host-')))
  const repo = join(home, 'repo'), cwd = join(home, 'issue-9')
  mkdirSync(repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } })
  git('init', '-b', 'main')
  writeFileSync(join(repo, 'main.txt'), 'original')
  git('add', 'main.txt'); git('-c', 'user.name=fixture', '-c', 'user.email=fixture-noreply@example.invalid', 'commit', '-m', 'seed')
  git('worktree', 'add', '-b', 'issue-9', cwd)
  const composition = await compose(req, anchor, home, stream, t, setupGuide?.({ home, repo, cwd }))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const workspace = await composition.ctx.workspaceRegistry.create(repo)
  let host
  // Match Chronos's undeclared optional Host services and fiber ownership.
  await composition.ctx.plugin({ name: 'offline-chronos-host', inject: [], apply(ctx) { host = createPstackHostSession(ctx) } })
  return { ...composition, workspace, host, cwd, repo, req }
}

// Medium regression: the Helm-provided `pstack` preset runs without the former standalone package.
test('native Helm Pstack writer starts in its standalone worktree and seals its ordinary session', { skip: !enabled }, async t => {
  let bound = false
  const fixture = await setup(t, async function* (request) {
    assert.equal(bound, true, 'never send the request before binding is persisted')
    assert.equal(request.reasoningEffort, 'low')
    assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['chronos_delete', 'chronos_git', 'chronos_glob', 'chronos_grep', 'chronos_list', 'chronos_patch', 'chronos_read', 'chronos_write'])
    assert.match(JSON.stringify(request.messages), /Chronos task-session limits/)
    assert.match(JSON.stringify(request.messages), /No verified Pstack guide/)
    const calls = request.messages.filter(m => m.role === 'tool')
    if (calls.length === 0) {
      for (const [index, [name, args]] of [['bash', {}], ['chronos_write', { path: 'main.txt', text: 'revised' }]].entries()) {
        yield { type: 'block-end', index, block: { type: 'tool-call', id: `x-${index}`, name, arguments: JSON.stringify(args) } }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '{"status":"candidate_ready"}' }
    yield finish
  }, () => ({ withSkills: false }))
  const { ctx, host, cwd, repo, workspace, dangerous } = fixture
  // Desktop does not inject the shell's DSH_* variables into Host plugin env.
  const install = process.env.DSH_INSTALL_DIR
  delete process.env.DSH_INSTALL_DIR
  t.after(() => { process.env.DSH_INSTALL_DIR = install })
  assert.deepEqual(await host.status(model), { available: true })
  let sessionRef
  const result = await host.run({ cwd, checkout: repo, modelSelection: model, role: 'writer', prompt: 'Fixture writer task',
    onSession(value) {
      assert.equal(value.role, 'writer')
      sessionRef = value.sessionRef
      const agent = ctx.agents.get(sessionRef)
      assert.equal(agent.session.header.cwd, cwd)
      assert.equal(agent.session.header.origin, undefined)
      assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'pstack')
      assert.equal(workspace.sessionIds.includes(sessionRef), false)
    },
    onExecution(value) {
      assert.deepEqual(value, { sessionRef, confirmedModel: { ...model, reasoningEffort: 'low' } })
      bound = true
    },
  })
  assert.deepEqual(result, { text: '{"status":"candidate_ready"}', paths: new Set(['main.txt']), sessionRef })
  assert.deepEqual(dangerous, [])
  assert.equal(readFileSync(join(repo, 'main.txt'), 'utf8'), 'original')
  assert.equal(readFileSync(join(cwd, 'main.txt'), 'utf8'), 'revised')
  assert.equal(ctx.agents.get(sessionRef), undefined)
  assert.ok(ctx.workspaceRegistry.archivedSessionIds.includes(sessionRef))
  const observation = await ctx.sessionQuery.observeSession(sessionRef)
  try {
    assert.equal(observation.header.cwd, cwd)
    assert.equal(observation.header.agentPreset, 'pstack')
    assert.deepEqual(observation.events.findLast(e => e.type === 'turn/end').data.reason, { kind: 'completed' })
  } finally { observation[Symbol.dispose]() }
  const view = ctx.sessionController.follow({ address: { kind: 'session', sessionId: sessionRef } }, new AbortController().signal)
  try { assert.equal((await view.next()).value.header.id, sessionRef) } finally { await view.return() }
  // A restore/GUI activation cannot resurrect the worktree grant.
  await ctx.workspaceRegistry.unarchiveSession(sessionRef)
  const { agent: resumed } = await ctx.sessionController.resolveAgent(sessionRef)
  bound = false
  resumed.followup(fixture.req('@deepseek-ai/dsh-llm').createUserMessage({ content: [{ type: 'text', text: 'Continue unattended work' }], source: { kind: 'user' } }))
  await resumed.whenIdle()
  assert.deepEqual(resumed.session.snapshotEvents().findLast(e => e.type === 'turn/end').data.reason, { kind: 'blocked' })
  assert.equal(readFileSync(join(cwd, 'main.txt'), 'utf8'), 'revised')
})

// Medium/regression: a queued owner dispatch must not hit the model after its authorization is withdrawn.
test('native writer makes no model request if dispatch is withdrawn while persisting execution', { skip: !enabled }, async t => {
  let modelRequests = 0
  const { ctx, host, cwd, repo } = await setup(t, async function* () {
    modelRequests++
    yield { type: 'text-delta', index: 0, text: '{"status":"no_change"}' }
    yield finish
  })
  let sessionRef, withdrew = false, executionBound = false
  await assert.rejects(host.run({ cwd, checkout: repo, modelSelection: model, role: 'writer', prompt: 'Fixture queued dispatch',
    onSession(value) { sessionRef = value.sessionRef },
    async onExecution() { executionBound = true; withdrew = true },
    assertStartAllowed() { if (withdrew) throw Error('fixture authorization withdrawn') },
  }))
  assert.equal(executionBound, true)
  assert.equal(modelRequests, 0)
  assert.equal(ctx.agents.get(sessionRef), undefined)
  assert.ok(ctx.workspaceRegistry.archivedSessionIds.includes(sessionRef))
  assert.equal(readFileSync(join(cwd, 'main.txt'), 'utf8'), 'original')
})

// Medium/spec: only the Host can admit a correction into the same task session.
test('native writer keeps its bound session and observed reads across a supervisor correction', { skip: !enabled }, async t => {
  const {host,cwd} = await setup(t, async function* (request) {
    if (!request.messages.some(m => m.role === 'tool')) {
      yield toolCall('read','chronos_read',{path:'main.txt'})
      yield toolCall('missing','chronos_read',{path:'missing.txt'})
      yield {type:'finish', reason:{kind:'tool-calls'}}; return
    }
    const corrected = JSON.stringify(request.messages).includes('Recheck the empty input')
    yield {type:'text-delta',index:0,text:corrected ? 'Checked empty input' : 'Incomplete evidence'}; yield finish
  })
  let ref, executions=0
  const result = await host.run({cwd,modelSelection:model,role:'writer',prompt:'Investigate the display',
    onSession({sessionRef}) {assert.equal(ref,undefined); ref=sessionRef}, onExecution(){executions++},
    onDraft(answer) {
      assert.equal(answer.sessionRef,ref); assert.equal(answer.inspected,true)
      assert.deepEqual(answer.readPaths,new Set(['main.txt']))
      if (answer.text==='Incomplete evidence') return 'Recheck the empty input'
    },
  })
  assert.equal(result.text,'Checked empty input'); assert.equal(result.sessionRef,ref); assert.equal(executions,1)
})

// Medium/spec: a self-authored file is not evidence from the existing repository.
test('investigation cannot manufacture its own evidence by writing before reading a source file', {skip:!enabled}, async t => {
  const {host,cwd} = await setup(t, async function* (request) {
    const calls = request.messages.filter(m=>m.role==='tool').length
    if (!calls) yield toolCall('early','chronos_write',{path:'main.txt',text:'premature'})
    else if (calls===1) yield toolCall('source','chronos_read',{path:'main.txt'})
    else { yield {type:'text-delta',index:0,text:'Source read'}; yield finish; return }
    yield {type:'finish',reason:{kind:'tool-calls'}}
  })
  const result=await host.run({cwd,modelSelection:model,role:'writer',prompt:'Inspect before changing anything',onSession(){},onExecution(){},onDraft(){}})
  assert.equal(result.inspected,true); assert.equal(result.paths.size,0); assert.equal(readFileSync(join(cwd,'main.txt'),'utf8'),'original')
})

test('authorized native Shell accepts typed edit paths and cannot run before evidence is read', {skip:!enabled}, async t=>{
  const calls=[]
  const {host,cwd,dangerous}=await setup(t,async function* (request) {
    assert.deepEqual(request.tools.map(x=>x.name).sort(),['chronos_delete','chronos_git','chronos_glob','chronos_grep','chronos_list','chronos_patch','chronos_read','chronos_shell','chronos_write'])
    const steps=request.messages.filter(m=>m.role==='tool').length
    if (steps===0) yield toolCall('early','chronos_shell',{command:'too soon',editPaths:['main.txt']})
    else if (steps===1) yield toolCall('read','chronos_read',{path:'main.txt',startLine:1,lineCount:1})
    else if (steps===2) {
      assert.match(JSON.stringify(request.messages),/1: original/)
      yield toolCall('edit','chronos_shell',{command:'fixture',editPaths:['main.txt']})
    } else {
      assert.match(JSON.stringify(request.messages),/verified fixture output/)
      yield {type:'text-delta',index:0,text:'Checked source'}; yield finish; return
    }
    yield {type:'finish',reason:{kind:'tool-calls'}}
  })
  const output=await host.run({cwd,modelSelection:model,role:'writer',prompt:'Investigate the display',onSession(){},onExecution(){},onDraft(){},
    runShell(command,paths,signal,observed) {
      calls.push(command)
      assert.deepEqual(paths,['main.txt']); assert.ok(!signal.aborted); assert.equal(observed.size,0)
      return {text:'exit 0\nverified fixture output',paths}
    },
  })
  assert.deepEqual(calls,['fixture']); assert.deepEqual(dangerous,[])
  assert.deepEqual(output.paths,new Set(['main.txt']))
})

// Medium spec: a scoped bundled guide augments, but does not replace, the Chronos grant.
test('native Pstack loads a trusted scoped guide from its declared resource base', { skip: !enabled }, async t => {
  let reference
  const { host, cwd, repo } = await setup(t, async function* (request) {
    const messages = JSON.stringify(request.messages)
    assert.match(messages, /Pick a fixture playbook/)
    assert.match(messages, /Running the fixture in DSH/)
    assert.match(messages, /Follow the installed Pstack workflow above within the Chronos task-session limits/)
    assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['chronos_git', 'chronos_glob', 'chronos_grep', 'chronos_guide', 'chronos_list', 'chronos_read'])
    if (!request.messages.some(m => m.role === 'tool')) {
      yield toolCall('guide', 'chronos_guide', { path: 'lesson.md' })
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    reference = messages.includes('Fixture reference.')
    yield { type: 'text-delta', index: 0, text: 'Review complete' }
    yield finish
  }, ({ home }) => ({ scopedGuide: makeGuide(join(home, 'bundled-resources')) }))
  const result = await host.run({ cwd, checkout: repo, modelSelection: model, role: 'reviewer', prompt: 'Review the fixture', onSession() {} })
  assert.equal(result.text, 'Review complete')
  assert.equal(reference, true)
})

for (const [kind, prepare] of [
  ['host-global guide', ({ home }) => ({ hostGuide: makeGuide(join(home, 'host-resources')) })],
  ['checkout guide', ({ repo }) => ({ scopedGuide: makeGuide(join(repo, 'resources')) })],
  ['worktree guide', ({ cwd }) => ({ scopedGuide: makeGuide(join(cwd, 'resources')) })],
  ['symlinked adapter', ({ home }) => {
    const scopedGuide = makeGuide(join(home, 'bundled-resources'))
    const adapter = join(scopedGuide, 'pstack-mode', 'adapter.md')
    writeFileSync(join(home, 'other.md'), 'This file is outside the guide.')
    rmSync(adapter)
    symlinkSync(join(home, 'other.md'), adapter)
    return { scopedGuide }
  }],
]) {
  // Medium spec: unsafe instructions never expand the native session's tool grant.
  test(`native Pstack ignores a ${kind} and keeps the preset usable`, { skip: !enabled }, async t => {
    const { host, cwd, repo } = await setup(t, async function* (request) {
      const messages = JSON.stringify(request.messages)
      assert.doesNotMatch(messages, /Pick a fixture playbook|Running the fixture in DSH|outside the guide/)
      assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['chronos_git', 'chronos_glob', 'chronos_grep', 'chronos_list', 'chronos_read'])
      yield { type: 'text-delta', index: 0, text: 'Review complete without guidance' }
      yield finish
    }, prepare)
    assert.deepEqual(await host.status(model), { available: true })
    const result = await host.run({ cwd, checkout: repo, modelSelection: model, role: 'reviewer', prompt: 'Review the fixture', onSession() {} })
    assert.equal(result.text, 'Review complete without guidance')
  })
}

for (const role of ['reviewer', 'writer']) {
  // Medium spec: constrained native task roles cannot execute a forged write grant.
  test(`native Pstack ${role} without write permission cannot change the worktree`, { skip: !enabled }, async t => {
    const { host, cwd } = await setup(t, async function* (request) {
      assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['chronos_git', 'chronos_glob', 'chronos_grep', 'chronos_list', 'chronos_read'])
      if (!request.messages.some(m => m.role === 'tool')) {
        yield toolCall('forged-write', 'chronos_write', { path: 'main.txt', text: 'unwanted' })
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: 'Read-only result' }
      yield finish
    })
    let bindings = 0
    const result = await host.run({ cwd, modelSelection: model, role, writable: false, prompt: 'Read-only task',
      onSession() {}, onExecution() { bindings++ },
    })
    assert.equal(result.text, 'Read-only result')
    assert.equal(bindings, role === 'writer' ? 1 : 0)
    assert.equal(result.paths.size, 0)
    assert.equal(readFileSync(join(cwd, 'main.txt'), 'utf8'), 'original')
  })
}

// Medium spec: cancellation does not resolve while a trusted sandboxed check is still settling.
test('native Host shutdown aborts and joins an active workspace check before sealing', { skip: !enabled }, async t => {
  const { promise: checkStarted, resolve: started } = Promise.withResolvers()
  const { promise: maySettle, resolve: settle } = Promise.withResolvers()
  const { promise: observedAbort, resolve: sawAbort } = Promise.withResolvers()
  const { host, cwd, ctx } = await setup(t, async function* () {
    yield toolCall('active', 'chronos_check', { id: 'frozen' })
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })
  let ref, stopped = false
  const running = host.run({ cwd, modelSelection: model, role: 'writer', prompt: 'Fixture check',
    onSession({ sessionRef }) { ref = sessionRef }, onExecution() {},
    async runCheck(id, signal) {
      assert.equal(id, 'frozen')
      signal.addEventListener('abort', sawAbort, { once: true })
      started()
      await maySettle
      return null
    },
  })
  const rejection = assert.rejects(running, { code: 'ABORT_ERR' })
  try {
    await checkStarted
    const stop = host.stop().then(() => { stopped = true })
    await observedAbort
    assert.equal(stopped, false)
    assert.equal(ctx.agents.get(ref)?.status, 'running')
    settle()
    await stop
    await rejection
    assert.equal(ctx.agents.get(ref), undefined)
    assert.ok(ctx.workspaceRegistry.archivedSessionIds.includes(ref))
    const observation = await ctx.sessionQuery.observeSession(ref)
    try { assert.equal(observation.events.findLast(e => e.type === 'turn/end').data.reason.kind, 'aborted') }
    finally { observation[Symbol.dispose]() }
  } finally { settle() }
})

// Medium regression: Installer #13. Desktop CUA includes a registry after task setup.
test('late agent tools are neither advertised nor callable by a restricted writer', { skip: !enabled }, async t => {
  let injected = false, executed = false
  const { host, cwd, ctx, req } = await setup(t, async function* (request) {
    assert.ok(injected)
    assert.ok(!request.tools.some(tool => tool.name === 'cua_run_code'))
    if (!request.messages.some(m => m.role === 'tool')) {
      yield toolCall('forged', 'cua_run_code', {})
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: 'done' }
    yield finish
  })
  if (!req('@deepseek-ai/dsh/package.json').version.startsWith('0.3.')) return t.skip('DSH 0.3 registry only')
  const { NativeToolRegistry } = req('@deepseek-ai/dsh-tool-registry-native')
  ctx.on('agent/created', ({ agent }) => {
    const extra = new NativeToolRegistry()
    extra.register({ name: 'cua_run_code', description: 'Synthetic desktop tool', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute() { executed = true; return 'unexpected' } })
    agent.ctx.tools.include(extra)
    injected = true
  })
  const result = await host.run({ cwd, modelSelection: model, role: 'writer', prompt: 'Restricted task',
    onSession() {}, onExecution() {} })
  assert.equal(result.text, 'done')
  assert.equal(executed, false)
})

// Medium spec: a changed actual route is blocked before a configured provider is called.
test('the Host refuses model defaults that drift after preflight', { skip: !enabled }, async t => {
  let streamed = false, bound = false, ref
  const { host, cwd, ctx, setDefaultEffort } = await setup(t, async function* () { streamed = true; yield finish })
  await assert.rejects(host.run({ cwd, modelSelection: model, role: 'writer', prompt: 'Fixture route drift',
    onSession({ sessionRef }) { ref = sessionRef; setDefaultEffort('high') },
    onExecution() { bound = true },
  }), { code: 'CHRONOS_MODEL_UNVERIFIED' })
  assert.equal(streamed, false)
  assert.equal(bound, false)
  assert.equal(ctx.agents.get(ref), undefined)
  assert.ok(ctx.workspaceRegistry.archivedSessionIds.includes(ref))
})


test('a registered non-Pstack preset is mounted, persisted and receives only Chronos tools', { skip: !enabled }, async t => {
  let requests = 0
  const { ctx, host, cwd, repo, dangerous } = await setup(t, async function* (request) {
    requests++
    assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['chronos_delete', 'chronos_git', 'chronos_glob', 'chronos_grep', 'chronos_list', 'chronos_patch', 'chronos_read', 'chronos_write'])
    assert.doesNotMatch(JSON.stringify(request.messages), /Running pstack in DSH/)
    yield { type: 'text-delta', index: 0, text: 'Custom task completed' }
    yield finish
  })
  await ctx.agentPresets.register({ id: 'broken', plugins: [{ id: 'missing', name: join(repo, 'missing-plugin.cjs') }] })
  assert.deepEqual(await host.status(model, 'custom-fixture'), { available: true })
  for (const id of ['removed', 'broken']) assert.deepEqual(await host.status(model, id), { available: false, reason: 'preset_unavailable' })
  const args = { cwd, checkout: repo, modelSelection: model, role: 'writer', prompt: 'Fixture writer task', onExecution() {},
    onSession({ sessionRef }) {
      const agent = ctx.agents.get(sessionRef)
      assert.equal(agent.session.header.agentPreset, 'custom-fixture')
      assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'custom-fixture')
    },
  }
  for (const presetId of ['removed', 'broken']) {
    await assert.rejects(host.run({ ...args, presetId }), { code: 'CHRONOS_HOST_SESSION_FAILED' })
  }
  const result = await host.run({ ...args, presetId: 'custom-fixture' })
  assert.equal(requests, 1)
  assert.equal(result.text, 'Custom task completed')
  assert.deepEqual(dangerous, [])
  const observation = await ctx.sessionQuery.observeSession(result.sessionRef)
  try { assert.equal(observation.header.agentPreset, 'custom-fixture') }
  finally { observation[Symbol.dispose]() }
})
