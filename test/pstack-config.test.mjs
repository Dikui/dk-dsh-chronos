// issue-solver/v1 §2, §6 [small/spec]: only the administrator supplies a route and process capabilities.
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, newIssueMode, hasIssueSolverRoute } from '../lib/config.js'
import { matchesSolverPolicy, routePolicyPin } from '../lib/pstack-dispatch.js'
const base = { repo:'me/proj', path:'/repos/project', modelSelection:{ provider:'fixture', model:'model' } }
const settings = { solver:'pstack', solverCommand:'/runtime/issue-solver', solverConfigFile:'/control/lab.json', solverRequiredChecks:['15368:unit'] }
const config = row => normalizeConfig({ repos:[{ ...base, ...row }] }).repos[0]
test('pstack has an explicit provider, bounded repair budget and app-bound required checks; invalid settings never downgrade', () => {
  assert.notEqual(config({}).solver, 'pstack')
  const repo = config(settings)
  assert.equal(repo.solver, 'pstack'); assert.equal(repo.solverMaxRepairs, 3); assert.deepEqual(repo.solverRequiredChecks, ['15368:unit'])
  assert.equal(config({...settings, solverMaxRepairs: 5}).solverMaxRepairs, 5)
  for (const patch of [{ solver:'fallback' }, {solverCommand:'issue-solver'}, {solverConfigFile:'lab.json'}, {solverMaxRepairs:6}, {solverMaxRepairs:-1}, {solverRequiredChecks:['unit']}, {solverRequiredChecks:['15368:unit','15368:unit']}, {solverChecks:[{id:'unit', argv:[' ']}]}]) assert.throws(() => config({...settings,...patch}))
})

const benchmark = {id:'archive-open',argv:['/opt/bench/archive-open','fixture.json'],metrics:['cold_ms','sessions']}

test('benchmark grants are explicit, bounded, and cannot shadow a frozen check', () => {
  assert.deepEqual(config({}).solverBenchmarks,[])
  assert.deepEqual(config({solverBenchmarks:[benchmark]}).solverBenchmarks,[benchmark])
  for (const patch of [
    {solverBenchmarks:null}, {solverBenchmarks:[benchmark,benchmark]},
    {solverChecks:[{id:benchmark.id,argv:['/bin/cat']}]},
    ...[{argv:['bench']},{argv:['/opt/bench','\x00']},{metrics:[]},{metrics:['ms','ms']},{metrics:['bad name']},
      {metrics:Array.from({length:9},(_,i)=>`metric_${i}`)},{shell:true}].map(change=>({solverBenchmarks:[{...benchmark,...change}]})),
    {solverBenchmarks:Array.from({length:9},(_,i)=>({...benchmark,id:`bench-${i}`}))},
  ]) assert.throws(() => config({solverBenchmarks:[benchmark],...patch}),undefined,JSON.stringify(patch))
})

test('benchmark grants pin only the new native workflow, not external or historical native rounds', () => {
  const before = config({}), after = config({solverBenchmarks:[benchmark]})
  assert.notEqual(routePolicyPin(before,'host','simple-v1'),routePolicyPin(after,'host','simple-v1'))
  assert.notEqual(routePolicyPin(after,'host','simple-v1'),routePolicyPin(config({solverBenchmarks:[{...benchmark,metrics:['warm_ms']}]}),'host','simple-v1'))
  for (const route of ['host','repository','managed']) assert.equal(routePolicyPin(before,route),routePolicyPin(after,route))
  assert.equal(routePolicyPin(before,'host','simple-v1'),routePolicyPin(config({solverBenchmarks:[]}),'host','simple-v1'))
})

test('isolated execution is opt-in, local-only and pinned to the new native workflow', () => {
  const runtime = {socket:'/run/chronos/docker.sock',image:`sha256:${'a'.repeat(64)}`}
  const before = config({}), after = config({solverContainer:runtime})
  assert.equal(before.solverContainer,undefined)
  assert.deepEqual(after.solverContainer,runtime)
  assert.notEqual(after.solverContainer,runtime)
  for (const route of ['host','managed','repository']) assert.equal(routePolicyPin(before,route),routePolicyPin(after,route))
  assert.notEqual(routePolicyPin(before,'host','simple-v1'),routePolicyPin(after,'host','simple-v1'))
  const withCommand = config({solverContainer:{...runtime,testCommand:'npm test'}})
  assert.equal(withCommand.solverContainer.testCommand,'npm test')
  assert.notEqual(routePolicyPin(after,'host','simple-v1'),routePolicyPin(withCommand,'host','simple-v1'))
  assert.equal(routePolicyPin(after,'host'),routePolicyPin(withCommand,'host'))
  for (const patch of [{socket:'tcp://example.org:2375'},{socket:'/run/../tmp/docker.sock'},{image:'node:22'},{image:null},{mounts:['/']},{testCommand:''},{testCommand:null},{testCommand:'\0'},{testCommand:'x'.repeat(65537)}]) {
    assert.throws(() => config({solverContainer:{...runtime,...patch}}),/solverContainer/)
  }
})

