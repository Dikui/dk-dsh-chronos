// Installed-CLI contract fixture. No SDK, HTTP, credentials or real model endpoint.
import { appendFileSync } from 'node:fs'
export const inject = ['llm']
export function apply(ctx) {
  const info = { provider: 'fixture', id: 'fixture-chat', name: 'Fixture',
    reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } }
  const models = [info, { ...info, id: 'fixture-text', name: 'Other fixture' }]
  const exact = (_provider, id) => {
    const model = models.find(candidate => candidate.id === id)
    if (!model) throw Object.assign(new Error('fixture not found'), { code: 'MODEL_NOT_FOUND' })
    return model
  }
  ctx.llm.registerAdapter(['fixture'], {
    providerInfo: id => ({ id, name: id }), providerRetryPolicy: () => undefined,
    listModels: () => models, resolveModel: exact,
    prepareCall: (provider, id) => {
      if (process.env.CHRONOS_FIXTURE_NO_KEY) throw Object.assign(new Error('private fixture credential diagnostic'), { code: 'MISSING_CREDENTIAL' })
      return { model: exact(provider, id), stream: async function* (opts) {
        appendFileSync(process.env.CHRONOS_FIXTURE_CALLS, JSON.stringify([opts.sessionId, opts.provider, opts.model, opts.reasoningEffort]) + '\n')
        yield { type: 'finish', reason: { kind: 'stop' } }
      } }
    },
  })
}
