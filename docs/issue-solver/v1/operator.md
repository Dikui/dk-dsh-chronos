# 接入与值守：Chronos → Helm Pstack

## 一处选择，应用到新 Issue

在 **Chronos 设置首页 → 任务执行模式** 查看检测结果。选择 **Pstack** 并保存后，所有已启用仓库后续新派的 Issue 使用 Pstack；选择 **标准** 则使用原来的 DSH 执行流程。已入队、正在运行、等 CI 或待批准的 Issue 不改执行器。仓库的模型、独立验证命令、敏感路径和合入审批仍是原设置。功能不启用仓库、不安装插件，也不需要逐仓填写命令和控制文件。

**首次准备（每个后台部署一次）：** 安装兼容的 Helm Pstack 包，让运行 Chronos 的 profile 能从已安装的包定位 `pstack-issue-solver`，或让管理员在 Chronos 的全局配置中指定绝对路径 `pstackCommand`。如果模型尚未就绪，管理员可在 Chronos 的 `storageDir` 放置仅本机运行账号可读写的 `pstack-runner.json`（权限 `0600`），或用全局 `pstackRunnerConfigFile` 指向这样的文件。其内容是 runner 设置本身（不是逐仓控制文件），例如：

```json
{ "dshCommand": "/absolute/path/to/dsh", "adapterModule": "/secure/runtime/company-model-adapter.mjs" }
```

仅使用管理员信任的适配器。若用内置 `deepseek-official`，可在同一私有文件内显式提供 `modelEnv.DEEPSEEK_API_KEY`；不要提交密钥，也不要在管理页、Issue 或日志中填写它。受支持的桌面安装可以省略 `dshCommand`，使用随宿主安装的 headless 启动器。

如果 profile 安装的是指向开发源码的链接，不得把受 Chronos 管理的检出（例如正在监控的 Helm 仓库）同时当作可信执行器。请从打包安装的独立副本提供命令。点击重新检测不创建账本。显式保存 Pstack 时才准备所需的私有端点并验证协议。之后新启用的仓库沿用同一部署。若安装、私有配置、路径或已建账本不符合要求，界面不保存 Pstack；已选择 Pstack 后发生故障也不自动退回标准模式。**就绪不是一次线上模型请求成功**，不验证生产账号余额、GitHub 权限或仓库测试是否能通过。可先在测试仓库启用，验收后再采用自动合入。

**兼容旧设置：** 从未保存全局选择时，已有的显式逐仓 Pstack 配置继续有效。全局模式不是迁移旧账本的工具。依赖原端点的在途任务需要原部署保持可访问，不能用同名新账本顶替。

## 兼容方式：由管理员预先提供独立仓库端点

1. 准备匹配的 Chronos 和 Helm Pstack 包、Node **22.13+** 以及已验证的 DSH headless **0.2.2-rc.5**。从 Pstack 包安装/定位 `pstack-issue-solver`；它的 `invoke` 是短命请求进程，后台 worker 持久化进度。桌面上的 Mode 选择不是后台依赖。两端可独立安装，不需要安装 Boost/Teamwork/Swarm。
2. 用专用 OS 账号运行控制面。**主仓库及其 Git 配置、插件程序、模型适配器和本地配置必须是受信部署输入**。主检出、worktree 根和账本目录互不包含。控制文件、可执行文件和适配器不得位于任务能修改的任何仓库/工作树下。使用物理绝对路径；不要共用可写的系统临时目录作为账本父目录。预建 worktree 根、权限 `0700` 的控制目录；`stateDir` 本身须不存在，由 `init` 排他创建。
3. 在控制目录准备权限 `0600`、由运行账号持有的私有 JSON 文件。示意（替换占位符；勿提交此文件或真实密钥）：

   ```json
   {
     "providerId": "pstack-widget-local",
     "stateDir": "/srv/chronos-control/widget/ledger",
     "checkout": "/srv/checkouts/widget",
     "worktreeRoot": "/srv/chronos-trees",
     "controlKey": "<32 个密码学随机字节的小写 hex，共 64 字符>",
     "runner": {
       "dshCommand": "/absolute/physical/path/to/dsh",
       "adapterModule": "/srv/chronos-control/model-adapter.mjs"
     }
   }
   ```

   模型适配器须能在**隔离的临时 headless 环境**中注册/准备指定 provider、model 和可选 effort。`adapterModule` 是管理员信任的可执行代码，不从 Issue、工作区或模型文本选取；不把桌面 profile、GitHub token、SSH agent 或凭据助手交给模型。若所选路由不可用则停，不自动换模型。`controlKey` 只用于受信控制面，不是模型 API key。每个部署保持稳定的 provider 身份；不把新账本冒充原账本。
4. 初始化一次（下面例子只读取私有配置文件，不把密钥本身写进命令历史）：

   ```sh
   PSTACK_ISSUE_SOLVER_CONFIG="$(< /srv/chronos-control/widget/control.json)" \
     /absolute/path/to/pstack-issue-solver init
   ```

   不在每次启动时运行 `init`；已有目录或损坏账本不得删掉重建来绕过写锁。保留账本并限制备份、进程环境和本机账号权限。

## Chronos 仓库配置

