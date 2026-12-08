import z from '@deepseek-ai/schemastery'

// Host-facing schema (settings UI / validation). Defaults and checks that
// matter at runtime live in config.js so they apply even without the host.
export const Repo = z.object({
  repo: z.string().required().description('GitHub 仓库，owner/name'),
  path: z.string().required().description('本机仓库路径（主检出目录）'),
  solver: z.union(['legacy', 'pstack']).default('legacy').description('仓库执行器；pstack 仅由管理员显式启用'),
  solverCommand: z.string().description('受信 pstack-issue-solver 可执行文件绝对路径'),
  solverConfigFile: z.string().description('管理员私有 (0600) 的 provider JSON 文件绝对路径，不放在检出或工作树内'),
  solverReview: z.union(['solver', 'downstream']).default('solver'),
  solverChecks: z.array(z.object({ id:z.string(), argv:z.array(z.string()) })).default([]).description('委托执行器在工作树中运行的检查（参数数组，不经 shell）'),
  solverCiMode: z.union(['required', 'local-only']).default('required').description('PR 默认要求 GitHub 检查；仅在明确选用本地复验的 PR 仓库设为 local-only，且必需检查列表须为空。不会绕过 GitHub 分支保护。'),
  solverRequiredChecks: z.array(z.string()).default([]).description('必需 GitHub 检查，格式为 appId:checkName'),
  solverSensitivePaths: z.array(z.string()).default([]).description('必须人工审批的仓库相对文件或目录前缀（字面路径，不支持通配符）'),
  solverMaxRepairs: z.number().min(0).max(3).default(3),
  solverDeadlineSec: z.number().min(1).max(86400).default(1800),
  solverPlan: z.string().default('').description('没有 Issue 计划时使用的公开处理计划'),
  solverAcceptance: z.array(z.string()).default([]).description('没有显式 Issue 验收标准时使用的公开标准；留空时读取期望结果，或根据原文先调查'),
  remote: z.string().default('origin').description('推送用的 remote'),
  baseBranch: z.string().default('main').description('合入目标分支'),
  mergeMode: z.union(['direct', 'pr', 'branch']).default('direct')
    .description('direct：变基后直接推到基线；pr：开 PR 并通过 API 合并；branch：只推修复分支，一律等待在 Chronos 插件中审核'),
  testCommand: z.string().default('').description('独立复验命令；原生会话和 Pstack 必须在冻结的候选提交复验成功，无命令不交付。'),
  trustedAuthors: z.array(z.string()).default([]).description('除仓库创建者外，可适用自动合入策略、可请求首次处理或重试的 GitHub 用户；不能通过评论审批'),
  includeLabels: z.array(z.string()).default([]).description('非空时只处理带其中任一标签的 issue'),
  excludeLabels: z.array(z.string()).default([]).description('带其中任一标签的 issue 不处理'),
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

export const Config = z.object({
  executionMode: z.string().description('新 Issue 的执行模式；请在 Chronos 中从当前 DSH 模式选择。留空沿用原仓库设置，已入队任务不变。'),
  pstackCommand: z.string().description('仅用于兼容旧后台执行器：pstack-issue-solver 的绝对路径'),
  pstackRunnerConfigFile: z.string().description('仅用于兼容旧后台执行器：管理员私有 runner 配置文件的绝对路径'),
  repos: z.array(Repo).default([]).description('监控的仓库'),
  githubToken: z.string().role('secret').default('').description('留空时依次用 GITHUB_TOKEN、GH_TOKEN、gh auth token'),
  githubApiUrl: z.string().default('https://api.github.com'),
  pollIntervalSec: z.number().min(10).default(120).description('轮询间隔（秒）'),
  concurrency: z.number().min(1).default(1).description('同时处理的 issue 数，1 即排队'),
  sessionBackend: z.union(['cli', 'host']).default('cli').description('cli：独立 headless 进程。host：须支持原仓库归组且沙盒仅限 worktree；当前不支持，拒绝启动，不回退 cli。'),
  dshCommand: z.string().default('dsh').description('dsh 可执行文件'),
  sessionProfile: z.string().default('headless').description('处理 issue 时用的 dsh profile'),
  permissionMode: z.union(['workspace-write', 'read-only']).default('workspace-write').description('仅允许受限预设，强制 approval-policy never；read-only 需部署相应预设'),
  startFrom: z.union(['now', 'all-open']).default('now').description('首次启动时：now 只处理之后的新 issue；all-open 处理所有打开的 issue'),
  storageDir: z.string().default('').description('状态、日志和 worktree 的目录，默认 $DSH_HOME/storages/dk-dsh-chronos'),
  worktreeRoot: z.string().default('').description('worktree 目录，默认 <storageDir>/worktrees'),
  botMarker: z.string().default('<!-- dk-dsh-chronos -->').description('插件评论里的隐藏标记，用来识别并忽略自己的评论'),
  approveCommand: z.string().default('/approve').description('兼容旧配置；GitHub 评论审批已停用，请在 Chronos 的议题卡片审核。'),
  retryCommand: z.string().default('/retry'),
})
