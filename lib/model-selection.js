// A route is a pair of opaque DSH IDs, not a display name or a slash-delimited string.
// This validates persisted/configured shape only; it is not a catalog or credential check.
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 512
  && id.trim() === id && !/[\x00-\x1f\x7f]/.test(id)

export function isModelSelection(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => ['provider', 'model', 'reasoningEffort'].includes(key))
    && Object.hasOwn(value, 'provider') && validId(value.provider)
    && Object.hasOwn(value, 'model') && validId(value.model)
    && (!Object.hasOwn(value, 'reasoningEffort') || validId(value.reasoningEffort))
}
