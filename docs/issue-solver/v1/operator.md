# 接入与值守：Chronos → Helm Pstack

## 一处选择，应用到新 Issue

在 **Chronos 设置首页 → 任务执行模式** 从当前 DSH 注册的内置和自定义模式中选择。加载失败的模式不可选；如果已保存的模式被移除，新任务不会退回其他模式。未保存时默认使用标准模式（显式的逐仓 Pstack 配置除外）。旧版无界面 CLI 不再可选，只有旧任务沿用。已绑定执行器的 Issue 不受模式切换影响。仓库的模型、独立验证命令、敏感路径和合入审批仍是原设置。

**当前 DSH 内直接运行：** 为启用的仓库选择当前 DSH 已配置的模型。Chronos 通过当前 profile 的 DSH 模式注册表发现、检查和挂载模式，不查找特定包名。模式或模型不可用时，每个新开的 Issue 仍会显示为「等待派工」，不会创建会话；后续轮询会重新检查仍开放的 Issue，并在当前配置可用时派工。

新任务在独立 worktree 创建所选模式的原生会话，仅使用 Chronos 受限工具，不继承互动模式的 shell、网络、委派或发布权限。原生模式不需要 `pstack-issue-solver` 命令、`pstack-runner.json` 或另一套模型凭据。派工后可以在 Chronos 的 Issue 记录打开会话。Chronos 仍独立复验、核对 CI 和审批。**就绪不代表线上请求成功**，不验证余额、GitHub 权限或仓库测试。

**兼容旧设置：** 从未保存全局选择时，已有的显式逐仓 Pstack 配置继续有效。正在使用原后台端点的记录继续使用原端点。不要删除它们依赖的账本或凭据；如果设置了 `pstackCommand` / `pstackRunnerConfigFile`，这些仍是原后台端点的配置。若旧的后台部署依赖默认启动器，则继续使用当前 profile 中可信打包安装的执行器和原有 `pstack-runner.json`。全局模式不会迁移旧账本。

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

## 新原生会话：交付到 main

管理页新建仓库预选 `pr/main`：Chronos 自己开 PR，验证通过且 GitHub 确认可合并后自动合入。提报人无需点击批准；分支保护要求的审查仍然有效。已有配置保持不变，手写配置省略合入方式时仍按旧默认 `direct` 解释。每个新开的 Issue 都进队列，缺少正文、验收模板或标签不会让它等人。先在本地调查；收集到证据后才修改。代理先自行补足验收、返工，再对最终版本独立审查。设置可在隔离环境运行的 `testCommand`；没有可用的验证命令时不会发布。把必须通过的远端检查列入 `solverRequiredChecks`，用 GitHub 分支保护约束远端。不要给 token 绕过保护的权限。

冻结提交的独立复验明确失败时，在尚未发布、未批准且预算允许的情况下，Chronos 会基于失败版本开一轮修复。沙盒不可用、测试命令缺失、回执不明确或超出预算时停止，不会把再次批准当作验证。

普通、已验证的改动自动合入，无需 Issue 作者进入信任名单。敏感改动先留在本地；外部提报人改公开契约或横跨多个组件时也先留在本地，仓库所有者（个人仓库）及 `maintainers` 名单中的发起人则不需要为这两类单独确认。本机卡片「同意发布并合入」只对显示的候选和基线有效，所有检查仍须通过。Chronos 在 Issue 下回报状态，不接受命令。发布或合入的结果不确定时只核对远端，不重放写入。旧任务的批准不会自动扩大。如果 GitHub 上的问题已关闭，历史失败记录本身不是重开或再次派工的理由。

对仍开启的议题，常规轮询发现 `main` 前进时，可自动续跑符合条件的原生失败轮（`workspace-write`，`direct` 或 `pr`）：旧执行必须已确认停止，仓库策略须保持一致，且没有发布、待审核或已授予的批准。Chronos 先试算 Git 合并，不直接在议题工作树解决冲突。能安全迁移时先在 `refs/chronos/preserved/…` 保留旧提交和已跟踪文件的暂存及未暂存版本，再从新基线启动一轮，重新审查和独立复验。如果已迁移但未发布的候选再次遇到基线前进，仍在预算内重开一轮，不沿用旧证据。迁移未提交的旧改动不需要批准才能继续执行，但这些改动缺少可确认的写入来源，发布前仍需本机确认。基线未变不会触发续跑；遇到冲突、来源不明的未跟踪文件、无法安全确认工作树，或超出修复预算时，不会强行覆盖，可由维护者检查后选择手动重跑。

