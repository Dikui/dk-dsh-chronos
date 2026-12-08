import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GitHub } from '../lib/github.js'
import { Git } from '../lib/git.js'

// Plan 4/5 [small/spec]: the SHA pin must reach the actual wire adapter.
test('PR merge PUT includes the exact reviewed SHA and rejects a missing pin before fetch', async () => {
  const calls = [], sha = 'a'.repeat(40)
  const gh = new GitHub({ token: 'fixture', fetch: async (url, opts) => {
    calls.push({ url, method: opts.method, body: JSON.parse(opts.body) })
    return { ok: true, text: async () => JSON.stringify({ merged: true, sha: 'b'.repeat(40) }) }
  } })
  assert.throws(() => gh.mergePull('me/proj', 41), /head SHA/)
  await gh.mergePull('me/proj', 41, sha)
  assert.deepEqual(calls, [{ url: 'https://api.github.com/repos/me/proj/pulls/41/merge', method: 'PUT', body: { merge_method: 'merge', sha } }])
})

test('issue discovery backfills open issues, then observes closures in the update window', async () => {
  const states = [], gh = new GitHub({ token: 'fixture', fetch: async url => {
    states.push(new URL(url).searchParams.get('state')); return { ok: true, text: async () => '[]' }
  } })
  await gh.listIssues('me/proj', ''); await gh.listIssues('me/proj', '2026-01-01T00:00:00Z')
  assert.deepEqual(states, ['open', 'all'])
})

// Passive intake [small/regression]: PR-only pages must not starve the issue feed at an unchanged cursor.
test('issue discovery reaches a fresh report after ten pages containing only pull requests', async () => {
  const gh = new GitHub({ token:'fixture', fetch:async url => {
    const page = Number(new URL(url).searchParams.get('page'))
    const rows = page <= 10 ? Array.from({length:100}, (_,i)=>({number:(page-1)*100+i+1,pull_request:{}})) : [{number:1001}]
    return {ok:true,text:async()=>JSON.stringify(rows)}
  } })
  assert.deepEqual(await gh.listIssues('me/proj','2026-01-01T00:00:00Z'), [{number:1001}])
})

// Safety: never classify a lost response as an unambiguous rejection.
test('git porcelain rejection and a disconnected push have distinct outcomes', async () => {
  const sha = 'a'.repeat(40)
  const push = stdout => new Git({ exec: async () => { throw Object.assign(new Error('failed'), { stdout }) } }).pushToBase('/fixture', 'origin', 'main', sha)
  assert.equal((await push(`!\t${sha}:refs/heads/main\t[rejected] (non-fast-forward)\n`)).rejected, true)
  assert.equal((await push('fatal: cannot connect')).rejected, false)
})
