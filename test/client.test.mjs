// small / spec — Native navigation and the revisioned Chronos repository panel contract.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { isApprovalText } from '../lib/approval-text.js'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const id = 'dk-dsh-chronos'
const entry = { repo: 'acme/example', path: '/work/example', baseBranch: 'main', mergeMode: 'branch',
  modelSelection: { provider: 'alpha', model: 'shared', reasoningEffort: 'high' } }
const snapshot = { repos: [{ ...entry, enabled: false }], revision: 'abc' }

// Stand-ins for the installed loader, slot registry, locale and HTTP service.
// This exercises registration and the main slot's injected API; it does not render a page.
function mount(respond = () => { throw new Error('Registration must not access configuration') }, workspace = true, react = {}) {
  const slots = new Map(), components = new Map(), requests = [], opened = []
  let module, messages, reviewTab, language = 'en'
  vm.runInNewContext(client, {
    URL, AbortController,
    setInterval: () => 1, clearInterval() {}, document: { addEventListener() {}, removeEventListener() {} },
    window: { addEventListener() {}, removeEventListener() {}, __ModuleLoader__: { load: value => { module = value } } },
    fetch: async (url, options) => {
      assert.equal(url, JSON.parse(options.body).sessionId ? '/api/dk-dsh-chronos/reviews' : '/api/dk-dsh-chronos/repos')
      assert.equal(options.method, 'POST')
      assert.deepEqual(Object.fromEntries(new Headers(options.headers)), { 'content-type': 'application/json', 'x-dk-chronos': '1' })
      const payload = JSON.parse(options.body)
      requests.push(payload)
      const { status = 200, json } = respond(payload)
      return { ok: status < 300, status, json: async () => json }
    },
  })
  assert.equal(module.id, id)
  const plugin = module.factory(name => { assert.equal(name, 'react'); return react })
  plugin.apply({
    effect: callback => callback(),
    get: name => workspace && name === 'uiWorkspace' ? { openSession: sessionId => opened.push(sessionId) } : undefined,
    inject: (deps, fn) => { assert.deepEqual([...deps], ['sidebarRightTabs']); fn({ sidebarRightTabs: { register: tab => { reviewTab = tab } }, effect: f => f(), slots: { inject: (_slot, f) => f(), register: (options, _body) => slots.set(options.name, options) } }) },
    locale: {
      register(ns, value) { assert.ok([id, `${id}-chat-approval`].includes(ns)); if (ns === id) messages = value },
      bind(ns) { assert.equal(ns, id); return key => messages[language][key] },
    },
    slots: {
      inject: (_slot, register) => register(),
      register(options, component) { slots.set(options.name, options); components.set(options.name, component); assert.equal(typeof component, 'function') },
    },
  })
  return { reviewTab, slots, components, messages, requests, opened, setLanguage: value => { language = value }, api: slots.get('main').inject().repositories }
}

// Nonvisual component contract: evaluate function components + their hooks, with no DOM or host.
function componentHost() {
  const cells = new Map(); let path, index, changed, effects, nodes
  const cell = () => { const k = `${path}/${index++}`; if (!cells.has(k)) cells.set(k, {}); return cells.get(k) }
  const same = (a, b) => a?.length === b.length && a.every((v, i) => v === b[i])
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(init) { const c = cell(); if (!('v' in c)) c.v = typeof init === 'function' ? init() : init
      return [c.v, val => { const v = typeof val === 'function' ? val(c.v) : val; if (v !== c.v) { c.v = v; changed = true } }] },
    useRef: init => { const c = cell(); return c.v ??= { current: init } },
    useCallback(fn, deps) { const c = cell(); if (!same(c.deps, deps)) { c.deps = deps; c.fn = fn }; return c.fn },
    useEffect(fn, deps) { const c = cell(); if (!same(c.deps, deps)) { c.deps = deps; effects.push(() => { c.cleanup?.(); c.cleanup = fn() }) } },
  }
  function walk(node, id) {
    if (Array.isArray(node)) return node.forEach((v,i) => walk(v, `${id}.${i}`))
    if (!node?.type || node.props.hidden) return
    if (typeof node.type === 'function') { path = `${id}:${node.type.name}`; index = 0; walk(node.type(node.props), path); return }
    nodes.push(node); walk(node.props.children, id)
  }
  return { react, async render(type, props) {
    for (let i = 0; i < 12; i++) {
      nodes = []; effects = []; changed = false; walk({ type, props }, 'main'); effects.forEach(fn => fn()); await new Promise(setImmediate)
      if (!changed) return nodes
    }
    throw new Error('Component did not settle')
  } }
}

