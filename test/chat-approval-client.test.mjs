// small / spec — the original Chronos issue session has an explicit owner action for its native draft.
// Exercise the browser adapter with synthetic bindings/events and a recording transport;
// these are not credentials, a real browser, or evidence of physical user presence.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const sessionId = 'session-11111111-1111-4111-8111-111111111111'
const binding = { repo: 'example/demo', number: 7, revision: '11111111-1111-4111-8111-111111111112', target: 'main' }
const accepted = { ok: true, action: 'instruction', number: binding.number }
const settle = () => new Promise(setImmediate)

// Use the public loader and mount only the input slot, not the workspace panels.
function loadDock(globals = {}) {
  let entry
  vm.runInNewContext(client, { ...globals, window: { __ModuleLoader__: { load(value) { entry = value } } } })
  return (ctx, react) => entry.factory(name => { assert.equal(name, 'react'); return react }).apply({
    ...ctx, inject() {},
    locale: { bind: () => key => key, register(ns, messages) {
      if (ns !== 'dk-dsh-chronos') ctx.locale.register(ns, messages)
    } },
    slots: { ...ctx.slots, inject(name, mount) {
      if (name !== 'main' && name !== 'sidebar.panellist') ctx.slots.inject(name, mount)
    } },
  })
}

// Fake the public Slot, React and session-source boundaries, not the editor DOM.
async function composerDock(initialBinding = binding, instructionError) {
  const states = [], refs = [], effects = [], calls = [], writes = []
  const scope = {}, retained = { sessionId, ctx: scope }
  let component, ix, rx, visible, live, reply, poll, status, scopeAlive = true
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const register = loadDock({ AbortController,
    document: {}, setInterval(fn) { poll = fn }, clearInterval() {}, fetch: async (_, init) => {
      const body = JSON.parse(init.body); calls.push(body)
      if (body.action === 'instruction' && instructionError) return {ok:false,status:instructionError.status,json:async () => ({code:instructionError.code})}
      return { ok: true, json: () => body.action === 'context' ? { binding: initialBinding } : new Promise(resolve => { reply = resolve }) }
    } })
  const facade = { state: { getSnapshot: () => live }, setDraft(text) { writes.push(text); live = { ...live, draft: text } } }
  register({ effect: fn => fn(), locale: { register() {} }, slots: { inject: (_, fn) => fn(), register: (_, c) => { component = c } },
    get(key) { return key === 'sessions' ? { binding: id => scopeAlive && id === sessionId ? retained : null }
      : key === 'conversation' ? { input: { for: ctx => ctx === scope ? facade : null } } : undefined } }, {
    createElement: h, useRef: x => refs[rx++] ||= { current: x }, useState: x => { const i = ix++; return [states[i] ?? x, v => { states[i] = v }] },
    useEffect: fn => { if (!effects.length) effects.push(fn()) },
  })
  const plain = { draft: '  不要立即合入。\n等补测通过再处理。  ', phase: 'plain', occurrences: [], attachmentIds: [], draftRev: 7 }
  function render(snapshot = live ?? plain) {
    ix = rx = 0; visible = live = snapshot
    const child = component({ sessionId, t: (id, vars) => id + (vars?.target || ''), useInput: sel => sel(visible) })
    const tree = child.type(child.props), button = tree?.children.flat(Infinity).find(el => el?.type === 'button')
    status = tree?.children.flat(Infinity).find(el => el?.props?.role === 'status')?.children.join('')
    return button
  }
  render(); await settle()
  return { render, calls, writes, plain, change(value) { live = value }, drop() { scopeAlive = false },
    done(data = accepted) { reply(data) }, status: () => status, async refresh(b) { initialBinding = b; poll(); await settle() }, dispose() { effects.forEach(fn => fn?.()) },
    click(button, overrides = {}) { const node = {}; return button.props.onClick({ currentTarget: node,
      nativeEvent: { type: 'click', target: node, isTrusted: true, button: 0, ...overrides }, preventDefault() {}, stopPropagation() {} }) } }
}

test('the bound session explicitly sends its complete plain draft once and shows acceptance, not a merge', async () => {
  const dock = await composerDock(), button = dock.render()
  assert.equal(button?.props.type, 'button'); assert.deepEqual(dock.calls.map(x => x.action), ['context'])
  dock.click(button); dock.click(button); await settle()
  assert.deepEqual(dock.calls, [{ action:'context',sessionId }, { action:'instruction',sessionId,repo:binding.repo,number:7,revision:binding.revision,text:dock.plain.draft }])
  assert.deepEqual(dock.writes, []); dock.done(); await settle(); dock.render()
  assert.equal(dock.status(),'accepted'); assert.deepEqual(dock.writes,['']); dock.dispose()
})

