import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const cmd = join(homedir(), '.local', 'bin', 'dsh-dev')
process.stdout.write(`\n== Isolated plugin verification (${cmd} test .) ==\n`)
const result = spawnSync(cmd, ['test', '.'], { stdio: 'inherit' })
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