// Drive the main slot, the card’s controlled textarea and its actual form without a DOM.
async function issueCard(overrides = {}, reply = () => ({})) {
  const ui = componentHost(), scope = { repo:entry.repo, number:3, revision:'11111111-1111-4111-8111-111111111111' }
  const review = { phase:'needs-decision', summary:'', reasons:[], target:'main', headSha:'a'.repeat(40), hasCommits:true,
    canRemote:true, canContinue:true, canApprove:true, canDiff:true, agentTest:'unknown', verification:'not-run', verificationSha:'', ...overrides }
  const record = { ...scope, review, phase:review.phase, title:'Example', author:'', reason:'', sessionId:`session-${scope.revision}`, canRetry:review.canContinue, issueUrl:'', updatedAt:null }
  const m = mount(p => p.action === 'list' ? {json:snapshot} : p.action === 'issues' ? {json:{repo:entry.repo,page:1,pageCount:1,records:[record]}} : reply(p), true, ui.react)
  const t = (key, args = {}) => m.messages.en[key].replace(/\{(\w+)\}/g, (_, name) => args[name])
  let nodes
  const render = async () => { nodes = await ui.render(m.components.get('main'), { ...m.slots.get('main').inject(), t }) }
  const button = label => nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(label))?.props
  const click = async label => { const b = button(label); assert.ok(b && !b.disabled, label); b.onClick({}); await render() }
  const field = () => nodes.find(n => n.type === 'textarea')?.props
  await render(); await click(t('issueHistory'))
  return { scope, click, button, t, field, requests:m.requests,
    async type(note) { assert.ok(field() && !field().disabled, 'issue card must offer a writable input'); field().onChange({ target:{value:note} }); await render() },
    submitButton: () => nodes.find(n => n.type === 'button' && n.props.type === 'submit')?.props,
    async send(repeat = false) { const form = nodes.find(n => n.type === 'form').props; form.onSubmit({preventDefault(){}}); if (repeat) form.onSubmit({preventDefault(){}}); await render() },
    message: role => nodes.filter(n => n.props.role === role).flatMap(n => n.props.children).join(' '),
  }
}

test('one send on the issue card approves exact text without a diff and displays only a confirmed merge receipt', async () => {
  const sha = 'f'.repeat(40), card = await issueCard({}, ({action,number}) => ({ json:{ok:true,action,number,target:'main',sha} }))
  assert.ok(card.button(card.t('approve')), 'the existing review button remains')
  await card.type('  批准合入 main  ')
  assert.equal(card.submitButton().disabled, false); assert.deepEqual(card.requests.map(p => p.action), ['list','issues'])
  await card.send(true)
  assert.deepEqual(card.requests.slice(2), [{ action:'text-approve', ...card.scope, note:'批准合入 main' }, { action:'issues',repo:entry.repo,page:1 }])
  assert.match(card.message('status'), /Merged into main/); assert.ok(card.message('status').includes(sha))
})

test('the card accepts only whole commands for this target; quoted, conditional or discussed approvals stay feedback', async () => {
  const target = 'Release/v1', positives = ['批准', '批准合入', `  批准合入 ${target}  `, 'approve', 'APPROVE MERGE', `aPpRoVe mErGe InTo ${target}`]
  const negatives = ['不批准', '> approve', '“批准”', '`批准合入`', 'do not approve', '讨论是否批准', 'approve if CI passes', '如果测试通过就批准', 'approve?', '批准。',
    `Approve merge into ${target.toLowerCase()}`, '批准合入 main', 'approve\nmerge', 'fix the label “approve”', 'approve'.padEnd(321)]
  const card = await issueCard({target}, ({action,number}) => ({json:{ok:true, action, number, target, sha:'b'.repeat(40)}}))
  for (const [expected, notes] of [['text-approve', positives], ['continue', negatives]]) for (const note of notes) {
    assert.equal(isApprovalText(note, target), expected === 'text-approve', note)
    await card.type(note)
    assert.ok(card.button(card.t(expected === 'text-approve' ? 'sendApproval' : 'continueIssue')), note)
    const start = card.requests.length; await card.send()
    assert.deepEqual(card.requests.slice(start).map(p => p.action), [expected,'issues'], note)
    assert.deepEqual(card.requests[start], {action:expected,...card.scope,note:note.trim()})
    assert.ok(card.message('status').includes(expected === 'text-approve' ? target : card.t('continued')))
  }
})

test('an approval-only pending card needs neither a resumable session nor a viewed remote commit', async () => {
  for (const remoteCandidate of [false,true]) {
    const card = await issueCard({phase:'awaiting-approval', canContinue:false, remoteCandidate, canApprove:!remoteCandidate, canDiff:!remoteCandidate},
      ({action,number}) => ({json:{ok:true,action,number,target:'main',sha:'c'.repeat(40)}}))
    assert.ok(card.button(card.t(remoteCandidate ? 'remoteView' : 'approve')))
    await card.type('approve after CI'); assert.equal(card.submitButton().disabled,true); await card.send()
    await card.type('approve'); assert.equal(card.submitButton().disabled,false); await card.send()
    assert.deepEqual(card.requests.map(r => r.action), ['list','issues','text-approve','issues'])
  }
  const card = await issueCard({canApprove:false,canRemote:false,canDiff:false,hasCommits:false,headSha:''})
  await card.type('批准'); assert.equal(card.submitButton().disabled,true); await card.send()
  assert.deepEqual(card.requests.map(r => r.action), ['list','issues'], 'unavailable approvals cannot become session feedback')
})

