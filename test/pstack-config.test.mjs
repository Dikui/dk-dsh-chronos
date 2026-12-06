// issue-solver/v1 §2, §6 [small/spec]: only the administrator supplies a route and process capabilities.
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/config.js'
const base = { repo:'me/proj', path:'/repos/project', modelSelection:{ provider:'fixture', model:'model' } }
const settings = { solver:'pstack', solverCommand:'/runtime/issue-solver', solverConfigFile:'/control/lab.json', solverRequiredChecks:['15368:unit'] }
const config = row => normalizeConfig({ repos:[{ ...base, ...row }] }).repos[0]
test('pstack has an explicit provider, bounded repair budget and app-bound required checks; invalid settings never downgrade', () => {
  assert.notEqual(config({}).solver, 'pstack')
  const repo = config(settings)
  assert.equal(repo.solver, 'pstack'); assert.equal(repo.solverMaxRepairs, 3); assert.deepEqual(repo.solverRequiredChecks, ['15368:unit'])
  for (const patch of [{ solver:'fallback' }, {solverCommand:'issue-solver'}, {solverConfigFile:'lab.json'}, {solverMaxRepairs:4}, {solverMaxRepairs:-1}, {solverRequiredChecks:['unit']}, {solverRequiredChecks:['15368:unit','15368:unit']}, {solverChecks:[{id:'unit', argv:[' ']}]}]) assert.throws(() => config({...settings,...patch}))
})

test('sensitive paths are literal repository-relative names, never absolute paths or traversal', () => {
  assert.deepEqual(config(settings).solverSensitivePaths,[])
  assert.deepEqual(config({...settings,solverSensitivePaths:['pkg/secret.json','lib/auth/']}).solverSensitivePaths,['pkg/secret.json','lib/auth'])
  for(const path of ['/etc','../cfg','a/../b','C:/windows','a//b','a/*']) assert.throws(()=>config({...settings,solverSensitivePaths:[path]}))
})
