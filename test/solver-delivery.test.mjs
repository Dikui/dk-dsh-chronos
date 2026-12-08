import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { candidateEvidence, classifyChecks, sensitiveChange } from '../lib/solver-delivery.js'
const {cases}=JSON.parse(readFileSync(new URL('../docs/issue-solver/v1/vectors.json',import.meta.url)))
const start=cases.find(c=>c.name==='01-start').message, snap=cases.find(c=>c.name==='05-candidate').message
// Solver v1, small/spec: these are the same eligibility checks used on receipt and immediately before merge.
test('checks and an independent review belong to the actual candidate',()=>{
  assert.doesNotThrow(()=>candidateEvidence(start,snap))
  for(const edit of [s=>s.result.checks=[],s=>s.result.review.headSha=s.baseSha,s=>s.result.review.reviewerRef=s.execution.sessionRef,s=>s.result.acceptanceEvidence=[],s=>s.execution.confirmedModel.provider='other']){
    const s=structuredClone(snap);edit(s);assert.throws(()=>candidateEvidence(start,s))
  }
})
const sha='c'.repeat(40),run=(id,name,conclusion='success',app=123)=>({id,name,head_sha:sha,app:{id:app},status:conclusion?'completed':'in_progress',conclusion})
test('required CI binds GitHub App, check name and head; only definitive red is repairable',()=>{
  const evaluate=rows=>classifyChecks(['123:test'],rows,sha).status
  assert.equal(evaluate([run(1,'test')]),'passed');assert.equal(evaluate([]),'pending')
  assert.equal(evaluate([run(1,'test','success',789)]),'pending');assert.equal(evaluate([{...run(1,'test'),head_sha:snap.baseSha}]),'pending')
  assert.equal(evaluate([run(1,'test','failure')]),'failed');assert.equal(evaluate([run(1,'test','cancelled')]),'blocked')
  assert.notEqual(evaluate([run(1,'test','failure'),run(2,'test','success')]),'passed')
})
test('policy-sensitive paths cannot be hidden by renames or nested directories',()=>{
  for(const path of ['.github/workflows/build.yml','src/auth/guard.ts','app/.env.local','infra/main.tf','scripts/release.js','foo/id_rsa','pkg/permissions.js'])assert.equal(sensitiveChange(path),true,path)
  for(const path of ['Jenkinsfile','.circleci/config.yml','azure-pipelines.yml','pipeline/custom']) assert.equal(sensitiveChange(path,['pipeline']),true,path)
  for(const path of ['prisma/migrations/2026/schema.sql','db/migrate/001.rb','db/schema.rb','prisma/schema.prisma','contracts/widget.proto','api/openapi.yaml']) assert.equal(sensitiveChange(path),true,path)
  assert.equal(sensitiveChange('src/parser.js'),false)
})