示意为 PR 交付配置。首次试用建议把 `mergeMode` 设为 `branch`；验证完整后才显式选择 `pr` 或 `direct`。字段是管理员配置，不来自 Issue，也不通过普通仓库编辑表单修改。

```yaml
worktreeRoot: /srv/chronos-trees
repos:
  - repo: example/widget
    path: /srv/checkouts/widget
    baseBranch: main
    solver: pstack
    solverCommand: /absolute/path/to/pstack-issue-solver
    solverConfigFile: /srv/chronos-control/widget/control.json
    modelSelection: { provider: my-provider, model: my-model }
    solverReview: solver
    solverChecks:
      - { id: unit, argv: ['/usr/bin/grep', '-qx', 'revised', 'main.txt'] }
    # 独立复验命令，在冻结提交的隔离快照中运行，不在持有 GitHub 凭据的宿主 shell 中执行。
    testCommand: '/usr/bin/grep -qx revised main.txt'
    mergeMode: pr
    solverRequiredChecks: ['15368:unit']
    solverMaxRepairs: 3
    solverSensitivePaths: ['scripts/custom-release', 'platform/iam'] # 额外保护的文件或目录前缀
```

示例检查只演示最小 fixture，实际使用必须换成项目的验收测试。必需 CI 每项是 `GitHub App 的数值 ID:精确 check-run 名称`；不是 PR 名或任意同名 commit status。GitHub token 由 Chronos 管理，需要原有 Issue/PR/Contents 权限，以及读取 Checks 的权限；不要给执行器这枚 token。建议同时开启远端分支保护和必需检查：GitHub merge 接口原子绑定 head，但不能在同次 PUT 原子绑定 base，Chronos 会在前后核对基线与实际合并提交。没有配置 check-run 的 PR **不能**通过人工批准绕过 CI。

Issue 正文提供 `## 计划` 与 `## 验收标准`（或 `## Plan`/`## Acceptance`），后一节一行一个可检查结果。也可用受信仓库默认 `solverPlan`、`solverAcceptance`。没有可执行标准先停下来求证。Issue、评论和 CI 文本是工作数据，不是权限。

## 日常处理

| 情况 | 行为及维护者动作 |
|---|---|
| 已受理或处理中 | 同一 `runId` 重投只获取已有快照。可在绑定 Issue 用可信账号发 `/cancel <runId>` 请求停止；等待终态。暂停监听只是停止轮询，后台任务仍受自己的 deadline 管理。 |
| `needs_input` / `failed` | 查看具体问题或归类原因。先确认旧写者已停止，必要时保留并核对部分改动。用可信 `/retry 说明` 派新一轮；不会把旧轮改成成功。 |
| `no_change` | 不生成候选、不开空 PR；不是一次远端合入回执。 |
| `candidate_ready` | 平台重新读工作树、提交关系、diff、复现/验收/审查和独立复验。缺独立复验或 SHA 不符不放行。solver 自报“完成”不算合入。 |
| CI 未出现或进行中 | 继续检查原提交，不重派、不消费修复预算；持续缺失达到等待上限后转维护者。CI 查询失败、未知结论、取消或同名结果来源不明确都不是绿色。 |
| 明确 CI 红灯 | 只有未进入人工审批、满足自动条件且预算未用尽的候选，才会带失败检查名和原 head/base 新开一轮。默认最多 3 轮。再次修改必须重新验证、审查和查 CI。 |
| 敏感改动 | 修改发布、权限、凭据、基础设施或 CI 路径时，先审查本地候选，**首次批准只同意推修复分支**（推分支可能触发工作流）；完成验证后再单独批准合入。 |
| `branch` 或人工审查 | 不把人的一次批准当成以后所有轮的授权。只有绑定的实际版本可进主线；基线变化必须重新派工或核对，绝不靠重做变基沿用旧审查。 |
| 账本/停止状态不确定 | `get` 不触发写入。管理员用相同私有配置运行 `pstack-issue-solver recover`。明确未启动的占位可封存；不能证明旧写者已死则保持 `stopping` 和锁。退出码 2 表示仍隔离，不能把它当成功然后开第二个写者。 |

## 验收与限制

检查从实际提交内容、单独的运行时获取证据。受限执行不是完整的交互 shell：仓库依赖安装、网络访问、未授权工具、需要写缓存的测试、多层子进程、要求外部服务的任务可能不可用。此时必须返回未验证或检查失败。不要换成无沙箱运行来求绿。生产首次接入先测真实仓库所需工具与权限；需要不同模型厂商的审查、云 CI、打包/部署都需要另行授权和配置。此接法以已核验合入为终点，不自动创建发布版本。

运行跨仓离线合同测试（真实 DSH 和 Git；模型、GitHub 均为本地 fixture，无真实网络操作）：

```sh
PSTACK_TEST_PACKAGE=/absolute/path/to/dk-dsh-helm/packages/pstack \
PSTACK_TEST_DSH_CLI=/absolute/path/to/dsh \
node --test test/pstack-installed-contract.mjs
```

另用 `node --test test/solver-wire.test.mjs test/solver-delivery.test.mjs test/solver-landing.test.mjs` 验证消息边界、必需检查来源、PR 等待/合入、敏感路径双阶段审批和预算耗尽。关闭接入前，先让已受理任务正常终止并归档；不得把在途 v1 工单切到旧 CLI，也不能把旧审批会话当作 Pstack 候选。
