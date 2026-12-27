import assert from 'node:assert/strict'
import test from 'node:test'
import { computePlannedVersion, createRunRecord, transitionRun } from '../lib/pipeline-machine.js'

test('computePlannedVersion handles patch, minor, none, and new plugin', () => {
  assert.equal(computePlannedVersion('0.2.8', 'existing', 'patch'), '0.2.9')
  assert.equal(computePlannedVersion('0.2.8', 'existing', 'minor'), '0.3.0')
  assert.equal(computePlannedVersion('0.2.8', 'existing', 'none'), '0.2.8')
  assert.equal(computePlannedVersion('1.4.2', 'new', 'minor'), '0.1.0')
})

test('full existing plugin happy path enforces review & verify receipts before delivery', () => {
  let run = createRunRecord({
    id: 'run-1',
    pluginId: 'dk-demo',
    pluginName: 'dk-demo',
    pluginPath: '/tmp/dk-demo',
    mode: 'existing',
    requirement: 'Add filter',
    baseVersion: '0.2.8',
    versionBump: 'patch',
    hasRemote: true,
    maxRework: 2,
  })
  assert.equal(run.stage, 'plan')
  assert.equal(run.plannedVersion, '0.2.9')

  // Guard: cannot deliver before review and verify pass.
  assert.equal(transitionRun(run, { type: 'DELIVER_DONE' }).accepted, false)

  run = transitionRun(run, { type: 'PLAN_DONE', summary: 'plan ok' }).run
  assert.equal(run.stage, 'implement')
  run = transitionRun(run, { type: 'IMPLEMENT_DONE', summary: 'impl ok' }).run
  assert.equal(run.stage, 'review')
  run = transitionRun(run, { type: 'REVIEW_PASS', summary: 'review ok' }).run
  assert.equal(run.stage, 'verify')
  assert.equal(run.reviewPassed, true)
  run = transitionRun(run, { type: 'VERIFY_PASS', summary: 'verify ok' }).run
  assert.equal(run.stage, 'deliver')
  assert.equal(run.verifyPassed, true)
  run = transitionRun(run, { type: 'DELIVER_DONE', commit: 'abc123', tag: 'v0.2.9', pushedRemote: true, worktreeCleaned: true }).run
  assert.equal(run.status, 'completed')
  assert.equal(run.pushedRemote, true)
  assert.equal(run.deliveredTag, 'v0.2.9')
})

test('review reject and verify fail consume rework budget and pause at cap', () => {
  let run = createRunRecord({
    id: 'run-2',
    pluginId: 'dk-demo',
    pluginName: 'dk-demo',
    pluginPath: '/tmp/dk-demo',
    requirement: 'Fix export',
    baseVersion: '0.4.2',
    versionBump: 'minor',
    maxRework: 2,
  })
  run = transitionRun(run, { type: 'PLAN_DONE' }).run
  run = transitionRun(run, { type: 'IMPLEMENT_DONE' }).run
  run = transitionRun(run, { type: 'REVIEW_REJECT', reason: 'Missing edge test' }).run
  assert.equal(run.reworkCount, 1)
  assert.equal(run.stage, 'implement')

  run = transitionRun(run, { type: 'IMPLEMENT_DONE' }).run
  run = transitionRun(run, { type: 'REVIEW_PASS' }).run
  run = transitionRun(run, { type: 'VERIFY_FAIL', reason: 'Missing export' }).run
  assert.equal(run.reworkCount, 2)
  assert.equal(run.stage, 'implement')

  run = transitionRun(run, { type: 'IMPLEMENT_DONE' }).run
  run = transitionRun(run, { type: 'REVIEW_PASS' }).run
  run = transitionRun(run, { type: 'VERIFY_FAIL', reason: 'Still broken' }).run
  assert.equal(run.status, 'paused')
  assert.equal(run.stage, 'verify')
  assert.equal(run.reworkCount, 2)

  // Retry with instruction keeps reworkCount at cap and routes back to implement.
  const retried = transitionRun(run, { type: 'RETRY_WITH_INSTRUCTION', instruction: 'Fix exports map' })
  assert.equal(retried.accepted, true)
  assert.equal(retried.run.status, 'running')
  assert.equal(retried.run.stage, 'implement')
  assert.equal(retried.run.reworkCount, 2)

  // Subsequent failure pauses immediately instead of burning another loop.
  let next = transitionRun(retried.run, { type: 'IMPLEMENT_DONE' }).run
  next = transitionRun(next, { type: 'REVIEW_PASS' }).run
  next = transitionRun(next, { type: 'VERIFY_FAIL', reason: 'Still failing' }).run
  assert.equal(next.status, 'paused')

  // Manual continue defaults to re-running independent review first.
  const contReview = transitionRun(next, { type: 'MANUAL_CONTINUE' })
  assert.equal(contReview.accepted, true)
  assert.equal(contReview.run.stage, 'review')
  assert.equal(contReview.run.reviewPassed, false)
  assert.equal(contReview.run.manualReviewOverride, false)

  // Explicit acknowledgeSkipReview bypasses re-review with an audit flag, still forces verify.
  const contSkip = transitionRun(next, { type: 'MANUAL_CONTINUE', acknowledgeSkipReview: true })
  assert.equal(contSkip.accepted, true)
  assert.equal(contSkip.run.stage, 'verify')
  assert.equal(contSkip.run.verifyPassed, false)
  assert.equal(contSkip.run.manualReviewOverride, true)
})

test('T2 tasks go through arch_review and rework back to plan on rejection', () => {
  let run = createRunRecord({
    id: 'run-t2',
    pluginId: 'dk-big',
    pluginName: 'dk-big',
    pluginPath: '/tmp/dk-big',
    tier: 'T2',
    requirement: 'Major refactor',
    maxRework: 1,
  })
  assert.equal(run.tier, 'T2')
  run = transitionRun(run, { type: 'PLAN_DONE', summary: 'draft plan' }).run
  assert.equal(run.stage, 'arch_review')
  run = transitionRun(run, { type: 'ARCH_REVIEW_REJECT', reason: 'Missing native slot check' }).run
  assert.equal(run.stage, 'plan')
  assert.equal(run.reworkCount, 1)
  run = transitionRun(run, { type: 'PLAN_DONE', summary: 'revised plan' }).run
  assert.equal(run.stage, 'arch_review')
  run = transitionRun(run, { type: 'ARCH_REVIEW_PASS', summary: 'approved' }).run
  assert.equal(run.stage, 'implement')
})

test('new plugin starts at scaffold and cancellation works from paused/queued', () => {
  let run = createRunRecord({
    id: 'run-new',
    pluginId: 'dk-new',
    pluginName: 'dk-new',
    pluginPath: '/tmp/dk-new',
    mode: 'new',
    template: 'with-ui',
    requirement: 'New notes plugin',
  })
  assert.equal(run.stage, 'scaffold')
  assert.equal(run.tier, 'T2')
  assert.equal(run.plannedVersion, '0.1.0')
  run = transitionRun(run, { type: 'SCAFFOLD_DONE', baseSha: 'deadbeef' }).run
  assert.equal(run.stage, 'plan')
  const cancelled = transitionRun(run, { type: 'CANCEL' })
  assert.equal(cancelled.accepted, true)
  assert.equal(cancelled.run.status, 'cancelled')
  assert.equal(transitionRun(cancelled.run, { type: 'PLAN_DONE' }).accepted, false)
})
