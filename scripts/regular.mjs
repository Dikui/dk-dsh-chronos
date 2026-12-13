import { spawnSync } from 'node:child_process'
import { discover } from './suites.mjs'

const {regular} = discover()
if (!regular.length) throw Error('No regular test files')
const result = spawnSync(process.execPath,['--test',...regular.map(name => `test/${name}`)],{stdio:'inherit'})
process.exitCode = result.status ?? 1
