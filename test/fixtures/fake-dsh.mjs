#!/usr/bin/env node
// Stand-in for `dsh --profile headless --json ... -`. Reads the prompt from
// stdin and acts on a scenario keyword in the issue title:
//   [fix]      commit a fix and report success
//   [decide]   commit a fix but ask for a decision
//   [nothing]  write no result file
//   [breaktests] commit a fix that makes the repo's test command fail
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

const args = process.argv.slice(2)
const sid = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : `session-${randomUUID()}`
const rows = JSON.parse(readFileSync(args[args.indexOf('--patch') + 1], 'utf8'))
const modelSelection = rows.find(row => row.id === 'agent-default-model').config
writeSync(3, JSON.stringify({ ready: modelSelection }) + '\n')
let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { prompt += c })
process.stdin.on('end', () => {
  writeSync(3, JSON.stringify({ confirmed: modelSelection, sessionId: sid }) + '\n')
  if (process.env.FAKE_DSH_LOG) appendFileSync(process.env.FAKE_DSH_LOG, JSON.stringify({ args, cwd: process.cwd(), sessionId: sid, modelSelection }) + '\n')
  console.log(JSON.stringify({ type: 'session', sessionId: sid, cwd: process.cwd() }))
  const final = () => console.log(JSON.stringify({ type: 'final', sessionId: sid, reason: { kind: 'completed' } }))
  const expected = process.env.FAKE_DSH_OWNER_INSTRUCTION
  if (expected && args.includes('--session-id')) {
    if (!prompt.includes(expected)) throw Error('Missing original owner instruction')
    const turnId = prompt.match(/^turnId: ([a-f0-9-]{36})$/m)[1]
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
    writeFileSync('.chronos/result.json', JSON.stringify({summary:'已核对 parser 修复。', mergeRequest:{turnId, headSha, requiresPassingTests:false}}))
    return final()
  }
  const resultPath = prompt.match(/写到 `([^`]+result\.json)`/)[1]
  const scenario = (prompt.match(/\[(fix|decide|nothing|breaktests)\]/) || [])[1] || 'fix'
  if (scenario === 'nothing') return final()
  const n = prompt.match(/issue #(\d+)/)?.[1] || prompt.match(/#(\d+)/)[1]
  const retryNote = prompt.match(/本次重试的补充说明[^\n]*\n(`{3,})text\n([\s\S]*?)\n\1(?:\n|$)/)?.[2]
  writeFileSync(`fix-${n}.txt`, (scenario === 'breaktests' ? 'broken' : 'fixed') + (retryNote ? `\n${retryNote}` : '') + '\n')
  execFileSync('git', ['add', '.'])
  if (execFileSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim()) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', `Repair issue #${n}`])
  }
  mkdirSync(dirname(resultPath), { recursive: true })
  writeFileSync(resultPath, JSON.stringify({
    classification: 'bug', reproduced: true, reproduction: 'test x', fixed: true, testsPassed: true,
    publicApiChanged: scenario === 'decide', needsDecision: scenario === 'decide', decisionReason: scenario === 'decide' ? '方案 A 还是 B' : '',
    summary: `analysis for #${n}`,
  }))
  final()
})
