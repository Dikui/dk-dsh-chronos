// Both installable endpoints use this codec and the exact published v1 schema.
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
const schema = JSON.parse(readFileSync(new URL('../docs/issue-solver/v1/wire.schema.json', import.meta.url)))
export const WIRE_LIMIT = 256 * 1024
function invalid() { throw new TypeError('Invalid issue-solver/v1 message') }
const owns = (obj, key) => Object.hasOwn(obj, key)
const matches = (v, t) => t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isSafeInteger(v) : t === 'null' ? v === null : typeof v === t
// Closed subset used by the immutable v1 schema, not a general schema loader.
function conforms(s, v) {
  if (typeof s === 'boolean') return s
  if (s.$ref) return conforms(schema.$defs[s.$ref.slice(8)], v)
  if (s.type && ![].concat(s.type).some(t => matches(v,t))) return false
  if (owns(s,'const') && v !== s.const || s.enum && !s.enum.includes(v)) return false
  if (s.oneOf && s.oneOf.filter(x => conforms(x,v)).length !== 1 || s.allOf && !s.allOf.every(x=>conforms(x,v)) || s.not && conforms(s.not,v)) return false
  if (s.if && !conforms((conforms(s.if,v) ? s.then : s.else) ?? true,v)) return false
  if (typeof v === 'string') {
    const n = [...v].length
    if (n < s.minLength || n > s.maxLength || (s.minLength > 0 && !v.trim()) || (s.pattern && (!new RegExp(s.pattern,'u').test(v) || /[\r\n]/u.test(v)))) return false
  } else if (typeof v === 'number') {
    if (!Number.isSafeInteger(v) || v < s.minimum || v > s.maximum) return false
  } else if (Array.isArray(v)) {
    if (v.length < s.minItems || v.length > s.maxItems || (s.items && !v.every(x => conforms(s.items,x)))) return false
  } else if (v !== null && typeof v === 'object') {
    if (s.required && !s.required.every(k=>owns(v,k))) return false
    if (s.properties && !Object.keys(v).every(k => owns(s.properties,k) ? conforms(s.properties[k],v[k]) : s.additionalProperties !== false)) return false
  }
  return true
}
export function validateMessage(message) {
  if (Buffer.byteLength(JSON.stringify(message)) > WIRE_LIMIT || !conforms(schema,message)) invalid()
  if (message.op === 'start') {
    const {checks,target,followUp,issue} = message.task
    if ([target.checkout,target.worktree].some(p => !isAbsolute(p) || p.includes('\0')) || target.branch === target.baseBranch || issue.repo.split('/').some(s=>s==='.'||s==='..') || followUp?.parentRunId === message.runId || new Set(checks.map(c=>c.id)).size !== checks.length || checks.some(c=>!c.argv[0].trim()||c.argv.some(a=>a.includes('\0')))) invalid()
  }
  return message
}
// JSON.parse alone loses duplicate keys before validation. Walk the token stream
// once after JSON syntax validation, decoding escaped keys in the same way as JSON.parse.
export function parseMessage(bytes) {
  try { return decode(bytes) } catch (err) {
    throw Object.assign(new TypeError('Invalid issue-solver/v1 message'), { code:err.code==='unsupported_version'?'unsupported_version':'invalid_request', runId:err.runId??null })
  }
}
function decode(bytes) {
  if ((typeof bytes !== 'string' && !(bytes instanceof Uint8Array)) || Buffer.byteLength(bytes) > WIRE_LIMIT) invalid()
  const text = typeof bytes === 'string' ? bytes : new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  const value = JSON.parse(text), stack = []
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]|[^\s"{}\[\]:,]+/gu
  let last
  for (const [t] of text.matchAll(tokens)) {
    if (t === '{' || t === '[') { if (stack.length >= 32) invalid(); stack.push(t==='{' ? new Set() : null) }
    else if (t === '}' || t === ']') stack.pop()
    else if (t === ':') { const k=JSON.parse(last), keys=stack.at(-1); if (!keys || keys.has(k)) invalid(); keys.add(k) }
    last=t
  }
  const runId = typeof value?.runId==='string' && conforms(schema.$defs.id,value.runId) ? value.runId : null
  if (typeof value?.protocol==='string' && value.protocol!=='issue-solver/v1') throw Object.assign(new Error(),{code:'unsupported_version',runId})
  try { return validateMessage(value) } catch { throw Object.assign(new Error(),{code:'invalid_request',runId}) }
}