test('request changes still opens the ordinary feedback editor on an awaiting-approval card', async () => {
  const card = await issueCard({phase:'awaiting-approval'}, ({action,number}) => ({json:{ok:true,action,number}}))
  assert.ok(card.button(card.t('approve')))
  await card.click(card.t('changeRequest')); await card.type('Please update the test.'); await card.send()
  assert.deepEqual(card.requests.slice(2).map(p => p.action), ['continue','issues'])
  assert.ok(card.message('status').includes(card.t('continued')))
})

test('failed or unconfirmed text approval never reports feedback, a merge, or restores a command to send', async () => {
  const ok = {ok:true,action:'text-approve',number:3,sha:'b'.repeat(40),target:'main'}
  for (const [reply, key] of [
    [{status:403}, 'localOnly'], [{status:409,json:{code:'REMOTE_CHECK_FAILED'}}, 'remoteCheckFailed'],
    [{status:409,json:{code:'REMOTE_NO_CANDIDATE'}}, 'remoteEmpty'], [{status:409,json:{code:'REMOTE_MERGE_UNCONFIRMED'}}, 'remoteMergeUnknown'],
    [{status:409}, 'approvalStale'], [{status:503}, 'approvalUncertain'],
    ...[{action:'continue'}, {number:2}, {target:'other'}, {sha:undefined}, {sha:'HEAD'}].map(fields => [{json:{...ok,...fields}}, 'approvalUncertain']),
  ]) {
    const card = await issueCard({}, () => reply)
    await card.type('approve'); await card.send(); assert.ok(card.message('alert').includes(card.t(key)), JSON.stringify(reply))
    assert.equal(card.field()?.value, '', 'do not offer to resend an ambiguous write as feedback')
    assert.equal(card.field()?.disabled, true); await card.send(); await card.click(card.t('refresh'))
    assert.equal(card.field()?.value, ''); assert.equal(card.field()?.disabled, false)
    assert.deepEqual(card.requests.map(p => p.action), ['list','issues','text-approve','issues'])
  }
})

test('the pending card requests one pinned decision only after viewing changes and confirming', async () => {
  for (const action of ['remote-approve', 'remote-continue']) {
    const ui = componentHost(), revision = '11111111-1111-4111-8111-111111111111', scope = {repo:entry.repo, number:3, revision}
    const pins = {headSha:'a'.repeat(40),baseSha:'b'.repeat(40)}, review = {phase:'needs-decision',summary:'',reasons:[],target:'main',mergeMode:'pr',headSha:'c'.repeat(40),hasCommits:true,canRemote:true,canContinue:true,canApprove:true,canDiff:true,agentTest:'passed',verification:'passed',verificationSha:'c'.repeat(40)}
    const record = {...scope, review, phase:review.phase, title:'Example', author:'', reason:'', sessionId:`session-${revision}`, canRetry:true, issueUrl:'', updatedAt:null}
    const page = {repo:entry.repo,page:1,pageCount:1,records:[record]}, preview = {...pins,baseBranch:'main',branch:'fix/issue-3',commitsAhead:1,text:'+actual',truncated:false}
    const m = mount(p => {
      if (p.action === action) page.records = [{...record, phase:action === 'remote-approve' ? 'done' : 'working', canRetry:false, review:undefined,
        ...(action === 'remote-approve' && {merge:{target:'main',sha:pins.headSha,trigger:'manual',method:'pr',at:'2026-10-03T22:45:00Z'}})}]
      return { json:p.action === 'list' ? snapshot : p.action === 'issues' ? page : p.action === 'remote-diff' ? preview : {ok:true, action:p.action, number:3} }
    }, true, ui.react)
    let nodes; const render = async () => { nodes = await ui.render(m.components.get('main'), {...m.slots.get('main').inject(),t:key => key}) }
    const button = label => nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(label))?.props
    const click = async label => { const b = button(label); assert.ok(b && !b.disabled,label); b.onClick({}); await render() }
    await render(); await click('issueHistory'); await click('remoteView')
    assert.ok(nodes.some(n => n.type === 'pre' && n.props.children.includes('+actual'))); assert.ok(!button('approve'))
    await click(action === 'remote-approve' ? 'remoteApprove' : 'remoteContinue')
    assert.deepEqual(m.requests.filter(r => r.action.startsWith('remote-')), [{action:'remote-diff',...scope}])
    const confirm = action === 'remote-approve' ? 'confirmApprove' : 'sendInstructions'
    if (action === 'remote-continue') { assert.equal(button(confirm).disabled,true); nodes.find(n => n.type === 'textarea').props.onChange({target:{value:'  Keep both  '}}); await render() }
    else assert.ok(nodes.some(n => n.props.children.includes('remotePrLimit')))
    await click(confirm)
    const text = nodes.map(n => n.props.children.flat(Infinity).filter(s => typeof s === 'string').join(' ')).join('\n')
    assert.ok(text.includes(action === 'remote-approve' ? 'remoteApproved' : 'remoteContinued'))
    if (action === 'remote-approve') assert.ok(text.includes(`merged · manual · main · ${pins.headSha}`), 'show a confirmed receipt separately from admission')
    assert.ok(!button('remoteView')); await click('refresh')
    assert.deepEqual(m.requests.filter(r => r.action === action), [{action,...scope,...pins,...(action === 'remote-continue' && {note:'Keep both'})}])
  }
})

