// issue-solver/v1 §§2,5,6 [medium/spec]. Only local fixtures; no profile, adapter or model is booted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { globalPstackStatus, ensureGlobalEndpoint, managedEndpointPaths } from '../lib/global-pstack.js'

const ready = { available:true, reason:'ready' }
const write = (file, content, mode=0o600) => { mkdirSync(dirname(file), { recursive:true }); writeFileSync(file, content, {mode}) }
function setEnv(t,key,value) {
  const old = process.env[key]; process.env[key] = value
  t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
}
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'global-pstack-')))
  t.after(() => { assert.equal(dirname(realpathSync(root)), realpathSync(tmpdir())); rmSync(root, { recursive:true, force:true }) })
  const profile = join(root, 'profiles', 'host'), pkg = join(profile, 'node_modules', '@local', 'dk-dsh-pstack')
  const resources = join(root, 'Desktop.app', 'Contents', 'Resources')
  const vars = { DSH_PROFILE_DIR:profile, DSH_HOME:root, DSH_PROFILE:'host', DSH_INSTALL_DIR:join(resources,'app.asar','dsh','node_modules','@deepseek-ai','dsh') }
  for (const [k,v] of Object.entries(vars)) setEnv(t,k,v)
  const config = normalizeConfig({ storageDir:join(root,'storage') })
  const launcher = join(resources,'runtime','cli','bin','dsh'), adapter = join(root,'admin','adapter.mjs')
  // The fake launcher fails on all profile/model invocations; only version inspection is allowed.
  write(launcher, '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = --version ] || exit 1\nprintf "0.2.2-rc.5\\n"\n', 0o700)
  write(adapter, 'throw new Error("never load adapters during readiness")')
  config.pstackRunnerConfigFile = join(root,'admin','runner.json')
  write(config.pstackRunnerConfigFile, JSON.stringify({adapterModule:adapter}))
  const cli = join(pkg, 'custom-entry.cjs')
  write(join(pkg,'package.json'), JSON.stringify({name:'@local/dk-dsh-pstack',bin:{'pstack-issue-solver':'./custom-entry.cjs'}}))
  // Minimal process double for Helm's init/invoke contract. It tests stdin, auth, custody and identity,
  // not a mock of Chronos discovery. Unexpected operations and inherited credentials are fatal.
  write(cli, `#!/usr/bin/env node\nconst fs = require('node:fs'), {join} = require('node:path');
    if(process.env.GITHUB_TOKEN || process.env.DSH_HOME || process.env.DEEPSEEK_API_KEY || process.cwd() !== '/') process.exit(20);
    const c = JSON.parse(process.env.PSTACK_ISSUE_SOLVER_CONFIG), file=join(c.stateDir,'identity');
    if(process.argv[2] === 'init') { fs.mkdirSync(c.stateDir,{mode:0o700}); fs.writeFileSync(file,c.controlKey,{flag:'wx',mode:0o600}); }
    else if(process.argv[2] === 'invoke') { const {op,runId,protocol}=JSON.parse(fs.readFileSync(0)); if(op!=='get') process.exit(21);
      const code = !/^[0-9a-f]{64}$/.test(c.controlKey) ? 'forbidden' : !fs.existsSync(file) ? 'unavailable' : fs.readFileSync(file,'utf8') === c.controlKey ? 'not_found' : 'forbidden';
      process.stdout.write(JSON.stringify({protocol,kind:'error',runId:code==='not_found'?runId:null,code,message:code})); }
    else process.exit(22);`, 0o700)
  function add(repo, enabled=true) {
    const row = {repo, path:join(root,'checkouts',repo), enabled, modelSelection:{provider:'local',model:'test'}}
    mkdirSync(row.path,{recursive:true}); config.repos.push(row); return row
  }
  return { root, profile, pkg, cli, launcher, adapter, config, add }
}

test('an empty installation verifies its installed manifest bin and fixed DSH launcher without creating any storage', async t => {
  const {config} = fixture(t)
  assert.deepEqual(await globalPstackStatus(config), ready)
  assert.equal(existsSync(config.storageDir), false)
})

