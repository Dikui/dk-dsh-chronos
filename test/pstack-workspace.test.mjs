// small/spec: the native Issue session receives a bounded filesystem, not ordinary shell or file tools.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerPstackWorkspaceTools } from '../lib/pstack-workspace.js'

test('segmented evidence fits the model budget and an exact edit rejects stale or ambiguous text', async t => {
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'chronos-ranged-')))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const text='repeat\r\n'.repeat(12000)+'唯一命中\r\nlast line\n'+'remaining\n'.repeat(6000)
  writeFileSync(join(cwd,'large.js'),text)
  const tools=new Map(), paths=[]
  registerPstackWorkspaceTools({tools:{register: tool=>tools.set(tool.name,tool)}},{cwd,role:'writer',onWrite:path=>paths.push(path)})
  const call=(name,args)=>tools.get(`chronos_${name}`).execute(args,{signal:new AbortController().signal})
  assert.match(await call('read',{path:'large.js',startLine:12001,lineCount:2}),/12001.*唯一命中[\s\S]*12002.*last line/)
  await assert.rejects(call('patch',{path:'large.js',old:'repeat',replacement:'wrong'}),/restricted workspace/)
  await assert.rejects(call('patch',{path:'large.js',old:'stale',replacement:'wrong'}),/restricted workspace/)
  assert.equal(readFileSync(join(cwd,'large.js'),'utf8'),text)
  await call('patch',{path:'large.js',old:'唯一命中',replacement:'修复'})
  assert.deepEqual(paths,['large.js'])
  assert.equal(readFileSync(join(cwd,'large.js'),'utf8'),text.replace('唯一命中','修复'))
  const reviewer=registerPstackWorkspaceTools({tools:{register(){}}},{cwd,role:'reviewer',runShell:assert.fail})
  assert.deepEqual(reviewer,['chronos_list','chronos_read'])
})

test('native worktree tools deny outside paths and revoke writes after cancellation', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-files-')))
  t.after(() => rmSync(root, {recursive:true,force:true}))
  const cwd = join(root,'worktree'), outside = join(root,'outside'), secret = join(outside,'file')
  mkdirSync(cwd); mkdirSync(outside); writeFileSync(secret,'private')
  symlinkSync(outside,join(cwd,'dir')); symlinkSync(secret,join(cwd,'symlink')); linkSync(secret,join(cwd,'hardlink'))
  writeFileSync(join(cwd,'.env'),'private config')
  const tools = new Map(), writes = [], controller = new AbortController()
  const names = registerPstackWorkspaceTools({tools:{register: tool => tools.set(tool.name, tool)}}, {cwd, role:'writer',signal:controller.signal,onWrite: path => writes.push(path)})
  assert.deepEqual(new Set(names), new Set(['chronos_list','chronos_read','chronos_write','chronos_patch']))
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