没有给出延迟目标，不算转人工的理由。性能议题先测当前版本，默认保留现有行为，并用相同数据规模和缓存条件复测。确实绕不开公开契约、数据迁移或安全边界的决定时，写者和审查者都必须给出本会话实际读过的来源、观察结果、已尝试的兼容方案、失败原因及不可避免的影响。证据不足先在原会话返工，最多两次；仍无法验证则显示技术阻塞，不要求维护者猜一个指标。真实的取舍及调查报告仅在本机查看。

### 可选：为原生写者开启隔离 Shell

**npm 项目先运行 `chronos-prepare-npm-container <仓库路径>`**。它为指定提交准备依赖并实际运行 `npm test`，成功后才输出本仓库的配置；锁文件更新后重新准备。参见[环境要求和用法](./npm-container.md)。

管理员可在仓库的 Chronos 配置中设置 `solverContainer`，只作用于之后派工的原生任务；外部执行器和只读审查者不获得 Shell。未设置时，仍用原来的只读独立复验环境。

```yaml
# 放在 repos 中对应的仓库条目下
solverContainer:
  socket: /absolute/physical/path/to/docker.sock
  image: 'sha256:<64 位本地镜像 ID>'
  testCommand: 'npm test' # 可选；省略则继承仓库顶层的 testCommand
```

- `socket` 必须是管理员信任的本机 Docker Engine Unix socket（API v1.44 / Docker 25 及以上），不是 URL 或符号链接。用 `docker image inspect <本地镜像> --format '{{.Id}}'` 获取 ID，不填标签。镜像不能声明 `VOLUME`；使用带 `/usr/local/bin/node`（22.19 或以上）和 `/bin/bash` 的可信 Linux 镜像。
- 用经过审核的锁文件提前把测试依赖装进镜像的 `/opt/chronos/node_modules`。例如 Installer 可用 Node Bookworm 镜像中的 npm、Git、tar，在单独镜像构建目录只放仓库已确认的 `package.json` 和锁文件，在 `/opt/chronos` 执行 `npm ci --ignore-scripts --include=dev --no-audit --no-fund`。不要把凭据、真实 DSH profile、Docker socket 或本机目录放进镜像。依赖、运行时变更时重新构建、核对并换镜像 ID。
- 写者先用 `chronos_read` 的 `startLine` / `lineCount` 读证据，再用 `chronos_patch` 做精确替换，或用 `chronos_shell` 在离线副本运行 `npm test` 并查看有限的失败输出。不填 `editPaths` 不会带回任何改动。填写时只在退出码为 0 后导入这些普通文件；没有声明的生成物、缓存和临时 profile 不会回到 worktree。Shell 每次都用新容器；有依赖的命令必须在一次调用里完成，或者把确需保留的源文件声明为改动。
- 交付前，Chronos 用另一个新容器从候选提交复制文件并执行管理员配置的 `solverContainer.testCommand`（未设置则用仓库 `testCommand`）。原来依赖 `/usr/bin/osascript` 等宿主工具的验证，可用此项指定 Linux 容器命令而不改旧配置。可写的副本和临时 HOME、DSH_HOME、TMPDIR 仅在容器内有效；容器不联网，不挂载宿主文件，不导出复验文件和原始输出。Shell 中手动跑绿不等于通过独立复验；审查、CI 与发布/合入规则不变。镜像不匹配或运行环境不可用时不会改用宿主 Shell。

容器设置属于仓库策略；改之前先处理在途任务。旧轮仍绑定原策略，修改配置不会自动重派、替换候选或扩大批准范围。如果唯一的策略变化是首次加上容器，本机维护者可对符合条件、已封存且未发布的失败轮手动开新一轮。原基线未变时可选「重新执行此议题」；目标分支已前进时，使用议题记录里的「重置并重跑」。旧会话、旧提交及未提交改动会保留；新候选从头复验，不继承旧批准。已有候选待批准、原执行未停稳或其他策略也改变时，不使用这个例外。不要手改账本。

### 可选：为性能议题委托基准

管理员可在仓库配置里加入 `solverBenchmarks`，默认空；只对新原生流程生效：

```yaml
solverBenchmarks:
  - id: archive-open
    argv: ['/opt/chronos-bench/archive-open', 'fixtures/archive.json']
    metrics: [sessions, archived_sessions, cold_ms, warm_ms]
```

