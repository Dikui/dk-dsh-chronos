// Trusted local tests only. Node's filesystem permissions do not propagate to
// children. Give Git and pgrep their own Seatbelt, never wrap Chronos twice.
import cp from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const root = process.cwd()
if (!/^\/private\/tmp\/chronos-suite-[a-zA-Z0-9]+$/.test(root) || !process.permission ||
    process.permission.has('fs.read','/Users') || process.permission.has('fs.write','/Users')) {
  throw Error('Expected a permission-restricted temporary test runner')
}
const guard = `(version 1)(allow default)(deny network*)
  (deny file-read* (subpath "/Users") (subpath "/Volumes"))
  (deny file-write*)(allow file-write* (subpath "${root}") (literal "/dev/null"))`
function guarded(file,args) {
  if (file === '/usr/bin/sandbox-exec') return [file,args]
  if (file === 'git') file = '/usr/bin/git'
  if (!['/usr/bin/git','/usr/bin/pgrep'].includes(file)) throw Error('Unexpected native test executable')
  return ['/usr/bin/sandbox-exec',['-p',guard,file,...args]]
}
const spawn = cp.ChildProcess.prototype.spawn
cp.ChildProcess.prototype.spawn = function (options) {
  const [file,args] = guarded(options.file,options.args.slice(1))
  return spawn.call(this,{...options,file,args:[file,...args]})
}
for (const key of ['spawnSync','execFileSync']) {
  const original = cp[key]
  cp[key] = (file,args,options) => original(...guarded(file,args),options)
}
cp.execSync = () => { throw Error('No shell in native fixtures') }
// Node 24 disables fsync even for permitted files. Flush the same open file
// description in a single-purpose sandboxed child; never omit the durability step.
fs.fsyncSync = fd => {
  if (!Number.isInteger(fd) || fd < 3) throw Error('Unexpected fixture descriptor')
  cp.execFileSync('/usr/bin/sandbox-exec',['-p',guard,'/usr/bin/python3','-I','-S','-c','import os; os.fsync(3)'],
    {stdio:['ignore','ignore','pipe',fd],timeout:5000})
}
syncBuiltinESMExports()
