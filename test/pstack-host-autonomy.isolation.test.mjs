// Medium/spec and regression: new native rounds investigate and correct their own drafts without redispatch.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { candidate, git, fixture } from './pstack-host-autonomy.fixture.mjs'

test('a failed frozen check can be repaired by the original writer; receipts bind only the corrected HEAD', {skip:process.platform!=='darwin'}, async t => {
  const s = fixture(t, ({turn,write,worktree}) => {
    if (turn===2) assert.equal(readFileSync(join(worktree,'result.txt'),'utf8'),'still wrong')
    write(turn===1 ? 'still wrong' : 'correct'); return {value:candidate}
  },{checks:[{id:'display',argv:['/usr/bin/grep','-qx','correct','result.txt']}]})
  const r = await s.run(); assert.equal(r.status,'candidate_ready',JSON.stringify(r))
  assert.match(s.feedback[0],/display/); assert.deepEqual(s.roles,['writer'])
  assert.equal(r.checks.length,1); assert.equal(r.checks[0].exitCode,0); assert.equal(r.checks[0].headSha,r.headSha)
  assert.equal(git(s.worktree,'rev-parse','HEAD'),r.headSha)
})

test('a native writer can measure a delegated baseline and candidate without changing the frozen checks', {skip:process.platform!=='darwin'}, async t => {
  const s = fixture(t, async ({write,runCheck,message}) => {
    assert.match(message,/archive-open/)
    assert.deepEqual(await runCheck('archive-open',AbortSignal.timeout(2000)),{exitCode:0,metrics:{open_ms:180,sessions:1000}})
    await assert.rejects(async () => runCheck('invented',AbortSignal.timeout(2000)))
    write('{"open_ms":60,"sessions":1000}')
    assert.deepEqual(await runCheck('archive-open',AbortSignal.timeout(2000)),{exitCode:0,metrics:{open_ms:60,sessions:1000}})
    return {value:{...candidate,summary:'Archive open: 180 ms before, 60 ms after (1000 sessions).'}}
  },{initial:'{"open_ms":180,"sessions":1000}',benchmarks:[{id:'archive-open',argv:['/bin/cat','result.txt'],metrics:['open_ms','sessions']}]})
  const r = await s.run()
  assert.equal(r.status,'candidate_ready',JSON.stringify(r))
  assert.deepEqual(r.checks,[])
  assert.deepEqual(s.row.solverTask.task.checks,[])
})
