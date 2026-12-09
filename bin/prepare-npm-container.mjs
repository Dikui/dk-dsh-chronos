#!/usr/bin/env node
// Administrator-only. Never import this entry point into the solver/dispatch path.
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { verifySolverCommit } from '../lib/solver-verification.js'

const usage = 'Usage: chronos-prepare-npm-container <repo> [--ref <trusted-ref>] [--base <trusted-local-image>] [--socket <unix-path>]'
const fail = message => { throw new Error(message) }
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const clean = { HOME: '/nonexistent', PATH: '/usr/bin:/bin', LC_ALL: 'C' }
function frozenInputs(checkout, ref) {
  const git = (args, hint) => {
    try {
      return execFileSync('/usr/bin/git', ['--no-replace-objects', '--no-optional-locks', ...args], {
        cwd: checkout, env: { ...clean, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' },
        stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024, timeout: 15000,
      })
    } catch { fail(hint) }
  }
  const headSha = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], 'Cannot freeze commit: check the repo and trusted local --ref (default: refs/heads/main).').toString().trim()
  if (!oid.test(headSha)) fail('Cannot freeze commit: unsupported Git object ID.')
  const files = {}
  for (const name of ['package.json', 'package-lock.json']) {
    const hint = `Commit a regular root ${name} to the trusted ref; no checkout files or symlinks are used.`
    const entry = git(['ls-tree', '--full-tree', headSha, '--', name], hint).toString()
    const match = /^100(?:644|755) blob ([0-9a-f]+)\t([^\n]+)\n$/.exec(entry)
    if (!match || !oid.test(match[1]) || match[2] !== name) fail(hint)
    files[name] = git(['cat-file', 'blob', match[1]], `Cannot read committed ${name}; check Git objects and the 32 MiB snapshot budget.`)
  }
  return { headSha, files }
}

// Accept registry tags/ranges and npm registry aliases, never git shorthands, filesystem or URL specs.
const registryRange = /^(?:npm:(?:@[\w.-]+\/)?[\w.-]+@)?(?!\.\.?$)[a-zA-Z0-9.*~^<>=|+ -]+$/
const modulePath = /^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)*node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/
const tarball = /^https:\/\/registry\.npmjs\.org\/[a-zA-Z0-9@._+%/-]+\.tgz$/
const integrity = /^sha(?:1|256|384|512)-[a-zA-Z0-9+/]+=*$/
function validateManifests(files) {
  const hint = 'Use a standalone npm package and a reviewed v2/v3 lock with integrity-pinned public npm registry packages (no workspace, git, file, private URL or override sources).'
  let pkg, lock
  try { [pkg, lock] = ['package.json', 'package-lock.json'].map(name => JSON.parse(files[name])) } catch { fail('Commit valid UTF-8 JSON in package.json and package-lock.json.') }
  if (!pkg?.scripts?.test || typeof pkg.scripts.test !== 'string' || !pkg.scripts.test.trim()) fail('Commit an explicit npm test script in package.json.')
  if (pkg.workspaces || pkg.overrides || ![2, 3].includes(lock?.lockfileVersion) || !lock.packages?.['']) fail(hint)
  for (const [path, entry] of [['', pkg], ...Object.entries(lock.packages)]) {
    if (!entry || typeof entry !== 'object' || entry.link) fail(hint)
    if (path && (!modulePath.test(path) || path.split('/').some(s => s === '.' || s === '..') ||
      !tarball.test(entry.resolved) || !integrity.test(entry.integrity))) fail(hint)
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const spec of Object.values(entry[group] ?? {})) if (typeof spec !== 'string' || !registryRange.test(spec)) fail(hint)
    }
  }
}

const imageID = /^sha256:[a-f0-9]{64}$/
async function physicalSocket(explicit) {
  const hint = 'Select a trusted local Unix Docker context or pass --socket /absolute/path/to/docker.sock; start the engine and check existing access.'
  let path = explicit
  if (path === undefined) {
    // Read the administrator's current context only for discovery, never for image operations.
    let host = !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST
    if (!host) {
      try { host = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
        cwd: '/', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000,
      }).trim() } catch { fail(hint) }
    }
    if (!host.startsWith('unix:///')) fail(hint)
    path = host.slice(7)
  }
  if (!isAbsolute(path)) fail(hint)
  const socket = await realpath(path).catch(() => fail(hint))
  if (socket.length > 104 || /[\p{Cf}\p{Cc}]/u.test(socket) || !(await lstat(socket)).isSocket()) fail(hint)
  return socket
}

