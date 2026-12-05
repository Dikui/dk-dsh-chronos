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
