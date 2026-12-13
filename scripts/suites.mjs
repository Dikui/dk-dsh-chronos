import { readdirSync } from 'node:fs'

export function partition(names) {
  const regular = [], native = []
  for (const name of [...names].sort()) {
    if (name.endsWith('.isolation.test.mjs')) native.push(name)
    else if (name.endsWith('.test.mjs') || ['host-session-backend.mjs','host-session-worktree.mjs'].includes(name)) regular.push(name)
  }
  return {regular,native}
}

export function discover() {
  return partition(readdirSync('test',{recursive:true}))
}

export function nativePassed(status, tap, minimum) {
  const count = key => Number(tap.match(new RegExp(`^# ${key} (\\d+)$`,'m'))?.[1])
  return status === 0 && count('pass') >= minimum && count('tests') === count('pass') &&
    ['fail','cancelled','skipped','todo'].every(key => count(key) === 0)
}
