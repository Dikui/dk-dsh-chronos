// issue-solver/v1 §2, §6 [medium/spec]: real child exchanges exactly one message without inheriting the watcher's privileges.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSolverEndpoint, invokeSolver } from '../lib/pstack-cli.js'

export function fixture(t, body) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'solver-cli-'))); t.after(() => rmSync(dir, {recursive:true,force:true}))
  const repo = {path:join(dir,'checkout'),solverCommand:join(dir,'solver'),solverConfigFile:join(dir,'provider.json')}, root = join(dir,'worktrees')
  for (const p of [repo.path,root,join(dir,'ledger')]) mkdirSync(p)
  writeFileSync(repo.solverCommand, `#!${process.execPath}\n${body}`, {mode:0o700})
  writeFileSync(repo.solverConfigFile, JSON.stringify({ providerId:'provider', stateDir:join(dir,'ledger'), controlKey:'ab'.repeat(32) }), {mode:0o600})
  return {repo,root}
}
test('CLI exchanges bounded UTF-8 JSON via stdin/EOF, with fixed argv and no watcher credentials', async t => {
  const {repo,root} = fixture(t, `const fs=require('fs');const req=JSON.parse(fs.readFileSync(0,'utf8')); if(process.argv.slice(2).join()!=='invoke'||process.env.GITHUB_TOKEN||process.env.NODE_OPTIONS||!JSON.parse(process.env.PSTACK_ISSUE_SOLVER_CONFIG).checkout)process.exit(9);process.stdout.write(JSON.stringify({protocol:req.protocol,kind:'error',runId:req.runId,code:'not_found',message:'无记录'}))`)
  process.env.GITHUB_TOKEN = 'test'; t.after(()=>delete process.env.GITHUB_TOKEN)
  const endpoint=loadSolverEndpoint(repo,root), req={protocol:'issue-solver/v1',op:'get',runId:'first'}
  assert.equal((await invokeSolver(req,endpoint)).message, '无记录')
  chmodSync(repo.solverConfigFile,0o644); assert.throws(()=>loadSolverEndpoint(repo,root))
})

test('malformed, duplicate, oversized, timed-out and nonzero CLI responses are unknown exchanges', async t=>{
  const reply=JSON.stringify({protocol:'issue-solver/v1',kind:'error',runId:'test',code:'unavailable',message:'private'}), request={protocol:'issue-solver/v1',op:'get',runId:'test'}
  for (const body of [`process.stdout.write(${JSON.stringify(reply.replace('"private"','"private","message":"other"'))})`, `process.stdout.write(Buffer.alloc(300000,32))`, `process.stdout.write(Buffer.from([255]))`, `process.stderr.write('privileged data');process.exit(1)`, `setInterval(()=>{},1000)`]) {
    const {repo,root}=fixture(t,body),ep=loadSolverEndpoint(repo,root);await assert.rejects(invokeSolver(request,ep,body.startsWith('setInterval')?100:2000),/exchange could not be verified/)
  }
})
