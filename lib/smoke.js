import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import vm from 'node:vm'
import { buildSafeScriptEnv } from './push-rules.js'

const execFileAsync = promisify(execFile)
const FORBIDDEN_PACK_RE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.scratch|\.archify|\.git|node_modules)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/

function normRel(p) {
  return String(p || '').replaceAll('\\', '/').replace(/^\.\//, '')
}

function collectPatchTargets(pkg) {
  const raw = pkg?.dsh?.bundle?.patch
  if (typeof raw === 'string' && raw.trim()) return [normRel(raw.trim())]
  if (Array.isArray(raw)) return raw.filter(v => typeof v === 'string' && v.trim()).map(normRel)
  return []
}

function collectExportTargets(pkg) {
  const exps = pkg?.exports
  if (typeof exps === 'string') return [{ key: '.', path: normRel(exps) }]
  if (!exps || typeof exps !== 'object') return []
  const out = []
  for (const [key, val] of Object.entries(exps)) {
    if (typeof val === 'string' && !key.includes('*') && !val.includes('*')) {
      out.push({ key, path: normRel(val) })
    }
  }
  return out
}

export async function runStaticAndPackChecks(worktreeDir, { pushRules } = {}) {
  const startedAt = Date.now()
  const issues = []
  const warnings = []
  let packedFiles = []

  const pkgPath = join(worktreeDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return {
      ok: false,
      issues: ['缺少 package.json'],
      warnings,
      packedFiles,
      durationMs: Date.now() - startedAt,
      summary: 'L1 静态检查失败：缺少 package.json',
    }
  }

  let pkg
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch (err) {
    return {
      ok: false,
      issues: [`package.json 解析失败：${err.message}`],
      warnings,
      packedFiles,
      durationMs: Date.now() - startedAt,
      summary: 'L1 静态检查失败：package.json 解析错误',
    }
  }

  if (!pkg.name || typeof pkg.name !== 'string') issues.push('package.json 缺少有效的 name')
  if (!pkg.version || typeof pkg.version !== 'string') issues.push('package.json 缺少有效的 version')

  const patchTargets = collectPatchTargets(pkg)
  if (patchTargets.length === 0) {
    issues.push('package.json 缺少 dsh.bundle.patch 声明')
  }
  for (const rel of patchTargets) {
    const abs = resolve(worktreeDir, rel)
    if (!existsSync(abs)) {
      issues.push(`dsh.bundle.patch 指向的文件不存在：${rel}`)
    } else {
      const content = readFileSync(abs, 'utf8').trim()
      if (!content) issues.push(`dsh.bundle.patch 文件为空：${rel}`)
    }
  }

  if (typeof pkg.main === 'string' && pkg.main.trim()) {
    const mainRel = normRel(pkg.main)
    if (!existsSync(resolve(worktreeDir, mainRel))) {
      issues.push(`package.json main 入口不存在：${mainRel}`)
    }
  }

  const exportTargets = collectExportTargets(pkg)
  for (const { key, path: rel } of exportTargets) {
    if (!existsSync(resolve(worktreeDir, rel))) {
      issues.push(`exports["${key}"] 指向的文件不存在：${rel}`)
    }
  }

  for (const art of pushRules?.buildArtifacts || []) {
    const rel = normRel(art)
    if (!existsSync(resolve(worktreeDir, rel))) {
      issues.push(`push-rules.md 声明的构建产物缺失：${rel}`)
    }
  }

  const clientExport = exportTargets.find(e => e.key === './client')?.path || (existsSync(join(worktreeDir, 'client.js')) ? 'client.js' : null)

  // Inspect tarball contents offline via npm pack --dry-run --json --ignore-scripts.
  const tmpCache = mkdtempSync(join(tmpdir(), 'chronos-npm-cache-'))
  try {
    const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: worktreeDir,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildSafeScriptEnv().PATH,
        CI: 'true',
        npm_config_cache: tmpCache,
        npm_config_audit: 'false',
        npm_config_fund: 'false',
      },
    })
    const parsed = JSON.parse(stdout)
    const files = parsed?.[0]?.files || []
    packedFiles = files.map(f => normRel(f.path)).filter(Boolean)
    const packedSet = new Set(packedFiles)

    if (!packedSet.has('package.json')) issues.push('打包产物缺少 package.json')
    for (const rel of patchTargets) {
      if (!packedSet.has(rel)) issues.push(`打包产物缺少 dsh.bundle.patch：${rel}`)
    }
    if (clientExport && !packedSet.has(clientExport)) {
      issues.push(`打包产物缺少客户端入口：${clientExport}`)
    }
    for (const rel of packedFiles) {
      if (FORBIDDEN_PACK_RE.test(rel)) {
        issues.push(`打包产物包含禁止文件：${rel}`)
      }
    }
  } catch (err) {
    warnings.push(`npm pack --dry-run 不可用，已降级为清单文件检查：${String(err?.message || '').split('\n')[0]}`)
  } finally {
    rmSync(tmpCache, { recursive: true, force: true })
  }

  const ok = issues.length === 0
  return {
    ok,
    issues,
    warnings,
    packedFiles,
    durationMs: Date.now() - startedAt,
    summary: ok
      ? `L1 静态与打包检查通过（${packedFiles.length || exportTargets.length} 个文件）`
      : `L1 静态与打包检查失败：${issues.slice(0, 3).join('；')}`,
  }
}