test('a receipt never clears edits made after submitting the composer draft', async () => {
  const dock = await composerDock(); dock.click(dock.render()); await settle()
  dock.change({...dock.plain,draft:'next message'}); dock.done(); await settle(); assert.deepEqual(dock.writes,[]); dock.dispose()
})

test('a missing or mismatched receipt keeps the draft and polling never replays it', async () => {
  for (const invalid of [null, {ok:true,action:'approve',number:7},{...accepted,number:8}]) {
    const dock = await composerDock(), button = dock.render(); dock.click(button); await settle(); dock.done(invalid); await settle()
    await dock.refresh(binding); dock.click(button); assert.ok(!dock.render()); assert.equal(dock.status(),'unknown')
    assert.equal(dock.calls.filter(p => p.action === 'instruction').length,1); assert.deepEqual(dock.writes,[]); dock.dispose()
  }
})

test('known conflicts preserve the original chat draft and explain why nothing was sent', async () => {
  for (const [status, code, expected] of [[409,'REMOTE_FIX_CONFLICT','remoteConflict'],[409,'CHRONOS_SESSION_IN_USE','sessionInUse'],[409,'other','changed'],[403,'REMOTE_FIX_CONFLICT','denied']]) {
    const dock = await composerDock(binding,{status,code}); dock.click(dock.render()); await settle(); dock.render()
    assert.equal(dock.status(),expected); assert.deepEqual(dock.writes,[]); dock.dispose()
  }
})

test('normal chat, previews, synthetic clicks and stale composer snapshots never submit instructions', async () => {
  const dock = await composerDock(), button = dock.render()
  for (const event of [{isTrusted:false},{type:'input'},{type:'keydown'},{target:{}},{button:1},{ctrlKey:true}]) dock.click(button,event)
  for (const edit of [{draft:'other'},{draftRev:8},{occurrences:[{}]},{attachmentIds:['new']},{phase:'sending'}]) {
    dock.change({...dock.plain,...edit}); dock.click(button)
  }
  dock.change(dock.plain); dock.drop(); dock.click(button)
  assert.deepEqual(dock.writes,[]); assert.deepEqual(dock.calls.map(c=>c.action),['context']); dock.dispose()
})

test('only plain, nonempty text within the bound limit can be sent as instructions', async () => {
  const dock = await composerDock()
  for (const edit of [{draft:''},{draft:'  '},{draft:'x'.repeat(2001)},{attachmentIds:['file']},{attachmentIds:undefined},
    {occurrences:[{}]},{occurrences:null},{phase:'claimed'},{phase:'adjudicating'},{phase:'submitting'},{phase:'sending'},{claim:{name:'test'}}]) {
    const button = dock.render({...dock.plain,...edit}); assert.ok(!button || button.props.disabled, JSON.stringify(edit))
  }
  for (const invalid of [null, {...binding,target:''},{...binding,number:0}]) {
    const unbound = await composerDock(invalid); assert.ok(!unbound.render()); unbound.dispose()
  }
  assert.deepEqual(dock.writes,[]); assert.deepEqual(dock.calls.map(c=>c.action),['context']); dock.dispose()
})

test('a button from a replaced review or disposed session cannot submit the draft', async () => {
  const dock = await composerDock(), old = dock.render(); await dock.refresh({...binding,revision:'new'}); dock.click(old)
  const latest = dock.render(); dock.dispose(); dock.click(latest); assert.deepEqual(dock.calls.map(p=>p.action),['context','context'])
})

test('the local owner dock registers only a session input contribution and makes no requests on registration', () => {
  let slot, dictionaries
  // Only the public Cordis registration contract is needed; this does not render the UI.
  const register = loadDock()
  register({ effect: f => f(), locale: { register: (ns, m) => { dictionaries = m } }, slots: {
    inject(name, f) { assert.equal(name, 'conversation.input.dock'); f() },
    register(options, component) { assert.ok(!slot); slot = options; assert.equal(typeof component, 'function') },
  } }, {})
  assert.equal(slot.name, 'conversation.input.dock'); assert.ok(slot.locale)
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())
})