test('Chronos contributes one localized native navigation entry without touching configuration', () => {
  const { slots, messages, requests, setLanguage } = mount()
  assert.deepEqual([...slots.keys()].sort(), ['conversation.input.dock', 'main', 'sidebar.panellist', 'sidebar.right.pane.tab'])
  assert.equal(slots.get('main').key, id)
  assert.equal(slots.get('main').locale, id)
  const nav = slots.get('sidebar.panellist')
  assert.equal(nav.id, id)
  assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.zh).sort())
  for (const lang of ['en', 'zh']) {
    setLanguage(lang)
    const { meta } = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url)))
    assert.equal(nav.label(), meta.title)
    assert.ok(meta.description)
  }
  assert.deepEqual(requests, [])
})

test('the native right tab scopes requests to its own session and displayed review revision', async () => {
  const { slots, reviewTab, requests } = mount(payload => ({ json: payload.action === 'list' ? { tracked: true, active: [{ number: 17, phase: 'working' }], pending: [], merged: [] } : { ok: true } }))
  const seat = slots.get('sidebar.right.pane.tab'); assert.equal(seat.key, reviewTab.id); assert.ok(reviewTab.guide[0].title())
  const { reviews } = seat.inject('session-two'); assert.equal((await reviews.list()).active[0].phase, 'working'); await reviews.act('retry', { number: 17, repo: 'owner/app', revision: 'review-4', path: '/foreign' }, 'add a test')
  assert.deepEqual(requests, [{ sessionId: 'session-two', action: 'list' }, { sessionId: 'session-two', repo: 'owner/app', number: 17, revision: 'review-4', action: 'retry', note: 'add a test' }])
})

test('the main panel opens the workspace session for a run', () => {
  const { slots, opened } = mount(() => ({ json: snapshot }))
  const { openSession } = slots.get('main').inject()
  assert.equal(typeof openSession, 'function')
  openSession('session-11111111-2222-3333-4444-555555555555')
  assert.deepEqual(opened, ['session-11111111-2222-3333-4444-555555555555'])
})

test('a shell without workspace navigation offers no open-session action', () => {
  const { slots } = mount(() => ({ json: snapshot }), false)
  assert.equal(slots.get('main').inject().openSession, undefined)
})

// small / spec — Repository overview combines progress without hiding unavailable counts.
test('The issue overview groups progress and preserves unavailable counts', () => {
  const { summarizeIssues } = mount().slots.get('main').inject()
  assert.deepEqual({ ...summarizeIssues({ queued: 2, working: 3, 'awaiting-approval': 4, 'needs-decision': 5, done: 6, failed: 7 }) }, {
    active: 5, pending: 9, done: 6, failed: 7,
  })
  for (const counts of [{}, { queued: 1 }, { done: null }, { failed: -1 }, { 'needs-decision': '2' }]) {
    assert.ok(Object.values(summarizeIssues(counts)).includes(null))
  }
  assert.equal(summarizeIssues({ done: Number.MAX_SAFE_INTEGER }).done, Number.MAX_SAFE_INTEGER)
  assert.equal(summarizeIssues({ queued: Number.MAX_SAFE_INTEGER, working: 1 }).active, null)
})

// small / spec — Project subpages: the overview does not require an issue history.
test('Loading the repository overview accepts counts without fetching any issue records', async () => {
  const summary = { enabled: true, phase: 'running', error: '', startedAt: null, lastPollAt: null, intervalSec: 60,
    repos: { [entry.repo]: { paused: false, counts: { working: 2 } } } }
  const overview = { ...snapshot, status: summary }
  const { api, requests } = mount(() => ({ json: overview }))
  assert.deepEqual((await api.list()).status, summary)
  assert.deepEqual(requests, [{ action: 'list' }])
})

// small / regression — Unavailable statistics must not hide watcher feedback or repository settings.
test('The overview keeps the watcher status when issue counts cannot be read', async () => {
  const status = { enabled: false, phase: 'stopped', error: 'Chronos state could not be read.', startedAt: null, lastPollAt: null,
    intervalSec: 60, repos: { [entry.repo]: { paused: true, counts: null } } }
  const { api } = mount(() => ({ json: { ...snapshot, status } }))
  const overview = await api.list()
  assert.deepEqual(overview.status, status)
  assert.deepEqual(overview.repos, snapshot.repos)
})

