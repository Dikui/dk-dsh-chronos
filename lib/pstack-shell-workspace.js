import { constants, closeSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isPstackSourcePath } from './pstack-workspace.js'

const MiB = 1024*1024
const limits={files:10000,total:32*MiB,file:32*MiB,edits:64,editBytes:16*MiB,command:16384}
const reject=()=>{ throw new Error('Unavailable in the restricted workspace.') }
const privatePath=/(^|\/)(?:\.git|\.chronos|node_modules|\.npmrc|\.netrc|\.ssh|\.aws|\.dsh|\.env(?:\.[^/]*)?)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i
const inputPath=path=>typeof path==='string' && path.length<=1024 && !/[\\:\p{Cc}\p{Cf}]/u.test(path) &&
  path.split('/').every(part=>part && part!=='.' && part!=='..') && !privatePath.test(path)

function stat(path) {
  try { return lstatSync(path) } catch(error) { if (error.code!=='ENOENT') throw error }
}
function filePath(root,path,create=false) {
  if (!inputPath(path)) reject()
  let parent=root
  if (realpathSync(root)!==root || !lstatSync(root).isDirectory()) reject()
  for (const part of path.split('/').slice(0,-1)) {
    parent=join(parent,part)
    const info=stat(parent)
    if (!info && create) mkdirSync(parent,{mode:0o755})
    else if (info && (!info.isDirectory() || realpathSync(parent)!==parent)) reject()
  }
  return join(root,path)
}
function access(path, max, writeData) {
  const current=stat(path)
  if (!current && writeData===undefined) return undefined
  if (current && (!current.isFile() || current.nlink!==1 || current.size>max)) reject()
  const flags=writeData===undefined ? constants.O_RDONLY : constants.O_WRONLY | (current ? 0 : constants.O_CREAT | constants.O_EXCL)
  const fd=openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  try {
    const info=fstatSync(fd)
    if (!info.isFile() || info.nlink!==1 || info.size>max || (current && (current.ino!==info.ino || current.dev!==info.dev))) reject()
    if (writeData===undefined) return {data:readFileSync(fd),executable:Boolean(info.mode&0o100)}
    writeFileSync(fd,writeData)
    // Use the already checked descriptor, not a second path lookup.
    ftruncateSync(fd,writeData.length)
  } finally { closeSync(fd) }
}
const same=(a,b)=>!a || !b ? a===b : a.executable===b.executable && a.data.equals(b.data)

// The copy comes from tracked paths and writes observed by this session, never an
// ambient recursive directory scan. Container output is untrusted edit data only.
export function createPstackShell({cwd,git,container,runContainer,assertWritable}) {
  let busy=false, uncertain
  return async function runShell(command, editPaths=[], signal, observed=new Set()) {
    if (uncertain) throw uncertain
    if (busy || typeof command!=='string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command)>limits.command ||
        !Array.isArray(editPaths) || editPaths.length>limits.edits || new Set(editPaths).size!==editPaths.length ||
        !editPaths.every(path=>isPstackSourcePath(path) && inputPath(path))) reject()
    busy=true
    try {
      signal.throwIfAborted(); assertWritable()
      const paths=new Set([...git.sourcePaths(),...observed])
      if (paths.size>limits.files) reject()
      const files=[], snapshot=new Map()
      let bytes=0
      for (const path of paths) {
        if (!inputPath(path)) continue
        const entry=access(filePath(cwd,path),limits.file)
        if (!entry) continue
        bytes+=entry.data.length
        if (bytes>limits.total) reject()
        files.push({path,...entry}); snapshot.set(path,entry)
      }
      function checkCurrent(path) {
        if (!same(snapshot.get(path),access(filePath(cwd,path),limits.file))) reject()
        // Refuse ignored targets before they can modify an excluded artifact or
        // leave a worktree that the supervisor cannot stage/verify.
        if (!paths.has(path) && git.ignored(path)) reject()
      }
      for (const path of editPaths) checkCurrent(path)
      const result=await runContainer({...container,files,command,editPaths,mode:'develop',timeoutMs:60000,signal})
      signal.throwIfAborted(); assertWritable()
      const text=`${result.exitCode===null ? 'Not completed' : `exit ${result.exitCode}`}\n${result.diagnostic}`
      if (result.exitCode!==0 || !editPaths.length) return {text,paths:[]}
      const changes=result.changes
      if (!Array.isArray(changes) || changes.length>editPaths.length) reject()
      const requested=new Set(editPaths), accepted=new Set()
      bytes=0
      for (const entry of changes) {
        const {path,data,executable}=entry, prior=snapshot.get(path)
        if (!requested.has(path) || accepted.has(path) || typeof executable!=='boolean' ||
            (data!==null && (!Buffer.isBuffer(data) || data.length>limits.file)) ||
            // Preserve tracked executable bits; new executable files need an owner workflow.
            (data===null ? !prior : executable!==(prior?.executable ?? false))) reject()
        bytes+=data?.length ?? 0
        if (bytes>limits.editBytes) reject()
        checkCurrent(path); accepted.add(path)
      }
      // Never import conflicting file/directory paths from an untrusted response.
      for (const path of accepted) {
        for (let parent=dirname(path);parent!=='.';parent=dirname(parent)) if (accepted.has(parent)) reject()
      }
      for (const {path,data} of changes) {
        const target=filePath(cwd,path,data!==null)
        if (data===null) unlinkSync(target)
        else access(target,limits.file,data)
        observed.add(path)
      }
      return {text,paths:[...accepted]}
    } catch (error) {
      if (error?.stopUnconfirmed) uncertain=error
      throw error
    } finally { busy=false }
  }
}
