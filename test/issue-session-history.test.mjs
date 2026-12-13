import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { registerIssueSessionHistory } from '../lib/issue-session-history.js'
import { StateStore } from '../lib/state.js'

const repo = 'team/app', number = 3, revision = '11111111-1111-4111-8111-111111111111'
const sessionId = 'session-22222222-2222-4222-8222-222222222222'
const scope = { repo, number, revision }
const text = text => ({ type:'text', text })
const input = (...content) => ({ type:'user/message', surfaceOp:'append', data:{ source:{kind:'user'}, content } })
const output = (...content) => ({ type:'assistant/message', surfaceOp:'append', data:{ message:{ content }, stream:'private provider stream' } })
const nextRevision = '99999999-9999-4999-8999-999999999999'

function fixture(t, managementAccess) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-history-')))
  t.after(() => rmSync(path, { recursive:true, force:true }))
  const configured = { repo, path, enabled:false }, config = { storageDir:path, repos:[configured] }
  const rec = { revision, workspacePath:path, worktree:join(path,'removed-worktree'), sessionId, phase:'done', sessionBackend:'cli' }
  const state = new StateStore(path); state.putIssue(repo, number, rec)
  const header = { id:sessionId, cwd:rec.worktree }, events = [], stats = { observed:0, released:0 }
  let handler, watcher, observe
  const peer = { principal:{kind:'owner'} }
  const sessionQuery = { async observeSession(id, options) {
    assert.equal(id, sessionId); assert.equal(options.projectionMode, 'none'); stats.observed++
    await observe?.()
    return { header, events, inheritedEventCount:0, cursor:events.length - 1, [Symbol.dispose]() { stats.released++ } }
  } }
  const web = { connection:{ browserPeer:peer, admit: () => ({peer}), allowsRemoteAuthorities:false },
    'connection.authentication': {},
    webServer:{ host:'127.0.0.1', port:4500, protocol:'http:' }, configEditor:{}, get:key => key === 'sessionQuery' ? sessionQuery : undefined,
    on(event, fn) { assert.equal(event, 'connection/request'); handler = fn } }
  const entry = { options:{config:{ repos:[{ ...configured }], ...(managementAccess !== undefined && { managementAccess }) }} }
  registerIssueSessionHistory({ fiber:{entry}, inject: (deps, mount) => { assert.ok(deps.every(key => web[key])); mount(web) } }, () => ({ config, watcher }))
  async function post(body = scope, headers = {}, address = '127.0.0.1') {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method:'POST', url:'/api/dk-dsh-chronos/issue-session-history',
      socket:{remoteAddress:address}, headers:{ host:'127.0.0.1:4500', 'content-type':'application/json', 'x-dk-chronos':'1', ...headers } })
    const result = {}
    await handler(req, { writeHead(status, headers) { result.status = status; result.headers = headers }, end(raw) { result.data = JSON.parse(raw) } }, assert.fail)
    return result
  }
  return { post, events, state, header, entry, stats, web, setObserve: fn => { observe = fn }, setWatcher: () => { watcher = { engine:{state} } } }
}

test('a paused repository previews committed input and response text through the owner route', async t => {
  const f = fixture(t)
  f.events.push(input(text('Original input')), { type:'tool/result', data:{ secret:'private tool result' } },
    output({ type:'reasoning', text:'private reasoning' }, text('Answer <script>')))
  const result = await f.post()
  assert.equal(result.status, 200); assert.equal(result.headers['cache-control'], 'no-store')
  assert.deepEqual(result.data, { ...scope, sessionId, partial:true, messages:[{role:'user',text:'Original input'}, {role:'assistant',text:'Answer <script>'}] })
  assert.deepEqual(f.stats, { observed:1, released:1 })
})

test('managementAccess network lets a remote owner preview history without loosening admission', async t => {
  const f = fixture(t, 'network')
  f.web.webServer.host = '192.0.2.1'
  f.events.push(input(text('Original input')), output(text('Answer')))
  const remote = { host:'chronos.internal:4500', origin:'http://chronos.internal:4500' }
  const result = await f.post(undefined, remote, '192.0.2.10')
  assert.equal(result.status, 200)
  assert.deepEqual(result.data.messages, [{ role:'user', text:'Original input' }, { role:'assistant', text:'Answer' }])
  for (const headers of [{ forwarded:'for=192.0.2.10' }, { origin:'http://other.invalid' }, { 'x-dk-chronos':'' }]) {
    assert.equal((await f.post(undefined, { ...remote, ...headers }, '192.0.2.10')).status, 403)
  }
  const local = fixture(t)
  assert.equal((await local.post(undefined, remote, '192.0.2.10')).status, 403, 'default local mode still denies remote requests')
})

