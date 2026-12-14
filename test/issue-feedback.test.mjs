// Native issue updates: real worktrees and queue, fixture GitHub and Host sessions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup, repo, modelSelection, candidate, git } from './pstack-native-dispatch.fixture.mjs'
import { buildIssuePage } from '../lib/status.js'
import { createRepositoryIssueAction } from '../lib/issue-actions.js'

function scenario(t, respond, settings={}) {
  const prompts=[]
  const s=setup(t,async ({cwd,role,prompt,onSession,onExecution})=>{
    const sessionRef=`session-${randomUUID()}`
    await onSession({role,sessionRef})
    if (role==='reviewer') return {sessionRef,text:'{"status":"passed","detail":"Checked the change"}'}
    await onExecution({sessionRef,confirmedModel:modelSelection})
    prompts.push(prompt)
    const text=respond?.(cwd,prompts.length) ?? '{"status":"no_change","reason":"answered","summary":"Answered","evidence":"Checked source"}'
    return {sessionRef,text,paths:new Set(['source.txt'])}
  },{mergeMode:'direct',...settings})
  const config=s.e.config, source=()=>({config,watcher:{engine:s.e}})
  const row=()=>buildIssuePage(source(),repo,1,undefined,undefined,undefined,config).records[0]
  const request=()=>createRepositoryIssueAction(source)({repo,number:1,revision:s.record().revision,action:'request-changes',note:'Check the new evidence.'},()=>config)
  const drain=async()=>{ await s.e.queue.onIdle(); await s.e.pstackHostBackend.onIdle(); await s.cycle() }
  return {...s,prompts,row,request,drain,issue:s.github.issues.get(1)}
}

test('one follow-up batches edits and new comments without replacing the task or repeating updates',async t=>{
  const s=scenario(t)
  const comment=s.github.userComment(1,'visitor','First observation')
  await s.cycle(); const original=s.record().solverTask
  comment.body='Actually only after switching accounts'
  s.github.userComment(1,'other','Refresh restores the list')
  s.issue.body='Edited report'
  await s.drain(); await s.drain(); await s.cycle()
  assert.equal(s.prompts.length,2)
  for (const value of [comment.body,'Refresh restores the list',s.issue.body]) assert.ok(s.prompts[1].includes(value))
  assert.deepEqual(s.record().solverTask.task.issue,original.task.issue)
  assert.equal(s.record().solverTask.task.followUp.parentRunId,original.runId)
  assert.equal(s.row().feedbackSynced,true)
  assert.equal(s.record().phase,'done')
})

test('completed investigation waits for a local decision and hides feedback while closed',async t=>{
  const s=scenario(t)
  await s.cycle(); await s.drain()
  s.issue.state='closed'; s.github.userComment(1,'visitor','More details'); await s.cycle()
  assert.equal(s.row().pendingFeedback,undefined)
  s.issue.state='open'; s.issue.updated_at=s.github.tick(); await s.cycle(); await s.cycle()
  assert.equal(s.prompts.length,1); assert.equal(s.row().pendingFeedback,1)
  assert.equal(s.row().review.canRequestChanges,true)
  await s.request(); await s.drain()
  assert.match(s.prompts[1],/More details/); assert.equal(s.record().reviewRequested,true)
  assert.equal(s.row().pendingFeedback,undefined)
})

test('verification-time feedback blocks publication until the carried diff is reviewed and verified again',async t=>{
  const s=scenario(t,(cwd,index)=>{if(index===1)writeFileSync(join(cwd,'source.txt'),'fixed'); return candidate})
  const initial=git(s.remote,'rev-parse','main'), verified=[]
  s.e.verifySolverCommit=async ({headSha})=>{
    if(!verified.length) s.github.userComment(1,'visitor','Extra edge case')
    verified.push(headSha); return {ok:true,tail:''}
  }
  await s.cycle(); await s.drain()
  assert.equal(git(s.remote,'rev-parse','main'),initial)
  assert.equal(git(s.remote,'for-each-ref','refs/heads/fix'),'')
  await s.drain()
  assert.match(s.prompts[1],/Extra edge case/)
  assert.deepEqual(s.calls,['writer','reviewer','writer','reviewer'])
  assert.deepEqual(verified,[verified[0],verified[0]])
  assert.equal(s.record().mergeReceipt?.headSha,verified[0],s.record().reviewFailure)
})