// Per-repository CI [small/spec]: only a repository's explicit PR policy may waive remote checks.
const localPR = {mergeMode:'pr', solverCiMode:'local-only'}
test('local-only is opt-in per repository, with required CI everywhere else', () => {
  const {repos} = normalizeConfig({repos:[{...base,...localPR},{...base,repo:'other/proj',mergeMode:'pr'}]})
  assert.deepEqual(repos.map(r => r.solverCiMode), ['local-only','required'])
  assert.equal(config({...settings,mergeMode:'pr',solverCiMode:'required'}).solverCiMode,'required')
})
test('invalid local-only combinations cannot downgrade a repository CI policy', () => {
  for (const patch of [{solverRequiredChecks:['15368:unit']},{mergeMode:'direct'},{mergeMode:'branch'},{solverCiMode:'optional'},{solverCiMode:null}]) {
    assert.throws(() => config({...localPR,...patch}),undefined,JSON.stringify(patch))
  }
})

test('author and maintainer lists never invalidate an already frozen native policy', () => {
  const before = config({ trustedAuthors:['alice'], maintainers:['alice'] })
  const after = config({ trustedAuthors:['bob'], maintainers:['bob'] })
  for (const [route, workflowVersion] of [['host','simple-v1'], ['host',undefined], ['repository',undefined], ['managed',undefined]]) {
    assert.equal(routePolicyPin(before,route,workflowVersion), routePolicyPin(after,route,workflowVersion), `${route}/${workflowVersion}`)
  }
})

// Chronos 0.0.24 (7324896): captured from newIssueBinding for this exact normalized native repository.
const historicalHostBinding = {
  solver:'pstack', solverRoute:'host', agentPreset:'standard',
  solverEndpointPin:'33ad4710084dd702c0ea348f26170ab0fbb8126fadba5aa3e1da8b5d5e1cc5c0',
  solverPolicyPin:'b4572ba5c6b34b2493f13921a91a00f5e6c86ce652cef4ca38d7008f179b7b0c',
}
test('a sealed pre-upgrade round remains valid only under its original required CI policy', () => {
  assert.equal(matchesSolverPolicy(config({mergeMode:'pr'}),historicalHostBinding),true)
  assert.equal(matchesSolverPolicy(config({mergeMode:'pr',solverCiMode:'required'}),historicalHostBinding),true)
  assert.equal(matchesSolverPolicy(config(localPR),historicalHostBinding),false)
})
test('a pre-pin repository round cannot inherit a new waiver', () => {
  const unpinned = {solver:'pstack'}, policy = {...settings,mergeMode:'pr',solverRequiredChecks:[]}
  assert.equal(matchesSolverPolicy(config(policy),unpinned),true)
  assert.equal(matchesSolverPolicy(config({...policy,...localPR}),unpinned),false)
})

// Global mode rollout [small/spec]: today's intake choice does not change a saved record's executor.
for (const [global, expected] of [[undefined,['preset:standard','pstack']], ['legacy',['preset:standard','preset:standard']], ['pstack',['pstack','pstack']]]) {
  test(`global ${global ?? 'unset'} selects only new work and preserves the repository policy`, () => {
    const c = normalizeConfig({executionMode:global, pstackCommand:'/opt/pstack', pstackRunnerConfigFile:'/private/runner.json', repos:[
      {...base, solver:'legacy', testCommand:'check', solverRequiredChecks:['39:ci']}, {...base, repo:'other/proj', ...settings},
    ]})
    assert.equal(c.executionMode, global === 'legacy' ? 'preset:standard' : global); assert.equal(c.pstackCommand,'/opt/pstack'); assert.equal(c.pstackRunnerConfigFile,'/private/runner.json')
    assert.deepEqual(c.repos.map(r => newIssueMode(c,r)), expected)
    assert.ok(hasIssueSolverRoute(c.repos[1],{solver:'pstack'})); assert.ok(!hasIssueSolverRoute(c.repos[0],{solver:'pstack'}))
    assert.ok(hasIssueSolverRoute(c.repos[0],{solver:'pstack',solverRoute:'managed'})); assert.ok(!hasIssueSolverRoute(c.repos[0],{solver:'legacy',solverRoute:'managed'}))
    assert.equal(c.repos[1].solverConfigFile,settings.solverConfigFile); assert.equal(c.repos[0].testCommand,'check')
    if (global==='pstack') { assert.equal(c.repos[0].solverConfigFile,undefined); assert.deepEqual(c.repos[0].solverRequiredChecks,['39:ci']); assert.equal(c.repos[0].solverReview,'solver') }
  })
}
test('invalid global routing inputs never silently fall back to another executor', () => {
  for (const input of [{executionMode:null},{executionMode:'auto'},{pstackCommand:'pstack'},{pstackRunnerConfigFile:123}]) assert.throws(()=>normalizeConfig(input))
})

test('sensitive paths are literal repository-relative names, never absolute paths or traversal', () => {
  assert.deepEqual(config(settings).solverSensitivePaths,[])
  assert.deepEqual(config({...settings,solverSensitivePaths:['pkg/secret.json','lib/auth/']}).solverSensitivePaths,['pkg/secret.json','lib/auth'])
  for(const path of ['/etc','../cfg','a/../b','C:/windows','a//b','a/*']) assert.throws(()=>config({...settings,solverSensitivePaths:[path]}))
})