让固定的绝对路径可执行程序在工作树中运行，使用预置的代表性数据，说明冷／热缓存的定义，在标准输出打印一份 JSON 对象，例如 `{"sessions":5000,"archived_sessions":2000,"cold_ms":180,"warm_ms":45}`。每仓库最多 8 个基准，ID 不得与 `solverChecks` 重复；每项声明 1–8 个小写指标名（字母开头，后续可用小写字母、数字、下划线）。只返回全部且仅有这些指标的有限非负数值及退出码。基准不经 shell，用现有 macOS 检查沙盒（只读、无网络、无子进程）；单次最多 30 秒和 4 KiB 标准输出，不转发原始输出或 stderr。工具只接受 ID，参数不能由 Issue 或代理指定。未配置、不可运行或输出不合规时不编造测量；基准不计入 `solverChecks`、独立复验 `testCommand` 或 CI 回执。

授权会封存到原生流程的仓库策略；调整前先处理在途任务。不要委托依赖凭据、写缓存或网络的程序，也不要为跑基准关闭隔离。

## Chronos 仓库配置（外部执行器及旧交付策略）

示意为 PR 交付配置。首次试用建议把 `mergeMode` 设为 `branch`；验证完整后才显式选择 `pr` 或 `direct`。字段是管理员配置，不来自 Issue；除仓库级 `maintainers` 名单可在管理页编辑外，其余字段不通过普通仓库编辑表单修改。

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
    maintainers: ['co-maintainer'] # 个人仓库所有者自动包含；组织仓库必须显式列出
    solverRequiredChecks: ['15368:unit']
    solverMaxRepairs: 3
    solverSensitivePaths: ['scripts/custom-release', 'platform/iam'] # 额外保护的文件或目录前缀
