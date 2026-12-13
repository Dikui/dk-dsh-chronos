// medium/regression: native Pstack dispatch avoids private background credentials without bypassing delivery gates.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chronos } from '../lib/chronos.js'
import { normalizeConfig } from '../lib/config.js'
import { Git } from '../lib/git.js'
import { JobQueue } from '../lib/queue.js'
import { StateStore } from '../lib/state.js'
import { FakeGitHub } from './fixtures/fake-github.mjs'

const repo = 'team/project', modelSelection = { provider: 'signed-in', model: 'fixture' }
const sessionRef = 'session-10000000-0000-4000-8000-000000000001'
const reviewerRef = 'session-10000000-0000-4000-8000-000000000002'
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args], { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()

function setup(t, run, settings = {}, executionMode = 'pstack') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chronos-native-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'checkout'), remote = join(root, 'remote')
  git(root, 'init', '--bare', '-b', 'main', remote); git(root, 'clone', remote, path)
  writeFileSync(join(path, 'source.txt'), 'initial'); git(path, 'add', 'source.txt'); git(path, 'commit', '-m', 'initial'); git(path, 'push', 'origin', 'main')
  const github = new FakeGitHub(); github.getRepo = async () => ({ owner: github.owner, clone_url: remote }); github.checkRuns = async () => []
  github.openIssue(1, { title: 'Correct the result', body: '## Plan\nFix the result.\n## Acceptance\n- The result is corrected.' })
  const config = normalizeConfig({ storageDir: join(root, 'state'), executionMode, startFrom:'all-open', repos:[{ repo, path, modelSelection, mergeMode:'branch', testCommand:'test -f source.txt', ...settings }] })
  const state = new StateStore(config.storageDir), queue = new JobQueue(), calls = []
  const e = new Chronos({
    config, github, git:new Git(), state, queue, now:() => new Date(github.clock), logger:{ info(){},warn(){},error(){} },
    pstackHostSession:{ status:async () => ({ available:true, reason:'ready' }), run:async args => {
      calls.push(args.role)
      return {...await run(args), inspected:true, readPaths:new Set(['source.txt'])} // fixture stands in for a Host session which inspected the issue
    } },
    invokeSolver:async () => assert.fail('native dispatch must not call a CLI solver'),
  })
  e.ensureGlobalEndpoint = async () => assert.fail('native dispatch must not prepare a background endpoint')
  const cycle = async () => { await e.pollAll(); await queue.onIdle() }
  const record = () => state.getIssue(repo, 1)
  return { e, cycle, record, path, remote, github, calls, state }
}

const candidate = JSON.stringify({ status:'candidate_ready', summary:'Corrected the result', classification:'bug', publicApiChanged:false, reproduction:{status:'reproduced',detail:'Wrong result'}, acceptanceEvidence:['Result fixed'] })

export { repo, modelSelection, sessionRef, reviewerRef, git, setup, candidate }
