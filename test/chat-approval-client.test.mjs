// small / spec — the original Chronos issue session has a separate owner input.
// Exercise the browser adapter with synthetic bindings/events and a recording transport;
// these are not credentials, a real browser, or evidence of physical user presence.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const sessionId = 'session-11111111-1111-4111-8111-111111111111'
const binding = { repo: 'example/demo', number: 7, revision: '11111111-1111-4111-8111-111111111112', target: 'main' }
const sha = 'a'.repeat(40)
const settle = () => new Promise(setImmediate)

function harness(respond = payload => payload.action === 'context' ? { binding } : { ok: true, sha, target: 'main' }) {
  let view
  const calls = [], module = vm.runInNewContext(`${client}\ncreateChatApprovalInput`, {
    window: { __ModuleLoader__: { load() {} } }, AbortController,
  })
  const input = module(sessionId, async payload => {
    calls.push(JSON.parse(JSON.stringify(payload)))
    return respond(payload)
  }, next => { view = next })
  const field = { value: '批准' }
  const event = (type, overrides = {}, target = field) => ({ currentTarget: target, target,
    nativeEvent: { isTrusted: true, key: 'Enter', type, ...overrides, target }, preventDefault() {}, stopPropagation() {} })
  return { calls, input, field, event, get view() { return view } }
}

test('typing 批准 then pressing Enter authorizes exactly the review shown in this session', async () => {
  const ui = harness()
  await ui.input.refresh()
  const shown = ui.view.binding
  ui.input.edit(shown, ui.event('input'))
  ui.input.key(shown, ui.event('keydown'))
  await settle()
  assert.deepEqual(ui.calls, [{ action: 'context', sessionId },
    { action: 'approve', sessionId, repo: 'example/demo', number: 7, revision: binding.revision, text: '批准' }])
  assert.equal(ui.view.note, 'merged')
  assert.equal(ui.view.binding, null)
})

test('non-user edits, composed or modified Enter and unrelated text never authorize', async () => {
  for (const [description, overrides] of Object.entries({
    'restored/prefilled value': { skipEdit: true }, 'synthetic input': { edit: { isTrusted: false } },
    'synthetic key': { key: { isTrusted: false } }, 'other event kind': { key: { type: 'keyup' } },
    'IME candidate selection': { key: { isComposing: true } }, 'IME compatibility event': { key: { keyCode: 229 } },
    'held Enter': { key: { repeat: true } }, 'newline': { key: { shiftKey: true } }, 'modified Enter': { key: { ctrlKey: true } },
    'Alt+Enter': { key: { altKey: true } }, 'Cmd+Enter': { key: { metaKey: true } },
    'other key': { key: { key: 'Tab' } }, 'negative request': { value: '不批准' }, 'quoted text': { value: '「批准」' },
    'previously typed then DOM changed': { changed: true }, 'other field': { other: true },
  })) {
    const ui = harness(); await ui.input.refresh(); const shown = ui.view.binding
    if (overrides.value) ui.field.value = overrides.value
    if (!overrides.skipEdit) ui.input.edit(shown, ui.event('input', overrides.edit))
    if (overrides.changed) ui.field.value = '批准？'
    await ui.input.key(shown, ui.event('keydown', overrides.key, overrides.other ? { value: '批准' } : ui.field))
    assert.equal(ui.calls.filter(r => r.action === 'approve').length, 0, description)
  }
})

test('polling cannot transfer typed consent to a replacement review or resurrect a disposed session', async () => {
  let active = binding, slow = null
  const ui = harness(() => slow || { binding: active }); await ui.input.refresh()
  const first = ui.view.binding; ui.input.edit(first, ui.event('input'))
  active = { ...binding, revision: '11111111-1111-4111-8111-111111111113' }
  await ui.input.refresh(); const replacement = ui.view.binding
  await ui.input.key(first, ui.event('keydown')); await ui.input.key(replacement, ui.event('keydown'))
  ui.input.edit(replacement, ui.event('input'))
  let release; slow = new Promise(resolve => { release = resolve })
  const pending = ui.input.refresh(); ui.input.dispose()
  await ui.input.key(replacement, ui.event('keydown', { isTrusted: false }))
  release({ binding }); await pending
  await ui.input.key(replacement, ui.event('keydown')); await ui.input.refresh()
  assert.deepEqual(ui.calls.map(r => r.action), ['context', 'context', 'context'])
})

