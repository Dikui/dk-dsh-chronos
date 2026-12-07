import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { accessSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { invokeSolver, loadSolverEndpoint } from './pstack-cli.js'

const run = promisify(execFile), protocol = 'issue-solver/v1', packageName = '@local/dk-dsh-pstack'
const stat = p => lstatSync(p, {throwIfNoEntry:false})
class Unavailable extends Error { constructor(code) { super(code); this.code = code } }
const requireThat = (value, code) => { if (!value) throw new Unavailable(code) }
const failure = (e, fallback) => e instanceof Unavailable ? e : new Unavailable(fallback)
const inside = (dir, path) => { const r = relative(dir,path); return !isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`) }
const overlap = (a,b) => inside(a,b) || inside(b,a)
function physical(path) {
  requireThat(typeof path === 'string' && isAbsolute(path) && path === resolve(path), 'unsafe_paths')
  return stat(path) ? realpathSync.native(path) : join(physical(dirname(path)), basename(path))
}
function boundaries(config, repo) {
  const paths = new Set(config.repos.map(r => r.path))
  if (repo) paths.add(repo.path)
  const worktrees = physical(config.worktreeRoot), checkouts = [...paths].map(physical)
  requireThat(worktrees === config.worktreeRoot && checkouts.every(dir => !overlap(dir,worktrees)), 'unsafe_paths')
  trustedParents(worktrees)
  return [worktrees,...checkouts]
}
function outside(path, roots) {
  requireThat(roots.every(dir => !overlap(path,dir)), 'unsafe_paths')
}
// Never trust a safe-looking file below a replaceable parent. Root-owned sticky temp roots
// protect an already-owned child; /Applications itself is administered by the macOS admin group.
function trustedParents(path) {
  for (let d=path;;d=dirname(d)) {
    const s=stat(d)
    if (s) requireThat(s.isDirectory() && [0,process.getuid()].includes(s.uid) && (!(s.mode & 0o022) ||
      (s.uid===0 && (s.mode & 0o1000)) || (process.platform==='darwin' && d==='/Applications' && s.uid===0 && s.gid===80 && !(s.mode & 0o002))), 'unsafe_paths')
    if (d===dirname(d)) break
  }
}
function fileAt(path, roots, code, {privateFile=false, executable=false}={}) {
  const p=physical(path)
  outside(path,roots); outside(p,roots)
  requireThat(path===p, code); trustedParents(dirname(p))
  const s=stat(p)
  requireThat(s?.isFile() && (privateFile ? s.uid===process.getuid() && s.nlink===1 && !(s.mode & 0o077) : [0,process.getuid()].includes(s.uid) && !(s.mode & 0o022)), code)
  if (executable) accessSync(p,constants.X_OK)
  return p
}
function readJson(path, roots, code, privateFile=false) {
  const fd=openSync(fileAt(path,roots,code,{privateFile}),constants.O_RDONLY|constants.O_NOFOLLOW)
  try { requireThat(fstatSync(fd).size<=65536,code); return JSON.parse(readFileSync(fd,'utf8')) } finally { closeSync(fd) }
}
function commandAt(path, roots) {
  const command=fileAt(path,roots,'pstack_unavailable'), fd=openSync(command,constants.O_RDONLY|constants.O_NOFOLLOW)
  const header=Buffer.alloc(64)
  try { readSync(fd,header,0,header.length,0) } finally { closeSync(fd) }
  const nodeEntry=/^#!\/usr\/bin\/env node\r?\n/.test(header.toString('ascii'))
  if (!nodeEntry) accessSync(command, constants.X_OK)
  return {command,nodeEntry}
}
function profileDir(profileContext) {
  // The Desktop Host gets profileContext; DSH_* metadata is injected into its shell tools.
  if (profileContext) return profileContext.dir
  const {DSH_PROFILE_DIR,DSH_PROFILE,DSH_HOME} = process.env
  requireThat(DSH_PROFILE_DIR || /^[\w-]+$/.test(DSH_PROFILE ?? ''), 'pstack_unavailable')
  return DSH_PROFILE_DIR || join(DSH_HOME || join(homedir(),'.dsh'),'profiles',DSH_PROFILE)
}
function discoverCommand(config, roots, profileContext) {
  try {
    if (config.pstackCommand) return commandAt(config.pstackCommand,roots)
    const profile=profileDir(profileContext)
    requireThat(typeof profile==='string' && isAbsolute(profile) && profile===resolve(profile),'pstack_unavailable')
    // Only the exact installed package is an authority. pnpm may use a direct link
    // to its store or a local bundle: check the link's custody AND the physical target.
    const installed=join(profile,'node_modules',packageName), scope=dirname(installed)
    outside(installed,roots); requireThat(physical(scope)===scope,'unsafe_paths'); trustedParents(scope)
    const link=stat(installed); requireThat(link && [0,process.getuid()].includes(link.uid),'pstack_unavailable')
    const pkg=link.isSymbolicLink() ? resolve(scope,readlinkSync(installed)) : installed
    requireThat(physical(pkg)===pkg,'unsafe_paths'); outside(pkg,roots); trustedParents(pkg)
    const manifest=readJson(join(pkg,'package.json'),roots,'pstack_unavailable'), bin=manifest.bin?.['pstack-issue-solver']
    requireThat(manifest.name===packageName && typeof bin==='string' && bin && !isAbsolute(bin),'pstack_unavailable')
    const entry=resolve(pkg,bin); requireThat(inside(pkg,entry),'pstack_unavailable')
    return commandAt(entry,roots)
  } catch (e) { throw failure(e,'pstack_unavailable') }
}
function fixedLauncher(profileContext) {
  let root=process.env.DSH_INSTALL_DIR
  if (profileContext) {
    const anchor=profileContext.installAnchor
    requireThat(typeof anchor==='string' && basename(anchor)==='package.json','runner_unavailable')
    root=dirname(anchor)
  }
  const suffix='/app.asar/dsh/node_modules/@deepseek-ai/dsh'
  requireThat(root && isAbsolute(root) && root===resolve(root) && root.endsWith(suffix),'runner_unavailable')
  return join(root.slice(0,-suffix.length),'runtime','cli','bin','dsh')
}
const fields = (v,keys) => v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).every(k=>keys.includes(k))
async function validateRunner(raw, roots, selection, profileContext) {
  requireThat(fields(raw,['dshCommand','adapterModule','modelEnv']),'runner_unavailable')
  const {modelEnv,adapterModule}=raw
  requireThat(modelEnv===undefined || (fields(modelEnv,['DEEPSEEK_API_KEY']) && (!Object.hasOwn(modelEnv,'DEEPSEEK_API_KEY') || typeof modelEnv.DEEPSEEK_API_KEY==='string')), 'runner_unavailable')
  if (adapterModule!==undefined) fileAt(adapterModule,roots,'runner_unavailable')
  else requireThat((!selection || selection.provider==='deepseek-official') && /^[\x21-\x7e]+$/.test(modelEnv?.DEEPSEEK_API_KEY ?? ''), 'model_unavailable')
  const dshCommand=fileAt(raw.dshCommand ?? fixedLauncher(profileContext),roots,'runner_unavailable',{executable:true})
  const {stdout}=await run(dshCommand,['--version'],{cwd:'/',env:{PATH:'/usr/bin:/bin',HOME:'/dev/null',DSH_HOME:'/dev/null'},timeout:4000,killSignal:'SIGKILL',maxBuffer:4096})
  requireThat(stdout.trim()==='0.2.2-rc.5','runner_unavailable')
  return {...raw,dshCommand}
}
async function globalRunner(config, roots, selection, profileContext) {
  try {
    const file=config.pstackRunnerConfigFile || join(config.storageDir,'pstack-runner.json')
    if (!config.pstackRunnerConfigFile && !stat(file)) throw new Unavailable('model_unavailable')
    return await validateRunner(readJson(file,roots,'runner_unavailable',true),roots,selection,profileContext)
  } catch (e) { throw failure(e,'runner_unavailable') }
}
async function probe(command, config, initialized) {
  try {
    const request={protocol,op:'get',runId:randomUUID()}
    async function expect(key, code, runId) {
      const reply=await invokeSolver(request,{...command,config:JSON.stringify({...config,controlKey:key})},4000)
      requireThat(reply.kind==='error' && reply.code===code && reply.runId===runId,'probe_failed')
    }
    await expect(config.controlKey,initialized?'not_found':'unavailable',initialized?request.runId:null)
    // With no ledger yet, malformed control must fail *before* storage lookup. Once initialized,
    // use a valid but incorrect key so a provider that skips authorization cannot appear ready.
    await expect(initialized?randomBytes(32).toString('hex'):'invalid','forbidden',null)
  } catch (e) { throw failure(e,'probe_failed') }
}
// Identity is keyed by repository name, not checkout or launcher path. Moving a checkout
// must fail a binding check, not silently give existing work a fresh ledger and key.
export function managedEndpointPaths(config, repo) {
  const id=createHash('sha256').update(repo.repo).digest('hex'), dir=join(config.storageDir,'pstack-endpoints',id)
  return {solverConfigFile:join(dir,'control.json'),stateDir:join(dir,'ledger')}
}
function privateDir(path) {
  const s=stat(path)
  requireThat(s?.isDirectory() && s.uid===process.getuid() && !(s.mode & 0o077),'endpoint_unavailable')
}
function managedBase(config,roots) {
  const base=join(config.storageDir,'pstack-endpoints')
  outside(base,roots); requireThat(physical(base)===base,'unsafe_paths'); trustedParents(base)
  if (stat(base)) privateDir(base)
  return base
}
async function initialize(command, control) {
  const {nodeEntry}=command
  await run(nodeEntry?process.execPath:command.command,[...(nodeEntry?[command.command]:[]),'init'],{
    cwd:'/',env:{PATH:`${dirname(process.execPath)}:/usr/bin:/bin`, ...(nodeEntry && process.versions.electron && {ELECTRON_RUN_AS_NODE:'1'}), PSTACK_ISSUE_SOLVER_CONFIG:JSON.stringify(control)},
    timeout:10000,killSignal:'SIGKILL',maxBuffer:4096,
  })
}
async function freshProbe(config, command) {
  const nonce=join(config.storageDir,randomUUID())
  await probe(command,{providerId:'chronos-probe',controlKey:randomBytes(32).toString('hex'),stateDir:join(nonce,'ledger'),checkout:join(nonce,'checkout'),worktreeRoot:join(nonce,'worktrees')},false)
}
async function managed(config,repo,mode,roots,profileContext) {
  const base=managedBase(config,roots), paths=managedEndpointPaths(config,repo), dir=dirname(paths.solverConfigFile)
  outside(dir,roots); requireThat(physical(dir)===dir,'unsafe_paths')
  const checkout=physical(repo.path), worktreeRoot=roots[0]
  requireThat(checkout===repo.path && stat(checkout)?.isDirectory(),'unsafe_paths')
  const command=discoverCommand(config,roots,profileContext), runner=await globalRunner(config,roots,repo.modelSelection,profileContext)
  const binding={providerId:`chronos-${basename(dir)}`,checkout,worktreeRoot,stateDir:paths.stateDir,runner}
  let control
  if (!stat(dir)) {
    requireThat(mode!=='existing','endpoint_unavailable')
    await freshProbe(config,command)
    if (mode==='inspect') return
    // Exclusive directory creation is the reservation. Interruption/incomplete state is NOT
    // retried with init; leave evidence and require operator repair. Concurrent losers never init.
    mkdirSync(base,{recursive:true,mode:0o700}); privateDir(base)
    mkdirSync(worktreeRoot,{recursive:true,mode:0o700})
    mkdirSync(dir,{mode:0o700})
    control={...binding,controlKey:randomBytes(32).toString('hex')}
    writeFileSync(paths.solverConfigFile,JSON.stringify(control),{flag:'wx',mode:0o600})
    await initialize(command,control)
  } else {
    privateDir(dir)
    control=readJson(paths.solverConfigFile,roots,'endpoint_unavailable',true)
    requireThat(typeof control?.controlKey==='string' && /^[0-9a-f]{64}$/.test(control.controlKey) &&
      isDeepStrictEqual(control,{...binding,controlKey:control.controlKey}), 'endpoint_unavailable')
  }
  requireThat(physical(paths.stateDir)===paths.stateDir && stat(worktreeRoot)?.isDirectory(),'unsafe_paths'); privateDir(paths.stateDir)
  await probe(command,control,true)
  return {solverCommand:command.command,solverConfigFile:paths.solverConfigFile}
}
async function repositoryEndpoint(config,repo,mode,roots,profileContext) {
  if (!repo.solverCommand && !repo.solverConfigFile) return managed(config,repo,mode,roots,profileContext)
  const command=commandAt(repo.solverCommand,roots)
  const raw=readJson(repo.solverConfigFile,roots,'endpoint_unavailable',true)
  requireThat(physical(raw.stateDir)===raw.stateDir,'unsafe_paths'); outside(raw.stateDir,roots)
  trustedParents(dirname(raw.stateDir)); privateDir(raw.stateDir)
  const endpoint=loadSolverEndpoint(repo,config.worktreeRoot,config.repos), control=JSON.parse(endpoint.config)
  // An old control file is never rewritten. Omitting a launcher there would make the actual
  // provider fail even if Chronos knows the default for a newly managed endpoint.
  try {
    requireThat(typeof control.runner?.dshCommand==='string','runner_unavailable')
    await validateRunner(control.runner,roots,repo.modelSelection)
  } catch (e) { throw failure(e,'runner_unavailable') }
  await probe(command,control,true)
  return {solverCommand:command.command,solverConfigFile:repo.solverConfigFile}
}
export async function ensureGlobalEndpoint(config, repo, {existingOnly=false,profileContext}={}) {
  try { return await repositoryEndpoint(config,repo,existingOnly?'existing':'prepare',boundaries(config,repo),profileContext) }
  catch (e) { throw failure(e,'endpoint_unavailable') }
}
export async function globalPstackStatus(config,{prepare=false,profileContext}={}) {
  try {
    const roots=boundaries(config), repos=config.repos.filter(r=>r.enabled)
    if (!repos.length) {
      managedBase(config,roots)
      const command=discoverCommand(config,roots,profileContext)
      await globalRunner(config,roots,undefined,profileContext)
      await freshProbe(config,command)
    }
    for (const repo of repos) await repositoryEndpoint(config,repo,prepare?'prepare':'inspect',roots,profileContext)
    return {available:true,reason:'ready'}
  } catch (e) { return {available:false,reason:failure(e,'endpoint_unavailable').code} }
}
