import z from '@deepseek-ai/schemastery'

// Host-facing schema (settings UI / validation). Defaults and checks that
// matter at runtime live in config.js so they apply even without the host.
export const Repo = z.object({
  repo: z.string().required().description('GitHub 仓库，owner/name'),
  path: z.string().required().description('本机仓库路径（主检出目录）'),
  solver: z.union(['legacy', 'pstack']).default('legacy').description('仓库执行器；pstack 仅由管理员显式启用'),
  solverCommand: z.string().description('受信 pstack-issue-solver 可执行文件绝对路径'),
  solverConfigFile: z.string().description('管理员私有 (0600) 的 provider JSON 文件绝对路径，不放在检出或工作树内'),
  solverReview: z.union(['solver', 'downstream']).default('solver').description('新的原生 DSH 任务始终独立审查；此项仅控制兼容执行器。'),
  solverChecks: z.array(z.object({ id:z.string(), argv:z.array(z.string()) })).default([]).description('委托执行器在工作树中运行的检查（参数数组，不经 shell）'),
  solverBenchmarks: z.array(z.object({ id:z.string(), argv:z.array(z.string()), metrics:z.array(z.string()) })).default([])
    .description('管理员委托新原生会话的隔离基准（绝对命令、固定参数、允许返回的数值指标）；仅用于调查，不算验收回执。'),
  // Schemastery validates a missing object as `{}` before its children, so a
  // required field inside would make the whole block mandatory. `.default(undefined)`
  // keeps the block optional while still validating socket/image when it is set.
  solverContainer: z.object({
    socket: z.string().required().description('管理员管理的本地 Docker Unix socket 物理路径'),
    image: z.string().required().description('已预置可信工具链的本地 Docker 镜像 ID（sha256:…，不是标签）'),
    testCommand: z.string().description('仅在容器内运行的独立复验命令；省略时继承仓库 testCommand。'),
  }).default(undefined).description('可选：为新原生任务提供离线 Shell 和冻结提交复验。npm 项目可先用 chronos-prepare-npm-container <仓库路径> 生成已验证的配置。'),
  solverCiMode: z.union(['required', 'local-only']).default('required').description('原生新任务自动交付到 main 时，执行全部已列出的必需检查；列表为空不代表远端 CI 通过。local-only 仅用于没有必需检查的 PR。不绕过分支保护。'),
  solverRequiredChecks: z.array(z.string()).default([]).description('必需 GitHub 检查，格式为 appId:checkName'),
  solverVerificationChecks: z.array(z.object({id:z.string(),command:z.string()})).default([])
    .description('原生 main 交付：主复验之外的必需隔离检查，最多八条。每条使用独立快照，任一失败都不能交付。'),
  solverSensitivePaths: z.array(z.string()).default([]).description('必须人工审批的仓库相对文件或目录前缀（字面路径，不支持通配符）'),
  solverAllowPatchBump: z.boolean().default(false).description('预授权原生 main 交付：根 package.json 仅 version 补丁号加一时免除此文件的路径审批。'),
  solverProbeBaseline: z.boolean().default(false).description('仓库空闲时主动在原生 main 基线上运行隔离复验。健康结果不作为候选通过凭据。'),
  solverMaxRepairs: z.number().min(0).max(5).default(3),
  solverDeadlineSec: z.number().min(1).max(86400).default(1800)
    .description('外部 repository 执行器的单轮时限（秒）。Chronos 原生 Host 轮次不设时限，由维护者手动停止。'),
  solverPlan: z.string().default('').description('没有 Issue 计划时使用的公开处理计划'),
  solverAcceptance: z.array(z.string()).default([]).description('没有显式 Issue 验收标准时使用的公开标准；留空时读取期望结果，或根据原文先调查'),
  remote: z.string().default('origin').description('推送用的 remote'),
  baseBranch: z.string().default('main').description('合入目标分支'),
  mergeMode: z.union(['direct', 'pr', 'branch']).default('direct')
    .description('direct：将已验证提交推到绑定的目标分支；pr：开 PR 并通过 API 合并；branch：只推修复分支，一律等待在 Chronos 插件中审核'),
  testCommand: z.string().default('').description('独立复验命令；原生会话和 Pstack 必须在冻结的候选提交复验成功，无命令不交付。'),
  maintainers: z.array(z.string()).default([]).description('仓库级维护者 GitHub 登录名；个人仓库所有者自动包含，组织仓库只认此名单。只影响公开契约与跨组件改动的自动交付，不绕过敏感路径、审查或必需检查。'),
  trustedAuthors: z.array(z.string()).default([]).description('旧 CLI/Pstack 交付策略的额外可信作者；原生 simple-v1 交付改用 maintainers 与仓库所有者决定哪些改动类别可自动走完。'),
  extraInstructions: z.string().default('').description('追加给该仓库会话的说明'),
  closeOnMerge: z.boolean().default(true).description('合入后关闭 issue'),
  enabled: z.boolean().default(true),
  modelSelection: z.object({
    provider: z.string().description('DSH 服务商 ID'),
    model: z.string().description('该服务商目录中的模型 ID'),
    reasoningEffort: z.string().description('可选；只填该模型支持的推理强度 ID'),
  }).description('此仓库的处理模型。不指定时不运行，不使用全局默认模型。'),
  sessionProfile: z.string().default('').description('覆盖全局 sessionProfile'),
  permissionMode: z.union(['', 'workspace-write', 'read-only']).default('').description('覆盖全局 permissionMode'),
})