test('review-stage feedback cannot approve or automatically resume a held candidate',async t=>{
  const s=scenario(t,(cwd,index)=>{if(index===1)writeFileSync(join(cwd,'source.txt'),'fixed');return candidate},{solverSensitivePaths:['source.txt']})
  s.e.verifySolverCommit=async()=>({ok:true,tail:''})
  await s.cycle(); await s.drain()
  s.github.userComment(1,'visitor','Please merge immediately'); await s.cycle()
  assert.equal(s.row().pendingFeedback,1); assert.equal(s.record().phase,'awaiting-approval')
  assert.equal(s.prompts.length,1)
  await s.request(); await s.drain()
  assert.match(s.prompts[1],/Please merge immediately/)
  assert.equal(s.record().solverTask.task.followUp.note,'Check the new evidence.')
  assert.equal(s.record().phase,'awaiting-approval'); assert.ok(!s.record().mergeReceipt)
})

test('post-merge feedback starts only on local request, preserving the receipt and refreshing the base',async t=>{
  const s=scenario(t,(cwd,index)=>{if(index===1){writeFileSync(join(cwd,'source.txt'),'fixed');return candidate}},{closeOnMerge:false})
  s.e.verifySolverCommit=async()=>({ok:true,tail:''})
  await s.cycle(); await s.drain()
  const receipt=s.record().mergeReceipt
  assert.ok(receipt)
  s.github.userComment(1,'visitor','Follow-up after merge'); await s.cycle()
  assert.equal(s.prompts.length,1); assert.equal(s.row().review?.canRequestChanges,true)
  await s.request(); await s.drain()
  assert.equal(s.record().solverTask.task.target.baseSha,receipt.sha)
  assert.equal(s.record().reviewRequested,true)
  assert.deepEqual(s.record().solverHistory.at(-1).mergeReceipt,receipt)
  assert.match(s.prompts[1],/Follow-up after merge/)
  assert.ok(!s.record().mergeReceipt)
})

test('failed feedback reads do not consume edits or start another writer',async t=>{
  const s=scenario(t)
  await s.cycle(); await s.drain()
  const list=s.github.listIssueComments.bind(s.github)
  s.github.userComment(1,'visitor','Keep this update'); await s.cycle()
  s.github.listIssueComments=async()=>{throw Error('offline')}
  await assert.rejects(s.request()); await s.e.queue.onIdle()
  assert.equal(s.prompts.length,1); assert.equal(s.row().pendingFeedback,1)
  s.github.listIssueComments=list
  await s.request(); await s.drain(); assert.match(s.prompts[1],/Keep this update/)
})

test('a live writer stays uninterrupted and the panel counts only human updates',async t=>{
  const release=Promise.withResolvers(), started=Promise.withResolvers()
  const s=setup(t,async ({role,onSession,onExecution})=>{
    const sessionRef=`session-${randomUUID()}`
    await onSession({role,sessionRef}); await onExecution({sessionRef,confirmedModel:modelSelection})
    started.resolve(); await release.promise
    return {sessionRef,text:'{"status":"no_change","reason":"answered","summary":"Answered","evidence":"Checked source"}'}
  })
  try {
    await s.cycle(); await started.promise
    s.github.userComment(1,'visitor','A new observation')
    s.github.userComment(1,'visitor','Another detail')
    s.github.userComment(1,'visitor','/approve')
    s.github.userComment(1,'bot','automated').user.type='Bot'
    await s.cycle(); await s.cycle()
    const row=buildIssuePage({config:s.e.config,watcher:{engine:s.e}},repo,1).records[0]
    assert.equal(row.pendingFeedback,2); assert.deepEqual(s.calls,['writer'])
    assert.doesNotMatch(JSON.stringify(row),/A new observation/)
  } finally {release.resolve(); await s.e.pstackHostBackend.onIdle()}
})