function makeFakeElement(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    id: '',
    textContent: '',
    style: {},
    dataset: {},
    children: [],
    setAttribute() {},
    getAttribute() { return null },
    appendChild(child) { this.children.push(child); return child },
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
  }
}

function runClientSmoke(worktreeDir, clientRel) {
  const issues = []
  const warnings = []
  const fullPath = resolve(worktreeDir, clientRel)
  if (!existsSync(fullPath)) {
    return { status: 'failed', issues: [`客户端入口不存在：${clientRel}`], warnings }
  }

  let code
  try {
    code = readFileSync(fullPath, 'utf8')
    new Function(code)
  } catch (err) {
    return { status: 'failed', issues: [`客户端脚本语法错误：${err.message}`], warnings }
  }

  const loaded = []
  const headChildren = []
  const bodyChildren = []
  let activeListeners = 0
  const listenerAdd = () => { activeListeners += 1 }
  const listenerRemove = () => { activeListeners = Math.max(0, activeListeners - 1) }
  const winObj = {
    __ModuleLoader__: {
      load(mod) { loaded.push(mod) },
    },
    addEventListener: listenerAdd,
    removeEventListener: listenerRemove,
    location: { origin: 'http://127.0.0.1:0', href: 'http://127.0.0.1:0/' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  }
  const docObj = {
    hidden: false,
    head: { appendChild(el) { headChildren.push(el); return el } },
    body: { appendChild(el) { bodyChildren.push(el); return el } },
    getElementById(id) {
      return [...headChildren, ...bodyChildren].find(el => el.id === id) || null
    },
    createElement: makeFakeElement,
    addEventListener: listenerAdd,
    removeEventListener: listenerRemove,
    querySelector() { return null },
    querySelectorAll() { return [] },
  }

  const ctx = vm.createContext({
    window: winObj,
    document: docObj,
    globalThis: winObj,
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    MutationObserver: class { observe() {} disconnect() {} },
    URL,
  })

  try {
    vm.runInContext(code, ctx, { timeout: 3000 })
    vm.runInContext(code, ctx, { timeout: 3000 })
  } catch (err) {
    return { status: 'failed', issues: [`client.js 重复加载冲突：${err.message}`], warnings }
  }

  if (loaded.length === 0) {
    warnings.push('client.js 未调用 window.__ModuleLoader__.load（跳过工厂执行）')
    return { status: 'passed', issues, warnings }
  }

  const disposers = []
  const modDef = loaded[loaded.length - 1]
  let plugin
  try {
    const reactStub = {
      Fragment: Symbol.for('react.fragment'),
      StrictMode: Symbol.for('react.strict_mode'),
      Suspense: Symbol.for('react.suspense'),
      createElement: () => null,
      cloneElement: el => el,
      createContext: defaultValue => ({
        Provider: () => null,
        Consumer: () => null,
        _currentValue: defaultValue,
      }),
      forwardRef: render => render,
      memo: comp => comp,
      lazy: () => () => null,
      startTransition: fn => (typeof fn === 'function' ? fn() : undefined),
      useCallback: fn => fn,
      useContext: ctxObj => ctxObj?._currentValue,
      useDebugValue: () => {},
      useDeferredValue: v => v,
      useEffect: () => {},
      useId: () => 'chronos-smoke-id',
      useImperativeHandle: () => {},
      useInsertionEffect: () => {},
      useLayoutEffect: () => {},
      useMemo: fn => (typeof fn === 'function' ? fn() : undefined),
      useReducer: (reducer, init, initFn) => [typeof initFn === 'function' ? initFn(init) : init, () => {}],
      useRef: v => ({ current: v }),
      useState: v => [typeof v === 'function' ? v() : v, () => {}],
      useSyncExternalStore: (_sub, getSnap) => (typeof getSnap === 'function' ? getSnap() : undefined),
      useTransition: () => [false, fn => (typeof fn === 'function' ? fn() : undefined)],
    }
    reactStub.default = reactStub
    const reactDomStub = {
      createPortal: node => node,
      flushSync: fn => (typeof fn === 'function' ? fn() : undefined),
    }
    const reactDomClientStub = {
      createRoot: () => ({ render() {}, unmount() {} }),
      hydrateRoot: () => ({ render() {}, unmount() {} }),
    }
    plugin = typeof modDef.factory === 'function'
      ? modDef.factory(name => {
        if (name === 'react') return reactStub
        if (name === 'react-dom') return reactDomStub
        if (name === 'react-dom/client') return reactDomClientStub
        throw new Error(`Unexpected client require: ${name}`)
      })
      : modDef
  } catch (err) {
    return { status: 'failed', issues: [`client.js factory 执行失败：${err.message}`], warnings }
  }

  if (plugin && typeof plugin.apply === 'function') {
    const slots = new Set()
    const register = () => () => {}
    const mockCtx = {
      uiSession: { adapter: { current: null } },
      sidebarRight: {},
      sidebarRightTabs: { register },
      shortcuts: { register },
      locale: {
        register,
        bind: () => key => key,
      },
      slots: {
        inject: (_name, fn) => mockCtx.effect(fn),
        entriesOfSlot: name => [...slots].filter(entry => entry.name === name),
        register: (meta, Component) => {
          slots.add(meta)
          if (typeof Component === 'function' && !/^class\s/.test(Function.prototype.toString.call(Component))) {
            try {
              const extra = typeof meta?.inject === 'function' ? meta.inject() : null
              Component({ t: k => k, ...(extra && typeof extra === 'object' ? extra : {}) })
            } catch (err) {
              if (err instanceof ReferenceError || err instanceof SyntaxError) {
                issues.push(`client.js 组件试渲染失败：${err.message}`)
              } else {
                warnings.push(`client.js 组件试渲染提示（缺少宿主服务字段可忽略）：${err?.message || String(err)}`)
              }
            }
          }
          return () => slots.delete(meta)
        },
      },
      inject: (names, fn) => {
        const missing = names.filter(name => !mockCtx.get(name))
        if (missing.length) {
          warnings.push(`client.js 未模拟可选服务：${missing.join(', ')}`)
          return () => {}
        }
        return mockCtx.effect(() => fn(mockCtx))
      },
      effect: fn => {
        const res = typeof fn === 'function' ? fn() : undefined
        if (typeof res === 'function') disposers.push(res)
        return () => {}
      },
      on: () => () => {},
      get: name => name.split('.').reduce((obj, key) => obj?.[key], mockCtx),
      logger: () => ({ info() {}, warn() {}, error() {} }),
    }
    try {
      mockCtx.effect(() => plugin.apply(mockCtx))
    } catch (err) {
      issues.push(`client.js apply() 抛出异常：${err.message}`)
    }
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch (err) {
        issues.push(`client.js dispose 清理异常：${err.message}`)
      }
    }
    if (activeListeners > 0) {
      issues.push(`client.js 卸载后仍有 ${activeListeners} 个全局事件监听未清理`)
    }
  }

  const withoutDswFallbacks = code.replace(/var\(\s*--dsw-[^)]*\)/g, '')
  const standaloneHexCount = (withoutDswFallbacks.match(new RegExp(HEX_COLOR_RE.source, 'g')) || []).length
  if (standaloneHexCount >= 3) {
    warnings.push(`client.js 存在 ${standaloneHexCount} 处独立硬编码颜色（已忽略 --dsw-* 回退色），建议改用宿主主题变量`)
  }

  return { status: issues.length === 0 ? 'passed' : 'failed', issues, warnings }
}

