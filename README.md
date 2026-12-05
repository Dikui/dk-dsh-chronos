# dk-dsh-chronos

DeepSeek Harness 插件：监控 GitHub 仓库的 issue。新 issue 出现时，在对应的本地仓库里开一个独立 worktree，拉起 dsh 会话分诊、复现、修复和验证，再按规则自动合入，或者等待你处理。

## 处理流程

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
3. 没有改动公开接口或行为约定（`publicApiChanged=false`），会话也没有要求确认（`needsDecision=false`）。

| 情况 | 结果 |
|---|---|
| 满足条件，作者可信，`mergeMode` 不是 `branch` | 合入 `baseBranch`，回复 issue，关闭 issue，删除 worktree |
| 满足条件，作者不可信，或 `mergeMode: branch` | 推送 `fix/issue-N`（`pr` 模式下另开 PR），打 `chronos:awaiting-approval` 标签，等待 `/approve` |
| 任一条件不满足 | 有提交时推送 fix 分支；回复原因和会话结论，打 `chronos:needs-decision` 标签 |
| 出现异常 | 打 `chronos:failed` 标签，回复错误信息 |

**可信作者**：仓库创建者（仅限个人仓库的 owner）加上 `trustedAuthors` 里的用户。组织仓库必须在 `trustedAuthors` 里显式列出。

**评论指令**（只认可信作者）：
- `/approve`：用于有审核提交的 `awaiting-approval` 或 `needs-decision` 状态。执行前重新核对 Git 仓库、目标分支、修复分支及审核 SHA；直接合入与 PR 合入分别按下述流程执行。
- `/retry 说明`：核对 worktree 和已保存的会话目录后，用 `--session-id` 带着说明续接。监听器必须能读取 CLI profile 的持久会话历史；会话仍在其他 Host 活跃、历史不可读或目录不符时不会启动。不要在 Chronos 处理期间从别处续接同一会话：当前 CLI 没有把这次目录核验和后续写租约绑定成一次原子操作。也可对插件启动前未处理的旧 issue 手动触发一次新处理。

插件自己发的评论都带有 `botMarker`，因此永远不会被当作指令。

## 合入方式（`mergeMode`）

- `direct`（默认）：按审核 SHA 准备合入；基线前进时，针对新基线变基并复跑已配置的 `testCommand`。仅推送确认过的提交到目标分支，不强推基线。同一仓库的合入串行执行。
- `pr`：推送 fix 分支并通过 GitHub API 合并。请求按审核的头提交 SHA 加锁；GitHub 不提供同一请求内锁定目标分支的参数，请勿在审批期间改 PR 的目标。Chronos 在提交前和记账前分别核对 PR 的仓库、目标和头提交；最终 PR 或合并 SHA 不符就保留待核对状态，不记录成功。
- 推送或合并的结果不明确时，Chronos 保留记录并在恢复时核对远端，不自动再发一次合入请求。核对不了则保留待决定状态。
- `branch`：只推送 fix 分支，所有 issue 都要 `/approve` 才合入。

## 安装

```bash
dsh plugin --profile desktop add dk-dsh-chronos      # 或者从本地路径安装：add /path/to/dk-dsh-chronos
```

桌面端也可以在「插件 → 添加插件」选择本地项目目录。首次安装不会自动监控任何仓库。

## 从侧边栏管理仓库

1. 在侧栏切到 **功能导航（Navigation）**，点击 **Chronos**。未使用分组插件时，Chronos 直接显示在侧栏的功能列表中。即使还没有配置仓库，也可以打开管理页。
2. 填写 GitHub 仓库名（`owner/name`）和本机检出的绝对路径，核对基线分支与合入方式。从当前 DSH 的模型目录选择**服务商和模型**。推理强度可不选；要指定时，只能选这条路由支持的值。页面新建记录默认暂停，合入方式预选 `branch`。
3. 确认本机可访问仓库，已配置 GitHub 凭据，且用于执行任务的 headless profile 可访问所选模型，再启用监控。也可在此编辑、暂停或移除记录；暂停或移除不会强制终止已开始的任务，移除不删除本机检出或处理记录。

点击首页的 **进行中**（排队中或处理中）、**待处理**（等待审批或需要决定）、**已完成** 或 **处理失败**，可直接查看对应状态的会话列表。点击顶部合计可查看全部已配置仓库（含暂停仓库）；点击仓库卡片中的状态只看该仓库。列表中可直接打开关联会话；尚未关联会话的议题会明确标出。数量为 `0` 时可查看空列表，统计不可用时显示 `—`，不作为入口。

点击 **议题处理记录** 可查看该仓库所有状态的议题。路径、基线分支、合入方式和模型不在首页展示，可在 **编辑配置** 中查看或修改。