async function buildImage(socket, base, files) {
  const root = await mkdtemp(join(tmpdir(), 'chronos-npm-'))
  try {
    const config = join(root, 'config'), context = join(root, 'context'), iid = join(root, 'image-id')
    await mkdir(config); await mkdir(context)
    const docker = (args, hint, build = false) => {
      try { return execFileSync('docker', ['--config', config, '--host', `unix://${socket}`, ...args], {
        cwd: root, env: { ...clean, PATH: process.env.PATH, HOME: root, DOCKER_BUILDKIT: '0', DOCKER_API_VERSION: '1.44' },
        timeout: build ? 600000 : 15000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', build ? 'ignore' : 'pipe', 'ignore'],
      }) } catch { fail(hint) }
    }
    const baseHint = 'Cannot inspect local base on this socket. Check Docker 25+ access and stage an audited node:22-bookworm image locally, or supply --base <trusted-local-image-id>. No automatic pull.'
    let info
    try { info = JSON.parse(docker(['image', 'inspect', '--format', '{{json .}}', '--', base], baseHint)) } catch { fail(baseHint) }
    if (!imageID.test(info?.Id) || info.Os !== 'linux' || !info.Config || Object.keys(info.Config.Volumes ?? {}).length || info.Config.OnBuild?.length) {
      fail('Use a trusted local Linux Node base without VOLUME or ONBUILD instructions.')
    }
    const recipe = `FROM ${info.Id}
WORKDIR /opt/chronos
COPY package.json package-lock.json ./
RUN test -x /bin/bash && /usr/local/bin/node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<22 || (major===22 && minor<19)) process.exit(1)' && npm ci --ignore-scripts --include=dev --no-audit --no-fund
`
    for (const [name, data] of Object.entries({ ...files, Dockerfile: recipe })) await writeFile(join(context, name), data, { flag: 'wx' })
    docker(['build', '--pull=false', '--rm', '--force-rm', '--iidfile', iid, context],
      'Dependency image build failed. Check classic local Engine build support, Node >=22.19, bash, npm, lock consistency and public registry connectivity; install scripts are disabled.', true)
    const image = (await readFile(iid, 'utf8').catch(() => '')).trim()
    if (!imageID.test(image)) fail('Build did not return an immutable local image ID; check the Docker Engine and retry.')
    return image
  } finally { await rm(root, { recursive: true, force: true }) }
}

async function main() {
  const { values, positionals } = parseArgs({ options: {
    ref: { type: 'string', default: 'refs/heads/main' }, base: { type: 'string', default: 'node:22-bookworm' },
    socket: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  }, allowPositionals: true })
  if (values.help) return process.stdout.write(`${usage}\n`)
  if (positionals.length !== 1 || !values.ref || !values.base) fail(usage)
  const checkout = await realpath(positionals[0]).catch(() => fail('Cannot open repo: provide its local checkout directory.'))
  const { files, headSha } = frozenInputs(checkout, values.ref)
  validateManifests(files)
  const socket = await physicalSocket(values.socket)
  const image = await buildImage(socket, values.base, files)
  const solverContainer = { socket, image, testCommand: 'npm test' }
  process.stderr.write(`Verifying commit ${headSha} offline with ${image}.\n`)
  const verification = await verifySolverCommit({ checkout, headSha, command: solverContainer.testCommand, container: solverContainer })
  if (!verification.ok) {
    if (verification.code === 'check_failed') fail('Isolated npm test failed. Check the committed test script and its Linux/offline dependencies; do not apply this image.')
    fail(`${verification.tail} Check the physical socket, local image, 120 s budget and Chronos snapshot limits; do not apply this image.`)
  }
  process.stdout.write(`${JSON.stringify({ solverContainer }, null, 2)}\n`)
}

main().catch(error => {
  const message = error.stopUnconfirmed ? 'Cannot confirm verification container cleanup. Inspect chronos-solver containers on this engine before retrying.' : error.message
  process.stderr.write(`${message}\n`); process.exitCode = 1
})