test('foreign, stale or ambiguous issue attempts are rejected before reading any session', async t => {
  const f = fixture(t)
  for (const [body, headers, status] of [
    [scope, {origin:'http://other.invalid'}, 403], [scope, {'x-forwarded-for':'127.0.0.1'}, 403],
    [{ ...scope, sessionId }, {}, 400], [{ ...scope, revision:nextRevision }, {}, 409],
    [{ ...scope, repo:'team/other' }, {}, 404], [{ ...scope, number:1 }, {}, 404],
  ]) assert.equal((await f.post(body, headers)).status, status)
  f.state.putIssue('team/old', 7, { sessionId }); assert.equal((await f.post()).status, 409)
  assert.deepEqual(f.stats, { observed:0, released:0 })
})

test('an external solver run is not a DSH chat; a managed writer is, but not a foreign cwd or subagent', async t => {
  const f = fixture(t)
  f.state.putIssue(repo, number, { solver:'pstack', sessionBackend:'pstack', solverRoute:'repository' })
  assert.equal((await f.post()).status, 409); assert.equal(f.stats.observed, 0)
  f.state.putIssue(repo, number, { solverRoute:'host' })
  assert.deepEqual((await f.post()).data, { ...scope, sessionId, partial:false, messages:[] })
  f.header.origin = 'subagent'; assert.equal((await f.post()).status, 409)
  delete f.header.origin; f.header.cwd = '/other/worktree'; assert.equal((await f.post()).status, 409)
  assert.deepEqual(f.stats, { observed:3, released:3 })
})

test('an attempt replaced while history is loading never exposes the old session', async t => {
  const f = fixture(t)
  f.setWatcher(); f.events.push(output(text('Old response')))
  f.setObserve(() => f.state.putIssue(repo, number, { revision:nextRevision }))
  const result = await f.post()
  assert.equal(result.status, 409); assert.doesNotMatch(JSON.stringify(result.data), /Old response/)
  assert.deepEqual(f.stats, { observed:1, released:1 })
})

test('long history returns a bounded recent excerpt, not model-only text or older messages', async t => {
  const f = fixture(t)
  f.events.push(input(text('Old input')), ...Array.from({length:500}, () => ({type:'step/start'})),
    ...Array.from({length:40}, (_, i) => output(text(`Answer ${i}`))),
    { ...input(text('Prompt injected by a plugin')), data:{source:{kind:'inbox'},content:[text('Private instructions')]} },
    { ...input(text('Private replacement')), surfaceOp:{op:'replace',startSeq:0,endSeq:0} },
    output(text('x'.repeat(2999) + '🙂')))
  const result = await f.post()
  assert.equal(result.status, 200); assert.equal(result.data.partial, true); assert.equal(result.data.messages.length, 30)
  assert.equal(result.data.messages[0].text, 'Answer 11'); assert.equal(result.data.messages.at(-1).text, 'x'.repeat(2999))
  assert.doesNotMatch(JSON.stringify(result.data), /Old input|Private instructions|Private replacement/)
  f.events.push(...Array.from({length:12}, () => output(text('y'.repeat(3000)))))
  assert.equal((await f.post()).data.messages.reduce((count, m) => count + m.text.length, 0), 24000)
})

test('unavailable observations never return host diagnostics or fall back to another API', async t => {
  const f = fixture(t)
  for (const [code, status] of [['SESSION_QUERY_SESSION_NOT_FOUND',404],['SESSION_QUERY_PERSISTENCE_FAILED',503]]) {
    f.setObserve(() => { throw Object.assign(new Error('private persistence path'), {code}) })
    const result = await f.post()
    assert.equal(result.status, status); assert.doesNotMatch(JSON.stringify(result.data), /private/)
  }
  f.web.get = () => undefined
  assert.equal((await f.post()).status, 503)
})