// medium/regression: exercise preparation and resume through the watcher's endpoint,
// with the launcher's profile metadata and intentionally conflicting shell metadata.
test('the Desktop watcher can provision and reopen an endpoint using the bundled runner', async t => {
  const {root,profile,config,cli,launcher,adapter,add} = fixture(t), repo=add('me/desktop')
  const profileContext = {dir:profile,installAnchor:join(process.env.DSH_INSTALL_DIR,'package.json')}
  // fixture() restores the environment after the test.
  process.env.DSH_PROFILE_DIR=join(root,'wrong-profile')
  process.env.DSH_INSTALL_DIR=join(root,'wrong-install')
  const watcher = new Chronos({config,profileContext})
  const paths = managedEndpointPaths(config,repo), readyEndpoint = {solverCommand:cli,solverConfigFile:paths.solverConfigFile}
  assert.deepEqual(await watcher.ensureGlobalEndpoint(config,repo),readyEndpoint)
  assert.deepEqual(JSON.parse(readFileSync(paths.solverConfigFile,'utf8')).runner,{adapterModule:adapter,dshCommand:launcher})
  assert.deepEqual(await new Chronos({config,profileContext}).ensureGlobalEndpoint(config,repo,{existingOnly:true}),readyEndpoint)
})

test('a profile-installed link can point to a trusted package outside node_modules, never into a monitored checkout', async t => {
  const {root, pkg, config, add} = fixture(t), installed = join(root, 'installed-package')
  assert.equal(dirname(realpathSync(pkg)), dirname(pkg)); renameSync(pkg, installed); symlinkSync(installed, pkg, 'dir')
  assert.deepEqual(await globalPstackStatus(config), ready)
  const repo = add('me/provider', false); repo.path = installed
  assert.deepEqual(await globalPstackStatus(config), {available:false,reason:'unsafe_paths'})
  config.repos = []
  await assert.rejects(ensureGlobalEndpoint(config,repo),{code:'unsafe_paths'})
  config.worktreeRoot = installed
  assert.deepEqual(await globalPstackStatus(config), {available:false,reason:'unsafe_paths'})
  assert.equal(existsSync(config.storageDir), false)
})

test('a writable profile scope cannot nominate an executable even when the package target is protected', async t => {
  const {root, pkg, profile, config} = fixture(t), installed = join(profile,'node_modules','.pnpm','pstack')
  mkdirSync(dirname(installed)); assert.equal(dirname(realpathSync(pkg)),dirname(pkg)); renameSync(pkg,installed); symlinkSync(installed,pkg,'dir')
  assert.deepEqual(await globalPstackStatus(config),ready)
  assert.ok(dirname(pkg).startsWith(root + '/')); chmodSync(dirname(pkg),0o777)
  assert.deepEqual(await globalPstackStatus(config),{available:false,reason:'unsafe_paths'})
})

test('saving prepares each enabled checkout privately and preserves endpoint identity on subsequent saves', async t => {
  const {config,cli,add}=fixture(t), a=add('a/tool'), b=add('b/tool'), disabled=add('c/tool',false)
  assert.deepEqual(await globalPstackStatus(config),ready); assert.equal(existsSync(config.storageDir),false)
  assert.deepEqual(await globalPstackStatus(config,{prepare:true}),ready)
  const ap=managedEndpointPaths(config,a), bp=managedEndpointPaths(config,b)
  const configAt=p=>JSON.parse(readFileSync(p.solverConfigFile,'utf8'))
  const first=configAt(ap), second=configAt(bp)
  assert.notEqual(first.controlKey,second.controlKey); assert.notEqual(first.stateDir,second.stateDir)
  assert.notEqual(first.providerId,second.providerId); assert.equal(first.checkout,a.path); assert.equal(first.worktreeRoot,config.worktreeRoot)
  assert.equal(statSync(ap.solverConfigFile).mode & 0o777,0o600); assert.equal(statSync(dirname(ap.solverConfigFile)).mode & 0o777,0o700)
  assert.equal(existsSync(managedEndpointPaths(config,disabled).solverConfigFile),false)
  assert.deepEqual(await globalPstackStatus(config,{prepare:true}),ready); assert.deepEqual(configAt(ap),first)
  const late=add('another/tool'), ep=await ensureGlobalEndpoint(config,late)
  assert.deepEqual(ep,{solverCommand:cli,solverConfigFile:managedEndpointPaths(config,late).solverConfigFile}); assert.equal(configAt(ep).checkout,late.path)
})

test('only an administrator command or the profile manifest can select the solver, never PATH', async t => {
  const {config,cli,pkg,root} = fixture(t)
  const admin = join(root,'bin','pstack-issue-solver'); write(admin,readFileSync(cli),0o700)
  assert.ok(realpathSync(pkg).startsWith(root + '/')); renameSync(pkg,join(root,'not-installed'))
  setEnv(t,'PATH',dirname(admin))
  assert.deepEqual(await globalPstackStatus(config),{available:false,reason:'pstack_unavailable'})
  config.pstackCommand = admin
  assert.deepEqual(await globalPstackStatus(config),ready)
})

