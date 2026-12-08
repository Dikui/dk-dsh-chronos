// small/regression — the low-interruption queue is selected before pagination, never by matching prose.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIssuePage, buildStatus } from '../lib/status.js'

const name = 'group/app'
test('major review counts and pages exclude blocked work and repository holds, without replaying older attempts', () => {
  const rows = Array.from({length:28}, (_,i) => ({number:i+1, phase:'needs-decision', attentionKind:'blocked', note:'Change public API?'}))
  rows.push({number:29, phase:'needs-decision', attentionKind:'major'}, {number:30,phase:'awaiting-approval', attentionKind:'policy'},
    {number:31, phase:'awaiting-approval'}, {number:32,phase:'needs-decision'}, {number:33, phase:'failed', attentionKind:'major'},
    {number:34, phase:'awaiting-approval', solver:'pstack', revision:'a', solverTask:{runId:'a'}, solverPublishHold:'a'},
    {number:35, phase:'needs-decision', attentionKind:'major', mergeIntent:{}}, {number:36, phase:'working', attentionKind:'major'})
  const source = {config:{repos:[{repo:name}]}, watcher:{engine:{state:{records:() => rows}}}}
  const counts = buildStatus(source).repos[name].counts
  assert.equal(counts.major,2); assert.equal(counts.held,33)
  const page = (attention,p) => buildIssuePage(source,null,p,['awaiting-approval','needs-decision','failed'],[name],attention)
  const review = page('major',1)
  assert.deepEqual(review.records.map(r => r.number),[34,29]); assert.equal(review.pageCount,1)
  const held = [...page('held',1).records,...page('held',2).records]
  assert.equal(held.length,33); assert.equal(held.find(r=>r.number===31).attentionKind,'policy')
  assert.equal(held.find(r=>r.number===32).attentionKind,'blocked'); assert.equal(held.find(r=>r.number===35).attentionKind,'blocked')
})
