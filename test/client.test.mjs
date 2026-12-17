// small / spec — Native navigation and the revisioned Chronos repository panel contract.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const id = 'dk-dsh-chronos'
const entry = { repo: 'acme/example', path: '/work/example', baseBranch: 'main', mergeMode: 'branch',
  modelSelection: { provider: 'alpha', model: 'shared', reasoningEffort: 'high' } }
const snapshot = { repos: [{ ...entry, enabled: false }], revision: 'abc' }

// small / regression — DSH replays classic scripts in the same page on update.
test('Chronos registers on every reload without changing page globals', () => {
  const registrations = []
  const page = vm.createContext({ __ModuleLoader__: { load: entry => registrations.push(entry.id) } })
  vm.runInContext('globalThis.window = globalThis', page)
  const globals = Object.keys(page)
  vm.runInContext(client, page)
  vm.runInContext(client, page)
  assert.deepEqual(registrations, [id, id])
  assert.deepEqual(Object.keys(page), globals)
})

// Stand-ins for the installed loader, slot registry, locale and HTTP service.
// This exercises registration and the main slot's injected API; it does not render a page.
function mount(respond = () => { throw new Error('Registration must not access configuration') }, workspace = true, react = {}, services = {}) {
  const slots = new Map(), components = new Map(), requests = [], opened = [], timers = new Map()
  let timer = 0
  let module, messages, reviewTab, language = 'en'
  vm.runInNewContext(client, {
    URL, AbortController, setTimeout, clearTimeout,
    setInterval: fn => { timers.set(++timer, fn); return timer }, clearInterval: id => timers.delete(id), document: { addEventListener() {}, removeEventListener() {} },
    window: { addEventListener() {}, removeEventListener() {}, confirm: () => true, __ModuleLoader__: { load: value => { module = value } } },
    fetch: async (url, options) => {
      const payload = JSON.parse(options.body)
      assert.equal(url, payload.action === undefined
        ? (url === '/api/dk-dsh-chronos/analysis-workspace' ? '/api/dk-dsh-chronos/analysis-workspace' : '/api/dk-dsh-chronos/issue-session-history')
        : payload.sessionId ? '/api/dk-dsh-chronos/reviews' : '/api/dk-dsh-chronos/repos')
      assert.equal(options.method, 'POST')
      assert.deepEqual(Object.fromEntries(new Headers(options.headers)), { 'content-type': 'application/json', 'x-dk-chronos': '1' })
      requests.push(payload)
      const { status = 200, json } = await respond(payload, url)
      return { ok: status < 300, status, json: async () => json }
    },
  })
  assert.equal(module.id, id)
  const plugin = module.factory(name => { assert.equal(name, 'react'); return react })
  plugin.apply({
    effect: callback => callback(),
    get: name => services[name] ?? (workspace && name === 'uiWorkspace' ? { openSession: sessionId => opened.push(sessionId) } : undefined),
    inject: (deps, fn) => { assert.deepEqual([...deps], ['sidebarRightTabs']); fn({ sidebarRightTabs: { register: tab => { reviewTab = tab } }, effect: f => f(), slots: { inject: (_slot, f) => f(), register: (options, body) => { slots.set(options.name, options); components.set(options.name, body) } } }) },
    locale: {
      register(ns, value) { assert.ok([id, `${id}-chat-approval`].includes(ns)); if (ns === id) messages = value },
      bind(ns) { assert.equal(ns, id); return key => messages[language][key] },
    },
    slots: {
      inject: (_slot, register) => register(),
      register(options, component) { slots.set(options.name, options); components.set(options.name, component); assert.equal(typeof component, 'function') },
    },
  })
  return { reviewTab, slots, components, messages, requests, opened, tick: () => [...timers.values()].forEach(fn => fn()), setLanguage: value => { language = value }, api: slots.get('main').inject().repositories }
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
  function walk(node, id, folded = false) {
    if (Array.isArray(node)) return node.forEach((v,i) => walk(v, `${id}.${i}`, folded))
    if (!node?.type || node.props.hidden) return
    if (typeof node.type === 'function') { path = `${id}:${node.type.name}`; index = 0; walk(node.type(node.props), path, folded); return }
    nodes.push({ ...node, folded }); node.props.children.forEach((child,i) => walk(child, `${id}.${i}`,
      folded || (node.type === 'details' && !node.props.open && child?.type !== 'summary')))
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
async function issueCard(overrides = {}, reply = () => ({}), services = {}, issuePage = (record, page) => ({json:{repo:entry.repo,page,pageCount:1,records:[record]}}), filtered = false, locale = 'en') {
  const ui = componentHost(), scope = { repo:entry.repo, number:3, revision:'11111111-1111-4111-8111-111111111111' }
  const review = { phase:'needs-decision', summary:'', reasons:[], target:'main', headSha:'a'.repeat(40), hasCommits:true,
    canRemote:true, canInstruct:true, canDiff:true, agentTest:'unknown', verification:'not-run', verificationSha:'', ...overrides }
  const record = { ...scope, review, phase:review.phase, title:'Example', author:'', reason:'', sessionId:`session-${scope.revision}`, issueUrl:'', updatedAt:null }
  const list = filtered ? {...snapshot,status:{enabled:true,phase:'running',error:'',startedAt:null,lastPollAt:null,intervalSec:120,
    repos:{[entry.repo]:{paused:false,counts:{major:0,held:1}}}}} : snapshot
  const m = mount((p, url) => p.action === 'list' ? {json:list} : p.action === 'issues'
    ? issuePage(record, p.page)
    : reply(p, url), true, ui.react, services)
  const t = (key, args = {}) => m.messages[locale][key].replace(/\{(\w+)\}/g, (_, name) => args[name])
  let nodes
  const render = async () => { nodes = await ui.render(m.components.get('main'), { ...m.slots.get('main').inject(), t }) }
  const buttons = label => nodes.filter(n => n.type === 'button' &&
    (n.props.children.flat(Infinity).includes(label) || n.props['aria-label'] === label)).map(n => n.props)
  const button = label => buttons(label)[0]
  const click = async (label, index = 0) => { const b = buttons(label)[index]; assert.ok(b && !b.disabled, label); b.onClick({}); await render() }
  const fields = () => nodes.filter(n => n.type === 'textarea').map(n => n.props)
  const field = () => fields()[0]
  await render(); await click(filtered ? `${t('sessionListTitle', {scope:t('scopeAll'),status:t('phaseHeld')})}: 1` : t('issueHistory'))
  return { scope, record, click, button, buttons, t, field, fields, render, requests:m.requests, async tick() { m.tick(); await render() },
    async type(note, index = 0) {
      const textarea = fields()[index]; assert.ok(textarea && !textarea.disabled && !textarea.readOnly, 'issue card must offer a writable input')
      textarea.onChange({ target:{value:note} }); await render()
    },
    submitButton: () => nodes.find(n => n.type === 'button' && n.props.type === 'submit')?.props,
    async send(repeat = false) { const form = nodes.find(n => n.type === 'form').props; form.onSubmit({preventDefault(){}}); if (repeat) form.onSubmit({preventDefault(){}}); await render() },
    visible: () => visibleText(nodes),
    message: role => nodes.filter(n => !role || n.props.role === role).flatMap(n => n.props.children.flat(Infinity)).filter(s => typeof s === 'string').join(' '),
  }
}

const visibleText = nodes => nodes.filter(n => n.type !== 'style' && !n.folded)
  .flatMap(n => n.props.children.flat(Infinity)).filter(s => typeof s === 'string').join(' ')

test('completed issue feedback offers only the local change request',async()=>{
  const card=await issueCard({phase:'done',canRequestChanges:true,canInstruct:false,canRemote:false,canDiff:false,hasCommits:false,headSha:''},undefined,{},
    (rec,page)=>({json:{repo:entry.repo,page,pageCount:1,records:[{...rec,pendingFeedback:2}]}}))
  assert.match(card.visible(),/New issue updates \(2\)/)
  await card.type('Check the reproduction')
  await card.send()
  assert.ok(card.requests.some(r=>r.action==='request-changes'))
})

// small/regression — technical questions belong to execution history, not the major review inbox.
test('a blocked investigation shows its reason without asking for a decision', async () => {
  const card = await issueCard({canInstruct:false, reasons:['Could not reproduce with the local archive.']}, undefined, {},
    (rec,page) => ({json:{repo:entry.repo,page,pageCount:1,records:[{...rec,attentionKind:'blocked'}]}}))
  assert.match(card.message(), /Could not reproduce/); assert.match(card.message(), /Blocked/)
  assert.doesNotMatch(card.message(), /Your decision|cannot accept instructions/)
})

test('a detected issue waiting for its DSH mode is visible and read-only', async () => {
  const page = dispatchWait => (record, number) => {
    const { review, ...queued } = record
    return {json:{repo:entry.repo,page:number,pageCount:1,records:[{...queued,phase:'queued',sessionId:'',dispatchWait}]}}
  }
  const card = await issueCard({}, undefined, {}, page('preset_unavailable'))
  assert.match(card.message(), /Waiting to start/)
  assert.ok(card.message().includes(card.t('preset_unavailable')))
  assert.equal(card.field(), undefined)
  const checking = await issueCard({}, undefined, {}, page('checking'))
  assert.match(checking.message(), /Waiting to start/)
  assert.ok(checking.message().includes('Checking whether the execution mode is ready'))
  const unknown = await issueCard({}, undefined, {}, page('private probe diagnostic'))
  assert.match(unknown.message(), /Waiting to start/)
  assert.ok(unknown.message().includes(unknown.t('probe_failed')))
  assert.doesNotMatch(unknown.message(), /private probe diagnostic/)
})

// small/regression — a first-dispatch Git outage needs no action from the issue author.
test('a temporary Git read failure tells the owner the issue will retry automatically', async () => {
  const card = await issueCard({}, undefined, {}, ({review, ...record}, page) => ({json:{repo:entry.repo,page,pageCount:1,
    records:[{...record,phase:'queued',sessionId:'',dispatchWait:'git_read_unavailable'}]}}))
  assert.ok(/Git.*retry automatically/i.test(card.message()), 'show the Git retry reason instead of a mode error')
  assert.equal(card.field(), undefined)
  assert.equal(card.button('Dispatch again'), undefined)
})

// small/spec — pending cards forward the complete owner instruction, not a classified command.
const accepted = ({ action, number }) => ({ json:{ok:true,action,number} })
const pins = {headSha:'a'.repeat(40),baseSha:'b'.repeat(40)}
const preview = {...pins,baseBranch:'main',branch:'fix/issue-3',commitsAhead:1,text:'+actual',truncated:false}

// small/spec — the live workflow card reports the current attempt, not a simulated history.
const workflow = (state, facts = {}) => ({ state, attempt:null, candidateSha:'', verification:'not-run', target:'main', mergedSha:'', approved:false, ...facts })
const issueProjection = fields => (rec,page) => ({json:{repo:entry.repo,page,pageCount:1,records:[{...rec,...fields}]}})
test('the issue explains a shared check failure and distinguishes a hypothesis from a decision', async () => {
  const card = await issueCard({canInstruct:false},undefined,{},issueProjection({workflowSummary:workflow('blocked'),
    recovery:{kind:'baseline-failed',check:'behavior',advice:'rule-mismatch'}}))
  assert.match(card.visible(),/behavior/)
  assert.match(card.visible(),/also failed on the original base/)
  assert.match(card.visible(),/Possible cause: outdated check/)
  assert.equal(card.button(card.t('approvePublishMerge')),undefined)
})
test('a verifying issue names the current attempt, candidate and target without claiming a merge', async () => {
  const card = await issueCard({}, undefined, {}, issueProjection({phase:'working',review:undefined,updatedAt:'missing time',
    workflowSummary:workflow('verifying',{attempt:2,candidateSha:pins.headSha,target:'main'})}))
  const text = card.visible()
  for (const fact of ['Verification','No decision needed now','Run 2','Candidate commit',pins.headSha.slice(0,12),
    'Independent verification','Not confirmed','main','Merge not confirmed']) assert.ok(text.includes(fact), fact)
  assert.doesNotMatch(text, /Run 1|Invalid Date|Approve publication|Passed|Merged commit/)
})

// small/spec — a refreshed card is a single snapshot; no old candidate, approval or receipt carries over.
test('the live issue replaces its run evidence as the next step changes', async () => {
  const stages = [
    ['queued','queued','Queued','No decision needed now'],
    ['working','working','Processing','No decision needed now'],
    ['needs-decision','review','Major change','Your decision is needed'],
    ['working','verifying','Verification','Approval recorded for this candidate'],
    ['failed','blocked','Technical blocker','Approval cannot bypass this blocker'],
    ['needs-decision','policy','Repository policy hold','Check the repository policy'],
    ['needs-decision','reconciling','Checking remote merge','Merge not confirmed'],
    ['needs-decision','unconfirmed','Not confirmed','Read-only'],
    ['done','merged','Merge confirmed','No decision needed now'],
    ['done','no-change','No change needed','No decision needed now'],
  ]
  let row
  const page = (record,p) => issueProjection(row)(record,p)
  const card = await issueCard({}, undefined, {}, page)
  for (const [phase,state,title,next] of stages) {
    const facts = ['verifying','blocked','merged'].includes(state) ? {candidateSha:pins.headSha,
      verification:state === 'blocked' ? 'failed' : 'passed',approved:state === 'verifying'} : {}
    row = {phase,review:undefined,workflowSummary:workflow(state,{...facts,...(state === 'merged' && {mergedSha:'c'.repeat(40)})})}
    await card.tick()
    for (const value of [title,next]) assert.ok(card.visible().includes(value), `${state}: ${value}`)
    assert.equal(card.visible().includes(pins.headSha.slice(0,12)), !!facts.candidateSha, state)
    assert.equal(card.visible().includes('Independent verification Passed'), facts.verification === 'passed', state)
    assert.equal(card.visible().includes('Independent verification Failed'), facts.verification === 'failed', state)
    assert.equal(card.visible().includes('Approval recorded for this candidate'), facts.approved === true, state)
    assert.equal(card.visible().includes('c'.repeat(12)), state === 'merged', state)
    assert.equal(card.button(card.t('approvePublishMerge')), undefined, 'a workflow summary never grants approval')
  }
})

// small/regression — the authority to act is not implied by the recorded stage (paused or stale rows stay read-only).
test('a paused major review names the local limit instead of calling for an unavailable decision', async () => {
  const card = await issueCard({phase:'awaiting-approval',hasCommits:false,headSha:'',canDiff:false,canInstruct:false,canRemote:false,unavailableReason:'stopped'},
    undefined,{},issueProjection({attentionKind:'major',workflowSummary:workflow('review')}))
  assert.match(card.visible(),/Major change\s*·\s*Read-only.*No local decision is available/)
  assert.match(card.visible(),/Monitoring is paused or stopped/)
  assert.doesNotMatch(card.visible(),/Your decision is needed|Approve publication and merge/)
  assert.doesNotMatch(card.message(),/Chronos test run Not run/, 'missing evidence is not proof of non-execution')
  assert.equal(card.field(),undefined)
})

// small/spec — issue-solver/v1 §6: the management card reviews local commits, not a remote preview or a session.
const solverReview = { ...pins, phase:'awaiting-approval', approvalStage:'publish', branch:'fix/issue-3',
  canInstruct:false, verification:'passed', verificationSha:pins.headSha }
const trustedClick = { nativeEvent:{isTrusted:true} }
test('the management card approves only the displayed stage without reading a diff', async () => {
  let stage = 'publish'
  const card = await issueCard(solverReview, p => {
    stage = p.action === 'approve-publish' ? 'merge' : null; return accepted(p)
  }, {}, (r,page) => ({json:{repo:entry.repo,page,pageCount:1,records:stage ? [{...r,sessionId:'',review:{...r.review,approvalStage:stage}}] : []}}))
  for (const [stage,label] of [['publish','approvePublish'],['merge','approveMerge']]) {
    assert.equal(card.field(), undefined); assert.equal(card.button(card.t('remoteView')),undefined)
    const approve = card.button(card.t(label)); assert.ok(approve && !approve.disabled)
    approve.onClick({nativeEvent:{isTrusted:false}}); assert.equal(card.requests.at(-1).action,'issues')
    approve.onClick(trustedClick); approve.onClick(trustedClick); await card.tick()
    assert.deepEqual(card.requests.filter(p=>p.action===`approve-${stage}`), [{action:`approve-${stage}`,...card.scope,...pins}])
  }
  assert.match(card.message('status'), /Decision submitted/)
  assert.ok(!card.requests.some(p => p.action.includes('diff')))
})

// Simple workflow [small/spec]: the new action is explicit and cannot be mistaken for a publication-only grant.
test('one local decision approves publishing and merging only the displayed major change', async () => {
  const card = await issueCard({...solverReview,approvalStage:'publish-merge'}, accepted)
  const label = 'Approve publication and merge', button = card.button(label)
  assert.ok(button && !button.disabled, label)
  assert.match(card.visible(), /publish.*merge.*main/i)
  assert.equal(card.button(card.t('approvePublish')), undefined)
  button.onClick(trustedClick); button.onClick(trustedClick); await card.tick()
  assert.deepEqual(card.requests.filter(p=>p.action.startsWith('approve-')), [{action:'approve-publish-merge',...card.scope,...pins}])
})

// small/regression — a valid old approval envelope cannot override a mismatched current snapshot.
test('simple approval stays pinned on refresh and still permits an explicitly requested policy review', async () => {
  const ready = {candidateSha:pins.headSha,verification:'passed'}
  let summary = workflow('review',ready)
  const card = await issueCard({...solverReview,approvalStage:'publish-merge'}, accepted, {}, (rec,p) => issueProjection({workflowSummary:summary})(rec,p))
  const label = card.t('approvePublishMerge'), old = card.button(label)
  assert.ok(old && !old.disabled)
  for (const invalid of [workflow('blocked',ready), workflow('review',{...ready,candidateSha:'c'.repeat(40)}),
    workflow('review',{...ready,verification:'not-run'}), workflow('review',{...ready,target:'stable'})]) {
    summary = invalid; await card.tick(); old.onClick(trustedClick)
    assert.equal(card.button(label), undefined, 'no approve button when evidence does not match')
    assert.ok(!card.requests.some(p=>p.action.startsWith('approve-')), 'the old click must not send')
  }
  summary = workflow('policy',ready); await card.tick()
  card.button(label).onClick(trustedClick); await card.tick()
  assert.deepEqual(card.requests.filter(p=>p.action.startsWith('approve-')), [{action:'approve-publish-merge',...card.scope,...pins}])
})

// small/spec — the owner decides on behavior; missing evidence never becomes an observed result.
const featureEvidence = { before:'Empty exports return an error.', after:'An empty report opens.', expected:'No rows should be created.', reason:'Choose how to handle an empty export.' }
test('a management review leads with the behavior change and keeps commit details optional', async () => {
  const card = await issueCard({...solverReview,functionalChange:featureEvidence})
  const text = card.visible()
  for (const fact of ['Functional change',`Before ${featureEvidence.before}`,`After (candidate) ${featureEvidence.after}`,
    `Why this needs your decision ${featureEvidence.reason}`, 'Technical details',card.t('approvePublish')]) assert.ok(text.includes(fact),fact)
  assert.doesNotMatch(text,/a{40}|b{40}|View local changes/)
  for (const value of [pins.headSha,pins.baseSha,card.t('viewDiff')]) assert.ok(card.message().includes(value))
})

test('a partial or older review distinguishes expected behavior from an observed change', async () => {
  const card = await issueCard({...solverReview,summary:'The run claims success.',reasons:['The export format would change.'],
    functionalChange:{before:' ',after:{text:'invalid value'},expected:featureEvidence.expected}})
  assert.match(card.visible(), /Before Previous behavior was not recorded\./)
  assert.ok(card.visible().includes(`Expected (not confirmed) ${featureEvidence.expected}`))
  assert.match(card.visible(), /Why this needs your decision The export format would change\./)
  assert.doesNotMatch(card.visible(), /After \(candidate\)|invalid value|The run claims success/)
  delete card.record.review.functionalChange; await card.tick()
  assert.match(card.visible(), /No outcome or expected behavior was recorded/)
  assert.ok(card.message().includes('The run claims success.'))
})

// small/regression — a remote exploration, earlier commit pair or failed read is not proof for a local decision.
test('a newly sealed review replaces a pinned remote preview; a changed base invalidates the local review', async () => {
  let local = false, baseSha = pins.baseSha
  const card = await issueCard({}, p => p.action === 'remote-diff' ? {json:{...preview,text:'+remote only'}} :
    p.action === 'diff' ? {json:{...pins,text:'+local only',truncated:false}} : accepted(p), {}, (r,page) =>
    ({json:{repo:entry.repo,page,pageCount:1,records:[local ? {...r,phase:solverReview.phase,review:{...r.review,...solverReview,baseSha}} : r]}}))
  await card.click(card.t('remoteView')); assert.match(card.message(), /remote only/)
  local = true; await card.tick(); assert.doesNotMatch(card.message(), /remote only|View remote changes/)
  await card.click(card.t('viewDiff')); const old = card.button(card.t('approvePublish')); assert.ok(!old.disabled)
  baseSha = 'c'.repeat(40); await card.tick(); old.onClick(trustedClick)
  assert.doesNotMatch(card.message(), /local only/); assert.ok(!card.requests.some(p=>p.action.startsWith('approve-')))
  await card.click(card.t('viewDiff')); assert.match(card.message('alert'), /Could not read|no longer current/)
  const current = card.button(card.t('approvePublish')); assert.ok(!current.disabled)
  current.onClick(trustedClick); await card.tick()
  assert.deepEqual(card.requests.filter(p=>p.action==='approve-publish'), [{action:'approve-publish',...card.scope,...pins,baseSha}])
})

test('a refused or uncertain approval is never replayed; accepted-but-not-refreshed stays distinct', async () => {
  for (const [reply,status] of [[{status:409},'reviewStale'],[{json:{ok:true,action:'approve-merge',number:3}},'reviewUncertain'],[accepted({action:'approve-publish',number:3}),'acceptedNotRefreshed']]) {
    let clicked = false
    const card = await issueCard(solverReview, p => {
      if (p.action === 'diff') return {json:{...pins,text:'+local',truncated:false}}
      clicked = true; return reply
    }, {}, (r,page) => clicked && status==='acceptedNotRefreshed' ? {status:503} : {json:{repo:entry.repo,page,pageCount:1,records:[r]}})
    await card.click(card.t('viewDiff')); const old = card.button(card.t('approvePublish')); old.onClick(trustedClick); await card.tick()
    assert.ok(card.message().includes(card.t(status))); assert.ok(card.button(card.t('approvePublish'))?.disabled ?? true)
    old.onClick(trustedClick); await card.tick(); assert.equal(card.requests.filter(p=>p.action==='approve-publish').length,1)
  }
})

test('sealed solver feedback requests changes or answers a question without approving either stage', async () => {
  for (const phase of ['awaiting-approval','needs-decision','failed']) {
    const card = await issueCard({...solverReview,phase,approvalStage:phase==='awaiting-approval' ? 'publish' : undefined,
      canDiff:phase!=='failed',canRemote:false,canRequestChanges:true},accepted,{},(r,page) => ({json:{repo:entry.repo,page,pageCount:1,
        records:[{...r,solverWait:phase==='needs-decision' ? 'needs-input' : undefined}]}}))
    const note = 'Please cover the empty case.'; assert.match(card.message(), /may edit the worktree.*does not approve pushing or merging the current candidate/)
    await card.type(note); assert.ok(card.button(card.t(phase==='needs-decision' ? 'sendAnswer' : 'sendChanges'))); assert.equal(card.button(card.t('sendInstructions')),undefined)
    await card.send(true); assert.deepEqual(card.requests.slice(2), [{action:'request-changes',...card.scope,note},{action:'issues',repo:entry.repo,page:1}])
    assert.ok(card.message('status').includes(card.t('changesSent')))
  }
})

test('a queued answer shows the queue status, not a stale-action error', async () => {
  let queued = false
  const card = await issueCard({...solverReview, phase:'needs-decision', approvalStage:undefined,
    canDiff:false, canRemote:false, canRequestChanges:true}, p => {
    queued = true; return { json:{...accepted(p).json, queued:true} }
  }, {}, (r,page) => ({json:{repo:entry.repo,page,pageCount:1,records:[queued
    ? {...r, phase:'queued', review:undefined} : {...r, solverWait:'needs-input'}]}}))
  await card.type('Refresh after restore.'); await card.send(true)
  assert.ok(card.visible().includes(card.t('phaseQueued')))
  assert.ok(card.message('status').includes(card.t('changesQueued')))
  assert.equal(card.field(), undefined)
})

// small/spec — missing evidence or authority must not create a decision from the phase name.
test('read-only records do not offer publication, merge, or directions to approve elsewhere', async () => {
  for (const review of [{approvalStage:undefined},{approvalStage:'other'},{baseSha:'HEAD'},{baseSha:pins.headSha},{branch:'fix/issue-4'},
    {verification:'not-run',verificationSha:''},{remoteCandidate:true,canDiff:false},{canDiff:false}]) {
    const card = await issueCard({...solverReview,...review},undefined,{},(r,page)=>({json:{repo:entry.repo,page,pageCount:1,
      records:[{...r,issueUrl:'https://github.com/acme/example/issues/3'}]}}))
    assert.ok(!card.button(card.t('approvePublish')) && !card.button(card.t('approveMerge')) && !card.field())
    assert.ok(card.message().includes(card.t('noLocalDecision'))); assert.doesNotMatch(card.message(), /GitHub issue for the recorded approval|retry command/)
  }
})

// small/spec — an unavailable action is not evidence of a merge or authority to act.
test('read-only management reviews explain the reported obstacle without granting a decision', async () => {
  for (const [reason,hint] of [['starting',/starting/i],['stopped',/paused or stopped/i],['error',/watcher failed/i],
    ['handover',/previous watcher/i],['stale',/match.*current/i],['private diagnostic',/record gives no reason.*may/i]]) {
    const card = await issueCard({...solverReview,approvalStage:undefined,canRemote:false,canDiff:false,unavailableReason:reason})
    assert.match(card.visible(), /Functional change/); assert.match(card.visible(),hint); assert.doesNotMatch(card.visible(),/private diagnostic/)
    assert.equal(card.field(),undefined); assert.equal(card.button(card.t('approvePublish')),undefined)
  }
})
test('a stale record without a matching review explains why it is read-only', async () => {
  const card = await issueCard(solverReview,undefined,{},({review,...record},page)=>({json:{repo:entry.repo,page,pageCount:1,
    records:[{...record,unavailableReason:'stale'}]}}))
  assert.match(card.visible(),/Functional change.*No outcome or expected behavior was recorded/)
  assert.match(card.visible(),/may no longer match the current version/); assert.equal(card.button(card.t('approvePublish')),undefined)
})

test('a completed CLI revision still shows its recorded outcome while waiting for owner instructions', async () => {
  const card = await issueCard({functionalChange:featureEvidence,canRemote:false}, undefined, {}, (r,page) => ({json:{repo:entry.repo,page,pageCount:1,records:[{...r,attentionKind:'blocked'}]}}))
  assert.match(card.visible(), /After \(candidate\) An empty report opens/)
  assert.ok(card.field()); assert.equal(card.button(card.t('approveMerge')),undefined)
})

test('the read-only workspace review shows the expected change and watcher reason in Chinese', async () => {
  const ui = componentHost(), row = {...solverReview,approvalStage:undefined,attentionKind:'policy',repo:entry.repo,number:3,title:'导出空表',
    functionalChange:{before:'提示文件无效。',expected:'可以打开空表。'},unavailableReason:'starting',summary:'旧处理报告，不能视为结果。'}
  const m = mount(()=>({json:{tracked:true,active:[],pending:[row],merged:[]}}),true,ui.react)
  const slot = 'sidebar.right.pane.tab', {reviews} = m.slots.get(slot).inject('ordinary')
  const text = visibleText(await ui.render(m.components.get(slot), { reviews,t:key=>m.messages.zh[key] }))
  for (const value of ['功能变动','之前 提示文件无效。','预期（尚未确认） 可以打开空表。','为何要我决定','仓库策略','监听器正在启动']) assert.ok(text.includes(value),value)
  assert.doesNotMatch(text,/旧处理报告|准许合入目标分支|仅准许推送修复分支|a{40}/)
})

const redispatchPage = (record, page, flag) => {
  const { review, ...unstarted } = record
  return {json:{repo:entry.repo,page,pageCount:1,records:[{...unstarted,sessionId:'',canRedispatch:flag}]}}
}

test('an unstarted issue offers redispatch, not approval; a double click sends one pinned action', async () => {
  let started = false
  const card = await issueCard({}, request => { started = true; return accepted(request) }, {},
    (record,page) => redispatchPage(record,page,started ? undefined : true))
  const button = card.button('Dispatch again')
  assert.ok(button && !button.disabled)
  assert.match(card.message(), /does not approve a merge/)
  assert.equal(card.field(),undefined)
  button.onClick({}); button.onClick({}); await card.render()
  assert.deepEqual(card.requests.slice(2), [{action:'redispatch',...card.scope},{action:'issues',repo:entry.repo,page:1}])
  assert.match(card.message('status'), /Dispatch accepted/)
  assert.equal(card.button('Dispatch again'),undefined)
})

test('a blocked native run offers one revision-pinned reset without approval', async () => {
  let started = false
  const card = await issueCard({canRequestChanges:true,canInstruct:false,canRemote:false,canDiff:false,hasCommits:false,headSha:''},
    request => { started = true; return accepted(request) }, {}, (record,page) => ({
      json:{repo:entry.repo,page,pageCount:1,records:started ? [] : [{...record,canResetRerun:true}]},
    }))
  const button = card.button('Reset and rerun')
  assert.ok(button && !button.disabled)
  assert.match(card.message(), /latest target branch/)
  assert.equal(card.field(),undefined)
  button.onClick({}); button.onClick({}); await card.render()
  assert.deepEqual(card.requests.slice(2),[{action:'reset-rerun',...card.scope},{action:'issues',repo:entry.repo,page:1}])
  assert.match(card.message('status'),/Reset accepted/)
})

// Manual recovery: re-running a failed version is not a request to modify or approve a candidate.
test('a manual retry sends only the failed revision even when a reset is also available', async () => {
  const review = {phase:'failed',canRetryFailed:true,canRequestChanges:true,canInstruct:false,canRemote:false,canDiff:false,hasCommits:false,headSha:''}
  const card = await issueCard(review, req => accepted(req), {}, (rec,page) => ({json:{repo:entry.repo,page,pageCount:1,records:[{...rec,canResetRerun:true}]}}))
  assert.ok(card.button(card.t('resetRerun')))
  await card.click(card.t('rerunFailed'))
  assert.deepEqual(card.requests.slice(2), [{action:'retry-failed',...card.scope},{action:'issues',repo:entry.repo,page:1}])
  const blocked = await issueCard({...review,canRetryFailed:undefined})
  assert.equal(blocked.button(blocked.t('rerunFailed')),undefined)
})

test('an unconfirmed redispatch is not resent until the owner refreshes', async () => {
  const card = await issueCard({}, ({number}) => ({json:{ok:true,action:'instruction',number}}), {},
    (record,page) => redispatchPage(record,page,true))
  await card.click('Dispatch again')
  assert.match(card.message('alert'), /Refresh before trying again/)
  assert.equal(card.button('Dispatch again').disabled,true)
  await card.click(card.t('refresh'))
  assert.equal(card.button('Dispatch again').disabled,false)
  assert.doesNotMatch(card.message(), /Refresh before trying again/)
  assert.equal(card.requests.filter(p => p.action === 'redispatch').length,1)
})

test('redispatch from the blocked filter keeps confirmation when the card leaves the list', async () => {
  const phases = ['awaiting-approval','needs-decision','failed']; let started = false
  const card = await issueCard({}, request => { started = true; return accepted(request) }, {}, (record,page) => {
    const { json } = redispatchPage(record,page,true)
    return {json:{...json,repo:null,phases,attention:'held',records:started ? [] : json.records.map(r=>({...r,attentionKind:'blocked'}))}}
  }, true)
  await card.click('Dispatch again')
  assert.match(card.message('status'), /Dispatch accepted/)
  assert.equal(card.button('Dispatch again'),undefined)
  assert.deepEqual(card.requests.slice(-2),[{action:'redispatch',...card.scope},{action:'issues',repo:null,phases,attention:'held',page:1}])
})

for (const [action,label,locale,badge,receipt,wait,destination] of [
  ['redispatch','Dispatch again','en','Queued',/Dispatch queued/,/Waiting for this repository to become free/,/In progress/],
  ['reset-rerun','重置并重跑','zh','排队中',/重置重跑已排队/,/等待本仓库空闲/,/进行中/],
]) test(`a queued ${action} stays confirmed after refresh fails and the issue leaves the blocked filter`, async () => {
  let submitted = false, failedRead = false
  const card = await issueCard({}, request => {
    submitted = true
    return {json:{...accepted(request).json,queued:true}}
  }, {}, (record,page) => {
    const {json} = redispatchPage(record,page,action === 'redispatch' ? true : undefined)
    if (submitted && !failedRead) { failedRead = true; return {status:503} }
    return {json:{...json,repo:null,phases:['awaiting-approval','needs-decision','failed'],attention:'held',
      records:submitted ? [] : json.records.map(row => ({...row,attentionKind:'blocked',canResetRerun:action === 'reset-rerun'}))}}
  }, true, locale)
  assert.match(card.visible(), locale === 'en' ? /request queues/ : /请求会排队/)
  await card.click(label)
  assert.match(card.message('status'), receipt)
  assert.ok(card.message('status').includes(card.t('queuedNotRefreshed')))
  assert.equal(card.button(label).disabled, true)
  await card.click(card.t('refresh'))
  assert.match(card.message('status'), /acme\/example#3/)
  assert.match(card.message('status'), receipt)
  assert.match(card.message('status'), destination)
  assert.equal(card.button(label), undefined)
  assert.equal(card.requests.filter(p => p.action === action).length, 1)

  // Opening the list again has no local receipt; only the persisted status is available.
  const reopened = await issueCard({}, undefined, {}, (record,page) => {
    const {review,...row} = record
    return {json:{repo:entry.repo,page,pageCount:1,records:[{...row,phase:'queued',queuedDispatchAction:action}]}}
  }, false, locale)
  assert.ok(reopened.visible().includes(badge))
  assert.match(reopened.visible(), wait)
  assert.equal(reopened.button(label), undefined)
})

test('a queue receipt stops describing a wait once the card shows a newer outcome', async () => {
  let next
  const card = await issueCard({}, request => {
    next = 'queued'
    return {json:{...accepted(request).json,queued:true}}
  }, {}, (record,page) => {
    const {json} = redispatchPage(record,page,true), [row] = json.records
    return {json:{...json,records:[next ? {...row,canRedispatch:undefined,phase:next,
      ...(next === 'queued' ? {queuedDispatchAction:'redispatch'} : {attentionKind:'blocked',reason:'Repository settings changed.'})} : row]}}
  })
  await card.click('Dispatch again')
  assert.match(card.visible(), /Queued.*Waiting for this repository to become free/)
  next = 'needs-decision'; await card.click(card.t('refresh'))
  assert.match(card.visible(), /Blocked.*Repository settings changed/)
  assert.doesNotMatch(card.visible(), /Dispatch queued|Waiting for this repository to become free/)
})

// small/regression — owners reported that one action locks the entire blocked/held list.
test('a pending redispatch leaves other blocked issues and navigation usable', async () => {
  const phases = ['awaiting-approval','needs-decision','failed']
  let finishFirst
  const first = new Promise(resolve => { finishFirst = resolve }) // Fake a slow owner API response for issue #3.
  const card = await issueCard({}, request => request.number === 3 ? first : accepted(request), {}, (record, page) => {
    const {json} = redispatchPage(record, page, true)
    const [row] = json.records
    return {json:{...json,repo:null,phases,attention:'held',records:[
      {...row,attentionKind:'blocked'}, {...row,number:4,title:'Another issue',attentionKind:'blocked'},
    ]}}
  }, true)
  await card.click('Dispatch again')
  assert.equal(card.button(card.t('refresh')).disabled, false, 'list controls must stay usable')
  assert.equal(card.button('Dispatch again').disabled, true, 'the pending issue cannot be submitted twice')
  assert.match(card.message('status'), /#3.*(dispatch|sending)/i, 'show which issue is being processed')
  const other = card.buttons('Dispatch again')[1]
  assert.ok(other && !other.disabled, 'another issue must stay actionable')
  other.onClick({}); await card.render()
  assert.deepEqual(card.requests.filter(p => p.action === 'redispatch').map(p => p.number), [3,4])
  assert.match(card.message('status'), /#3.*(dispatch|sending)/i, 'finishing #4 must not clear the pending status for #3')
  finishFirst(accepted({action:'redispatch',number:3})); await card.tick()
  assert.equal(card.buttons('Dispatch again')[0].disabled, false)
})

// small/regression — the held filter can list identical issue numbers from different repositories.
test('a failed submission leaves another repository’s draft and session preview usable', async () => {
  const otherRepo = 'acme/other', phases = ['awaiting-approval','needs-decision','failed']
  let failFirst
  const first = new Promise(resolve => { failFirst = resolve }) // Fake a pending response from the local-owner endpoint.
  const card = await issueCard({canRemote:false}, p => p.action === undefined
    ? {json:{...p,sessionId:card.record.sessionId,partial:false,messages:[{role:'assistant',text:`History for ${p.repo}`}]}}
    : p.repo === entry.repo ? first : accepted(p), {}, (record,page) => ({json:{repo:null,phases,attention:'held',page,pageCount:1,records:[
      {...record,attentionKind:'policy'}, {...record,repo:otherRepo,title:'Other issue',attentionKind:'policy'},
    ]}}), true)
  await card.type('First draft'); await card.type('Other draft', 1)
  await card.click(card.t('previewSession')); await card.click(card.t('previewSession'))
  assert.match(card.visible(), /History for acme\/example/)
  assert.match(card.visible(), /History for acme\/other/)
  const descriptions = card.buttons(card.t('openSession')).map(button => button['aria-describedby'])
  assert.equal(new Set(descriptions).size, 2)
  await card.send()
  assert.equal(card.field().disabled, true)
  assert.equal(card.fields()[1].disabled, false)
  failFirst({status:409}); await card.render()
  assert.match(card.message('alert'), /acme\/example#3.*Action not accepted/)
  await card.type('Other draft edited', 1)
  assert.deepEqual(card.fields().map(field => field.value), ['First draft','Other draft edited'])
  assert.equal(card.buttons(card.t('sendInstructions'))[0].disabled, true)
  assert.equal(card.buttons(card.t('sendInstructions'))[1].disabled, false)
})

// small/regression — post-action reconciliation must not override the owner's page selection.
test('a redispatch receipt stays visible when its owner pages away before acceptance', async () => {
  const phases = ['awaiting-approval','needs-decision','failed']
  let finish, finishPage
  const write = new Promise(resolve => { finish = resolve }) // Fake the delayed dispatch receipt.
  const pageReply = new Promise(resolve => { finishPage = resolve }) // Hold the owner's new page request open.
  const card = await issueCard({}, () => write, {}, (record,page) => {
    const {json} = redispatchPage(record,page,true)
    return page === 2 ? pageReply : {json:{...json,repo:null,phases,attention:'held',pageCount:2,records:json.records.map(r=>({...r,attentionKind:'blocked'}))}}
  }, true)
  await card.click(card.t('redispatch')); await card.click(card.t('next'))
  finish(accepted({action:'redispatch',number:3})); await card.render()
  finishPage({json:{repo:null,phases,attention:'held',page:2,pageCount:2,records:[]}}); await card.render()
  assert.match(card.message('status'), /acme\/example#3.*Dispatch accepted/)
  assert.deepEqual(card.requests.filter(p => p.action === 'issues').map(p => p.page), [1,2,2])
  assert.equal(card.button(card.t('redispatch')), undefined)
})

// small/regression — superseding a slow list refresh must not hide another issue's receipt.
test('a failed refresh reports every accepted redispatch that it could not reconcile', async () => {
  const phases = ['awaiting-approval','needs-decision','failed']
  let finishRead, reads = 0
  const slowRead = new Promise(resolve => { finishRead = resolve }) // Fake a list response that arrives after a newer refresh.
  const card = await issueCard({}, accepted, {}, (record,page) => {
    if (++reads === 2) return slowRead
    if (reads === 3) return {status:503}
    const {json} = redispatchPage(record,page,true)
    const [row] = json.records
    return {json:{...json,repo:null,phases,attention:'held',records:[
      {...row,attentionKind:'blocked'}, {...row,number:4,attentionKind:'blocked'},
    ]}}
  }, true)
  await card.click(card.t('redispatch'))
  await card.click(card.t('redispatch'), 1)
  finishRead({status:503}); await card.render()
  const receipts = card.message('status')
  for (const number of [3, 4]) assert.ok(receipts.includes(`acme/example#${number} — ${card.t('acceptedNotRefreshed')}`))
  assert.ok(card.buttons(card.t('redispatch')).every(button => button.disabled))
  await card.click(card.t('refresh'))
  assert.ok(card.buttons(card.t('redispatch')).every(button => !button.disabled))
})

test('one Send forwards the entire instruction once; acceptance is not a merge receipt', async () => {
  for (const [phase, note] of [['awaiting-approval','  测试通过才合入。\n失败请修复，保留旧 API。  '], ['needs-decision','approve'], ['failed','Do not merge. Retry with the original input.']]) {
    const card = await issueCard({phase, canRemote:phase !== 'failed',canDiff:phase !== 'failed'}, accepted)
    assert.equal(card.submitButton().disabled,true)
    await card.type(note); assert.ok(card.button(card.t('sendInstructions')))
    await card.send(true)
    assert.deepEqual(card.requests.slice(2), [{action:'instruction',...card.scope,note}, {action:'issues',repo:entry.repo,page:1}])
    assert.ok(card.message('status').includes(card.t('submitted'))); assert.doesNotMatch(card.message('status'), /Merged into/)
  }
})

test('issue history distinguishes a repository CI waiver from the pinned local verification', async () => {
  const card = await issueCard({ canInstruct:false, verification:'passed', verificationSha:pins.headSha })
  const localResult = `Chronos test run Passed · ${pins.headSha}`
  assert.ok(card.message().includes(localResult)); assert.doesNotMatch(card.message(), /Not required by the repository policy/)
  card.record.solverCiStatus = 'not-required'; await card.tick()
  assert.ok(card.message().includes(localResult)); assert.match(card.message(), /GitHub CI Not required by the repository policy/)
  assert.doesNotMatch(card.message(), /GitHub CI Passed/)
})

test('an issue without instruction capability remains read-only even when a preview is available', async () => {
  const card = await issueCard({canInstruct:false}, accepted)
  assert.ok(card.button(card.t('remoteView'))); assert.equal(card.field(),undefined); assert.equal(card.submitButton(),undefined)
})

// small / regression — switching modes must explain the previous watcher's drain without granting a write.
test('a waiting issue page explains handover and silently restores the original editor when eligible', async () => {
  let phase = 'waiting'
  const card = await issueCard({ canInstruct:false, canDiff:false, canRemote:false, agentTest:'failed' }, undefined, {}, record => phase === 'unavailable'
    ? {status:503}
    : {json:{repo:entry.repo,page:1,pageCount:1,records:[record],...(phase === 'waiting' && {watcherWaitingForPrevious:true})}})
  assert.match(card.message('status'), /Waiting for the previous watcher/)
  assert.equal(card.field(), undefined)
  phase = 'unavailable'; await card.tick()
  assert.equal(card.field(), undefined)
  phase = 'ready'; card.record.review.canInstruct = true
  await card.tick()
  assert.doesNotMatch(card.message('status'), /Waiting for the previous watcher/)
  assert.equal(card.field()?.disabled, false)
  assert.deepEqual(card.requests.map(p => p.action), ['list', 'issues', 'issues', 'issues'])
})

// small / spec — viewing the original exchange uses only the owner history read, not native navigation.
test('opening and reopening the issue session preview never opens or refreshes the native workspace', async () => {
  const attempts = []; let refreshes = 0, card
  card = await issueCard({ canInstruct:false }, () => ({ json:{ ...card.scope, sessionId:card.record.sessionId,
    messages:[{ role:'user', text:'Original question' }, { role:'assistant', text:'Original answer <script>' }], partial:true } }), {
    uiWorkspace: { openSession(id) { attempts.push(id) } }, sessions: { refresh() { refreshes++ } },
  })
  assert.equal(card.button('Open interactive session'), undefined)
  await card.click('View session history (read-only)')
  assert.match(card.message(), /Original question.*Original answer <script>/s)
  assert.match(card.message(), /Showing recent text only/)
  assert.ok(card.button('Open interactive session'))
  assert.equal(card.button('Open interactive session').className, undefined, 'the session link is a regular button')
  assert.match(card.message(), /keep write access.*block Chronos/)
  await card.click('Hide session history'); assert.doesNotMatch(card.message(), /Original answer/)
  await card.click('View session history (read-only)')
  assert.deepEqual(card.requests.slice(2), [card.scope, card.scope]); assert.deepEqual(attempts, []); assert.equal(refreshes, 0)
})

test('opening an interactive session cannot discard an unsent review draft', async () => {
  const attempts = [], note = 'Keep the draft', card = await issueCard({}, () => ({status:503}), {
    uiWorkspace: { openSession(id) { attempts.push(id) } },
  })
  await card.click(card.t('previewSession')); await card.type(note)
  assert.equal(card.button(card.t('openSession')).disabled, true)
  assert.equal(card.field().value, note); assert.deepEqual(attempts, [])
})

test('a stale history preview shows failure without opening the native session', async () => {
  const attempts = [], card = await issueCard({}, () => ({status:409}), {
    uiWorkspace: { openSession(id) { attempts.push(id) } },
  })
  await card.click(card.t('previewSession'))
  assert.match(card.message('alert'), /could not verify the linked session/)
  assert.equal(card.button(card.t('openSession')), undefined); assert.deepEqual(attempts, [])
})

// small / regression — CLI-created sessions may be missing from the Client's cached list.
for (const found of [true, false]) test(`Open session refreshes an unknown ID once; ${found ? 'opens the original session' : 'shows an error if still missing'}`, async () => {
  const attempts = []; let refreshes = 0
  const card = await issueCard({}, () => ({status:503}), {
    uiWorkspace: { openSession(id) { attempts.push(id); if (!found || !refreshes) throw new Error('Session unavailable') } },
    sessions: { list: { getSnapshot: () => ({byId:{}}) }, async refresh() { refreshes++ } },
  })
  await card.click(card.t('previewSession'))
  assert.match(card.message('alert'), /Could not read the original session history/)
  assert.deepEqual(attempts, []); assert.equal(refreshes, 0)
  await card.click(card.t('openSession'))
  assert.deepEqual(attempts, [card.record.sessionId, card.record.sessionId]); assert.equal(refreshes, 1)
  assert.equal(card.message('alert').includes('Could not open the original session'), !found)
  assert.deepEqual(card.requests.map(p => p.action), ['list', 'issues', undefined])
})

// small / regression — a later page selection takes priority over a pending session lookup.
test('paging cancels an Open session waiting for a catalog refresh', async () => {
  let finishRefresh
  const refresh = new Promise(resolve => { finishRefresh = resolve })
  const attempts = []
  const card = await issueCard({}, () => ({status:503}), {
    uiWorkspace: { openSession(id) { attempts.push(id); if (attempts.length === 1) throw new Error('Session unavailable') } },
    sessions: { list: { getSnapshot: () => ({byId:{}}) }, refresh: () => refresh },
  }, (record, page) => ({json:{repo:entry.repo,page,pageCount:2,records:page === 1 ? [record] : []}}))
  await card.click(card.t('previewSession'))
  await card.click(card.t('openSession'))
  await card.click(card.t('next'))
  finishRefresh(); await refresh
  await new Promise(setImmediate)
  assert.deepEqual(attempts, [card.record.sessionId])
})

test('viewing or collapsing a remote diff never submits; Send pins the pair the owner saw', async () => {
  const note = '先核对基线，再决定。', card = await issueCard({phase:'awaiting-approval',functionalChange:featureEvidence}, p => p.action === 'remote-diff' ? {json:preview} : accepted(p))
  assert.ok(card.visible().includes(featureEvidence.after))
  await card.type(note); await card.click(card.t('remoteView'))
  assert.ok(!card.visible().includes(featureEvidence.after), 'the remote preview cannot inherit a local functional claim')
  assert.equal(card.field().value,note); await card.click(card.t('remoteClose'))
  assert.deepEqual(card.requests.map(p => p.action), ['list','issues','remote-diff'])
  await card.send(true)
  assert.deepEqual(card.requests.slice(3), [{action:'instruction',...card.scope,note,...pins}, {action:'issues',repo:entry.repo,page:1}])
})

test('a resumable failed issue with no prior local head can review remote changes and send only its displayed tips', async () => {
  const note = '核实这次修改后再继续。', card = await issueCard({phase:'failed', headSha:'', hasCommits:false, canDiff:false}, p => p.action === 'remote-diff' ? {json:preview} : accepted(p))
  await card.click(card.t('remoteView')); await card.type(note); await card.send()
  assert.deepEqual(card.requests.find(p=>p.action==='instruction'), {action:'instruction',...card.scope,note,...pins})
})

test('an explicitly empty first remote lookup can return to the local review without inventing a pin', async () => {
  const card = await issueCard({}, p => p.action === 'remote-diff' ? {status:409,json:{code:'REMOTE_NO_CANDIDATE'}} : accepted(p))
  await card.type('Work on the recorded revision'); await card.click(card.t('remoteView'))
  assert.equal(card.submitButton().disabled,true); await card.click(card.t('returnLocal'))
  await card.send(); assert.deepEqual(card.requests.find(p=>p.action==='instruction'),{action:'instruction',...card.scope,note:'Work on the recorded revision'})
})

test('failure to reload a displayed pin never falls back to an unpinned instruction', async () => {
  let looked = false
  const card = await issueCard({}, p => { if (p.action !== 'remote-diff') return accepted(p)
    if (looked) return {status:409,json:{code:'REMOTE_NO_CANDIDATE'}}
    looked = true; return {json:preview} })
  await card.type('Only these commits'); await card.click(card.t('remoteView')); await card.click(card.t('remoteReload'))
  assert.equal(card.submitButton().disabled,true); assert.ok(!card.button(card.t('returnLocal')))
  await card.send(); assert.deepEqual(card.requests.map(p=>p.action),['list','issues','remote-diff','remote-diff'])
})

test('an unconfirmed submission retains its full draft and waits for a refresh instead of replaying', async () => {
  for (const [reply, key] of [[{status:403}, 'localOnly'], [{status:409}, 'reviewStale'], [{status:503}, 'reviewUncertain'],
    [{status:409,json:{code:'CHRONOS_SESSION_IN_USE'}}, 'reviewSessionInUse'],
    ...[{action:'approve'}, {number:2}, {ok:false}].map(fields => [{json:{ok:true,action:'instruction',number:3,...fields}}, 'reviewUncertain'])]) {
    const card = await issueCard({}, () => reply), note = '  暂不合入。\n再检查一次。  '
    await card.type(note); await card.send(); assert.ok(card.message('alert').includes(card.t(key)), JSON.stringify(reply))
    assert.equal(card.field().value,note); assert.equal(card.submitButton().disabled,true)
    await card.send(); await card.click(card.t('refresh')); assert.equal(card.field().value,note)
    assert.deepEqual(card.requests.map(p => p.action), ['list','issues','instruction','issues'])
  }
})

test('an occupied session keeps the pinned draft ready to retry when the review is unchanged', async () => {
  const note = 'Inspect only the displayed tips'
  const card = await issueCard({}, p => p.action === 'remote-diff' ? { json: preview } : { status: 409, json: { code: 'CHRONOS_SESSION_IN_USE' } })
  await card.type(note); await card.click(card.t('remoteView')); await card.send()
  assert.ok(card.message('alert').includes(card.t('reviewSessionInUse')))
  assert.ok(!card.message('alert').includes(card.t('remoteChanged')))
  await card.click(card.t('refresh')); assert.equal(card.field().value, note); assert.equal(card.submitButton().disabled, false)
  await card.send(); assert.deepEqual(card.requests.filter(p => p.action === 'instruction'), Array(2).fill({action:'instruction', ...card.scope, note, ...pins}))
})

test('a replacement review keeps the prior pinned draft available only to copy', async () => {
  const card = await issueCard({}, p => p.action === 'remote-diff' ? {json:preview} : {status:409})
  const note = 'Inspect only the displayed tips'
  await card.type(note); await card.click(card.t('remoteView')); await card.send()
  card.record.revision = '22222222-2222-4222-8222-222222222222'; card.record.review.canRemote = false
  await card.click(card.t('refresh'))
  assert.equal(card.field().value,'')
  assert.equal(card.fields().find(field => field.readOnly)?.value,note)
  assert.equal(card.submitButton().disabled,true)
  await card.send(); assert.equal(card.requests.filter(p=>p.action==='instruction').length,1)
})

// small/regression — background polling must not detach remote pins during a temporary capability change.
test('a retained remote draft requires a fresh preview after a read-only poll', async () => {
  const card = await issueCard({}, p => p.action === 'remote-diff' ? {json:preview} : accepted(p))
  const note = 'Inspect only the displayed tips'
  await card.type(note); await card.click(card.t('remoteView'))
  card.record.review.canRemote = card.record.review.canInstruct = false; await card.tick()
  assert.equal(card.field().readOnly, true)
  card.record.review.canRemote = card.record.review.canInstruct = true; await card.tick()
  assert.equal(card.field().value,note); assert.equal(card.submitButton().disabled,true)
  await card.send(); assert.equal(card.requests.filter(p=>p.action==='instruction').length,0)
  await card.click(card.t('remoteReload')); await card.send()
  assert.deepEqual(card.requests.filter(p=>p.action==='instruction'), [{action:'instruction',...card.scope,note,...pins}])
})

test('a refreshed read-only issue keeps rejected instructions available to copy without another send', async () => {
  const card = await issueCard({}, () => ({status:409})), note = '  请勿合入。\n核对原始数据。  '
  await card.type(note); await card.send(); card.record.review.canInstruct = false
  await card.click(card.t('refresh')); assert.equal(card.field().value,note); assert.equal(card.field().readOnly,true)
  assert.equal(card.submitButton(),undefined); assert.deepEqual(card.requests.map(p=>p.action),['list','issues','instruction','issues'])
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
  const { slots, reviewTab, requests } = mount(payload => ({ json: payload.action === 'list' ? { tracked: true, active: [{ number: 17, phase: 'working' }], pending: [], merged: [] } : { ok: true, action:payload.action, number:payload.number } }))
  const seat = slots.get('sidebar.right.pane.tab'); assert.equal(seat.key, reviewTab.id); assert.ok(reviewTab.guide[0].title())
  const { reviews } = seat.inject('session-two'); assert.equal((await reviews.list()).active[0].phase, 'working'); await reviews.instruct({ number: 17, repo: 'owner/app', revision: 'review-4', path: '/foreign' }, 'add a test')
  assert.deepEqual(requests, [{ sessionId: 'session-two', action: 'list' }, { sessionId: 'session-two', repo: 'owner/app', number: 17, revision: 'review-4', action: 'instruction', note: 'add a test' }])
})

// small/spec — the workspace tab uses the same evidence cards, including the distinct no-change terminal group.
test('the workspace tab distinguishes active work, technical holds, confirmed merges and completed investigations', async () => {
  const ui = componentHost(), base = {repo:entry.repo,title:'示例'}, merged = workflow('merged',{candidateSha:pins.headSha,mergedSha:pins.baseSha})
  const m = mount(() => ({json:{tracked:true,active:[{...base,number:1,phase:'working',workflowSummary:workflow('working')}],
    pending:[{...base,number:2,phase:'failed',attentionKind:'blocked',verification:'not-run',workflowSummary:workflow('blocked')}],
    merged:[{...base,number:3,trigger:'auto',at:null,sha:pins.baseSha,target:'main',workflowSummary:merged}],
    completed:[{...base,number:4,phase:'done',summary:'现有实现符合要求。',workflowSummary:workflow('no-change')}]}}),true,ui.react)
  const slot = 'sidebar.right.pane.tab', {reviews} = m.slots.get(slot).inject('ordinary')
  const nodes = await ui.render(m.components.get(slot),{reviews,t:key=>m.messages.zh[key]}), text = visibleText(nodes)
  for (const value of ['无需改动 · 1','现有实现符合要求。','已合入 · 1','已确认合入','独立复验 未确认','暂不需要你决定']) assert.ok(text.includes(value),value)
  assert.ok(nodes.some(n=>n.type === 'h3' && n.props.children.includes('技术受阻')), 'the collapsed holds group contains a technical blocker')
  const details = nodes.filter(n=>n.type !== 'style').flatMap(n=>n.props.children.flat(Infinity)).filter(s=>typeof s === 'string').join(' ')
  assert.doesNotMatch(details,/1970|Invalid Date|Chronos 独立复跑 未运行|独立验证通过|同意发布并合入/)
  assert.deepEqual(m.requests.map(p=>p.action),['list'])
})

// small/spec — issue-solver/v1 §6: the sidebar has a decision, not an instruction session.
test('a sensitive candidate asks separately to push for CI and to merge the displayed commits', async () => {
  const ui = componentHost(), sessionId = 'workspace-session', scope = { repo:entry.repo, number:3, revision:'11111111-1111-4111-8111-111111111111', ...pins }
  let stage = 'publish'
  const row = { ...scope, phase:'awaiting-approval', branch:'fix/issue-3', target:'main', agentTest:'passed', verification:'passed', verificationSha:pins.headSha, hasCommits:true, canInstruct:false }
  const m = mount(p => {
    if (p.action === 'list') return { json: { tracked:true, active:[], pending:stage ? [{ ...row, functionalChange:featureEvidence, approvalStage:stage, ...(stage === 'merge' && {solverCiStatus:'not-required'}) }] : [], merged:[] } }
    if (p.action === 'diff') return {json:{...pins,text:'+local',truncated:false}}
    stage = stage === 'publish' ? 'merge' : null; return accepted(p)
  }, true, ui.react)
  const slot = 'sidebar.right.pane.tab', { reviews } = m.slots.get(slot).inject(sessionId), t = k => m.messages.en[k]
  const render = () => ui.render(m.components.get(slot), { reviews,t })
  let nodes = await render()
  for (const [action, label] of [['approve-publish', 'Approve push to fix branch only'], ['approve-merge', 'Approve merge into target branch']]) {
    assert.ok(!nodes.some(n => n.type === 'textarea')); assert.ok([scope.baseSha, scope.headSha].every(v => nodes.some(n => n.props.children.flat(Infinity).includes(v))))
    const visible = visibleText(nodes)
    for (const value of ['Functional change',featureEvidence.before,featureEvidence.after,featureEvidence.reason,label]) assert.ok(visible.includes(value),value)
    assert.doesNotMatch(visible,/a{40}|b{40}|View local changes/)
    const facts = nodes.filter(n => n.type === 'dt' || n.type === 'dd').flatMap(n => n.props.children).join(' ')
    assert.equal(facts.includes('GitHub CI Not required by the repository policy'), action === 'approve-merge')
    assert.doesNotMatch(facts, /GitHub CI Passed/)
    const buttonFor = text => nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(text))
    const button = buttonFor(label); assert.ok(button && !button.props.disabled, label)
    button.props.onClick({ nativeEvent:{ isTrusted:false } }); assert.deepEqual(m.requests.at(-1),{action:'list',sessionId})
    const click = { nativeEvent:{ isTrusted:true } }; button.props.onClick(click); button.props.onClick(click); nodes = await render()
    assert.deepEqual(m.requests.at(-2), { ...scope, sessionId, action }); assert.equal(m.requests.at(-1).action, 'list')
  }
  assert.deepEqual(m.requests.map(p => p.action), ['list','approve-publish','list','approve-merge','list'])
})

test('the session review sends sealed feedback through its local scoped action, not legacy instructions', async () => {
  const ui = componentHost(), sessionId = 'workspace-session', revision = '11111111-1111-4111-8111-111111111111'
  const row = {...solverReview,phase:'needs-decision',approvalStage:undefined,canRequestChanges:true,repo:entry.repo,number:3,revision,title:'Answer needed'}
  const m = mount(p=>p.action==='list' ? {json:{tracked:true,active:[],pending:[row],merged:[]}} : accepted(p),true,ui.react)
  const slot = 'sidebar.right.pane.tab', {reviews} = m.slots.get(slot).inject(sessionId), t = k=>m.messages.en[k]
  const render = ()=>ui.render(m.components.get(slot),{reviews,t}); let nodes = await render(); const note = 'Keep the old format.'
  nodes.find(n=>n.type==='textarea').props.onChange({target:{value:note}}); nodes = await render()
  nodes.find(n=>n.type==='form').props.onSubmit({preventDefault(){}}); nodes = await render()
  assert.deepEqual(m.requests[1],{action:'request-changes',repo:entry.repo,number:3,revision,sessionId,note})
  assert.ok(nodes.some(n=>n.props.role==='status' && n.props.children.includes(t('changesSent'))))
})

test('a failed round offers an explicit rerun that stashes its leftovers first', async () => {
  const page = (record, n) => ({ json: { repo: entry.repo, page: n, pageCount: 1,
    records: [{ ...record, solverStash: { ref: 'stash@{0}', sha: 'a'.repeat(40) } }] } })
  const card = await issueCard({ phase: 'failed', canRetryFailed: true, canRequestChanges: true, canInstruct: false, canRemote: false, canDiff: false, hasCommits: false, headSha: '' }, accepted, {}, page)
  const visible = card.visible()
  assert.match(visible, /Run this issue again/)
  assert.match(visible, /a{40}/)
  assert.doesNotMatch(visible, /stash@\{0\}/)
  const button = card.button(card.t('rerunFailed')); assert.ok(button && !button.disabled)
  button.onClick({ nativeEvent: { isTrusted: true } })
  const sent = card.requests.at(-1)
  assert.deepEqual(sent, {action:'retry-failed', ...card.scope})
})

test('read-only waiting cards name pending CI and the backend input still needed', async () => {
  const ui = componentHost(), waiting = { repo:entry.repo, number:3, phase:'working', solverWait:'awaiting-ci', title:'Fix' }
  const row = { ...waiting, number:4, phase:'needs-decision', solverWait:'needs-input', reasons:['Which format?'], agentTest:'unknown', verification:'not-run' }
  const m = mount(() => ({ json:{ tracked:true, active:[waiting], pending:[row], merged:[] } }), true, ui.react)
  const slot = 'sidebar.right.pane.tab', { reviews } = m.slots.get(slot).inject('ordinary'), t = k => m.messages.en[k]
  const nodes = await ui.render(m.components.get(slot), { reviews,t }), text = nodes.flatMap(n => n.props.children.flat(Infinity))
  for (const label of ['Waiting for CI', 'Backend needs input', 'Which format?']) assert.ok(text.includes(label), label)
  assert.deepEqual(m.requests.map(r => r.action), ['list']); assert.ok(!nodes.some(n => n.type === 'textarea'))
})

test('the workspace retry button sends a pinned retry without review instructions', async () => {
  const ui = componentHost(), sessionId = 'workspace-one', scope = {repo:entry.repo,number:8,revision:'11111111-1111-4111-8111-111111111111'}
  const row = {...scope,phase:'failed',attentionKind:'blocked',canRetryFailed:true,canInstruct:false,agentTest:'unknown',verification:'not-run',target:'main',title:'Failed run'}
  const m = mount(p => p.action === 'list' ? {json:{tracked:true,active:[],pending:[row],merged:[]}} : accepted(p),true,ui.react)
  const slot = 'sidebar.right.pane.tab', {reviews} = m.slots.get(slot).inject(sessionId), t = k => m.messages.en[k]
  const render = () => ui.render(m.components.get(slot), {reviews,t}); const nodes = await render()
  const button = nodes.find(n=>n.type==='button' && n.props.children.flat(Infinity).includes(t('rerunFailed')))
  assert.ok(button && !button.props.disabled);button.props.onClick({});button.props.onClick({});await render()
  assert.deepEqual(m.requests,[{action:'list',sessionId},{action:'retry-failed',...scope,sessionId},{action:'list',sessionId}])
})

test('the workspace review form keeps an unconfirmed draft, then shows only acceptance when explicitly resubmitted', async () => {
  const ui = componentHost(), sessionId = 'session-two', scope = {repo:entry.repo,number:3,revision:'attempt'}
  const row = {...scope,phase:'needs-decision',canInstruct:true,agentTest:'unknown',verification:'not-run',target:'main',title:'Review'}
  let accepted = false
  const m = mount(p => ({json:p.action === 'list' ? {tracked:true,active:[],pending:[row],merged:[]} : accepted ? {ok:true,action:'instruction',number:3} : {ok:true}}), true, ui.react)
  const slot = 'sidebar.right.pane.tab', {reviews} = m.slots.get(slot).inject(sessionId), t = k => m.messages.en[k]
  const render = () => ui.render(m.components.get(slot), {reviews,t})
  let nodes = await render(); const field = () => nodes.find(n => n.type === 'textarea').props
  const form = () => nodes.find(n => n.type === 'form').props; const send = () => form().onSubmit({preventDefault(){}})
  const note = '  Check the fix.\nOnly merge if the API is unchanged.  '
  field().onChange({target:{value:note}}); nodes = await render(); send(); send(); nodes = await render()
  assert.equal(field().value,note); assert.equal(field().disabled,true); assert.ok(nodes.some(n=>n.props.role === 'alert' && n.props.children.includes(t('reviewUncertain'))))
  nodes.find(n=>n.type === 'button' && n.props.children.flat(Infinity).includes(t('refresh'))).props.onClick(); nodes = await render()
  assert.equal(field().value,note); assert.equal(field().disabled,false); accepted = true; send(); nodes = await render()
  assert.equal(field().value,''); assert.ok(nodes.some(n=>n.props.role === 'status' && n.props.children.includes(t('submitted'))))
  assert.deepEqual(m.requests.map(p=>p.action),['list','instruction','list','instruction','list']); assert.deepEqual(m.requests[1],{action:'instruction',...scope,sessionId,note})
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
  assert.deepEqual({ ...summarizeIssues({ queued: 2, working: 3, 'awaiting-approval': 4, 'needs-decision': 5, done: 6, failed: 7, major: 2, held: 14 }) }, {
    active: 5, pending: 2, done: 6, held: 14,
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

test('instruction capability must be boolean and bound to a resumable review revision', async () => {
  const review = {phase:'failed',headSha:'',hasCommits:false,summary:'',reasons:[],target:'main',canInstruct:true,canDiff:false,agentTest:'unknown',verification:'not-run',verificationSha:''}
  const row = {number:3,title:'Fix',reason:'',author:'',updatedAt:null,phase:'failed',issueUrl:'',sessionId:'session-11111111-2222-3333-4444-555555555555',revision:'11111111-1111-4111-8111-111111111111'}
  const load = (extra, r) => mount(() => ({json:{repo:entry.repo,page:1,pageCount:1,records:[{...row,...extra,review:{...review,...r}}]}})).api.issues(entry.repo,1)
  assert.equal((await load()).records[0].review.canInstruct,true)
  for (const [extra,r] of [[{}, {canInstruct:'true'}],[{}, {canInstruct:undefined}],[{phase:'working'},{}],[{phase:'done'},{}],[{sessionId:''},{}],[{revision:'old'},{}],[{}, {phase:'reconciling'}]]) await assert.rejects(load(extra,r), /Invalid issue history/)
})

// small / spec — Clicking an overview status keeps its repository scope and all of its constituent phases.
for (const [group, phases] of Object.entries({ active: ['queued', 'working'], pending: ['awaiting-approval', 'needs-decision'], done: ['done'], held: ['awaiting-approval', 'needs-decision', 'failed'] })) {
  test(`The ${group} session list requests its selected scope and phases on every page`, async () => {
    const { api, requests } = mount(query => ({ json: { ...query, pageCount: 2, records: [] } }))
    for (const repo of [null, entry.repo]) {
      for (const page of [1, 2]) {
        assert.equal((await api.sessions(repo, group, page)).page, page)
        assert.deepEqual(requests.at(-1), { action: 'issues', repo, phases, ...(group === 'pending' ? {attention:'major'} : group === 'held' ? {attention:'held'} : {}), page })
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
    { action: 'add', value: { ...entry, maintainers: [] }, revision }, { action: 'edit', repo, value: { ...settings, maintainers: [] }, revision },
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
      await assert.rejects(service.instruct({repo:entry.repo,number:1,revision:'attempt'},'Keep both'), e => e.status === status && e.feedbackKey === expected)
    }
    assert.equal(requests.length,2)
  }
})

test('remote recovery hints use only recognized 409s; neither panel routes decisions to GitHub', async () => {
  const row = { repo:entry.repo, number:3, revision:'attempt', target:'main' }
  for (const [code, key] of [['REMOTE_NO_CANDIDATE','remoteEmpty'],['REMOTE_WORKTREE_CONFLICT','remoteWorktree'],['REMOTE_CANDIDATE_CHANGED','remoteChanged'],['REMOTE_CHECK_FAILED','remoteCheckFailed'],['REMOTE_MERGE_UNCONFIRMED','remoteMergeUnknown'],['other',undefined]]) {
    const { api, requests, messages } = mount(() => ({status:409, json:{code}}))
    await assert.rejects(api.remoteDiff(row), e => e.feedbackKey === key)
    for (const lang of ['en','zh']) {
      if (key) assert.ok(messages[lang][key]); assert.doesNotMatch(messages[lang].remoteFeedbackConflict, /in the repository|到仓库|GitHub/i)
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

test('the displayed local diff remains read-only and rejects another commit', async () => {
  const row = { repo:entry.repo,number:3,revision:'attempt',headSha:'c'.repeat(40),path:'/foreign' }
  const {api,requests} = mount(() => ({json:{headSha:row.headSha,text:'+correct',truncated:false}}), false)
  assert.equal((await api.diff(row)).text,'+correct'); assert.deepEqual(requests,[{action:'diff',repo:row.repo,number:3,revision:row.revision}])
  const {api: stale} = mount(() => ({json:{headSha:'d'.repeat(40),text:'stale',truncated:false}}))
  await assert.rejects(stale.diff(row))
})

test('empty, oversized or partially pinned instructions never reach the owner endpoint', async () => {
  const row = { repo:entry.repo,number:3,revision:'attempt' }, {api,requests} = mount()
  for (const note of [null,'  ','x'.repeat(2001)]) await assert.rejects(api.instruct(row,note))
  for (const bad of [{headSha:pins.headSha},{baseSha:pins.baseSha},{...pins,headSha:'HEAD'},{...pins,baseSha:pins.headSha}]) await assert.rejects(api.instruct(row,'Review both',null,bad))
  assert.deepEqual(requests,[])
})

test('malformed and unrelated remote diffs cannot supply instruction pins', async () => {
  const row = {repo:entry.repo,number:3,revision:'attempt',target:'main'}
  for (const wrong of [{headSha:'HEAD'},{baseSha:''},{baseBranch:'other'},{branch:'fix/issue-5'},{text:null},{truncated:1},{commitsAhead:0}]) {
    const {api} = mount(() => ({json:{...preview,...wrong}})); await assert.rejects(api.remoteDiff(row), /Invalid remote/)
  }
})

test('remote eligibility requires a bound head, pending phase and valid attempt even without local commits', async () => {
  const review = {phase:'needs-decision', summary:'', reasons:[], target:'main', headSha:'a'.repeat(40), hasCommits:false,
    canRemote:true, canInstruct:false, canDiff:false, verification:'not-run', verificationSha:'', agentTest:'unknown'}
  const row = {phase:review.phase, title:'Fix', number:3, revision:'11111111-1111-4111-8111-111111111111', author:'', reason:'', sessionId:'', issueUrl:'', updatedAt:null}
  const load = (r, v) => mount(() => ({json:{repo:entry.repo,page:1,pageCount:1,records:[{...row,...r,review:{...review,...v}}]}})).api.issues(entry.repo, 1)
  assert.equal((await load()).records[0].review.canRemote, true)
  for (const [r,v] of [[{revision:'stale'},{}],[{},{headSha:''}],[{},{phase:'reconciling'}],[{},{canRemote:'true'}]]) await assert.rejects(load(r,v), /Invalid issue history/)
})

test('issue histories reject contradictory review evidence or unrelated merge receipts', async () => {
  const headSha = 'a'.repeat(40), repo = entry.repo, revision = '11111111-1111-4111-8111-111111111111'
  const review = { phase: 'awaiting-approval', headSha, hasCommits: true, summary: 'fix', reasons: ['Review it'], agentTest: 'passed', verification: 'passed', verificationSha: headSha, target: 'main', canInstruct: true, canDiff: true }
  const row = { phase: review.phase, revision, review, title: 'Fix', number: 3, author: '', reason: '', sessionId: `session-${revision}`, issueUrl: '', updatedAt: null }
  const fetchRow = rec => mount(() => ({ json: { repo, page: 1, pageCount: 1, records: [rec] } })).api.issues(repo, 1)
  assert.equal((await fetchRow(row)).records[0].review.verification, 'passed')
  for (const extra of [{ review: { ...review, verificationSha: '' } }, { review: { ...review, headSha: 'HEAD' } }, { merge: { sha: headSha } }]) await assert.rejects(fetchRow({ ...row, ...extra }))
})

// small/regression — A refresh can recover text, never consent or a stale commit pair.
test('a stale pinned request keeps its text and requires viewing the replacement preview', async () => {
  let attempt = 0, current = preview
  const note = 'Review these changes', card = await issueCard({}, payload => payload.action === 'remote-diff' ? {json:current}
    : (++attempt === 1 ? {status:409,json:{code:'REMOTE_CANDIDATE_CHANGED'}} : accepted(payload)))
  await card.type(note); await card.click(card.t('remoteView')); await card.send(); await card.click(card.t('refresh'))
  assert.equal(card.field().value,note); assert.equal(card.submitButton().disabled,true); await card.send()
  current = {...current,baseSha:'c'.repeat(40)}; await card.click(card.t('remoteReload')); await card.send()
  assert.deepEqual(card.requests.filter(p=>p.action==='instruction').map(p=>[p.note,p.headSha,p.baseSha]), [[note,pins.headSha,pins.baseSha],[note,pins.headSha,current.baseSha]])
})

// small / spec — Use the existing nonvisual main-slot host to exercise the global
// mode controls. The fake owner endpoint records every action, including reloads.
const modeSnapshot = (selected = 'preset:standard', available = true, reason = 'ready', explicit = true) =>
  ({ ...snapshot, executionMode: { selected, explicit, options: [
    { id:'preset:standard', available:true, reason:'ready' }, { id:'pstack', available, reason },
    { id:'preset:custom', name:'My Workflow', available:true, reason:'ready' },
  ] } })
async function modePanel(respond, lang = 'en') {
  const ui = componentHost(), m = mount(respond, true, ui.react), props = m.slots.get('main').inject()
  const t = (key, args = {}) => m.messages[lang][key].replace(/\{(\w+)\}/g, (_, k) => args[k])
  let nodes
  const render = async () => { nodes = await ui.render(m.components.get('main'), { ...props, t }) }
  const button = label => nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(label))?.props
  const click = async label => { const b = button(label); assert.ok(b && !b.disabled, label); b.onClick({}); await render() }
  const select = () => nodes.find(n => n.type === 'select' && n.props['aria-labelledby'] === 'dc-execution-mode')?.props
  await render()
  return { requests: m.requests, render, button, click, select, nodes: () => nodes, t,
    choose: async mode => { select().onChange({ target: { value: mode } }); await render() },
    option: mode => nodes.find(n => n.type === 'option' && n.props.value === mode)?.props,
    text: (role) => nodes.filter(n => !role || n.props.role === role).flatMap(n => n.props.children.flat(Infinity)).filter(s => typeof s === 'string').join(' '),
  }
}

// small/spec — only an unsaved Add form defaults to checked automatic delivery to main.
test('new repositories propose an automatic PR to main without changing saved delivery policies', async () => {
  for (const [action,saved,initial] of [['Add repository','branch','pr'],['Edit settings','branch','branch'],['Edit settings','direct','direct'],['Edit settings','pr','pr']]) {
    const panel = await modePanel(p => ({json:p.action === 'models' ? {routes:[],partial:false} : {...snapshot,repos:[{...entry,enabled:false,mergeMode:saved}]}}))
    await panel.click(action)
    const mode = panel.nodes().find(n => n.type === 'select' && ['branch','pr','direct'].includes(n.props.value))
    assert.equal(mode?.props.value,initial); assert.ok(panel.option('branch') && panel.option('pr') && panel.option('direct'))
    if (action === 'Add repository') {
      assert.ok(panel.nodes().some(n=>n.type==='input' && n.props.value==='main'))
      assert.match(panel.text(),/starts paused/); assert.match(panel.text(),/automatically opens and merges a pull request/i)
    }
    assert.ok(!panel.requests.some(r=>['add','edit','toggle'].includes(r.action)))
  }
})

test('the repository overview alone offers the localized global mode when supported by the host', async () => {
  for (const [lang, heading, edit] of [['en', 'Task execution mode', 'Edit settings'], ['zh', '任务执行模式', '编辑配置']]) {
    const panel = await modePanel(p => ({ json: p.action === 'models' ? { routes: [], partial: false } : modeSnapshot() }), lang)
    assert.ok(panel.text().includes(heading)); assert.equal(panel.select()?.value, 'preset:standard')
    assert.equal(panel.option('preset:standard').children[0], lang === 'zh' ? '标准' : 'Standard')
    assert.equal(panel.option('preset:custom').children[0], 'My Workflow')
    assert.equal(panel.option('pstack').children[0], 'Pstack')
    await panel.click(edit); assert.ok(!panel.select()); assert.ok(!panel.text().includes(heading))
  }
  const old = await modePanel(() => ({ json: snapshot }))
  assert.ok(!old.select()); assert.ok(old.button('Edit settings'))
})

test('owner access denials name the failed condition and the real configuration switch', async () => {
  const cases = [
    ['LISTENER_NOT_LOOPBACK', 'accessListener', true],
    ['REMOTE_PEER', 'accessPeer', true],
    ['HOST_NOT_LOOPBACK', 'accessHost', true],
    ['FORWARDED_HEADERS', 'accessForwarded', false],
  ]
  for (const lang of ['en', 'zh']) {
    for (const [code, key, namesPatchFile] of cases) {
      const panel = await modePanel(() => ({ status: 403, json: { error: 'Local owner GUI required.', code } }), lang)
      const alert = panel.text('alert')
      assert.ok(alert.includes(panel.t(key)), `${lang} ${code}`)
      assert.match(alert, /managementAccess: network/, `${lang} ${code}`)
      if (namesPatchFile) assert.match(alert, /cordis\.patch\.yml/, `${lang} ${code}`)
      assert.doesNotMatch(alert, /remote access|关闭远程访问/, `${lang} ${code}`)
    }
    for (const [code, key] of [['REMOTE_AUTHORITIES', 'accessAuthorities'], ['OWNER_SESSION_REQUIRED', 'accessOwner'], ['ORIGIN_MISMATCH', 'accessOrigin'], ['HOST_MISMATCH', 'accessHostMismatch'], ['HOST_INVALID', 'accessHostMismatch']]) {
      const panel = await modePanel(() => ({ status: 403, json: { error: 'Owner GUI required.', code } }), lang)
      assert.ok(panel.text('alert').includes(panel.t(key)), `${lang} ${code}`)
    }
    const fallback = await modePanel(() => ({ status: 403, json: { error: 'Local owner GUI required.', code: 'UNRECOGNIZED' } }), lang)
    assert.ok(fallback.text('alert').includes(fallback.t('localOnly')), lang)
    assert.match(fallback.text('alert'), /managementAccess: local/, lang)
    assert.doesNotMatch(fallback.text('alert'), /remote access|关闭远程访问/, lang)
  }
})

test('the global mode setting is a compact footer below the repositories', async () => {
  const panel = await modePanel(p => ({ json: p.action === 'models' ? { routes: [], partial: false } : modeSnapshot() }))
  const nodes = panel.nodes()
  const repositories = nodes.findIndex(n => n.props.className === 'dc-list dc-repositories')
  const section = nodes.findIndex(n => n.props.className === 'dc-settings')
  const heading = nodes.findIndex(n => n.type === 'h2' && n.props.children.includes('Task execution mode'))
  assert.ok(repositories >= 0 && section > repositories && heading > section, 'the footer follows the repository list')
  assert.equal(nodes[heading].props.id, 'dc-execution-mode')
  assert.match(nodes.find(n => n.props.id === 'dc-mode-scope').props.children.join(' '), /new issues only/i)
  assert.doesNotMatch(panel.text(), /Saved mode:/, 'the select already shows the selection')
  assert.doesNotMatch(panel.text(), /approval rules/, 'the footer explains only what changes')
  assert.ok(panel.button('Save mode') && panel.button('Recheck availability'))
})

test('saving a global mode refreshes it before confirming the explicit selection', async () => {
  for (const choice of ['pstack', 'preset:custom']) {
    let state = modeSnapshot('preset:standard', true, 'ready', false)
    const panel = await modePanel(p => {
      if (p.action === 'set-mode') state = { ...modeSnapshot(p.mode), revision: 'new' }
      return { json: state }
    })
    assert.match(panel.text(), /Standard applies to new issues/)
    assert.equal(panel.select().value, 'preset:standard'); assert.equal(panel.button('Save mode').disabled, true)
    await panel.choose(choice); await panel.click('Save mode')
    assert.deepEqual(panel.requests, [{ action: 'list' }, { action: 'set-mode', revision: 'abc', mode: choice }, { action: 'list' }])
    assert.equal(panel.select().value, choice); assert.equal(panel.button('Save mode').disabled, true)
    assert.match(panel.text('status'), /Task execution mode saved/)
  }
})

test('an unavailable Pstack explains why but permits choosing Standard', async () => {
  let state = modeSnapshot('pstack', false, 'model_unavailable')
  const panel = await modePanel(p => {
    if (p.action === 'set-mode') state = { ...modeSnapshot(p.mode, false, 'model_unavailable'), revision: 'new' }
    return { json: state }
  }, 'zh')
  assert.equal(panel.option('pstack').disabled, true); assert.match(panel.text('status'), /后台模型不可用/)
  assert.match(panel.option('pstack').children[0], /后台模型不可用/)
  await panel.choose('preset:standard'); assert.match(panel.text('status'), /后台模型不可用/)
  await panel.click('保存模式')
  assert.deepEqual(panel.requests[1], { action: 'set-mode', mode: 'preset:standard', revision: 'abc' })
  state = modeSnapshot('preset:standard', true)
  await panel.click('重新检测'); assert.equal(panel.option('pstack').disabled, false)
  await panel.choose('pstack')
  assert.match(panel.text('status'), /Pstack 已就绪/); assert.deepEqual(panel.requests.slice(2), [{ action: 'list' }, { action: 'list' }])
})

test('a failing DSH mode catalog is visible even with the default preset selected', async () => {
  const state = modeSnapshot('preset:standard')
  state.executionMode.options = [state.executionMode.options.find(row => row.id === 'preset:standard')]
  state.executionMode.catalogUnavailable = true
  const panel = await modePanel(() => ({ json:state }))
  assert.match(panel.text('status'), /Could not read the DSH mode list/)
  assert.equal(panel.button('Save mode').disabled, true)
  assert.equal(panel.button('Recheck availability').disabled, false)
})

test('unconfirmed mode saves never announce success or replay the change', async () => {
  const before = modeSnapshot(), after = modeSnapshot('pstack')
  for (const [save, reread] of [
    [{ status: 409, json: {} }], [{ status: 503, json: {} }], [{ json: before }], [{ json: snapshot }],
    [{ json: modeSnapshot('pstack', true, 'ready', false) }], [{ json: after }, { json: before }], [{ json: after }, { status: 500, json: {} }],
  ]) {
    let saving = false
    const panel = await modePanel(p => {
      if (p.action === 'set-mode') { saving = true; return save }
      return saving && reread ? reread : { json: before }
    })
    await panel.choose('pstack'); await panel.click('Save mode')
    assert.match(panel.text('alert'), /[Rr]echeck/, JSON.stringify([save, reread])); assert.doesNotMatch(panel.text('status'), /saved/i)
    assert.equal(panel.button('Save mode').disabled, true)
    await panel.click('Recheck availability'); assert.equal(panel.requests.filter(p => p.action === 'set-mode').length, 1)
  }
})

test('a slow background list cannot swallow a mode save or roll back its refreshed result', async () => {
  let finishRead, state = modeSnapshot('preset:standard'), reads = 0
  const panel = await modePanel(p => {
    if (p.action === 'models') return { json: { routes: [], partial: false } }
    if (p.action === 'list' && ++reads === 2) return { json: new Promise(resolve => { finishRead = resolve }) }
    if (p.action === 'set-mode') state = { ...modeSnapshot(p.mode), revision: 'new' }
    return { json: state }
  })
  await panel.click('Edit settings'); await panel.click('Back to repositories') // starts a silent list
  await panel.choose('pstack'); await panel.click('Save mode'); finishRead(modeSnapshot('preset:standard')); await panel.render()
  assert.deepEqual(panel.requests.slice(-2), [{ action: 'set-mode', revision: 'abc', mode: 'pstack' }, { action: 'list' }])
  assert.equal(panel.select().value, 'pstack'); assert.match(panel.text('status'), /Task execution mode saved/)
})

// small / spec — Formatted reports are data, not markup. Discard malformed formatting, not the issue.
test('a broken or unsafe report falls back to plain text without losing the decision card', async () => {
  const review = {phase:'needs-decision', summary:'plain report', reasons:['Choose a format'], hasCommits:false, headSha:'', target:'main', canInstruct:false, canDiff:false, agentTest:'unknown', verification:'not-run', verificationSha:''}
  const row = {phase:review.phase,title:'Support exports',number:7,author:'',reason:'',sessionId:'',issueUrl:'',updatedAt:null}
  for (const [report, keep] of [[[{type:'paragraph',lines:[[{kind:'link',text:'docs',href:'https://example.com/docs'}]]}],true],
    [[{type:'paragraph',lines:[[{kind:'link',text:'docs',href:'javascript:alert(1)'}]]}],false], [[{type:'paragraph',lines:[[{kind:'link',text:'docs',href:'https://a:b@example.com/'}]]}],false], [[{type:'list',lines:[null]}],false]]) {
    const {api} = mount(() => ({json:{repo:entry.repo,page:1,pageCount:1,records:[{...row,review:{...review,report}}]}}))
    const actual = (await api.issues(entry.repo,1)).records[0].review
    assert.equal(actual.summary,'plain report'); assert.deepEqual(actual.report,keep ? report : undefined)
  }
})

test('long multi-paragraph questions and reasons are summarized on the card and full details are folded', async () => {
  const longReason = 'First concise sentence summarizing the decision. Second sentence adds extra background details that would clutter the card and goes well past one hundred forty characters so it should be folded away.'
  const card = await issueCard({ ...solverReview, reasons: [longReason], functionalChange: { ...featureEvidence, reason: longReason } })
  const visible = card.visible(), all = card.message()
  assert.ok(visible.includes('First concise sentence summarizing the decision.'))
  assert.ok(!visible.includes('clutter the card'))
  assert.ok(all.includes('clutter the card'))
})

test('approval failure due to 503 network error shows a retryable network message instead of generic uncertainty', async () => {
  const card = await issueCard({
    ...solverReview,
    approvalStage: 'publish-merge',
  }, () => ({ status: 503, json: { error: 'Network or proxy error.', code: 'CHRONOS_DELIVERY_NETWORK_UNAVAILABLE' } }))
  const button = card.button(card.t('approvePublishMerge'))
  assert.ok(button && !button.disabled)
  button.onClick(trustedClick); await card.tick()
  assert.match(card.message('alert'), /Could not reach GitHub or the Git remote due to a network or proxy error/)
})

test('a blocked candidate with an unpublished local commit shows Reset and rerun instead of deadlocking on Request changes', async () => {
  let started = false
  const card = await issueCard({
    phase: 'needs-decision', hasCommits: true, headSha: pins.headSha, baseSha: pins.baseSha,
    canRequestChanges: true, canInstruct: false, canRemote: true, canDiff: true,
  }, request => { started = true; return accepted(request) }, {}, (record, page) => ({
    json: { repo: entry.repo, page, pageCount: 1, records: started ? [] : [{ ...record, attentionKind: 'blocked', canResetRerun: true }] },
  }))
  const button = card.button(card.t('resetRerun'))
  assert.ok(button && !button.disabled)
  assert.equal(card.field(), undefined)
  button.onClick({}); await card.render()
  assert.deepEqual(card.requests.slice(2), [{ action: 'reset-rerun', ...card.scope }, { action: 'issues', repo: entry.repo, page: 1 }])
  assert.match(card.message('status'), /Reset accepted/)

  for (const blockedBy of [{ remoteCandidate: true }, { approvalStage: 'publish-merge' }]) {
    const denied = await issueCard({
      ...solverReview, phase: 'needs-decision', hasCommits: true, approvalStage: undefined, ...blockedBy,
    }, undefined, {}, (record, page) => ({
      json: { repo: entry.repo, page, pageCount: 1, records: [{ ...record, canResetRerun: true }] },
    }))
    assert.equal(denied.button(denied.t('resetRerun')), undefined)
  }
})

test('main panel Analyze in workspace button opens synced workspace with keep draft prompt and handles 403/409', async () => {
  const started = []
  let items = []
  const listeners = new Set()
  const workspaces = {
    list: {
      getSnapshot: () => ({ items }),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    },
  }
  const emitWorkspace = workspaceId => {
    items = [{ workspaceId }]
    for (const fn of listeners) fn()
  }

  // Without startSession or without canAnalyzeWorktree, button is absent.
  const withoutFlag = await issueCard({ canInstruct: false }, undefined, { uiWorkspace: { startSession() {} } })
  assert.equal(withoutFlag.button(withoutFlag.t('analyzeWorktree')), undefined)
  const withoutStart = await issueCard({ canInstruct: false }, undefined, { uiWorkspace: { openSession() {} } },
    issueProjection({ phase: 'failed', attentionKind: 'blocked', canAnalyzeWorktree: true }))
  assert.equal(withoutStart.button(withoutStart.t('analyzeWorktree')), undefined)

  // Happy path: waits for workspace sync, then calls startSession with whenDraftExists: 'keep'
  let replyMode = 'ok'
  const card = await issueCard(
    { phase: 'failed', canInstruct: false, canRemote: false, canDiff: false, hasCommits: false, headSha: '' },
    (_payload, url) => {
      assert.equal(url, '/api/dk-dsh-chronos/analysis-workspace')
      if (replyMode === '403') return { status: 403, json: { error: 'Local owner GUI required.' } }
      if (replyMode === '409') return { status: 409, json: { error: 'Refresh.' } }
      return { json: { ...card.scope, workspaceId: 'ws-analysis-1', prompt: 'Read-only analysis prompt' } }
    },
    {
      uiWorkspace: { startSession(id, opts) { started.push({ id, opts }) } },
      workspaces,
    },
    issueProjection({ phase: 'failed', attentionKind: 'blocked', canAnalyzeWorktree: true }),
  )
  const btn = card.button(card.t('analyzeWorktree'))
  assert.ok(btn && !btn.disabled)
  btn.onClick({}); await new Promise(setImmediate)
  assert.deepEqual(started, [], 'waits for workspace catalog snapshot before calling startSession')
  emitWorkspace('ws-analysis-1')
  await new Promise(setImmediate)
  assert.deepEqual(JSON.parse(JSON.stringify(started)), [{ id: 'ws-analysis-1', opts: { prompt: 'Read-only analysis prompt', whenDraftExists: 'keep' } }])
  assert.deepEqual(card.requests.at(-1), card.scope)

  // 403 and 409 error alerts
  replyMode = '403'
  await card.click(card.t('analyzeWorktree'))
  assert.match(card.message('alert'), /Local management access also requires remote access to be disabled|signed-in owner/)

  replyMode = '409'
  await card.click(card.t('analyzeWorktree'))
  assert.match(card.message('alert'), /worktree is unavailable/i)
})

test('sidebar ReviewPanel renders Analyze in workspace for eligible held cards and surfaces errors', async () => {
  const ui = componentHost(), sessionId = 'workspace-session', scope = { repo: entry.repo, number: 3, revision: '11111111-1111-4111-8111-111111111111' }
  const started = []
  let items = [], replyMode = 'ok'
  const listeners = new Set()
  const workspaces = {
    list: {
      getSnapshot: () => ({ items }),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    },
  }
  const row = { ...scope, phase: 'awaiting-approval', attentionKind: 'policy', canAnalyzeWorktree: true, canInstruct: false, agentTest: 'unknown', verification: 'not-run', target: 'main', title: 'Policy hold' }
  const m = mount(
    (p, url) => {
      if (url === '/api/dk-dsh-chronos/analysis-workspace') {
        if (replyMode === '403') return { status: 403, json: { error: 'Local owner GUI required.' } }
        if (replyMode === '409') return { status: 409, json: { error: 'Stale.' } }
        return { json: { ...scope, workspaceId: 'ws-side-1', prompt: 'Policy prompt' } }
      }
      return { json: { tracked: true, active: [], pending: [row], merged: [] } }
    },
    true,
    ui.react,
    { uiWorkspace: { startSession(id, opts) { started.push({ id, opts }) } }, workspaces },
  )
  const slot = 'sidebar.right.pane.tab'
  const { reviews, startSession, workspaceCatalog } = m.slots.get(slot).inject(sessionId)
  const t = k => m.messages.en[k]
  const render = () => ui.render(m.components.get(slot), { reviews, startSession, workspaceCatalog, t })
  let nodes = await render()
  const btn = nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(t('analyzeWorktree')))
  assert.ok(btn && !btn.props.disabled)
  btn.props.onClick({})
  await new Promise(setImmediate)
  assert.deepEqual(started, [])
  items = [{ workspaceId: 'ws-side-1' }]
  for (const fn of listeners) fn()
  await new Promise(setImmediate)
  assert.deepEqual(JSON.parse(JSON.stringify(started)), [{ id: 'ws-side-1', opts: { prompt: 'Policy prompt', whenDraftExists: 'keep' } }])

  replyMode = '409'
  nodes = await render()
  nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(t('analyzeWorktree'))).props.onClick({})
  await new Promise(setImmediate)
  nodes = await render()
  assert.ok(nodes.some(n => n.props.role === 'alert' && n.props.children.includes(t('analyzeWorktreeStale'))))

  replyMode = '403'
  nodes.find(n => n.type === 'button' && n.props.children.flat(Infinity).includes(t('analyzeWorktree'))).props.onClick({})
  await new Promise(setImmediate)
  nodes = await render()
  assert.ok(nodes.some(n => n.props.role === 'alert' && n.props.children.includes(t('localOnly'))))
})
