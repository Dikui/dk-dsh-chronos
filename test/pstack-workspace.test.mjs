// small/spec: the native Issue session receives a bounded filesystem, not ordinary shell or file tools.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerPstackWorkspaceTools } from '../lib/pstack-workspace.js'

test('native worktree tools deny outside paths and revoke writes after cancellation', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-files-')))
  t.after(() => rmSync(root, {recursive:true,force:true}))
  const cwd = join(root,'worktree'), outside = join(root,'outside'), secret = join(outside,'file')
  mkdirSync(cwd); mkdirSync(outside); writeFileSync(secret,'private')
  symlinkSync(outside,join(cwd,'dir')); symlinkSync(secret,join(cwd,'symlink')); linkSync(secret,join(cwd,'hardlink'))
  writeFileSync(join(cwd,'.env'),'private config')
  const tools = new Map(), writes = [], controller = new AbortController()
  const names = registerPstackWorkspaceTools({tools:{register: tool => tools.set(tool.name, tool)}}, {cwd, role:'writer',signal:controller.signal,onWrite: path => writes.push(path)})
  assert.deepEqual(new Set(names), new Set(['chronos_list','chronos_read','chronos_write']))
  const call = (name,args) => tools.get(`chronos_${name}`).execute(args,{signal:controller.signal})
  for (const path of ['../outside/file','dir/file','symlink','hardlink','.env']) {
    await assert.rejects(call('read',{path}), /restricted workspace/)
    await assert.rejects(call('write',{path,text:'wrong'}), /restricted workspace/)
  }
  assert.equal(readFileSync(secret,'utf8'),'private')
  await call('write',{path:'new.txt',text:'local'})
  assert.equal(await call('read',{path:'new.txt'}),'local')
  assert.deepEqual(writes,['new.txt'])
  controller.abort()
  await assert.rejects(call('write',{path:'new.txt',text:'revoked'}), {name:'AbortError'})
  assert.equal(readFileSync(join(cwd,'new.txt'),'utf8'),'local')
  const reviewNames = registerPstackWorkspaceTools({tools:{register(){}}}, {cwd,role:'reviewer'})
  assert.deepEqual(new Set(reviewNames),new Set(['chronos_list','chronos_read']))
})