// dsh-dev removes its install when L2 finishes. A fresh worktree may still
// need the locked runtime dependencies to import the packaged host entry.
async function prepareHostDir(worktreeDir, pkg, packedFiles, env, signal) {
  const missing = Object.keys(pkg.dependencies || {}).some(name => !existsSync(join(worktreeDir, 'node_modules', name)))
  if (!missing || !packedFiles?.length) return worktreeDir

  const pnpm = existsSync(join(worktreeDir, 'pnpm-lock.yaml'))
  const lock = pnpm ? 'pnpm-lock.yaml' : 'package-lock.json'
  const dir = join(env.HOME, 'project')
  for (const rel of [...packedFiles, lock]) {
    const source = join(worktreeDir, rel)
    if (isAbsolute(rel) || rel.split('/').includes('..') || !lstatSync(source).isFile()) {
      throw new Error(`无效的打包文件：${rel}`)
    }
    const dest = join(dir, rel)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(source, dest)
  }
  const args = pnpm
    ? ['install', '--prod', '--frozen-lockfile', '--ignore-scripts']
    : ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']
  await execFileAsync(pnpm ? 'pnpm' : 'npm', args, { cwd: dir, env, signal, timeout: 120_000 })
  return dir
}

async function runHostSmoke(worktreeDir, mainRel, pkg, { packedFiles, signal }) {
  if (packedFiles?.length && !packedFiles.includes(mainRel)) {
    return { status: 'failed', issues: [`打包产物缺少 Host 入口：${mainRel}`], warnings: [] }
  }
  const fullPath = resolve(worktreeDir, mainRel)
  if (!existsSync(fullPath)) {
    return { status: 'failed', issues: [`Host 入口不存在：${mainRel}`], warnings: [] }
  }
  const tmpHome = mkdtempSync(join(tmpdir(), 'chronos-host-smoke-'))
  try {
    const env = {
      PATH: buildSafeScriptEnv().PATH,
      HOME: tmpHome,
      DSH_HOME: join(tmpHome, '.dsh'),
      TMPDIR: tmpHome,
      CI: 'true',
      // DSH may be running under Electron. Its executable must run the Node probe.
      ELECTRON_RUN_AS_NODE: '1',
    }
    const dir = await prepareHostDir(worktreeDir, pkg, packedFiles, env, signal)
    const probe = `
      import { pathToFileURL } from 'node:url';
      const url = pathToFileURL(process.argv[1]).href;
      let mod;
      try {
        mod = await import(url);
      } catch (err) {
        if (err?.code === 'ERR_MODULE_NOT_FOUND' && err.message.includes("Cannot find package '@deepseek-ai/")) {
          process.stdout.write(JSON.stringify({ status: 'skipped', reason: err.message }) + '\\n');
          process.exit(0);
        }
        process.stdout.write(JSON.stringify({ status: 'failed', reason: err?.message || String(err) }) + '\\n');
        process.exit(0);
      }
      if (typeof mod.apply !== 'function') {
        process.stdout.write(JSON.stringify({ status: 'failed', reason: 'missing exported apply() function' }) + '\\n');
        process.exit(0);
      }
      const disposers = [];
      const register = () => () => {};
      const stubCtx = {
        fiber: { entry: { options: { config: {} } } },
        logger: () => ({ info() {}, warn() {}, error() {} }),
        sessionProjections: { register },
        connection: { fetch: { register }, authentication: {} },
        webServer: { register },
        systemPrompt: { section: register },
        tools: { register, include: register },
        skills: { register },
        commands: { register },
        storageDomain: {
          async open(spec) {
            const tables = new Map();
            for (const name of Object.keys(spec.tables)) {
              const rows = new Map();
              rows.put = async (key, value) => { rows.set(key, value); };
              tables.set(name, rows);
            }
            return { table: name => tables.get(name), close: () => tables.clear() };
          },
        },
        effect(fn) {
          const out = typeof fn === 'function' ? fn() : undefined;
          if (typeof out === 'function') disposers.push(out);
          return () => {};
        },
        on() { return () => {}; },
        get(name) { return name.split('.').reduce((obj, key) => obj?.[key], stubCtx); },
        inject(names, fn) {
          if (names.every(name => stubCtx.get(name))) stubCtx.effect(() => fn(stubCtx));
        },
      };
      try {
        const dispose = await mod.apply(stubCtx, {});
        if (typeof dispose === 'function') disposers.push(dispose);
      } catch (err) {
        process.stdout.write(JSON.stringify({ status: 'failed', reason: 'apply() threw: ' + (err?.message || String(err)) }) + '\\n');
        process.exit(0);
      }
      for (const d of disposers.reverse()) {
        try { await d(); } catch (err) {
          process.stdout.write(JSON.stringify({ status: 'failed', reason: 'dispose() threw: ' + (err?.message || String(err)) }) + '\\n');
          process.exit(0);
        }
      }
      process.stdout.write(JSON.stringify({ status: 'passed' }) + '\\n');
    `
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', probe, resolve(dir, mainRel)], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
      env,
      signal,
    })
    const line = stdout.trim().split('\n').filter(Boolean).at(-1) || '{}'
    const res = JSON.parse(line)
    if (res.status === 'skipped') {
      return { status: 'skipped', issues: [], warnings: [`Host 冒烟跳过（缺少宿主依赖）：${res.reason}`] }
    }
    if (res.status !== 'passed') {
      return { status: 'failed', issues: [`Host 冒烟失败：${res.reason || '未收到有效的检查结果'}`], warnings: [] }
    }
    return { status: 'passed', issues: [], warnings: [] }
  } catch (err) {
    return { status: 'failed', issues: [`Host 冒烟执行异常：${err.message}`], warnings: [] }
  } finally {
    rmSync(tmpHome, { recursive: true, force: true })
  }
}

