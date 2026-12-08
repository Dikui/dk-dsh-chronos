# dk-dsh-chronos

DeepSeek Harness 插件：监控 GitHub 仓库的 issue。新 issue 出现时，在对应的本地仓库里开一个独立 worktree，拉起 dsh 会话分诊、复现、修复和验证，通过验证后按仓库授权交付。重大影响才进入人工审核；普通任务的阻塞单独记录。

> **选择后台执行模式**：Chronos 设置的「任务执行模式」跟随当前 DSH 注册的 Agent 模式，包括内置和自定义模式。保存后用于所有已启用仓库的新 Issue；已绑定执行器的任务仍使用原模式。模式不可用时，检测到的新 Issue 会显示为「等待派工」，不会自动切换到其他模式。原生会话在独立 worktree 中使用仓库已选模型和 Chronos 受限工具，不继承互动会话的工具权限。未保存全局选择时默认使用「标准」；已有仓库配置优先。旧版 headless CLI 模式已从设置中移除。参见[准备与故障排查](./docs/issue-solver/v1/operator.md)和 [Issue Solver v1 协议](./docs/issue-solver/v1/README.md)。

## 处理流程

以「归档库打开慢」为例：先用现有工具复现和计时，定位瓶颈，尝试不改变现有行为的修复。不要求报告人先报一个毫秒数，也不让他选实现方案。能独立验证的小修按仓库策略交付；必须改变公开契约、迁移已有数据或调整权限时，才说明具体影响，请维护者决定。

**重大改动待审核**只收重大产品决定和敏感候选。**受阻或策略限制**保留无法复现、缺少验证、CI 失败及仅因仓库策略暂不能合入的记录。两组均可查看原因和已有证据；分组不授予操作权限，升级也不会重派或批准已有候选。没有变更且已答复或已满足的任务可显示「已完成」，但不是已合入、也不自动关闭 Issue。

