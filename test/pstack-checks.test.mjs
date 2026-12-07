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
})