test('Issue history loads the requested page for the selected repository', async () => {
  const row = { number: 7, title: 'Correct rounding', phase: 'failed', reason: 'Tests failed', author: 'tester',
    updatedAt: null, issueUrl: 'https://github.com/acme/example/issues/7', sessionId: '' }
  const history = { repo: entry.repo, page: 2, pageCount: 2, records: [row] }
  const { api, requests } = mount(() => ({ json: history }))
  assert.deepEqual(await api.issues(entry.repo, 2), history)
  assert.deepEqual(requests, [{ action: 'issues', repo: entry.repo, page: 2 }])
})

test('Issue history rejects malformed retry permissions, including for dormant or unbound records', async () => {
  const rec = { number: 3, title: 'Fix', reason: '', author: '', updatedAt: null, phase: 'awaiting-approval', issueUrl: '',
    canRetry: true, sessionId: 'session-11111111-2222-3333-4444-555555555555', revision: '11111111-1111-4111-8111-111111111111' }
  const { api } = mount(() => ({ json: { repo: entry.repo, page: 1, pageCount: 1, records: [rec] } }))
  assert.equal((await api.issues(entry.repo, 1)).records[0].canRetry, true)
  for (const extra of [{ canRetry: 'true' }, { phase: 'queued' }, { phase: 'working' }, { phase: 'done' }, { sessionId: '' },
    { sessionId: 'bad-id' }, { revision: undefined }, { revision: 'bad-token' }]) {
    const { api } = mount(() => ({ json: { repo: entry.repo, page: 1, pageCount: 1, records: [{ ...rec, ...extra }] } }))
    await assert.rejects(api.issues(entry.repo, 1), /Invalid issue history/, JSON.stringify(extra))
  }
})

// small / spec — Clicking an overview status keeps its repository scope and all of its constituent phases.
for (const [group, phases] of Object.entries({ active: ['queued', 'working'], pending: ['awaiting-approval', 'needs-decision'], done: ['done'], failed: ['failed'] })) {
  test(`The ${group} session list requests its selected scope and phases on every page`, async () => {
    const { api, requests } = mount(query => ({ json: { ...query, pageCount: 2, records: [] } }))
    for (const repo of [null, entry.repo]) {
      for (const page of [1, 2]) {
        assert.equal((await api.sessions(repo, group, page)).page, page)
        assert.deepEqual(requests.at(-1), { action: 'issues', repo, phases, page })
      }
    }
  })
}

test('Filtered session lists reject records outside the requested status or repository', async () => {
  const row = { repo: entry.repo, number: 7, title: 'Fix', phase: 'queued', reason: '', author: '', updatedAt: null, issueUrl: '', sessionId: '' }
  const page = { repo: entry.repo, phases: ['queued', 'working'], page: 1, pageCount: 1, records: [row] }
  assert.deepEqual(await mount(() => ({ json: page })).api.sessions(entry.repo, 'active', 1), page)
  for (const json of [{ ...page, repo: null }, { ...page, phases: ['done'] }, { ...page, phases: undefined },
    { ...page, records: [{ ...row, phase: 'done' }] }, { ...page, records: [{ ...row, repo: 'other/repo' }] }]) {
    const { api } = mount(() => ({ json }))
    await assert.rejects(api.sessions(entry.repo, 'active', 1), /Invalid issue history/)
  }
  const { api } = mount(() => ({ json: { ...page, repo: null, records: [{ ...row, repo: undefined }] } }))
  await assert.rejects(api.sessions(null, 'active', 1), /Invalid issue history/)
})

test('A repository subpage rejects foreign or invalid history rather than displaying an empty list', async () => {
  const empty = { repo: entry.repo, page: 1, pageCount: 1, records: [] }
  for (const json of [{ ...empty, repo: 'other/project' }, { ...empty, records: null }, { ...empty, page: 2 }, { ...empty, records: [null] }]) {
    const { api } = mount(() => ({ json }))
    await assert.rejects(api.issues(entry.repo, 1))
  }
})

test('the model picker matches the saved provider, model and effort without falling back to another route', async () => {
  const routes = [{ provider: 'one', model: 'shared', efforts: [] }, { provider: 'two', model: 'shared', efforts: ['high'] }]
  const { api, requests } = mount(() => ({ json: { routes, partial: true } }))
  const catalog = await api.models()
  assert.deepEqual(requests, [{ action: 'models' }]); assert.equal(catalog.partial, true)
  const saved = { provider: 'two', model: 'shared', reasoningEffort: 'high' }
  assert.deepEqual([...catalog.byProvider.entries()].map(([id, entries]) => [id, Array.from(entries)]), [['one', [routes[0]]], ['two', [routes[1]]]])
  assert.deepEqual(catalog.route(saved), routes[1]); assert.equal(catalog.supports(saved), true)
  assert.equal(catalog.route({ provider: 'gone', model: 'shared' }), undefined)
  for (const selection of [undefined, { ...saved, provider: 'one' }, { ...saved, model: 'gone' }, { ...saved, reasoningEffort: 'gone' }]) {
    assert.equal(catalog.supports(selection), false)
  }
  assert.equal(catalog.supports({ provider: 'one', model: 'shared' }), true)
})

