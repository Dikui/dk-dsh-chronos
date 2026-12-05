// A transient Cordis row in the *same* rc.5 process that owns the one-shot turn.
// fd 3 belongs to the supervisor, never stdout/model/tool output.
import { writeSync } from 'node:fs'

export const inject = ['llm', 'agentDefaultModel', 'headlessStartup', 'appReady']
const report = value => writeSync(3, JSON.stringify(value) + '\n')
const sameRoute = (a, b) => a?.provider === b.provider && a.model === b.model
const same = (a, b) => sameRoute(a, b) && a.reasoningEffort === b.reasoningEffort

export function adapterError(code) {
  if (['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'NO_CREDENTIAL_STORE', 'AUTH', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID'].includes(code)) return 'CHRONOS_MODEL_CREDENTIAL_UNAVAILABLE'
  if (['NO_ADAPTER', 'UNKNOWN_MODEL', 'MODEL_NOT_FOUND', 'MODEL_UNSUPPORTED'].includes(code)) return 'CHRONOS_MODEL_UNAVAILABLE'
  if (code === 'UNSUPPORTED_REASONING_EFFORT') return 'CHRONOS_MODEL_EFFORT_UNSUPPORTED'
  return undefined
}

export function apply(ctx, { selection }) {
  let effective, owner, confirmed = false
  const refuse = (code = 'CHRONOS_MODEL_UNVERIFIED') => {
    report({ error: code })
    throw new Error('Chronos model binding refused')
  }
  ctx.appReady.onReady(async () => {
    try {
      const configured = ctx.agentDefaultModel.currentSelection()
      if (!same(configured, selection)) throw new Error('selection mismatch')
      // Resolve the actual adapter's prepared config (including credential checks
      // performed during preparation), but do not dispatch this preflight call.
      effective = (await ctx.llm.prepareCall(configured)).config
      if (!sameRoute(effective, selection) || (selection.reasoningEffort !== undefined && !same(effective, selection))) throw new Error('route mismatch')
      report({ ready: configured }) // supervisor releases stdin only after this proof
    } catch (err) { report({ error: adapterError(err.code) ?? 'CHRONOS_MODEL_UNVERIFIED' }) }
  })
  ctx.on('agent/created', ({ agent }) => {
    if (!effective) refuse()
    if (!owner) {
      if (ctx.headlessStartup.sessionId !== undefined && ctx.headlessStartup.sessionId !== agent.id) refuse()
      owner = agent.id
      // rc.5 preserves explicit effort on a same-model cold resume. Re-select the
      // complete configured value under the existing write lease, after runner setup.
      if (!same(agent.model.current(), selection)) agent.model.select(selection)
      if (!same(agent.model.current(), selection)) refuse()
    }
  })
  ctx.on('llm/stream', (opts, next) => {
    // Guard every dispatch, not just the first: a model switch or independently
    // configured auxiliary call must not silently route this job elsewhere.
    if (!owner || !effective || !same(opts, effective)) refuse()
    if (!confirmed && opts.sessionId === owner && opts.purpose === undefined) {
      confirmed = true
      const { provider, model, reasoningEffort } = opts
      report({ confirmed: { provider, model, reasoningEffort }, sessionId: owner })
    }
    return next()
  }, { prepend: true })
}
