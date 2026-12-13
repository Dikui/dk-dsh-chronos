import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

function stage(label, command, args) {
  console.log(`\n== ${label} ==`)
  const result = spawnSync(command,args,{stdio:'inherit'})
  if (result.error) console.error(result.error.code)
  return result.status === 0 ? 'PASS' : 'FAIL'
}
const plugin = stage('Regular tests + plugin installation + configuration',join(homedir(),'.local/bin/dsh-dev'),['test','.'])
const native = stage('Native isolation',process.execPath,['scripts/native.mjs'])
const ok = plugin === 'PASS' && native === 'PASS'
console.log(`\nPlugin: ${plugin} | Native: ${native} | Overall: ${ok ? 'PASS' : 'FAIL'}`)
if (!ok) process.exitCode = 1