test('An explicit repository change sends only its editable fields and displayed revision', async () => {
  const { api, requests } = mount(() => ({ json: snapshot }))
  const { repo, ...settings } = entry
  const original = { ...entry, enabled: true, unrelated: 'must not be sent', modelSelection: { ...entry.modelSelection, details: 'private' } }
  const revision = snapshot.revision
  for (const action of ['add', 'edit', 'enable', 'pause', 'remove']) assert.deepEqual(await api.save(action, original, revision), snapshot)
  assert.deepEqual(requests, [
    { action: 'add', value: entry, revision }, { action: 'edit', repo, value: settings, revision },
    { action: 'toggle', repo, enabled: true, revision }, { action: 'toggle', repo, enabled: false, revision }, { action: 'remove', repo, revision },
  ])
})

test('A stale revision is reported to the editor without replaying the change', async () => {
  const { api, requests } = mount(() => ({ status: 409, json: { error: 'Settings changed.' } }))
  await assert.rejects(api.save('remove', entry, 'old'), { status: 409, message: 'Settings changed.' })
  assert.equal(requests.length, 1)
})

// small/regression — Feedback refused before delivery is distinct from a lost or ambiguous response.
test('both feedback panels identify only a verified remote conflict without replaying instructions', async () => {
  for (const [status,code,expected] of [[409,'REMOTE_FIX_CONFLICT','remoteFeedbackConflict'],[409,'untrusted',undefined],[503,'REMOTE_FIX_CONFLICT',undefined]]) {
    const {api, slots, requests} = mount(() => ({status,json:{code,error:'ignored diagnostic'}}))
    for (const service of [api,slots.get('sidebar.right.pane.tab').inject('here').reviews]) {
      await assert.rejects(service.act('continue',{repo:entry.repo,number:1,revision:'attempt'},'Keep both'), e => e.status === status && e.feedbackKey === expected)
    }
    assert.equal(requests.length,2)
  }
})

test('remote recovery hints use only recognized 409s; neither panel routes decisions to GitHub', async () => {
  const row = { repo:entry.repo, number:3, revision:'attempt', target:'main' }
  for (const [code, key] of [['REMOTE_NO_CANDIDATE','remoteEmpty'],['REMOTE_WORKTREE_CONFLICT','remoteWorktree'],['REMOTE_CANDIDATE_CHANGED','remoteChanged'],['REMOTE_CHECK_FAILED','remoteCheckFailed'],['REMOTE_MERGE_UNCONFIRMED','remoteMergeUnknown'],['other','reviewUncertain']]) {
    const { api, requests, messages } = mount(() => ({status:409, json:{code}}))
    await assert.rejects(api.remoteDiff(row), e => e.feedbackKey === key)
    for (const lang of ['en','zh']) {
      assert.ok(messages[lang][key]); assert.doesNotMatch(messages[lang].remoteFeedbackConflict, /in the repository|到仓库|GitHub/i)
    }
    assert.equal(requests.length, 1)
  }
})

test('Invalid host responses are not shown as an empty or successful repository list', async () => {
  for (const json of [null, { repos: [] }, { revision: '', repos: [null] }, { revision: 'v', repos: [{ ...entry, enabled: 'false' }] }]) {
    const { api } = mount(() => ({ json }))
    await assert.rejects(api.list())
  }
})

test('the issue list requests the displayed diff, submits feedback, or separately approves without a workspace', async () => {
  const row = { repo: entry.repo, number: 3, revision: 'attempt', headSha: 'c'.repeat(40), path: '/foreign' }
  const { api, requests, slots } = mount(({ action, number }) => ({ json: action === 'diff' ? { headSha: row.headSha, text: '+correct', truncated: false } : { ok: true, action, number } }), false)
  assert.equal((await api.diff(row)).text, '+correct')
  await api.act('continue', row, '  Keep the alias  '); await api.act('approve', row, 'must not be sent')
  await assert.rejects(api.act('continue', row, '   '))
  const evidence = { repo: row.repo, number: 3, revision: row.revision }
  assert.deepEqual(requests, [{ action: 'diff', ...evidence }, { action: 'continue', ...evidence, note: 'Keep the alias' }, { action: 'approve', ...evidence }])
  const { reviews } = slots.get('sidebar.right.pane.tab').inject('session-one')
  await reviews.act('continue', row, '  Keep the alias  ')
  assert.deepEqual(requests.at(-1), { action: 'continue', ...evidence, note: 'Keep the alias', sessionId: 'session-one' })
  const { api: stale } = mount(() => ({ json: { headSha: 'd'.repeat(40), text: 'stale', truncated: false } }))
  await assert.rejects(stale.diff(row))
})

