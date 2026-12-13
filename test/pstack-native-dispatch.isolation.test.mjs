// medium/regression: native Pstack dispatch avoids private background credentials without bypassing delivery gates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { modelSelection, sessionRef, reviewerRef, git, setup, candidate } from './pstack-native-dispatch.fixture.mjs'

test('a normalized repository benchmark reaches only the native writer, not the frozen request or forge', {skip:process.platform!=='darwin'}, async t => {
  const benchmark = {id:'archive-open',argv:['/bin/cat','metrics.json'],metrics:['cold_ms','sessions']}
  const s = setup(t, async ({cwd,role,prompt,runCheck,onSession,onExecution}) => {
    assert.equal(role,'writer')
    assert.match(prompt,/archive-open/)
    assert.doesNotMatch(prompt,/\/bin\/cat|metrics\.json/)
    await onSession({sessionRef,role}); await onExecution({sessionRef,confirmedModel:modelSelection})
    assert.deepEqual(await runCheck(benchmark.id,AbortSignal.timeout(2000)),{exitCode:0,metrics:{cold_ms:180,sessions:1000}})
    return {sessionRef,text:JSON.stringify({status:'no_change',reason:'answered',summary:'Measured baseline.',evidence:'Archive open: 180 ms across 1000 sessions.'}),paths:new Set()}
  },{solverBenchmarks:[benchmark]})
  writeFileSync(join(s.path,'metrics.json'),'{"cold_ms":180,"sessions":1000}')
  git(s.path,'add','metrics.json'); git(s.path,'commit','-m','seed archive benchmark fixture'); git(s.path,'push','origin','main')
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  const record = s.record()
  assert.equal(record.solverSnapshot.result.status,'no_change',JSON.stringify(record.solverSnapshot.result))
  assert.deepEqual(record.solverTask.task.checks,[])
  assert.doesNotMatch(JSON.stringify(record.solverTask),/archive-open|metrics\.json/)
  assert.doesNotMatch(JSON.stringify(s.github.comments),/archive-open|180 ms/)
})

for (const carryWip of [false,true]) test(`a second main advance refreshes a private candidate ${carryWip ? 'with WIP' : 'with a sealed commit'}`, async t => {
  const s = setup(t, async ({cwd,role,onSession,onExecution}) => {
    const call = s.calls.length, sessionRef = `session-10000000-0000-4000-8000-${String(call).padStart(12,'0')}`
    await onSession({role,sessionRef})
    if (role === 'writer') {
      await onExecution({sessionRef,confirmedModel:modelSelection})
      if (call === 1) writeFileSync(join(cwd,'source.txt'),'local checkpoint')
      return {sessionRef,text:candidate,paths:new Set(call===1 ? ['source.txt'] : [])}
    }
    if (call === 2) {
      if (carryWip) writeFileSync(join(cwd,'source.txt'),'checkpoint and WIP')
      throw Error('fixture: initial reviewer stops after the writer committed')
    }
    if (call === 4 && !carryWip) advance('second')
    return {sessionRef,text:'{"status":"passed","detail":"Reviewed the migrated change"}'}
  }, {mergeMode:'direct',solverChecks:[{id:'source-present',argv:['/bin/test','-f','source.txt']}]})
  function advance(name) {
    const file = `upstream-${name}.txt`
    writeFileSync(join(s.path,file),name)
    git(s.path,'add',file); git(s.path,'commit','-m',`advance main: ${name}`); git(s.path,'push','origin','main')
    return git(s.remote,'rev-parse','main')
  }
  const verified = []
  s.e.verifySolverCommit = async ({headSha}) => {
    if (carryWip && !verified.length) advance('second')
    verified.push(headSha)
    return {ok:true,tail:''}
  }
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  assert.equal(s.record().phase,'failed')
  const firstBase = advance('first')
  await s.cycle(); await s.e.pstackHostBackend.onIdle(); await s.cycle()
  const secondBase = git(s.path,'rev-parse','main')
  assert.notEqual(secondBase,firstBase)
  await s.e.pstackHostBackend.onIdle(); await s.cycle()
  const final = s.record(), {headSha,checks,review} = final.solverSnapshot.result
  const previous = final.solverHistory.at(-1).snapshot
  assert.equal(previous.baseSha,firstBase)
  assert.equal(previous.result.review.baseSha,firstBase)
  assert.notEqual(previous.result.review.reviewerRef,review.reviewerRef)
  assert.notEqual(previous.result.headSha,headSha)
  assert.equal(final.solverSnapshot.baseSha,secondBase)
  assert.equal(review.baseSha,secondBase)
  assert.deepEqual(checks.map(check=>[check.id,check.headSha]),[['source-present',headSha]])
  assert.equal(git(s.path,'show',`${headSha}:source.txt`),carryWip ? 'checkpoint and WIP' : 'local checkpoint')
  assert.deepEqual(verified,carryWip ? [previous.result.headSha,headSha] : [headSha])
  if (carryWip) {
    assert.equal(final.phase,'awaiting-approval')
    assert.match(final.reviewFailure,/迁移了未提交的旧改动/)
    assert.equal(git(s.remote,'for-each-ref','refs/heads/fix'),'')
  }
  assert.deepEqual(s.calls,['writer','reviewer','writer','reviewer','writer','reviewer'])
})