**新 Issue（原生会话 / Pstack）**：Chronos 在独立工作树派工，核对绑定到本轮候选的验收、审查与 `testCommand` 独立复验，再按仓库策略交付。PR 默认要求明确的 GitHub 必需检查；没有配置检查不是通过。仅无远端 CI 要求的仓库可显式设 `mergeMode: pr`、`solverCiMode: local-only`，并将 `solverRequiredChecks` 留空。此时不查 check-run，不代表 GitHub CI 通过；可信作者、已复现且兼容的修复、独立审查、敏感变更审批和 GitHub 分支规则都不变。该选择不会放宽以前的派工。详见[运维手册](./docs/issue-solver/v1/operator.md#chronos-仓库配置)。

**已有旧版 CLI 任务**仍走原流程：

```
轮询 issue / 评论（每个仓库各一对游标）
  → 新 issue 进队列（并发数可配置，默认 1，即排队）
  → 在 <worktreeRoot>/<owner>__<repo>/issue-N 建 worktree，分支 fix/issue-N，基于 <remote>/<baseBranch>
  → 启动受限的 headless 会话，为本次处理绑定仓库指定的服务商、模型和可选推理强度；不回退默认模型
      会话用 triage / diagnosing-bugs / tdd 技能处理，提交到 fix 分支，
      并把结论写到 <worktree>/.chronos/result.json（这个目录已加入 git 忽略）
  → 插件复跑 testCommand（如果配置了）
  → 判定（lib/policy.js）
```

**自动合入**需要同时满足下面几条：
1. 修复前已复现（`reproduced`），且分类为缺陷（`bug`）；
2. 已修复，会话报告测试通过，插件复跑 `testCommand` 也没有失败，并且有新提交、工作区干净；
3. 没有改动公开接口或行为约定（`publicApiChanged=false`），会话也没有要求确认（`needsDecision=false`）；
4. 这条议题尚未进入人工审批。进入后不再套用自动合入条件；原会话按你当轮的指示行动，重启也不会把它变回自动合入。

| 情况 | 结果 |
|---|---|
| 满足条件，作者可信，`mergeMode` 不是 `branch` | 合入 `baseBranch`，回复 issue，关闭 issue，删除 worktree |
| 满足条件，作者不可信，或 `mergeMode: branch` | 推送 `fix/issue-N`（`pr` 模式下另开 PR），列入仓库策略限制，保留维护者的批准入口 |
| 人工审批中 | 原会话按完整指示答复、修改或请求合入。只让它解释或修改，不会因此合入；同一条指示也可以约定满足什么条件后合入 |
| 已有审核提交并被合入（自动、`/approve` 或按指示合入） | 回复合入结果并删除 worktree；工作区有未提交改动或未跟踪文件时保留并提示 |
| issue 在外部被关闭（未合入） | 标记 `done`，删除干净的工作树，保留 `fix/issue-N` 分支以便恢复；有未提交改动或未跟踪文件时保留 |
| 重大决定或证据不足 | 分别进入重大审核或阻塞。旧 CLI 不自动推送受保护路径或被阻塞的候选，不能用批准跳过失败的验证 |
| 出现异常 | 打 `chronos:failed` 标签，回复错误信息 |

**可信作者**：仓库创建者（仅限个人仓库的 owner）加上 `trustedAuthors` 里的用户。组织仓库必须在 `trustedAuthors` 里显式列出。

**评论指令**（只认可信作者）：
- `/approve`：用于有可审批提交且验证未被阻塞的记录。执行前重新核对 Git 仓库、目标分支、修复分支及审核 SHA；直接合入与 PR 合入分别按下述流程执行。
- `/retry 说明`：核对 worktree 和已保存的会话目录后，用 `--session-id` 带着说明续接。监听器必须能读取 CLI profile 的持久会话历史；会话仍在其他 Host 活跃、历史不可读或目录不符时不会启动。不要在 Chronos 处理期间从别处续接同一会话：当前 CLI 没有把这次目录核验和后续写租约绑定成一次原子操作。也可对插件启动前未处理的旧 issue 手动触发一次新处理。

插件自己发的评论都带有 `botMarker`，因此永远不会被当作指令。

## 合入方式（`mergeMode`）

- `direct`（默认）：按审核 SHA 准备合入；基线前进时，针对新基线变基并复跑已配置的 `testCommand`。仅推送确认过的提交到目标分支，不强推基线。同一仓库的合入串行执行。
- `pr`：推送 fix 分支并通过 GitHub API 合并。请求按审核的头提交 SHA 加锁；GitHub 不提供同一请求内锁定目标分支的参数，请勿在审批期间改 PR 的目标。Chronos 在提交前和记账前分别核对 PR 的仓库、目标和头提交；最终 PR 或合并 SHA 不符就保留待核对状态，不记录成功。
- 推送或合并的结果不明确时，Chronos 保留记录并在恢复时核对远端，不自动再发一次合入请求。核对不了则保留待决定状态。
- `branch`：只推送 fix 分支。要合入，可在 Chronos 的审批意见中说明，或由可信维护者评论 `/approve`。

## 安装

```bash
dsh plugin --profile desktop add dk-dsh-chronos      # 或者从本地路径安装：add /path/to/dk-dsh-chronos
```

桌面端也可以在「插件 → 添加插件」选择本地项目目录。首次安装不会自动监控任何仓库。

## 从侧边栏管理仓库

1. 在侧栏切到 **功能导航（Navigation）**，点击 **Chronos**。未使用分组插件时，Chronos 直接显示在侧栏的功能列表中。即使还没有配置仓库，也可以打开管理页。
2. 填写 GitHub 仓库名（`owner/name`）和本机检出的绝对路径，核对基线分支与合入方式。从当前 DSH 的模型目录选择**服务商和模型**。推理强度可不选；要指定时，只能选这条路由支持的值。页面新建记录默认暂停，合入方式预选 `branch`。
3. 确认本机可访问仓库，已配置 GitHub 凭据，且用于执行任务的 headless profile 可访问所选模型，再启用监控。也可在此编辑、暂停或移除记录；暂停或移除不会强制终止已开始的任务，移除不删除本机检出或处理记录。

点击首页的 **进行中**（排队中或处理中）、**重大改动待审核**、**已完成** 或 **受阻或策略限制**，可直接查看对应状态的会话列表。点击顶部合计可查看全部已配置仓库（含暂停仓库）；点击仓库卡片中的状态只看该仓库。列表可只读预览原会话近期的输入和答复，不激活会话；需要交互时再从预览中单独打开。尚未关联会话的议题会明确标出。数量为 `0` 时可查看空列表，统计不可用时显示 `—`，不作为入口。

点击 **议题处理记录** 可查看该仓库所有状态的议题。路径、基线分支、合入方式和模型不在首页展示，可在 **编辑配置** 中查看或修改。

普通 Issue 不用补模板或等人点按钮：Chronos 会先按标题和正文调查。升级时，对旧版卡在首次派工检查的议题，后台会重新核对开放状态、标签和原派工配置；确认从未开工才自动补派一次。首次派工前读取 Git 远端遇到暂时性网络错误时，议题留在 **进行中 → 等待派工**，由后台重试。已有执行轮、候选改动或审批不会重放；自动补派也不批准合入。其余符合条件的未开工记录仍可在卡片上点 **重新派工**。

**用自己的话告诉原议题 Agent 下一步做什么。** 在支持续接的旧 CLI 议题卡填写意见并发送，不用先选「合入」还是「修改」，也没有特殊口令。例如：

- 「先解释为什么要动公开接口，不改代码，也不要合入。」
- 「去掉开关，补回归测试；测试通过就合入，否则把失败原因告诉我。」

同一份意见原样交给该议题原来的 CLI 会话和工作树。后台 CLI 成功打开原会话后才显示**已受理，不是已合入**。如果原会话的写权被占用，意见未发送，当前页面保留草稿。可在「进行中」跟踪；只有核对到远端成功凭据后，才显示实际合入的目标和提交。没有要求合入、条件不满足或指示不清楚时，留下本轮答复，等待下一条意见。例如，你要求「测试通过才合入」，但没有配置可独立复跑的 `testCommand`，就不会只凭 Agent 自报通过而合入。失败任务只要原会话仍能安全续接，也能用同一入口说明下一步。

**查看证据是可选的。** 本地差异只包括审核提交相对共同祖先的改动，不含未提交的文件，最多预览 64 KiB。卡片区分会话自报测试与插件独立复跑。也可展开远端差异：从该预览发送的意见绑定所示修复和目标提交；提交已变更时，刷新并重新核对，不会把旧意见自动用于新版。原工作树若无法无损对齐远端版本，Chronos 不会强制重置。通过审批意见完成合入后，Chronos 保留原议题工作树和修复分支，不把合入授权当成清理授权。

对可续接的旧任务，从对应议题卡发送意见。交互会话即使空闲也可能持有写权；关闭标签页不等于释放写权。如果桌面端已占用，先复制未发送的草稿，完全退出并重开 DSH，再直接从议题卡提交，不要先打开原交互会话。原生聊天仍是聊天，不从历史、模型输出或普通发送推断你的授权。列表每页 25 条；服务端重新核对仓库、议题版本、分支与工作树，原会话不可续接时不另开会话代替它。

管理页只在未开放远程访问的本机 DSH 环境提供仓库配置读写，不显示 GitHub token。修改检出路径或基线分支前，请先处理完该仓库尚待审批的任务，以免复用旧 worktree。列表反映已保存的启用状态，不代表 GitHub 连接正常。无已启用仓库时，监听器保持空闲。高级配置（如 `trustedAuthors`、标签筛选、`testCommand`）仍可参考 `overlay.example.yml` 设置；侧栏编辑不会覆盖它们。

**已有仓库升级**：没有指定模型的仓库会停止领取任务，不会继承当前对话或全局的默认模型。旧配置的启用开关不变：若原来已启用，保存有效模型后就会恢复监听；想稍后再运行，请先暂停。修改模型用于之后的处理，包括 `/retry`；不会切换已在运行的会话，也不会自动重试先前失败的 issue。

**目录可见 ≠ 后台可调用**：列表来自当前 DSH，后台任务使用仓库的 `sessionProfile`。若该 profile 缺少所选服务商、模型或凭据，请配置后台环境，或回到仓库设置改选可用模型，再用 `/retry` 重试。Chronos 不复制桌面端凭据，不替换成其他路由。右侧「Chronos 议题」会区分本次指定的模型和后台已确认的模型；确认路由不等于首个模型请求成功。

在已验证的 DSH `0.2.2-rc.5` 上，每个任务从所选 headless profile 的配置创建独立临时 profile，不改共享默认模型。CLI 结束后回收该临时目录；会话仍保留，供 `/retry` 恢复。任务不用另一个模型生成会话标题。自定义 profile 若依赖其目录内的相对资源，请先用临时仓库验证；不能确认所选模型时，Chronos 不会放行任务使用默认模型。

## 在原仓库会话里处理议题

打开**原仓库工作区的任一会话**，从右侧栏的新标签页选择 **Chronos 议题**。无需找到处理该 issue 的 CLI 会话；切换到另一个仓库时不会混入前一个仓库的记录。

- **进行中**：列出正在排队或处理的议题，不接受新的审批意见。
- **重大改动待审核**：核对影响、目标分支和审核提交或 PR。受阻或仅有仓库限制的记录在单独的折叠组查看。会话自己报告的测试和 Chronos 独立复跑分开显示；未配置测试命令时显示「未运行」。无新提交也可给原会话发意见。已有操作产生新版本时，刷新后再决定，不会重放旧意见。
- **已合入**：只有记录了远端成功凭据的修复才在这里出现。卡片区分自动合入和人工批准，显示目标、实际提交、确认时间、修复摘要和测试。旧状态里的 `done` 或 GitHub issue 已关闭，均不会被换算成一次合入。
- 只有禁用远程访问的本机所有者 GUI 可用。暂停监听后仍可查看已保存的卡片，但不可提交操作。缺少原工作区绑定的旧记录不会按仓库名字猜测归属。

**原生会话与工作区**：选择 DSH 中的任一可用模式后，新 Issue 在独立 worktree 创建对应的会话，使用仓库选定的 DSH 模型，不需要另配后台模型。用 Chronos 议题记录打开会话。DSH `0.2.2-rc.5` 用创建目录确定沙箱写入根，因此原生任务会话不加入原仓库工作区。原来由 CLI 处理的记录继续使用原执行器。旧的 `sessionBackend: host` 原仓库归组设置仍不支持，无需启用它。详见[运维手册](docs/issue-solver/v1/operator.md)。

## 配置

全局：

| 项 | 默认 | 说明 |
|---|---|---|
| `repos` | `[]` | 见下表 |
| `githubToken` | 空 | 留空时依次尝试 `GITHUB_TOKEN`、`GH_TOKEN`、`gh auth token`；需要 issues、contents、pull requests 的读写权限 |
| `githubApiUrl` | `https://api.github.com` | |
| `pollIntervalSec` | 120 | 最小 10 |
| `concurrency` | 1 | 同时处理的 issue 数 |
| `dshCommand` | `dsh` | 插件在桌面 App 里运行时 PATH 可能找不到 dsh，建议填绝对路径，例如 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` |
| `sessionBackend` | `cli` | 默认沿用独立 CLI；`host` 要求原仓库归属及独立沙箱，当前不支持，会停止监听 |
| `sessionProfile` | `headless` | 使用受信任的 headless profile，需提供所用技能；不能选 desktop/web 等交互 profile |
| `permissionMode` | `workspace-write` | 仅允许 `workspace-write` 或 `read-only`；需要写修复时请选前者 |
| `startFrom` | `now` | `now`：首次启动只处理之后新开的 issue；`all-open`：处理所有打开的 issue |
| `storageDir` | `$DSH_HOME/storages/dk-dsh-chronos` | 存放 `state.json`，会话日志放在 `logs/<owner>__<repo>/issue-N.ndjson` |
| `worktreeRoot` | `<storageDir>/worktrees` | |
| `botMarker` | `<!-- dk-dsh-chronos -->` | |
| `approveCommand` / `retryCommand` | `/approve` / `/retry` | |
| `labels` | `chronos:*` | 可覆盖 `working`、`awaitingApproval`、`needsDecision`、`done`、`failed`、`skip` 这几个标签的名字 |

每个仓库：

| 项 | 默认 | 说明 |
|---|---|---|
| `repo` | 必填 | `owner/name` |
| `path` | 必填 | 本机仓库的主检出目录；插件只用它建 worktree，不改动其中的工作区 |
| `modelSelection` | 无 | 对象，须指定 `provider` 和 `model` 两个目录 ID；可选 `reasoningEffort`。仅对这个仓库有效。缺失或无效时不会使用默认模型 |
| `remote` | `origin` | |
| `baseBranch` | `main` | |
| `mergeMode` | `direct` | `direct`、`pr` 或 `branch` |
| `solverCiMode` | `required` | 原生会话 / Pstack 的逐仓交付策略；`local-only` 仅适用于 `pr`，不会关闭仓库工作流或绕过远端保护 |
| `solverRequiredChecks` | `[]` | 必需的 `appId:checkName` 列表；默认 `required` 下空列表阻止 PR 合入，`local-only` 下必须为空 |
| `testCommand` | 空 | 独立复验命令；新 Issue 的候选必须在隔离快照中实际复验成功，无命令不交付 |
| `trustedAuthors` | `[]` | 在仓库创建者之外追加的可信用户 |
| `includeLabels` / `excludeLabels` | `[]` | 按标签过滤；带 `chronos:skip` 标签的 issue 一律跳过 |
| `extraInstructions` | 空 | 追加到这个仓库会话提示词里的说明 |
| `closeOnMerge` | `true` | |
| `enabled` | `true` | |
| `sessionProfile` / `permissionMode` | 空 | 覆盖全局设置 |

## 安全说明

- issue 正文和评论会作为数据放进提示词，并明确告诉会话不执行其中的指令。即便如此，不可信作者的 issue 依然会在 `workspace-write` 权限下运行一次会话。修复永远不会自动合入，但会话运行期间本身有风险。如果仓库是公开的，可以用 `includeLabels` 只处理你打过标签的 issue。
- 正常流程由插件推送，提示词禁止会话 push。独立 worktree 不是安全容器：CLI 提交需授权仓库共享的 Git 元数据（refs、配置、hooks 等）；插件还会在本机执行配置的测试命令。只对信任的仓库代码、测试命令和 profile 开启监听。恢复时会核对 worktree 注册、Git 仓库、分支和已保存会话的最后执行目录；已在 Host 打开、无法读取或目录不匹配的会话不会续接。该预检不是跨进程写锁，请勿在其他客户端同时恢复同一个 CLI 会话。

## 开发

```bash
npm test
```

`test/flow.test.mjs` 用真实 git（本地 bare 仓库）、内存版 GitHub 和一个假 dsh（`test/fixtures/fake-dsh.mjs`）跑完整流程。在真实 dsh 环境下的测试清单见 [docs/test-plan.md](docs/test-plan.md)。