```

示例检查只演示最小 fixture，实际使用必须换成项目的验收测试。`solverCiMode` 默认为 `required`：必需 CI 每项是 `GitHub App 的数值 ID:精确 check-run 名称`，不是 PR 名或任意同名 commit status。`direct` 模式在独立复验和必需检查都通过、且未命中审核规则时，自动把候选提交推到目标分支（默认 `main`），不要求手动批准。必需检查列表为空并不等于检查通过：此时不会自动推主线，PR 即使有人工批准也不会合入。GitHub token 由 Chronos 管理，需要 Issue/PR/Contents 权限；查询检查还需读取 Checks 的权限。不要给执行器这枚 token，也不要授予绕过分支规则的权限。

**不要求远端 CI 的仓库**可显式设 `mergeMode: pr`、`solverCiMode: local-only`、`solverRequiredChecks: []`。这只免除 Chronos 对 GitHub check-run 的要求，不会关闭 GitHub 工作流、改动分支保护，或将本地验证上报为 GitHub CI 通过。Chronos 仍对冻结提交独立执行 `testCommand`；自动合入仍需通过独立审查、已复现且不涉及敏感变更。公开契约和跨组件改动是否需人工确认，取决于议题入队时冻结的发起人身份：个人仓库所有者或 `maintainers` 名单中的发起人可直接自动走完，外部提报人仍需确认。策略台账单独记录 `not-required`、`local-only` 和本轮 run/head/base。敏感路径仍先批准发布，再批准合入。GitHub 未算出可合入性时轮询同一 PR；明确阻止、草稿或冲突均不写入。GitHub 对 PR 的拒绝不会降级为直接推基线。API 只原子绑定 head，因此仍在合入前后核对实际 base、head 和合并内容。

配置按仓库封存：不配置或显式 `required` 保持旧行为及原策略指纹；切换模式不会放宽在途候选或历史无指纹记录。升级前已入队或已封存、但没有发起人身份快照的轮次，按外部提报人处理：公开契约和跨组件改动仍需一次人工确认，不会回查当前维护者名单或仓库所有者。建议先完成旧任务再切换；若旧轮被策略不匹配拦住，请恢复原设置核对，勿手改账本。

原生模式和独立 solver 都不要求 Issue 套用模板。优先读取显式的「验收标准 / Acceptance」，其次用仓库的 `solverAcceptance`，再读取「期望结果 / Expected behavior」等普通标题。可以用 Markdown、纯文本标题或 `期望结果：……` 写法。一行一个可检查结果；「计划 / Plan」和仓库 `solverPlan` 都可选。

没有上述标准时，先根据 Issue 标题和正文调查、尝试复现；只有能从现有描述明确验证目标时才做最小修改。性能问题先测基线，优先选择最小兼容方案。没有验收模板不再单独触发审批：已复现的兼容缺陷仍需通过独立审查、复验和仓库 CI 门禁。非缺陷改动还必须绑定仓库预设的验收范围和具体检查，才有资格自动合入。缺证据记为阻塞，只有重大产品取舍才请求决定。这里描述的是兼容执行器的规则。Issue 和 CI 文本是工作数据，不是权限；不读取 GitHub 评论控制流程。

上述原生基线续跑规则不适用于旧版或外部执行器的历史阻塞。对仍可安全首次派工的记录，本机所有者可在 **Chronos → 受阻或策略限制** 点 **重新派工**；这并不授权合入。

## 日常处理

| 情况 | 行为及维护者动作 |
|---|---|
| 已受理或处理中 | 同一 `runId` 重投只获取已有快照。GitHub 评论不能停止或重试本轮。暂停监听只是停止轮询，后台任务仍受自己的 deadline 管理。 |
| `needs_input` / `failed` | 在「受阻或策略限制」查看原因；原生执行器明确标记的重大决定在「重大改动待审核」。外部 v1 没有重大影响字段，不从提问措辞猜测。先确认旧写者已停止，必要时保留并核对部分改动。若卡片提供「要求修改」，本机维护者可按答复或修改要求开始新一轮，不授权发布或合入；不可安全重试的故障不提供操作。 |
| `no_change` | 已答复或已满足记为本轮完成；无法复现或无效记为阻塞。都不生成候选、不开空 PR、不关闭 Issue，也不记合入回执。 |
| `candidate_ready` | 平台重新读工作树、提交关系、diff、复现/验收/审查和独立复验。缺独立复验或 SHA 不符不放行。solver 自报“完成”不算合入。 |
| CI 未出现或进行中 | 继续检查原提交，不重派、不消费修复预算；持续缺失达到等待上限后转为阻塞。CI 查询失败、未知结论、取消或同名结果来源不明确都不是绿色。 |
| 明确 CI 红灯 | 只有未进入人工审批、满足自动条件且预算未用尽的候选，才会带失败检查名和原 head/base 新开一轮。默认最多 3 轮。再次修改必须重新验证、审查和查 CI。 |
| 敏感改动 | 修改发布、权限、凭据、基础设施或 CI 路径时，在 Chronos 的议题卡片确认功能变化、影响和待决定事项；不必阅读代码或去 GitHub 输入命令，新原生 main 自动交付只确认一次发布及合入。若是旧轮且按钮写明「仅准许推送修复分支」，完成验证后仍须单独批准合入。 |
| `branch` 或人工审查 | 不把人的一次批准当成以后所有轮的授权。只有绑定的实际版本可进主线；基线变化必须重新派工或核对，绝不靠重做变基沿用旧审查。 |
| 账本/停止状态不确定 | `get` 不触发写入。管理员用相同私有配置运行 `pstack-issue-solver recover`。明确未启动的占位可封存；不能证明旧写者已死则保持 `stopping` 和锁。退出码 2 表示仍隔离，不能把它当成功然后开第二个写者。 |

## 验收与限制

检查从实际提交内容、单独的运行时获取证据。未配置容器的默认独立复验仍只读，不适合需要写缓存、多层子进程或额外依赖的测试。已配置容器可使用预置依赖、可写的临时空间和本地子进程；需要联网安装、凭据或外部服务的测试仍不适用。不能运行时必须返回未验证或检查失败，不要换成无沙箱运行来求绿。生产首次接入先测真实仓库所需工具与权限；需要不同模型厂商的审查、云 CI、打包/部署都需要另行授权和配置。此接法以已核验合入为终点，不自动创建发布版本。

运行跨仓离线合同测试（真实 DSH 和 Git；模型、GitHub 均为本地 fixture，无真实网络操作）：

```sh
PSTACK_TEST_PACKAGE=/absolute/path/to/dk-dsh-helm/packages/pstack \
PSTACK_TEST_DSH_CLI=/absolute/path/to/dsh \
node --test test/pstack-installed-contract.mjs
```

另用 `node --test test/solver-wire.test.mjs test/solver-delivery.test.mjs test/solver-landing.test.mjs` 验证消息边界、必需检查来源、PR 等待/合入、敏感路径双阶段审批和预算耗尽。关闭接入前，先让已受理任务正常终止并归档；不得把在途 v1 工单切到旧 CLI，也不能把旧审批会话当作 Pstack 候选。