test('an absent, malformed or unavailable binding offers no action', async () => {
  for (const response of [{ binding: null }, null, {}, { binding: { ...binding, target: '' } },
    { binding: { ...binding, revision: '' } }, { binding: { ...binding, number: -1 } }, { binding: { ...binding, repo: '' } }, new Error('offline')]) {
    const ui = harness(() => { if (response instanceof Error) throw response; return response }); await ui.input.refresh()
    const shown = ui.view?.binding; assert.ok(!shown)
    ui.input.edit(shown, ui.event('input')); await ui.input.key(shown, ui.event('keydown'))
    assert.deepEqual(ui.calls.map(r => r.action), ['context'])
  }
})

test('an ambiguous response never reports a merge or retries the submitted revision', async () => {
  for (const [result, expected] of [[{}, 'unknown'], [{ ok: true, target: 'other', sha }, 'unknown'],
    [{ ok: true, target: 'main', sha: 'short' }, 'unknown'], [new Error('offline'), 'unknown'],
    [Object.assign(new Error(), { status: 409, code: 'REMOTE_MERGE_UNCONFIRMED' }), 'unknown'],
    [Object.assign(new Error(), { status: 409, code: 'REMOTE_CHECK_FAILED' }), 'checks'],
    [Object.assign(new Error(), { status: 503 }), 'unavailable'],
    [Object.assign(new Error(), { status: 409 }), 'changed'], [Object.assign(new Error(), { status: 403 }), 'denied']]) {
    const ui = harness(payload => { if (payload.action === 'context') return { binding }; if (result instanceof Error) throw result; return result })
    await ui.input.refresh(); const shown = ui.view.binding
    ui.input.edit(shown, ui.event('input')); await ui.input.key(shown, ui.event('keydown'))
    await ui.input.refresh(); assert.equal(ui.view.note, expected); assert.equal(ui.view.binding, null)
    ui.input.edit(shown, ui.event('input')); await ui.input.key(shown, ui.event('keydown'))
    assert.equal(ui.calls.filter(r => r.action === 'approve').length, 1)
  }
})

// Fake the public Slot, React and session-source boundaries, not the editor DOM.
async function composerDock(initialBinding = binding) {
  const states = [], refs = [], effects = [], calls = [], writes = []
  const scope = {}, retained = { sessionId, ctx: scope }
  let component, ix, rx, visible, live, accepted, scopeAlive = true
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const register = vm.runInNewContext(`${client}\nregisterChatApprovalDock`, { window: { __ModuleLoader__: { load() {} } }, AbortController,
    setInterval() {}, clearInterval() {}, fetch: async (_, init) => {
      const body = JSON.parse(init.body); calls.push(body)
      return { ok: true, json: () => body.action === 'context' ? { binding: initialBinding } : new Promise(resolve => { accepted = resolve }) }
    } })
  const facade = { state: { getSnapshot: () => live }, setDraft(text) { writes.push(text); live = { ...live, draft: text } } }
  register({ effect: fn => fn(), locale: { register() {} }, slots: { inject: (_, fn) => fn(), register: (_, c) => { component = c } },
    get(key) { return key === 'sessions' ? { binding: id => scopeAlive && id === sessionId ? retained : null }
      : key === 'conversation' ? { input: { for: ctx => ctx === scope ? facade : null } } : undefined } }, {
    createElement: h, useRef: x => refs[rx++] ||= { current: x }, useState: x => { const i = ix++; return [states[i] ?? x, v => { states[i] = v }] },
    useEffect: fn => { if (!effects.length) effects.push(fn()) },
  })
  const plain = { draft: '批准', phase: 'plain', occurrences: [], attachmentIds: [], draftRev: 7 }
  function render(snapshot = plain) {
    ix = rx = 0; visible = live = snapshot
    const child = component({ sessionId, t: (id, vars) => id + (vars?.target || ''), useInput: sel => sel(visible) })
    const tree = child.type(child.props), button = tree?.children.flat(Infinity).find(el => el?.type === 'button')
    return button
  }
  render(); await settle()
  return { render, calls, writes, plain, change(value) { live = value }, drop() { scopeAlive = false },
    done() { accepted({ ok: true, target: 'main', sha }) }, dispose() { effects.forEach(fn => fn?.()) },
    click(button, overrides = {}) { const node = {}; return button.props.onClick({ currentTarget: node,
      nativeEvent: { type: 'click', target: node, isTrusted: true, button: 0, ...overrides }, preventDefault() {}, stopPropagation() {} }) } }
}

