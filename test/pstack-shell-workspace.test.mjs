// The shell bridge works on an allowlisted copy and never trusts its edit response.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { gitWorkspace } from '../lib/pstack-candidate.js'
import { createPstackShell } from '../lib/pstack-shell-workspace.js'

function fixture(t,runContainer) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'chronos-shell-test-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const checkout=join(root,'source'),cwd=join(root,'issue'),branch='issue-1',baseBranch='main'
  const command=(dir,...args)=>execFileSync('/usr/bin/git',args,{cwd:dir,encoding:'utf8',stdio:'pipe'}).trim()
  command(root,'init','-b',baseBranch,checkout)
  writeFileSync(join(checkout,'app.js'),'old')
  writeFileSync(join(checkout,'remove.js'),'obsolete')
  writeFileSync(join(checkout,'.gitignore'),'ignored/**\n')
  command(checkout,'add','.'); command(checkout,'-c','user.email=fixture@example.invalid','-c','user.name=Fixture','commit','-m','fixture')
  command(checkout,'worktree','add','-b',branch,cwd)
  const startHeadSha=command(checkout,'rev-parse','HEAD'), observed=new Set()
  const git=gitWorkspace({worktree:cwd,checkout,startHeadSha,baseSha:startHeadSha,branch,baseBranch})
  const run=createPstackShell({cwd,git,container:{},runContainer,assertWritable:()=>git.assertAt(startHeadSha,false)})
  return {cwd,root,observed,git,startHeadSha,command,
    run:(cmd,paths,signal=new AbortController().signal)=>run(cmd,paths,signal,observed)}
}
const file=(path, text)=>({path,data:text===null?null:Buffer.from(text),executable:false})

test('provides tracked and prior observed files only, and stages exactly the successful declared edits', async t=>{
  const f=fixture(t,async ({files,editPaths,mode})=>{
    assert.deepEqual(files.map(x=>x.path).sort(),['.gitignore','app.js','prior.js','remove.js'])
    assert.equal(mode,'develop'); assert.deepEqual(editPaths,['app.js','new/test.js','remove.js'])
    return {exitCode:0,diagnostic:'ok',changes:[file('app.js','new'),file('new/test.js','test'),file('remove.js',null)]}
  })
  writeFileSync(join(f.cwd,'prior.js'),'earlier tool edit'); f.observed.add('prior.js')
  writeFileSync(join(f.cwd,'.env'),'ambient'); writeFileSync(join(f.cwd,'unobserved.js'),'not delegated')
  const result=await f.run('fixture',['app.js','new/test.js','remove.js'])
  assert.deepEqual(result.paths,['app.js','new/test.js','remove.js'])
  assert.deepEqual([...f.observed],['prior.js','app.js','new/test.js','remove.js'])
  rmSync(join(f.cwd,'.env')); rmSync(join(f.cwd,'unobserved.js'))
  const head=f.git.commit(f.observed)
  assert.equal(f.command(f.cwd,'show',`${head}:new/test.js`),'test')
  assert.throws(()=>f.command(f.cwd,'show',`${head}:remove.js`))
})

test('refuses undeclared, ignored, stale, linked or cancelled imports', async t=>{
  let fixtureRun=({editPaths})=>({exitCode:0,diagnostic:'ok',changes:[file(editPaths[0],'changed')]})
  const f=fixture(t,options=>fixtureRun(options))
  await assert.rejects(f.run('fixture',['ignored/generated.js']))
  await assert.rejects(f.run('fixture',['.env']))
  symlinkSync(f.root,join(f.cwd,'alias'))
  await assert.rejects(f.run('fixture',['alias/new.js']))
  fixtureRun=()=>({exitCode:0,diagnostic:'ok',changes:[file('app.js','changed'),file('remove.js','unrequested')]})
  await assert.rejects(f.run('fixture',['app.js']))
  assert.equal(readFileSync(join(f.cwd,'app.js'),'utf8'),'old')
  assert.equal(f.observed.size,0)
  fixtureRun=()=>{writeFileSync(join(f.cwd,'app.js'),'owner change');return {exitCode:0,diagnostic:'ok',changes:[file('app.js','would clobber')]}}
  await assert.rejects(f.run('fixture',['app.js']))
  assert.equal(readFileSync(join(f.cwd,'app.js'),'utf8'),'owner change')
  const controller=new AbortController()
  fixtureRun=()=>{controller.abort();return {exitCode:0,diagnostic:'ok',changes:[file('app.js','cancelled')]}}
  await assert.rejects(f.run('fixture',['app.js'],controller.signal),{name:'AbortError'})
  assert.equal(readFileSync(join(f.cwd,'app.js'),'utf8'),'owner change')
  fixtureRun=()=>({exitCode:12,diagnostic:'command-failed\nassertion failed',changes:[file('app.js','failed command')]})
  assert.deepEqual(await f.run('fixture',['app.js']),{text:'exit 12\ncommand-failed\nassertion failed',paths:[]})
})