const shape = z.object({
  executionMode: z.string().description('新 Issue 的执行模式；请在 Chronos 中从当前 DSH 模式选择。留空沿用原仓库设置，已入队任务不变。'),
  pstackCommand: z.string().description('仅用于兼容旧后台执行器：pstack-issue-solver 的绝对路径'),
  pstackRunnerConfigFile: z.string().description('仅用于兼容旧后台执行器：管理员私有 runner 配置文件的绝对路径'),
  repos: z.array(Repo).default([]).description('监控的仓库'),
  githubToken: z.string().role('secret').default('').description('留空时依次用 GITHUB_TOKEN、GH_TOKEN、gh auth token'),
  githubApiUrl: z.string().default('https://api.github.com'),
  pollIntervalSec: z.number().min(10).default(120).description('轮询间隔（秒）'),
  concurrency: z.number().description('旧配置兼容项，已忽略；每个仓库同时处理一个 Issue。'),
  sessionBackend: z.union(['cli', 'host']).default('cli').description('cli：独立 headless 进程。host：须支持原仓库归组且沙盒仅限 worktree；当前不支持，拒绝启动，不回退 cli。'),
  dshCommand: z.string().default('dsh').description('dsh 可执行文件'),
  verificationNode: z.string().description('原生独立复验的可信 node 绝对路径，留空使用宿主运行时；不影响容器。'),
  sessionProfile: z.string().default('headless').description('处理 issue 时用的 dsh profile'),
  permissionMode: z.union(['workspace-write', 'read-only']).default('workspace-write').description('仅允许受限预设，强制 approval-policy never；read-only 需部署相应预设'),
  managementAccess: z.union(['local', 'network'])
    .description('仓库配置与审核写权限的来源。local：仅 loopback 上的所有者 GUI；network：允许来自其他地址的已登录所有者浏览器，但仍要求同源、x-dk-chronos 头且拒绝转发头。'),
  startFrom: z.union(['now', 'all-open']).default('now').description('首次启动时：now 只处理之后的新 issue；all-open 处理所有打开的 issue'),
  storageDir: z.string().default('').description('状态、日志和 worktree 的目录，默认 $DSH_HOME/storages/dk-dsh-chronos'),
  worktreeRoot: z.string().default('').description('worktree 目录，默认 <storageDir>/worktrees'),
  botMarker: z.string().default('<!-- dk-dsh-chronos -->').description('标识插件写入的状态反馈，避免将其作为议题补充。'),
})

// Schemastery resolves an explicit null like an omitted value, so a per-key
// `.default('local')` would silently accept a malformed managementAccess switch.
// Keep the documented default for a missing key and reject null here; lib/config.js
// enforces the same rule for hosts that skip schema validation.
export const Config = z.transform(shape, value => {
  if (value.managementAccess === null) throw new Error('managementAccess 只能为 local 或 network')
  return { ...value, managementAccess: value.managementAccess ?? 'local' }
})