test('explicit Send approval uses the plain composer draft once and never clears a subsequent message', async () => {
  const dock = await composerDock(), button = dock.render()
  assert.ok(button); assert.equal(button.props.type, 'button'); assert.match(button.children.join(''), /main/)
  assert.deepEqual(dock.calls.map(x => x.action), ['context'])
  dock.click(button); assert.deepEqual(dock.writes, [''])
  dock.change({ ...dock.plain, draft: 'next message' }); dock.click(button)
  assert.deepEqual(dock.calls, [{ action: 'context', sessionId }, { action: 'approve', sessionId, repo: binding.repo, number: 7, revision: binding.revision, text: '批准' }])
  await settle(); dock.done(); await settle(); assert.deepEqual(dock.writes, ['']); dock.dispose()
})

test('composer approval is absent for nonliteral text, attachments, references, nonplain phases or an unbound session', async () => {
  const dock = await composerDock()
  for (const edit of [{ draft: '批准 ' }, { draft: '不批准' }, { draft: '> 批准' }, { attachmentIds: ['file'] }, { attachmentIds: undefined },
    { occurrences: [{ clipboardText: '批准' }] }, { occurrences: null }, { phase: 'claimed' }, { phase: 'adjudicating' },
    { phase: 'submitting' }, { phase: 'sending' }, { claim: { name: 'test' } }]) {
    assert.ok(!dock.render({ ...dock.plain, ...edit }), JSON.stringify(edit))
  }
  assert.deepEqual(dock.writes, []); assert.deepEqual(dock.calls.map(c => c.action), ['context']); dock.dispose()
  const unbound = await composerDock(null); assert.ok(!unbound.render()); unbound.dispose()
})

test('clicking a stale or synthetic approval affordance leaves the live composer and merge alone', async () => {
  const dock = await composerDock(), button = dock.render()
  for (const event of [{ isTrusted: false }, { type: 'input' }, { target: {} }, { button: 1 }, { ctrlKey: true }]) dock.click(button, event)
  // In rc.5 appending only an attachment need not increment draftRev. Re-check the entire live snapshot.
  for (const edit of [{ draft: 'other' }, { draftRev: 8 }, { occurrences: [{}] }, { attachmentIds: ['new'] }, { phase: 'sending' }]) {
    dock.change({ ...dock.plain, ...edit }); dock.click(button)
  }
  dock.change(dock.plain); dock.drop(); dock.click(button)
  assert.deepEqual(dock.writes, []); assert.deepEqual(dock.calls.map(c => c.action), ['context']); dock.dispose()
})

test('the local owner dock registers only a session input contribution and makes no requests on registration', () => {
  let slot, dictionaries
  // Only the public Cordis registration contract is needed; this does not render the UI.
  const register = vm.runInNewContext(`${client}\nregisterChatApprovalDock`, { window: { __ModuleLoader__: { load() {} } } })
  register({ effect: f => f(), locale: { register: (ns, m) => { dictionaries = m } }, slots: {
    inject(name, f) { assert.equal(name, 'conversation.input.dock'); f() },
    register(options, component) { assert.ok(!slot); slot = options; assert.equal(typeof component, 'function') },
  } }, {})
  assert.equal(slot.name, 'conversation.input.dock'); assert.ok(slot.locale)
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())
})