test('remote preview is a separate read; each human decision pins the displayed pair exactly once', async () => {
  const scope = { repo: entry.repo, number: 3, revision: 'attempt' }, row = { ...scope, target: 'main', headSha: 'a'.repeat(40), path: '/not-sent' }
  const candidate = { branch: 'fix/issue-3', baseBranch: 'main', headSha: 'b'.repeat(40), baseSha: 'c'.repeat(40), commitsAhead: 2, text: '+remote', truncated: false }
  const { api, requests } = mount(({ action, number }) => ({ json: action === 'remote-diff' ? candidate : { ok: true, action, number } }))
  const preview = await api.remoteDiff(row); assert.equal(preview.text, '+remote')
  assert.deepEqual(requests, [{ action: 'remote-diff', ...scope }])
  await assert.rejects(api.remoteAct('remote-continue', row, preview, '   '))
  await api.remoteAct('remote-approve', row, preview, 'unsent text'); await api.remoteAct('remote-continue', row, preview, '  Keep both  ')
  const pins = { ...scope, headSha: candidate.headSha, baseSha: candidate.baseSha }
  assert.deepEqual(requests.slice(1), [{ action: 'remote-approve', ...pins }, { action: 'remote-continue', ...pins, note: 'Keep both' }])
  for (const wrong of [{ headSha: 'HEAD' }, { baseSha: '' }, { baseBranch: 'other' }, { branch: 'fix/issue-5' }, { text: null }, { truncated: 1 }, { commitsAhead: 0 }]) {
    const { api } = mount(() => ({ json: { ...candidate, ...wrong } })); await assert.rejects(api.remoteDiff(row), /Invalid remote/)
  }
  for (const action of ['remote-approve', 'remote-continue']) {
    const { api, requests } = mount(() => ({ json: { ok: true, action: 'approve', number: 3 } }))
    await assert.rejects(api.remoteAct(action, row, preview, 'Keep both'), /Invalid review response/); assert.equal(requests.length, 1)
  }
})

test('remote eligibility requires a bound head, pending phase and valid attempt even without local commits', async () => {
  const review = {phase:'needs-decision', summary:'', reasons:[], target:'main', headSha:'a'.repeat(40), hasCommits:false,
    canRemote:true, canContinue:false, canApprove:false, canDiff:false, verification:'not-run', verificationSha:'', agentTest:'unknown'}
  const row = {phase:review.phase, title:'Fix', number:3, revision:'11111111-1111-4111-8111-111111111111', author:'', reason:'', sessionId:'', issueUrl:'', updatedAt:null}
  const load = (r, v) => mount(() => ({json:{repo:entry.repo,page:1,pageCount:1,records:[{...row,...r,review:{...review,...v}}]}})).api.issues(entry.repo, 1)
  assert.equal((await load()).records[0].review.canRemote, true)
  for (const [r,v] of [[{revision:'stale'},{}],[{},{headSha:''}],[{},{phase:'reconciling'}],[{},{canRemote:'true'}]]) await assert.rejects(load(r,v), /Invalid issue history/)
})

test('issue histories reject contradictory review evidence or unrelated merge receipts', async () => {
  const headSha = 'a'.repeat(40), repo = entry.repo, revision = '11111111-1111-4111-8111-111111111111'
  const review = { phase: 'awaiting-approval', headSha, hasCommits: true, summary: 'fix', reasons: ['Review it'], agentTest: 'passed', verification: 'passed', verificationSha: headSha, target: 'main', canContinue: false, canApprove: true, canDiff: true }
  const row = { phase: review.phase, revision, review, title: 'Fix', number: 3, author: '', reason: '', sessionId: '', issueUrl: '', updatedAt: null }
  const fetchRow = rec => mount(() => ({ json: { repo, page: 1, pageCount: 1, records: [rec] } })).api.issues(repo, 1)
  assert.equal((await fetchRow(row)).records[0].review.verification, 'passed')
  for (const extra of [{ review: { ...review, verificationSha: '' } }, { review: { ...review, headSha: 'HEAD' } }, { merge: { sha: headSha } }]) await assert.rejects(fetchRow({ ...row, ...extra }))
})

// small / regression — A failed submission keeps text by issue, never the old execution intent.
test('remote preview and confirmation are scoped to one live attempt, not restored with its text', () => {
  const { slots, requests } = mount(), { reconcileRemote } = slots.get('main').inject()
  const row = { repo:entry.repo, number:3, revision:'one', phase:'needs-decision', headSha:'a'.repeat(40), canRemote:true, canContinue:true }
  const current = { row, preview:{ headSha:'b'.repeat(40), baseSha:'c'.repeat(40) }, choice:'remote-continue' }
  const rec = (extra={}, review={}) => ({...row, ...extra, review:{...row,...review}})
  assert.equal(reconcileRemote(current, [rec()], entry.repo), current)
  for (const recs of [[rec({number:4})], [rec({repo:'foreign/name'})], [rec({}, {canRemote:false})], []]) assert.equal(reconcileRemote(current, recs, entry.repo), null)
  for (const record of [rec({revision:'two'}),rec({}, {headSha:'d'.repeat(40)}),rec({}, {canContinue:false})]) {
    const reset = reconcileRemote(current,[record],entry.repo); assert.equal(reset.preview,undefined); assert.equal(reset.choice,undefined); assert.equal(reset.error,'remoteChanged')
  }
  assert.deepEqual(requests, [])
})