子页按最近更新时间排列，每页 25 条。每条记录显示处理状态、标题和已有的处理说明；可打开 GitHub 议题，已建立处理会话的记录还可以「打开会话」。等待审批、需要决定或处理失败的记录，若监听器已启用且仍绑定可续接的原会话，卡片上会出现 **重试议题**：确认（可填写补充说明）后，在该议题原来的 worktree 和原会话上续接，不会另开新会话。没有可续接会话、使用非 CLI 后端、已进入合入流程或原工作树已失效的记录不显示这个按钮，可到对应 issue 下评论 `/retry`。点击「返回仓库列表」回到总览。总览和记录页空闲时每 15 秒刷新，窗口重新可见或获得焦点、从子页返回、保存配置后也会立即刷新；编辑仓库或页面不可见时不轮询，打开重试确认框时暂停轮询。状态读取失败不会阻止编辑仓库配置。

单条重试先在服务端重新核对 issue 是否仍打开、审核 revision、worktree 绑定与远端修复分支，通过后按 `concurrency` 串行排队；核对不通过不会以新会话重跑，也不会静默换成新会话。

仅打开会话不改变议题状态。在原处理会话中发送消息后，该轮运行期间，刷新总览、处理记录或原仓库右栏可看到「处理中」。手动会话结束后恢复显示 Chronos 记录的审核状态，不会自动批准、重试或修改 GitHub 标签。通过「重试议题」或 `/retry` 交给 Chronos 时，等待执行显示「排队中」，执行期间显示「处理中」，结束后显示本轮结果。

管理页只在未开放远程访问的本机 DSH 环境提供仓库配置读写，不显示 GitHub token。修改检出路径或基线分支前，请先处理完该仓库尚待审批的任务，以免复用旧 worktree。列表反映已保存的启用状态，不代表 GitHub 连接正常。无已启用仓库时，监听器保持空闲。高级配置（如 `trustedAuthors`、标签筛选、`testCommand`）仍可参考 `overlay.example.yml` 设置；侧栏编辑不会覆盖它们。

**已有仓库升级**：没有指定模型的仓库会停止领取任务，不会继承当前对话或全局的默认模型。旧配置的启用开关不变：若原来已启用，保存有效模型后就会恢复监听；想稍后再运行，请先暂停。修改模型用于之后的处理，包括 `/retry`；不会切换已在运行的会话，也不会自动重试先前失败的 issue。

**目录可见 ≠ 后台可调用**：列表来自当前 DSH，后台任务使用仓库的 `sessionProfile`。若该 profile 缺少所选服务商、模型或凭据，请配置后台环境，或回到仓库设置改选可用模型，再用 `/retry` 重试。Chronos 不复制桌面端凭据，不替换成其他路由。右侧「Chronos 议题」会区分本次指定的模型和后台已确认的模型；确认路由不等于首个模型请求成功。

在已验证的 DSH `0.2.2-rc.5` 上，每个任务从所选 headless profile 的配置创建独立临时 profile，不改共享默认模型。CLI 结束后回收该临时目录；会话仍保留，供 `/retry` 恢复。任务不用另一个模型生成会话标题。自定义 profile 若依赖其目录内的相对资源，请先用临时仓库验证；不能确认所选模型时，Chronos 不会放行任务使用默认模型。

## 在原仓库会话里处理议题

打开**原仓库工作区的任一会话**，从右侧栏的新标签页选择 **Chronos 议题**。无需找到处理该 issue 的 CLI 会话；切换到另一个仓库时不会混入前一个仓库的记录。

- **进行中**：列出正在排队或处理的议题，不展示上一轮的批准和重试操作。
- **待处理**：核对 issue、修复摘要、未自动合入的原因、目标分支和审核提交或 PR。会话自己报告的测试和 Chronos 独立复跑分开显示；未配置测试命令时显示「未运行」。有可审核提交才可批准，也可填写说明后重试。其他操作生成了新一轮修复时，刷新后按新卡片重新决定，不会自动重放操作。若有人从 Chronos 之外移动了本地或远端修复分支，刷新不会把未知提交变成审核依据；请先核对并恢复原审核提交，再通过「重试」生成新提案。
- **已合入**：只有记录了远端成功凭据的修复才在这里出现。卡片区分自动合入和人工批准，显示目标、实际提交、确认时间、修复摘要和测试。旧状态里的 `done` 或 GitHub issue 已关闭，均不会被换算成一次合入。
- 只有禁用远程访问的本机所有者 GUI 可用。暂停监听后仍可查看已保存的卡片，但不可提交操作。缺少原工作区绑定的旧记录不会按仓库名字猜测归属。

**工作区归属的限制**：在已核对的 DSH `0.2.2-rc.5`，原生工作区成员和默认沙箱写入根都取自会话创建目录。只切换执行目录不能撤销主检出的写入权限。Chronos 因此继续在独立 worktree 运行 CLI；右栏聚合的是议题记录，不会把 CLI 会话伪装成原仓库的原生成员。明确选择 `sessionBackend: host` 时监听器会在启动前报错，不发送提示词，也不回退到 CLI。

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
| `testCommand` | 空 | 插件独立复跑的测试命令；留空时只看会话自己的报告 |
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
