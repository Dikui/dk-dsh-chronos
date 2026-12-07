// issue-solver/v1 §2, §6 [small/spec]: only the administrator supplies a route and process capabilities.
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, newIssueMode, hasIssueSolverRoute } from '../lib/config.js'
const base = { repo:'me/proj', path:'/repos/project', modelSelection:{ provider:'fixture', model:'model' } }
const settings = { solver:'pstack', solverCommand:'/runtime/issue-solver', solverConfigFile:'/control/lab.json', solverRequiredChecks:['15368:unit'] }
const config = row => normalizeConfig({ repos:[{ ...base, ...row }] }).repos[0]
test('pstack has an explicit provider, bounded repair budget and app-bound required checks; invalid settings never downgrade', () => {
  assert.notEqual(config({}).solver, 'pstack')
  const repo = config(settings)
  assert.equal(repo.solver, 'pstack'); assert.equal(repo.solverMaxRepairs, 3); assert.deepEqual(repo.solverRequiredChecks, ['15368:unit'])
  for (const patch of [{ solver:'fallback' }, {solverCommand:'issue-solver'}, {solverConfigFile:'lab.json'}, {solverMaxRepairs:4}, {solverMaxRepairs:-1}, {solverRequiredChecks:['unit']}, {solverRequiredChecks:['15368:unit','15368:unit']}, {solverChecks:[{id:'unit', argv:[' ']}]}]) assert.throws(() => config({...settings,...patch}))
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
