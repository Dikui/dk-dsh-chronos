// medium/regression: a default profile worktree is under a hidden .dsh directory.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCheck } from '../lib/pstack-checks.js'

test('isolated checks can read ordinary files below a hidden profile directory, but cannot read hidden worktree files', {skip:process.platform!=='darwin'}, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'pstack-check-')))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const worktree = join(root,'.dsh','worktrees','issue-1')
  mkdirSync(worktree,{recursive:true}); writeFileSync(join(worktree,'source.txt'),'hello\n'); writeFileSync(join(worktree,'.env'),'do not read\n')
  const check = file => runCheck({argv:['/bin/cat',file]},worktree,new AbortController().signal)
  assert.equal(await check('source.txt'),0)
  assert.notEqual(await check('.env'),0)
  writeFileSync(join(worktree,'.env'),'{"ms":123}')
  const hidden = await runCheck({argv:['/bin/cat','.env'],metrics:['ms']},worktree,AbortSignal.timeout(2000))
  assert.notEqual(hidden.exitCode,0)
  assert.equal(hidden.metrics,null)
})

test('isolated benchmarks return only successful, bounded, allowlisted numeric output', {skip:process.platform!=='darwin'}, async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),'pstack-bench-')))
  t.after(() => rmSync(cwd,{recursive:true,force:true}))
  const check = (argv = ['/bin/cat','metrics.json']) => runCheck({argv,metrics:['open_ms','sessions']},cwd,AbortSignal.timeout(2000))
  for (const [stdout,exitCode,metrics] of [
    ['{"open_ms":17.5,"sessions":0}\n',0,{open_ms:17.5,sessions:0}],
    ['{"open_ms":17.5,"sessions":10,"private":"never return this"}',0,null],
    ['{"open_ms":"17.5","sessions":10}',0,null],
    ['{"open_ms":1e309,"sessions":10}',0,null],
    ['{"open_ms":-1,"sessions":10}',0,null],
    ['{"open_ms":17.5}',0,null],
    ['{"open_ms":17.5,"sessions":10}'+ ' '.repeat(4096),null,null],
  ]) {
    writeFileSync(join(cwd,'metrics.json'),stdout)
    assert.deepEqual(await check(),exitCode===null?null:{exitCode,metrics})
  }
  writeFileSync(join(cwd,'metrics.json'),'{"open_ms":17.5,"sessions":10}')
  assert.deepEqual(await check(['/bin/cat','metrics.json','missing']),{exitCode:1,metrics:null})
})