test('only a private runner file can authorize the built-in model; environment keys are ignored', async t => {
  const {config,add} = fixture(t), repo = add('me/built-in'); repo.modelSelection.provider = 'deepseek-official'
  setEnv(t,'DEEPSEEK_API_KEY','fixture')
  delete config.pstackRunnerConfigFile
  assert.deepEqual(await globalPstackStatus(config),{available:false,reason:'model_unavailable'})
  const file = join(config.storageDir,'pstack-runner.json')
  write(file,JSON.stringify({modelEnv:{DEEPSEEK_API_KEY:'demo'}})); chmodSync(file,0o644)
  assert.deepEqual(await globalPstackStatus(config),{available:false,reason:'runner_unavailable'})
  chmodSync(file,0o600); assert.deepEqual(await globalPstackStatus(config),ready)
  repo.modelSelection.provider='other'; assert.deepEqual(await globalPstackStatus(config),{available:false,reason:'model_unavailable'})
  assert.equal(existsSync(managedEndpointPaths(config,repo).solverConfigFile),false)
})

test('existingOnly never replaces a missing endpoint; a partial endpoint also blocks fresh setup', async t => {
  const {config, root, add} = fixture(t), repo = add('me/old')
  const paths = managedEndpointPaths(config, repo)
  await assert.rejects(ensureGlobalEndpoint(config,repo,{existingOnly:true}), {code:'endpoint_unavailable'})
  assert.equal(existsSync(config.storageDir), false)
  await ensureGlobalEndpoint(config,repo,{existingOnly:false})
  assert.ok(realpathSync(paths.stateDir).startsWith(root + '/')); renameSync(paths.stateDir,join(root,'saved-ledger'))
  for (const existingOnly of [true,false]) {
    await assert.rejects(ensureGlobalEndpoint(config,repo,{existingOnly}), {code:'endpoint_unavailable'})
    assert.equal(existsSync(paths.stateDir),false)
  }
  const dir = dirname(paths.solverConfigFile)
  assert.ok(realpathSync(dir).startsWith(root + '/')); renameSync(dir,join(root,'saved-endpoint'))
  await assert.rejects(ensureGlobalEndpoint(config,repo,{existingOnly:true}), {code:'endpoint_unavailable'})
  assert.equal(existsSync(dir),false)
})

test('an unsafe or non-directory worktree root cannot pass detection or leave a partial endpoint', async t => {
  const {root,config,add} = fixture(t); add('me/new')
  config.worktreeRoot = join(root,'unsafe','worktrees'); mkdirSync(dirname(config.worktreeRoot)); chmodSync(dirname(config.worktreeRoot),0o777)
  for (const prepare of [false,true]) assert.deepEqual(await globalPstackStatus(config,{prepare}),{available:false,reason:'unsafe_paths'})
  chmodSync(dirname(config.worktreeRoot),0o700); write(config.worktreeRoot,'not a directory')
  for (const prepare of [false,true]) assert.deepEqual(await globalPstackStatus(config,{prepare}),{available:false,reason:'unsafe_paths'})
  assert.equal(existsSync(config.storageDir),false)
})

test('an explicitly administered repository verifies its own authenticated endpoint without global discovery or setup', async t => {
  const {config,root,cli,launcher,adapter,add}=fixture(t), repo=add('my/explicit')
  mkdirSync(config.worktreeRoot,{recursive:true}); config.pstackCommand='/not-installed'; repo.solver='pstack'
  repo.solverCommand=cli; repo.solverConfigFile=join(root,'private','custom.json')
  const stateDir=join(root,'private','custom-ledger'), controlKey='ab'.repeat(32)
  mkdirSync(stateDir,{recursive:true,mode:0o700}); write(join(stateDir,'identity'),controlKey)
  write(repo.solverConfigFile,JSON.stringify({stateDir,providerId:'operator',controlKey,runner:{dshCommand:launcher,adapterModule:adapter}}))
  assert.deepEqual(await globalPstackStatus(config,{prepare:true}),ready)
  assert.deepEqual(await ensureGlobalEndpoint(config,repo),{solverCommand:cli,solverConfigFile:repo.solverConfigFile})
  assert.equal(existsSync(managedEndpointPaths(config,repo).solverConfigFile),false)
  write(join(stateDir,'identity'),'cd'.repeat(32))
  assert.deepEqual(await globalPstackStatus(config),{available:false,reason:'probe_failed'})
})
