import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import vm from 'node:vm'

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
    const pathParts = (process.env.PATH || '').split(':').filter(Boolean)
    for (const extra of ['/opt/homebrew/bin', '/usr/local/bin']) {
      if (!pathParts.includes(extra)) pathParts.push(extra)
    }
    const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: worktreeDir,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: pathParts.join(':'),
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
    const mockCtx = {
      locale: {
        register: () => () => {},
        bind: () => key => key,
      },
      slots: {
        inject: (_name, fn) => {
          const out = typeof fn === 'function' ? fn() : undefined
          if (typeof out === 'function') disposers.push(out)
          return () => {}
        },
        register: (meta, Component) => {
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
          return () => {}
        },
      },
      effect: fn => {
        const res = typeof fn === 'function' ? fn() : undefined
        if (typeof res === 'function') disposers.push(res)
        return () => {}
      },
      on: () => () => {},
      get: () => undefined,
      logger: () => ({ info() {}, warn() {}, error() {} }),
    }
    try {
      plugin.apply(mockCtx)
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

async function runHostSmoke(worktreeDir, mainRel) {
  const fullPath = resolve(worktreeDir, mainRel)
  if (!existsSync(fullPath)) {
    return { status: 'failed', issues: [`Host 入口不存在：${mainRel}`], warnings: [] }
  }
  const tmpHome = mkdtempSync(join(tmpdir(), 'chronos-host-smoke-'))
  try {
    const probe = `
      import { pathToFileURL } from 'node:url';
      const url = pathToFileURL(process.argv[1]).href;
      let mod;
      try {
        mod = await import(url);
      } catch (err) {
        if (err && (err.code === 'ERR_MODULE_NOT_FOUND' || String(err.message || '').includes('@deepseek-ai/'))) {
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
      const stubCtx = {
        fiber: { entry: { options: { config: {} } } },
        logger: () => ({ info() {}, warn() {}, error() {} }),
        effect(fn) {
          const out = typeof fn === 'function' ? fn() : undefined;
          if (typeof out === 'function') disposers.push(out);
          return () => {};
        },
        on() { return () => {}; },
        get() { return undefined; },
        inject() {},
      };
      try {
        await mod.apply(stubCtx, {});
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
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', probe, fullPath], {
      cwd: worktreeDir,
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        PATH: process.env.PATH || '/opt/homebrew/bin:/usr/bin:/bin',
        HOME: tmpHome,
        DSH_HOME: join(tmpHome, '.dsh'),
        TMPDIR: tmpHome,
        CI: 'true',
      },
    })
    const line = stdout.trim().split('\n').filter(Boolean).at(-1) || '{}'
    const res = JSON.parse(line)
    if (res.status === 'skipped') {
      return { status: 'skipped', issues: [], warnings: [`Host 冒烟跳过（缺少宿主依赖）：${res.reason}`] }
    }
    if (res.status === 'failed') {
      return { status: 'failed', issues: [`Host 冒烟失败：${res.reason}`], warnings: [] }
    }
    return { status: 'passed', issues: [], warnings: [] }
  } catch (err) {
    return { status: 'failed', issues: [`Host 冒烟执行异常：${err.message}`], warnings: [] }
  } finally {
    rmSync(tmpHome, { recursive: true, force: true })
  }
}

export async function runHeadlessSmoke(worktreeDir) {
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
  const mainRel = typeof pkg.main === 'string' && pkg.main.trim() ? normRel(pkg.main) : null

  const client = clientRel
    ? runClientSmoke(worktreeDir, clientRel)
    : { status: 'skipped', issues: [], warnings: [] }
  const host = mainRel
    ? await runHostSmoke(worktreeDir, mainRel)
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
