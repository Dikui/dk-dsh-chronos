// Small/regression: replay synthetic issue facts, without a Host, Git or a clock.
import test from 'node:test'
import assert from 'node:assert/strict'
import { decideNextAction } from '../lib/issue-coordinator.js'

test('replay prioritizes uncertain operations over a finished candidate and never treats done as a merge receipt', () => {
  const frozen = Object.freeze({solver:'pstack',workflowVersion:'simple-v1',solverRoute:'host',phase:'working',revision:'a',
    solverTask:{runId:'a'},solverSnapshot:{runId:'a',state:'finished',result:{status:'candidate_ready'}}})
  const next = patch => decideNextAction({...frozen,...patch},1000).action
  assert.equal(next({}),'verify')
  assert.equal(next({solverPublishing:'sha'}),'observe-publication')
  assert.equal(next({solverPublishing:'sha',mergeIntent:{}}),'reconcile')
  assert.equal(next({phase:'done'}),'complete')
  assert.equal(next({phase:'awaiting-approval'}),'decision')
  assert.equal(next({phase:'awaiting-ci'}),'inspect-ci')
  assert.equal(next({solverQuarantined:true}),'blocked')
  assert.equal(next({solverCancel:true}),'cancel')
  assert.equal(next({phase:'failed',solverSnapshot:{state:'finished',result:{code:'cancelled'}}}),'blocked')
})
