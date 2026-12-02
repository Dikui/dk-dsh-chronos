# dk-dsh-chronos

DeepSeek Harness 插件：监控 GitHub 仓库的 issue。新 issue 出现时，在对应的本地仓库里开一个独立 worktree，拉起 dsh 会话分诊、复现、修复和验证，再按规则自动合入，或者等待你处理。

## 处理流程

```
轮询 issue / 评论（每个仓库各一对游标）
  → 新 issue 进队列（并发数可配置，默认 1，即排队）
  → 在 <worktreeRoot>/<owner>__<repo>/issue-N 建 worktree，分支 fix/issue-N，基于 <remote>/<baseBranch>
  → dsh --profile <sessionProfile> --json --permission-mode <permissionMode> --approval-policy never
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
- `/approve`：用于 `awaiting-approval` 或 `needs-decision` 状态。插件把 fix 分支变基到最新基线；基线有变化时重跑测试，然后合入。
- `/retry 说明`：带着说明继续原会话（用 `--session-id` 续接）。也可以用在插件启动前就已存在的旧 issue 上，手动触发处理。

插件自己发的评论都带有 `botMarker`，因此永远不会被当作指令。

## 合入方式（`mergeMode`）

- `direct`（默认）：在 worktree 里 fetch 基线并变基；基线有新提交时重跑 `testCommand`，然后 `git push <remote> HEAD:<baseBranch>`。推送被拒时最多重试 3 次。同一仓库的合入串行执行。
- `pr`：推送 fix 分支，开 PR 或复用已有 PR，再通过 API 合并。仓库将来有 CI 和分支保护时用这个模式。
- `branch`：只推送 fix 分支，所有 issue 都要 `/approve` 才合入。

## 安装

```bash
dsh plugin --profile desktop add dk-dsh-chronos      # 或者从本地路径安装：add /path/to/dk-dsh-chronos
```

桌面端也可以在「插件 → 添加插件」选择本地项目目录。首次安装不会自动监控任何仓库。

## 从侧边栏管理仓库

1. 在侧栏切到 **功能导航（Navigation）**，点击 **Chronos**。未使用分组插件时，Chronos 直接显示在侧栏的功能列表中。即使还没有配置仓库，也可以打开管理页。
2. 添加 GitHub 仓库名（`owner/name`）和对应本机检出的绝对路径，核对基线分支与合入方式。页面新建记录默认暂停，合入方式预选 `branch`，不会在保存时开始处理 issue。
3. 确认本机可访问该仓库且已配置 GitHub 凭据，再启用监控。也可在此编辑、暂停或移除记录；暂停或移除不会强制终止已开始的任务，移除不删除本机检出或处理记录。

管理页只在未开放远程访问的本机 DSH 环境提供仓库配置读写，不显示 GitHub token。修改检出路径或基线分支前，请先处理完该仓库尚待审批的任务，以免复用旧 worktree。列表反映已保存的启用状态，不代表 GitHub 连接正常。无已启用仓库时，监听器保持空闲。高级配置（如 `trustedAuthors`、标签筛选、`testCommand`）仍可参考 `overlay.example.yml` 设置；侧栏编辑不会覆盖它们。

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
| `sessionProfile` | `headless` | 处理 issue 时用的 profile，这个 profile 里必须能用到 gungnir 技能 |
| `permissionMode` | `workspace-write` | 权限预设；插件会额外 `--add-dir` 仓库的 git common dir，会话才能在 worktree 里提交 |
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
- 推送由插件完成，不交给会话；提示词也禁止会话 push。

## 开发

```bash
npm test
```

`test/flow.test.mjs` 用真实 git（本地 bare 仓库）、内存版 GitHub 和一个假 dsh（`test/fixtures/fake-dsh.mjs`）跑完整流程。在真实 dsh 环境下的测试清单见 [docs/test-plan.md](docs/test-plan.md)。
