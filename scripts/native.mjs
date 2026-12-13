import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { discover, nativePassed } from './suites.mjs'

if (process.platform !== 'darwin') throw Error('Native acceptance requires macOS Seatbelt')
const runtime = process.env.CHRONOS_TEST_NODE || process.execPath
if (!isAbsolute(runtime)) throw Error('CHRONOS_TEST_NODE must be absolute')
const node = realpathSync(runtime)
const {native} = discover()
const required = new Map(Object.entries({
  'pstack-checks':2, 'pstack-host-autonomy':2, 'pstack-native-dispatch':3,
  'simple-workflow':1, 'solver-verification':11,
}).map(([name,count]) => [`${name}.isolation.test.mjs`,count]))
for (const name of required.keys()) if (!native.includes(name)) throw Error(`Missing native suite: ${name}`)

const root = mkdtempSync('/private/tmp/chronos-suite-')
function copy(path) {
  if (realpathSync(path) !== join(process.cwd(),path)) throw Error('Unexpected symlink in test sources')
  mkdirSync(dirname(join(root,path)),{recursive:true})
  copyFileSync(path,join(root,path))
}
try {
  for (const name of ['home','dsh','tmp']) mkdirSync(join(root,name),{mode:0o700})
  copy('package.json'); copy('scripts/native-guard.mjs')
  copy('docs/issue-solver/v1/wire.schema.json')
  for (const dir of ['lib','test']) {
    for (const name of readdirSync(dir,{recursive:true})) {
      if (dir === 'lib' ? name.endsWith('.js') : native.includes(name) || name.endsWith('.fixture.mjs') || name.startsWith('fixtures/') && name.endsWith('.mjs')) copy(join(dir,name))
    }
  }
  const env = {HOME:join(root,'home'),DSH_HOME:join(root,'dsh'),TMPDIR:join(root,'tmp'),
    PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'}
  const flags = ['--permission','--allow-child-process',`--allow-fs-read=${node}`,
    '--allow-fs-read=/bin','--allow-fs-read=/usr/bin',
    ...[root,'/private/tmp/chronos-verify-*'].flatMap(p => [`--allow-fs-read=${p}`,`--allow-fs-write=${p}`]),
    '--import','./scripts/native-guard.mjs','--test','--test-isolation=none','--test-reporter=tap']
  for (const name of native) {
    const result = spawnSync(node,[...flags,`test/${name}`],{cwd:root,env,encoding:'utf8',timeout:120000})
    console.log(name); process.stdout.write(result.stdout ?? '')
    if (!nativePassed(result.status,result.stdout ?? '',required.get(name) ?? 1)) {
      console.error(result.error?.code ?? result.stderr ?? 'Native coverage incomplete')
      process.exitCode = 1
    }
  }
} finally {
  rmSync(root,{recursive:true,force:true})
}
