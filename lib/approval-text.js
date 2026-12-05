// The owner can delegate review by sending an entire command. Never extract a grant from prose.
export function isApprovalText(text, target) {
  if (typeof text !== 'string' || typeof target !== 'string' || !target || text.length > 320) return false
  const value = text.trim()
  return value === '批准' || value === '批准合入' || value === `批准合入 ${target}` || /^approve(?: merge)?$/i.test(value)
    || (/^approve merge into /i.test(value) && value.slice('approve merge into '.length) === target)
}