export async function runHeadlessSmoke(worktreeDir, options = {}) {
  const startedAt = Date.now()
  const pkgPath = join(worktreeDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return {
      ok: false,
      client: { status: 'skipped', issues: [], warnings: [] },
      host: { status: 'failed', issues: ['缺少 package.json'], warnings: [] },
      durationMs: Date.now() - startedAt,
      summary: 'L3 冒烟失败：缺少 package.json',
    }
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const exportTargets = collectExportTargets(pkg)
  const clientRel = exportTargets.find(e => e.key === './client')?.path || (existsSync(join(worktreeDir, 'client.js')) ? 'client.js' : null)
  const mainRel = exportTargets.find(e => e.key === '.')?.path
    || (typeof pkg.main === 'string' && pkg.main.trim() ? normRel(pkg.main) : null)

  const client = clientRel
    ? runClientSmoke(worktreeDir, clientRel)
    : { status: 'skipped', issues: [], warnings: [] }
  const host = mainRel
    ? await runHostSmoke(worktreeDir, mainRel, pkg, options)
    : { status: 'skipped', issues: [], warnings: [] }

  const ok = client.status !== 'failed' && host.status !== 'failed'
  const allIssues = [...client.issues, ...host.issues]
  return {
    ok,
    client,
    host,
    durationMs: Date.now() - startedAt,
    summary: ok
      ? `L3 无头冒烟通过（client: ${client.status}, host: ${host.status}）`
      : `L3 无头冒烟失败：${allIssues.slice(0, 3).join('；')}`,
  }
}
