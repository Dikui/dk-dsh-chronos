import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isPluginName, isSafeLocalPath } from './config.js'

const GIT_BIN = existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git'

function writeText(root, relPath, content) {
  const full = join(root, relPath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

function buildUiClientSource(name, title) {
  const safeId = JSON.stringify(name)
  const safeTitle = JSON.stringify(title)
  return `// Browser entry: keep helpers local so DSH can replay this script safely.
;(() => {
  window.__ModuleLoader__.load({
    id: ${safeId},
    factory(require) {
      const { createElement: h } = require('react')
      const ID = ${safeId}
      const messages = {
        zh: { title: ${safeTitle}, ready: '插件已就绪，请在 Chronos 流水线中继续迭代功能。' },
        en: { title: ${safeTitle}, ready: 'Plugin is ready. Continue iterating via Chronos pipeline.' },
      }

      function Icon() {
        return h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.75 },
          h('rect', { x: 4, y: 4, width: 16, height: 16, rx: 4 }),
          h('path', { d: 'M8 12h8M12 8v8' }))
      }

      function Panel({ t }) {
        return h('div', {
          style: {
            boxSizing: 'border-box',
            padding: '24px',
            color: 'var(--dsw-alias-label-primary, inherit)',
            background: 'var(--dsw-alias-bg-base, transparent)',
            lineHeight: 1.65,
          },
        },
        h('h2', { style: { margin: '0 0 8px', fontSize: '16px', fontWeight: 600 } }, t('title')),
        h('p', { style: { margin: 0, fontSize: '13px', color: 'var(--dsw-alias-label-secondary, inherit)' } }, t('ready')))
      }

      return {
        name: ID,
        inject: ['locale', 'slots'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(ID, messages), \`\${ID}: dictionaries\`)
          const t = ctx.locale.bind(ID)
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID, locale: ID }, Panel))
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: ID, order: 40, locale: ID, label: () => t('title') }, Icon))
        },
      }
    },
  })
})()
`
}

function buildLightUiClientSource(name, title) {
  const safeId = JSON.stringify(name)
  const safeTitle = JSON.stringify(title)
  return `// Browser entry (lightweight UI enhancement without standalone sidebar panel).
;(() => {
  window.__ModuleLoader__.load({
    id: ${safeId},
    factory() {
      const ID = ${safeId}
      const messages = {
        zh: { title: ${safeTitle}, ready: '轻量界面增强已加载。' },
        en: { title: ${safeTitle}, ready: 'Lightweight UI enhancement loaded.' },
      }

      return {
        name: ID,
        inject: ['locale'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(ID, messages), \`\${ID}: dictionaries\`)
          ctx.locale.bind(ID)
        },
      }
    },
  })
})()
`
}

function buildIconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" fill="none">
  <rect x="6" y="6" width="24" height="24" rx="7" stroke="#5299e5" stroke-width="2.5"/>
  <path d="M12 18h12M18 12v12" stroke="#45b982" stroke-width="2.5" stroke-linecap="round"/>
</svg>
`
}

function runGit(cwd, args) {
  return execFileSync(GIT_BIN, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

export function scaffoldPlugin({ name, targetDir, template = 'backend', description = '' }) {
  if (!isPluginName(name)) throw new Error(`Invalid plugin name: ${String(name)}`)
  if (!isSafeLocalPath(targetDir)) throw new Error(`Invalid target directory: ${String(targetDir)}`)
  if (template !== 'backend' && template !== 'ui-light' && template !== 'with-ui') {
    throw new Error(`Invalid template: ${String(template)}`)
  }
  if (existsSync(targetDir)) {
    const entries = readdirSync(targetDir)
    if (entries.length > 0) {
      throw new Error(`Target directory is not empty: ${targetDir}`)
    }
  } else {
    mkdirSync(targetDir, { recursive: true })
  }

  const hasClient = template === 'with-ui' || template === 'ui-light'
  const hasFullPanel = template === 'with-ui'
  const cleanDesc = String(description || `${name} DSH plugin`).trim().slice(0, 200)
  const filesCreated = []

  const pkg = {
    name,
    version: '0.1.0',
    description: cleanDesc,
    license: 'MIT',
    type: 'module',
    main: './lib/index.js',
    exports: {
      '.': './lib/index.js',
      ...(hasClient ? {
        './client': './client.js',
        './locale/*.json': './locale/*.json',
      } : {}),
      ...(hasFullPanel ? { './icon': './icon.svg' } : {}),
      './package.json': './package.json',
      './cordis.patch.yml': './cordis.patch.yml',
    },
    files: [
      'lib/',
      ...(hasClient ? ['client.js', 'locale/*.json'] : []),
      ...(hasFullPanel ? ['icon.svg'] : []),
      'cordis.patch.yml',
      'README.md',
    ],
    engines: {
      node: '>=20',
    },
    scripts: {
      test: 'node --test test/*.test.mjs',
      verify: 'node scripts/verify.mjs',
    },
    dsh: {
      bundle: {
        patch: './cordis.patch.yml',
      },
      ...(hasClient ? {
        client: {
          platform: 'web',
          immediately: true,
          inject: hasFullPanel
            ? [
              '@deepseek-ai/dsh-client-locale',
              '@deepseek-ai/dsh-client-ui-layout',
              '@deepseek-ai/dsh-client-ui-sidebar',
            ]
            : [
              '@deepseek-ai/dsh-client-locale',
              '@deepseek-ai/dsh-client-ui-layout',
            ],
        },
      } : {}),
      market: {
        name: { en: name, zh: name },
        description: { en: cleanDesc, zh: cleanDesc },
        category: 'utility',
      },
    },
  }

  const add = (rel, content) => {
    writeText(targetDir, rel, content)
    filesCreated.push(rel)
  }

  add('package.json', `${JSON.stringify(pkg, null, 2)}\n`)
  add('cordis.patch.yml', `- insert:\n    - id: ${name}\n      name: ${name}\n      config: {}\n`)
  add('lib/index.js', `export const name = ${JSON.stringify(name)}
export const inject = []

export function apply(ctx, _config) {
  const logger = typeof ctx?.logger === 'function' ? ctx.logger(name) : ctx?.logger
  if (typeof logger?.info === 'function') {
    logger.info(\`[\${name}] plugin loaded\`)
  }
}
`)

  if (hasClient) {
    add('client.js', hasFullPanel ? buildUiClientSource(name, name) : buildLightUiClientSource(name, name))
    add('locale/zh.json', `${JSON.stringify({ meta: { title: name, description: cleanDesc } }, null, 2)}\n`)
    add('locale/en.json', `${JSON.stringify({ meta: { title: name, description: cleanDesc } }, null, 2)}\n`)
  }
  if (hasFullPanel) {
    add('icon.svg', buildIconSvg())
  }

  add('test/basic.test.mjs', hasClient ? `import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apply, name } from '../lib/index.js'

test('exports DSH plugin entry', () => {
  assert.equal(name, ${JSON.stringify(name)})
  assert.equal(typeof apply, 'function')
})

test('client script and locale files are valid', () => {
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  new Function(client)
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
  assert.equal(typeof zh.meta?.title, 'string')
  assert.equal(typeof en.meta?.title, 'string')
})
` : `import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, name } from '../lib/index.js'

test('exports DSH plugin entry', () => {
  assert.equal(name, ${JSON.stringify(name)})
  assert.equal(typeof apply, 'function')
})
`)

  add('.gitignore', 'node_modules/\n*.log\n.env\n.env.*\n.scratch/\n*.tgz\n')
  add('scripts/verify.mjs', `import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const cmd = join(homedir(), '.local', 'bin', 'dsh-dev')
const result = spawnSync(cmd, ['test', '.'], { stdio: 'inherit' })
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
`)
  add('docs/agents/push-rules.md', `# 推送规则

- 默认目标：\`origin\`，\`main\`。
- 提交信息沿用 Conventional Commits。

## 版本文件

- 根目录 \`package.json\` 的 \`version\`
- 根目录 \`package-lock.json\`（若存在）
`)
  add('.github/workflows/test.yml', `name: test

on:
  push:
    branches: ['**']

permissions:
  contents: read

jobs:
  test:
    name: test
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm test
      - run: npm pack --dry-run --ignore-scripts
`)
  add('README.md', `# ${name}\n\n${cleanDesc}\n\n## Test & Verify\n\n\`\`\`bash\nnpm test\nnpm run verify\n\`\`\`\n`)

  // Initialize local Git repository only; never create or push to a remote.
  runGit(targetDir, ['init', '-b', 'main'])
  runGit(targetDir, ['add', '-A'])
  runGit(targetDir, ['-c', 'user.name=Chronos', '-c', 'user.email=chronos@local', 'commit', '-m', 'chore: initialize DSH plugin scaffold'])
  const initialCommit = runGit(targetDir, ['rev-parse', 'HEAD'])

  return {
    filesCreated,
    initialCommit,
    branch: 'main',
    version: '0.1.0',
  }
}