test('only an explicit confirmation consumes the currently displayed candidate, once', async () => {
  const { createRemoteReview } = mount().slots.get('main').inject(), reads = []
  const service = { remoteDiff: (_, signal) => new Promise(resolve => reads.push({ resolve, signal })) }
  let view; const review = createRemoteReview(service, v => { view = v })
  const row = { repo:entry.repo, number:3, revision:'first', canContinue:true, canRemote:true }, other = {...row,repo:'other/name'}
  const candidate = {headSha:'a'.repeat(40),baseSha:'b'.repeat(40)}
  const old = review.open(row), next = review.open(other); reads[0].resolve(candidate); await old
  assert.equal(reads[0].signal.aborted,true); assert.equal(view.row,other); assert.equal(view.preview,undefined)
  reads[1].resolve(candidate); await next; assert.equal(review.take(view),null)
  review.choose(view,'remote-approve'); const approval = view
  const changed = review.open(other); reads[2].resolve({...candidate,baseSha:'c'.repeat(40)}); await changed
  assert.equal(view.notice,'remoteChanged'); assert.equal(view.choice,undefined); assert.equal(review.take(approval),null)
  review.choose(view,'remote-continue'); assert.equal(review.take(view,'   '),null)
  const confirmation = view; const decision = review.take(confirmation,'Keep both'); assert.equal(decision.action,'remote-continue'); assert.equal(decision.note,'Keep both')
  assert.equal(decision.preview.baseSha,'c'.repeat(40)); assert.equal(decision.row,other); assert.equal(view,null); assert.equal(review.take(confirmation,'Keep both'),null)
})

test('refresh can restore feedback text on its own actionable issue but cannot approve or send it', () => {
  const { slots, requests } = mount(), { recoveredFeedback } = slots.get('main').inject()
  const row = { repo: 'acme/app', number: 7, revision: 'new', phase: 'needs-decision', canContinue: true }
  const saved = { repo: row.repo, number: 7, action: 'continue', note: 'Keep both names', revision: 'old' }
  assert.deepEqual({ ...recoveredFeedback(saved, row) }, { action: 'continue', note: 'Keep both names' })
  for (const change of [{repo:'elsewhere/app'}, {number:8}, {canContinue:false}, {phase:'reconciling'}]) assert.equal(recoveredFeedback(saved, {...row,...change}), null)
  assert.equal(recoveredFeedback({...saved,conflictAt:'new'},row).remoteConflict,true)
  assert.equal(recoveredFeedback({...saved,conflictAt:'old'},row).remoteConflict,undefined)
  assert.equal(recoveredFeedback({...saved,action:'approve'}, row), null); assert.deepEqual(requests, [])
})

// small / spec — Formatted reports are data, not markup. Discard malformed formatting, not the issue.
test('a broken or unsafe report falls back to plain text without losing the decision card', async () => {
  const review = {phase:'needs-decision', summary:'plain report', reasons:['Choose a format'], hasCommits:false, headSha:'', target:'main', canContinue:false, canApprove:false, canDiff:false, agentTest:'unknown', verification:'not-run', verificationSha:''}
  const row = {phase:review.phase,title:'Support exports',number:7,author:'',reason:'',sessionId:'',issueUrl:'',updatedAt:null}
  for (const [report, keep] of [[[{type:'paragraph',lines:[[{kind:'link',text:'docs',href:'https://example.com/docs'}]]}],true],
    [[{type:'paragraph',lines:[[{kind:'link',text:'docs',href:'javascript:alert(1)'}]]}],false], [[{type:'paragraph',lines:[[{kind:'link',text:'docs',href:'https://a:b@example.com/'}]]}],false], [[{type:'list',lines:[null]}],false]]) {
    const {api} = mount(() => ({json:{repo:entry.repo,page:1,pageCount:1,records:[{...row,review:{...review,report}}]}}))
    const actual = (await api.issues(entry.repo,1)).records[0].review
    assert.equal(actual.summary,'plain report'); assert.deepEqual(actual.report,keep ? report : undefined)
  }
})

test('Retrying one issue sends only its evidence revision and note', async () => {
  const { api, requests } = mount(() => ({ json: { ok: true, action: 'retry', number: 3 } }))
  assert.deepEqual(await api.retry(entry.repo, 3, '11111111-1111-4111-8111-111111111111', 'add a test'), { ok: true, action: 'retry', number: 3 })
  assert.deepEqual(requests, [{ action: 'retry', repo: entry.repo, number: 3, revision: '11111111-1111-4111-8111-111111111111', note: 'add a test' }])
})

test('Invalid retry replies are rejected rather than shown as accepted', async () => {
  const bad = [null, {}, { ok: true }, { ok: true, action: 'retry', number: 0 },
    { ok: true, action: 'retry', number: '3' }, { ok: true, action: 'approve', number: 3 }]
  for (const json of bad) {
    const { api } = mount(() => ({ json }))
    await assert.rejects(api.retry(entry.repo, 3, '11111111-1111-4111-8111-111111111111', ''))
  }
})
