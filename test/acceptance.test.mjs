// Regression: the two acceptance phases must cover every discovered test exactly once.
import test from 'node:test'
import assert from 'node:assert/strict'
import { partition, nativePassed } from '../scripts/suites.mjs'

test('new tests default to guarded execution and native files have one owner', () => {
  const names = ['nested/new.test.mjs','foo.isolation.test.mjs','helper.mjs','host-session-backend.mjs']
  assert.deepEqual(partition(names),{regular:['host-session-backend.mjs','nested/new.test.mjs'],native:['foo.isolation.test.mjs']})
})

test('zero exit cannot hide skipped, empty or incomplete native coverage', () => {
  const report = '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  assert.ok(nativePassed(0,report,2))
  assert.ok(!nativePassed(1,report,2))
  assert.ok(!nativePassed(0,report,3))
  assert.ok(!nativePassed(0,report.replace('skipped 0','skipped 1'),2))
  assert.ok(!nativePassed(0,'',1))
})
