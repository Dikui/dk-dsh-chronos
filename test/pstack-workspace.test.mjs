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
  await assert.rejects(call('patch',{path:'large.js',old:'repeat',replacement:'wrong'}),/multiple locations/)
  await assert.rejects(call('patch',{path:'large.js',old:'stale',replacement:'wrong'}),/not found/)
  assert.equal(readFileSync(join(cwd,'large.js'),'utf8'),text)
  await call('patch',{path:'large.js',old:'唯一命中',replacement:'修复'})
  assert.deepEqual(paths,['large.js'])
  assert.equal(readFileSync(join(cwd,'large.js'),'utf8'),text.replace('唯一命中','修复'))
  const reviewer=registerPstackWorkspaceTools({tools:{register(){}}},{cwd,role:'reviewer',runShell:assert.fail})
  assert.deepEqual(reviewer,['chronos_list','chronos_glob','chronos_grep','chronos_read','chronos_git'])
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
  assert.deepEqual(new Set(names), new Set(['chronos_list','chronos_glob','chronos_grep','chronos_read','chronos_git','chronos_write','chronos_patch','chronos_delete']))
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
  assert.deepEqual(new Set(reviewNames),new Set(['chronos_list','chronos_glob','chronos_grep','chronos_read','chronos_git']))
})

test('workspace supports glob, grep, git read-only, nested write, delete, safe dotfiles, and test tool', async t => {
  const { execFileSync } = await import('node:child_process')
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-tools-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  execFileSync('git', ['init', '-b', 'main'], { cwd, stdio: 'ignore' })
  writeFileSync(join(cwd, '.gitignore'), 'dist/\n')
  writeFileSync(join(cwd, '.env'), 'SECRET=1\n')
  mkdirSync(join(cwd, 'src')); writeFileSync(join(cwd, 'src', 'app.js'), 'export const answer = 42\n')
  execFileSync('git', ['add', '.gitignore', 'src/app.js'], { cwd, stdio: 'ignore' })
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=fixture-noreply@users.noreply.github.com', 'commit', '-m', 'seed'], { cwd, stdio: 'ignore' })
  const tools = new Map(), writes = []
  const names = registerPstackWorkspaceTools({ tools: { register: tool => tools.set(tool.name, tool) } }, {
    cwd, role: 'writer', onWrite: p => writes.push(p), runTest: async () => 'exit 0\nall tests passed',
  })
  assert.ok(names.includes('chronos_test'))
  const call = (name, args = {}) => tools.get(`chronos_${name}`).execute(args, { signal: new AbortController().signal })
  assert.equal(await call('read', { path: '.gitignore' }), 'dist/\n')
  await assert.rejects(call('read', { path: '.env' }), /restricted workspace/)
  const globbed = await call('glob', { pattern: '**/*.js' })
  assert.equal(globbed, 'src/app.js')
  const grepped = await call('grep', { pattern: 'answer' })
  assert.match(grepped, /src\/app\.js:1: export const answer = 42/)
  assert.doesNotMatch(grepped, /SECRET/)
  assert.match(await call('git', { op: 'log', maxCount: 5 }), /seed/)
  await call('write', { path: 'nested/dir/file.txt', text: 'hello' })
  assert.equal(await call('read', { path: 'nested/dir/file.txt' }), 'hello')
  assert.equal(await call('test'), 'exit 0\nall tests passed')
  await call('delete', { path: 'nested/dir/file.txt' })
  await assert.rejects(call('read', { path: 'nested/dir/file.txt' }), /not found/)
  assert.deepEqual(writes, ['nested/dir/file.txt', 'nested/dir/file.txt'])
})

test('workspace tools coerce string-encoded integer and boolean arguments and clarify invalid types', async t => {
  const { execFileSync } = await import('node:child_process')
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-coerce-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  execFileSync('git', ['init', '-b', 'main'], { cwd, stdio: 'ignore' })
  writeFileSync(join(cwd, 'sample.txt'), 'line 1\na.b literal\naxb regex-only\nALPHA\n')
  writeFileSync(join(cwd, 'extra.txt'), 'two\n')
  execFileSync('git', ['add', 'sample.txt', 'extra.txt'], { cwd, stdio: 'ignore' })
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=fixture-noreply@users.noreply.github.com', 'commit', '-m', 'seed'], { cwd, stdio: 'ignore' })
  const tools = new Map()
  registerPstackWorkspaceTools({ tools: { register: tool => tools.set(tool.name, tool) } }, { cwd, role: 'writer' })
  const call = (name, args) => tools.get(`chronos_${name}`).execute(args, { signal: new AbortController().signal })

  assert.equal(await call('read', { path: 'sample.txt', startLine: '2', lineCount: '1' }), '2: a.b literal\nNext line: 3.')
  await assert.rejects(call('read', { path: 'sample.txt', startLine: 'abc', lineCount: '1' }), /must be integers/)
  await assert.rejects(call('read', { path: 'sample.txt', startLine: '1', lineCount: '1.5' }), /must be integers/)

  const literal = await call('grep', { pattern: 'a.b', regex: 'false', caseSensitive: 'false', maxResults: '10' })
  assert.match(literal, /sample\.txt:2: a\.b literal/)
  assert.doesNotMatch(literal, /axb regex-only/)
  assert.match(await call('grep', { pattern: 'alpha', regex: 'false', caseSensitive: 'false' }), /sample\.txt:4: ALPHA/)
  await assert.rejects(call('grep', { pattern: 'a', regex: 'maybe' }), /must be booleans/)

  assert.match(await call('glob', { pattern: '*.txt', maxResults: '1' }), /1 more matches omitted/)
  assert.match(await call('git', { op: 'log', maxCount: '1' }), /seed/)
})
