// Medium/spec and regression: new native rounds investigate and correct their own drafts without redispatch.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPstackHostBackend } from '../lib/pstack-host-backend.js'

const modelSelection = {provider:'offline',model:'fixture'}
const candidate = {status:'candidate_ready',summary:'Fixed display',classification:'bug',publicApiChanged:false,
  reproduction:{status:'reproduced',detail:'Display showed the wrong result.'},acceptanceEvidence:['Small input displays correctly.','Large input displays correctly.']}
const decisionEvidence = {sources:['result.txt'],observed:'A stored number is exported as text with its leading zero.',
  compatibleAttempt:'Checked a dual-format export against the fixed one-column contract.',whyInsufficient:'An extra column is rejected by the current importer.',
  unavoidableImpact:'Changing the sole column to a numeric value drops leading zeros for old consumers.'}
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trim()
function fixture(t, respond, {workflowVersion='simple-v1', benchmarks, initial='before', ...overrides} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'chronos-self-verify-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const checkout = join(root,'repo'), worktree = join(root,'issue-1')
  git(root,'init','-b','main',checkout); writeFileSync(join(checkout,'result.txt'),initial)
  git(checkout,'add','result.txt'); git(checkout,'-c','user.name=Fixture','-c','user.email=fixture-noreply@example.invalid','commit','-m','seed')
  git(checkout,'worktree','add','-b','issue-1',worktree)
  const baseSha = git(checkout,'rev-parse','HEAD'), roles = [], feedback = []
  const task = {issue:{repo:'example/project',number:1,title:'Display problem',body:''},plan:'Investigate',
    acceptance:['Small input works','Large input works'],checks:[],review:'downstream',deadlineMs:Date.now()+30000,modelSelection,
    target:{checkout,worktree,baseSha,startHeadSha:baseSha,branch:'issue-1',baseBranch:'main'},...overrides}
  const solverTask = {protocol:'issue-solver/v1',op:'start',runId:'fixture',task}
  const row = {solverTask}
  // Stand-in for one authenticated Host session; only the adapter can report reads/writes, not draft JSON.
  const backend = createPstackHostBackend({async run({role,prompt,onSession,onExecution,onDraft,runCheck,runTest}) {
    roles.push(role)
    const sessionRef = `session-00000000-0000-4000-8000-${String(roles.length).padStart(12,'0')}`
    onSession({role,sessionRef}); if (role==='writer') onExecution({sessionRef,confirmedModel:modelSelection})
    const paths = new Set(); let message = prompt
    for(let turn=1;turn<=8;turn++) {
      const write = text => {writeFileSync(join(worktree,'result.txt'),text); paths.add('result.txt')}
      const {value,inspected=true,readPaths=new Set(['result.txt'])} = await respond({role,turn,message,worktree,write,runCheck,runTest})
      const answer = {sessionRef,text:typeof value==='string'?value:JSON.stringify(value),paths,inspected,readPaths}
      message = await onDraft?.(answer)
      if (!message) return answer
      feedback.push(message)
    }
    throw Error('unbounded feedback')
  }},Date.now)
  return {row,roles,feedback,baseSha,worktree, async run(extra = {}) {
    await backend.invoke(solverTask,{read:()=>row,write:patch=>Object.assign(row,patch),writable:true,workflowVersion,benchmarks,...extra})
    await backend.onIdle(); return row.solverHostSnapshot.result
  }}
}

export { modelSelection, candidate, decisionEvidence, git, fixture }
