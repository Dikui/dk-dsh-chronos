import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelError } from './model-runtime.js'

const shipped = { private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } } }
const guard = fileURLToPath(new URL('./model-guard.js', import.meta.url))

// rc.5 rewrites cordis.yml even for --dump-config. Boot in an owned sibling
// profile; KEEP DSH_HOME for session journal/leases, home patch and credentials.
// Never boot/mutate the source profile or duplicate its credential store.
export function prepareModelProfile(profile, selection, cwd, env) {
  const home = env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const profiles = resolve(cwd, home === '~' ? homedir() : home.startsWith('~/') ? join(homedir(), home.slice(2)) : home, 'profiles')
  const source = join(profiles, profile)
  mkdirSync(profiles, { recursive: true })
  const parent = realpathSync(profiles)
  const dir = mkdtempSync(join(parent, 'chronos-run-'))
  const cleanup = () => {
    if (dirname(dir) !== parent || !basename(dir).startsWith('chronos-run-')) throw modelError()
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    const manifest = join(source, 'package.json')
    if (existsSync(source) && (lstatSync(source).isSymbolicLink() || !statSync(source).isDirectory())) throw modelError()
    if (existsSync(manifest)) copyFileSync(manifest, join(dir, 'package.json'))
    else if (profile === 'headless' && !existsSync(source)) writeFileSync(join(dir, 'package.json'), JSON.stringify(shipped), { mode: 0o600 })
    else throw modelError()
    // Copy mutable boot input; do not link cordis.yml, package.json or the
    // source patch back to the operator's profile. No plugin install/update.
    const sourcePatch = join(source, 'cordis.patch.yml')
    if (existsSync(sourcePatch)) copyFileSync(sourcePatch, join(dir, 'cordis.patch.yml'))
    const deps = join(source, 'node_modules')
    if (existsSync(deps)) symlinkSync(realpathSync(deps), join(dir, 'node_modules'), 'dir')
    const patch = join(dir, 'binding.patch.yml')
    writeFileSync(patch, JSON.stringify([{ id: 'agent-default-model', config: selection },
      // rc.5's optional title request independently selects the default effort.
      // Keep the normal non-LLM title fallback without making a second model call.
      { id: 'session-title-llm', disabled: true },
      { insert: [{ id: 'chronos-model-guard', name: guard, config: { selection } }] }]), { mode: 0o600 })
    return { profile: basename(dir), patch, cleanup }
  } catch (err) { cleanup(); throw err }
}
