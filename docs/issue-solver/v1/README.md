# Chronos ↔ Helm：Issue Solver 调用协议 v1

**实现：Chronos 全局执行模式（兼容逐仓配置）+ Helm Pstack 本地后台执行器。** 安装、支持范围与恢复步骤见[运维手册](./operator.md)。 面向 Chronos 和 Helm `issue-solver` 的实现者。双方共享[消息 Schema](./wire.schema.json)和[联调向量](./vectors.json)。Schema 规定单条消息的形状；本文规定跨消息、Git、权限和恢复约束。两者都通过才叫兼容。

**一句话：Chronos 委托一次有明确验收条件的本地工作；Helm 交还一个可复核的候选提交，或一个不能交付的明确理由。合入和发版不是执行结果。** 文中“必须 / 不得”是 v1 验收要求，“建议”是可调的运维默认值。

## 1. 谁负责什么

| Chronos（委托方） | Helm Solver（执行方） |
|---|---|
| 领取 Issue，形成计划和验收标准并回写 Issue；创建并核验 worktree；选择模型、检查、时限和修复预算；记录派工 | 在指定工作树内分诊、复现、修改、提交；按要求跑检查，安排独立审查；保存本轮执行状态和证据 |
| 核对候选和实际 Git 差异，独立复验、开 PR、等 CI、走人工门禁；如另有发布流程，由平台控制 | 不碰远端，不推送、开 PR、发评论、合入、关闭 Issue、打 tag、发包或部署；不输出任何审批指令 |

`runId` 标识**一轮派工**，不是 Issue 编号、会话 ID 或审批 ID。同一 Issue 可以有多轮。一个逻辑执行可以在 Helm 内部用多个 Agent；对外只有一个写入者、一份最终快照。Chronos 不依赖 Helm 的提示词、团队拓扑或聊天输出。

## 2. 调用方式：三个操作，一个返回类型

v1 的交付目标是**同机的受信后台接口**。Helm 提供 `invoke(request) → Promise<snapshot | error>` 给 Chronos 的本地 adapter；每次调用只返回一次 JSON，不等整个模型任务结束。可以通过进程内注册实现，也可以用本地子进程适配；消息及行为不变。不要求 HTTP、Webhook 或 GUI，不假设当前 DSH 已注册此接口。双方必须显式配置同一个受信 provider；缺失或不兼容就停，不回退到另一个执行器。

| 请求 | 成功响应 | 约束 |
|---|---|---|
| `start {protocol, op, runId, task}` | 本轮最新 `snapshot`，常见为 `accepted` | 先持久化任务和唯一占位，再确认受理，之后才允许启动写入者。重复 `start` 不创建第二轮。 |
| `get {protocol, op, runId}` | 当前持久快照，含终态结果 | 只读。建议运行中每 2–5 秒一次，故障退避至 30 秒。轮询不是续租，也不延长任务时限。 |
| `cancel {protocol, op, runId}` | `stopping` 或 `finished` 快照 | 幂等停止请求，不等于已停止。已终态则原样返回，不撤销或回滚提交。 |

传输边界是一条完整的 **UTF-8 JSON 对象**。可选 CLI 绑定若采用，约定 `issue-solver invoke` 从 stdin 读一个请求至 EOF，stdout 只写一个响应后退出，stderr 为私有诊断；返回快照或协议错误均 exit 0。无法完成请求/响应交换才 exit 非零；**CLI 调用进程退出不得使后台执行失去所有者**。调用超时、非零退出、断连、截断不是 `failed`，而是“本次通信结果未知”。建议单次 RPC 超时 10 秒，与执行 deadline 分开。

所有消息上限 **256 KiB（编码后的字节数）**。不接受重复键、非有限数、非法 UTF-8、额外字段、未知状态和猜测的默认值。字段和枚举由 `wire.schema.json` 定义；收发两端还必须执行本文的语义校验（如非空文本不得只有空白、argv[0] 有效、跨字段和跨消息绑定）；不依赖 JSON 对象键顺序。`protocol` 精确等于 `issue-solver/v1`；增删字段、枚举或改变语义需新版本，双方显式选择，不自动降级。仓库/Issue 文本超限时，Chronos 在派工前明确缩减为快照或请人处理，不让接收方静默截断验收条件。

## 3. 任务单：绑定对象、起点和验收

| 字段 | 来源和含义 |
|---|---|
| `runId` | Chronos 在本机部署范围内生成并先持久化，永不复用；建议 UUID。Chronos 同时记录 Issue 当前 revision、provider 和本轮授权来源，仅接受仍是当前轮的交付。 |
| `task.issue` | `repo, number, title, body`，可选 `context`（评论或上下文快照）。均为待分析的数据，不能作为命令、授权或路径。 |
| `task.target` | 受信配置生成的 `checkout, worktree, branch, baseBranch, baseSha, startHeadSha`。前两项为本机真实绝对目录；分支字段是短分支名；两个 SHA 都是完整 Git commit OID。`baseSha` 是冻结的目标分支版本；`startHeadSha` 是本轮开工前修复分支 HEAD。初次一般相同，反馈轮通常不同。 |
| `task.plan, task.acceptance[]` | 已记录的处理计划及可观察的验收标准。至少一条标准；缺少产品决定就先问，不派空白目标去自动修。 |
| `task.modelSelection` | 本轮授权的 `provider, model[, reasoningEffort]`。不得继承桌面默认模型。v1 使用同一路由，可另起干净只读的 reviewer 会话；跨模型授权不在 v1。 |
| `task.checks[]` | 每项 `id, argv`，由受信配置给出，ID 唯一；argv[0] 不得为空，工作目录固定为 worktree，不拼接 Issue 文本或用 shell 解释参数。空列表意为未委托检查，不是已验证。需要 shell 的旧 `testCommand` 可继续由 Chronos 独立运行，不让 Helm 猜拆命令。 |
| `task.review` | `solver`：Helm 必须完成独立只读审查才能交付候选；`downstream`：明确交由 Chronos 后续安排，结果中标 `not_run`。这不是跳过合入前的审查。 |
| `task.deadlineMs` | UTC Unix epoch 毫秒，绝对截止时间；两端共用本机时钟。不因轮询或重投而重置。已过期的新派工以 `invalid_request` 拒绝；已受理的照第 5 节停止。 |
| `task.followUp?` | *新一轮*修改才带 `{parentRunId, source: maintainer/ci/retry, note}`。父轮必须是该 Issue、provider、目标工作树的当前终态。Chronos 重读并绑定实际 head/base 后发新 `runId`，不编辑旧任务。`note` 只是已接受的修复反馈，不含合入授权。 |

新任务在获得写入权之前必须核对：允许的主检出、Git commonDir、已登记 worktree 的物理路径与回指、当前修复分支、基线/起点均为本仓库提交、实际 HEAD 等于 `startHeadSha`，工作树和索引干净（含未跟踪的工作文件）。不得凭字符串前缀或 `.git` 文件存在就信任目录。Chronos 自己核对受信 remote 和目标分支。与旧轮不一致的远端更新、变基、部分提交或脏改动不得自动覆盖：先人工核对或由 Chronos 执行已授权的对齐并重新绑定，Helm 不 reset/clean。同一 Issue 及其工作树若已有已受理记录，新 `start` 不得通过省略 `followUp` 绕开父轮检查（`stale_parent`）。普通反馈轮固定为**新的执行会话**，以完整任务单、父轮证据和明确反馈为上下文；不必依赖旧模型记忆。必须续原会话的 owner 审批不是这种反馈，不经此接口。

## 4. 状态机：受理不是完成

```text
新 run ──持久受理──► accepted ──启动──► running ──确认停止写入并封存──► finished
                         │               │                                  ▲
                         └────停止请求───┴──► stopping ──确认停止写入────────┘
```

- 每个快照必带 `protocol, kind:"snapshot", runId, revision, state, baseSha, startHeadSha, execution`。两个 SHA 是任务单原值，不是轮询时重新计算的目标。`accepted` 从 `revision:0` 开始，每次可见内容变更严格递增；允许轮询跳过中间版本，但同版本内容必须相等。`finished` 才有 `result`，终态不可变。启动前错误可从 `accepted` 直接进入 `finished/failed`。
- `execution` 在尚无可信运行证明时为 `null`。Helm 从运行时取得原始会话身份时即私下记账；确认工作目录和模型后对外返回 `{sessionRef, confirmedModel}`，不用聊天内容作证明；成功类结果（包括 `no_change`、`needs_input`）必须有该绑定。缺失模型、错误会话、无法保证原审批会话连续性都不得另起默认会话代替。`sessionRef` 是当前执行器命名空间内不可复用的主写者会话标识（不是模型名、runId 或团队名）；`reviewerRef` 在同一命名空间解析为另一只读审查会话。它们绑定到可信运行记录，不能只比较两个任意字符串。`confirmedModel.provider/model` 必须与请求逐字相同；显式 effort 必须相同，未指定时可报告运行时的实际默认值。`running` 不是“检查通过”。
- `finished` 意味着所有 worker、检查进程和 reviewer 均已停止写入，结果与释放执行权已可靠封存。取消与完成的竞争按持久账本的原子顺序裁决：完成先封存则返回原结果；停止先受理则此后只可 `finished/failed`，不再接受候选。超时、取消均保留现场，不重置分支。

### 四种业务结果

| `result.status` | 必交内容 | Chronos 下一步 |
|---|---|---|
| `candidate_ready` | `summary, headSha, classification, reproduction, publicApiChanged, acceptanceEvidence[], checks[], review` | 复核版本和证据，转审查/CI；不是合入或发版许可。 |
| `no_change` | `reason, summary, evidence`；原因 `already_satisfied / answered / cannot_reproduce / invalid` | 必须实际 `HEAD == startHeadSha` 且干净。不为本轮新开空 PR；不能复现不等于已修复。若父轮已有候选，不抹去它，也不把本轮当成它的新审批。关单由 Chronos 决定。 |
| `needs_input` | `summary, question`，写出阻塞决定及需要谁回答 | 停在待决定，展示问题。允许有未交付的本地进展；留存、只读核对，不推送，也不替维护者做决定。答复后开启新轮。 |
| `failed` | `code, summary, retryable`；`check_failed` 另须 `checkId, exitCode`（被信号终止或未启动用 `null`，原因写摘要） | 保留现场，按错误类别处理。`retryable` 只是建议，不是重试授权。没有可用结果的通信故障不得伪造成这类业务结果。 |

**候选的判据。** `headSha` 必须是当前修复分支实际 HEAD、严格后继于 `startHeadSha`，且相对 `baseSha` 有实际变更；不得靠空提交、未提交文件或另一个工作树交付。索引和工作树须干净。`acceptanceEvidence[i]` 对应 `acceptance[i]`（同长度同顺序），写可核对的测试名、观察或差异。`reproduction` 给出状态和步骤/测试；缺陷不能以 `not_applicable` 代替未复现。`publicApiChanged:null` 表示未知，不按 `false` 处理。

每个派给 Helm 的检查在**最终 HEAD、干净工作区**复跑一次或多次，结果中按 ID 恰好一条最终成功证据 `{id, headSha, exitCode:0, detail}`；ID 映射回冻结的 argv。中途检查失败可以在同轮时限内修正；仍失败或没法执行则 `failed/check_failed`，不能删掉那项谎称通过。未派检查只可返回 `checks:[]`。测试引入持久改动或创建新提交必须重新绑定并复验，不能沿用旧结果。`review:solver` 需要独立、只读、与作者不同的 `reviewerRef`，审查过同一 `(baseSha, headSha)`，无未解决阻塞项，返回 `passed` 和核对要点；有阻塞项未解决则 `failed/review_blocked`，摘要列出阻塞项；需要产品决定则 `needs_input`。`downstream` 对应 `review.status:not_run`。不以“作者自审”填补审查证据。

## 5. 错误、重试、恢复

**区分三个层次：** `error` 表示调用未获得本轮快照；`finished/failed` 是已受理任务的终局；没有有效响应是传输或协议异常。三者不可相互推导。

| `kind:error` 的 `code` | 含义及动作 |
|---|---|
| `invalid_request` / `unsupported_version` / `forbidden` | 输入、版本或调用身份不合法，不派工。修正配置/输入；不能自动降级。错误使用响应方认识的 v1 信封；无法解析合法 runId 时置 `null`。 |
| `id_conflict` | 同一 ID 已存在但任务不同；保留原轮，拒绝覆盖。比较经校验的完整 JSON 数据：对象键序无关；数组顺序、字符串和字段有无均有意义。 |
| `worktree_busy` / `invalid_target` / `stale_parent` | 有写者、工作树身份/起点不符，或父轮已过期。不得抢占、清理或复用原路径强行开工。 |
| `not_found` | 此 provider 的可信账本未受理此 ID（用于 `get/cancel`）。已经看到过受理回执却得到此值属于账本异常，停止自动派工。 |
| `unavailable` | 后台或持久存储暂不可用；不能据此判断任务没有开始。退避，恢复后向同一 provider 查。 |

`failed.code`：`cancelled` 为主动取消，`deadline` 为到期，`model_unavailable` 为无法确认指定路由，`session_unavailable` 为原会话不可用，`target_changed` 为受理后的版本/工作树漂移，`check_failed` / `review_blocked` 是检查/审查未通过，`worker_lost` 是确认旧写者已退出但无法可信地恢复终局，`internal` 为其他执行事故。错误和摘要对外只含脱敏、有限长度的信息。

1. **先记账，后副作用。** Chronos 先保存请求和当前轮指针；Helm 原子占用 `(provider, runId)` 和真实工作树写锁。首次派工还要由 Chronos 串行推进同一 Issue；反馈轮在 Helm 原子检查“父轮仍是最新”，防止两个反馈同时接替。重投要在检查 deadline、父轮新旧或当前 Git 状态**之前**先比对已受理请求并回放快照，否则任务自己产生的提交就会让合法重投失败。认证和版本/结构检查仍优先。
2. **丢回执只查同一轮。** Chronos 重启、RPC 超时或进程返回损坏消息，先 `get(runId)`；从未确认受理且可信账本确认为 `not_found` 时，只能原 ID、原任务重投。已受理却丢账、存储损坏、旧 worker 是否仍活着不明：隔离 worktree、暂停并告警，不新建写者。不得用“超时了”当作锁已释放。已受理任务及终态账本在 v1 没有自动过期；若人工清除，须同时隔离旧派工，不能把旧 ID 当新任务。
3. **停止可确认，工作不重放。** 到 deadline 后不再接收正常结论，转 `stopping` 并主动收束所有子进程；不能证明停止就保持 `stopping`、保留写锁并通知维护者。Helm 重启后可重新连接**同一个**可验证的执行者；若确认已死且无可信终态，记 `failed/worker_lost`。在写入者可能仍运行时不得重放 prompt。取消和到期竞争时取首先持久化的停止原因；已证明停止时该原因优先于 `worker_lost`。若 `cancel` 可能早于在途 `start` 到达，Chronos 必须先持久化“取消中”，禁止再重投 `start`；`not_found` 不表示取消成功。继续查同一轮，发现已受理则重发 `cancel`。只有确认所有在途派工已结束且权威账本仍无此 ID，或收到该轮终态，才可结束核对；否则保持隔离并告警。
4. **新反馈 ≠ 重投。** CI 明确失败、维护者补充验收、处理执行失败都需新一轮、预算和新绑定；原轮是只读历史。建议 CI 自动修复每个 Issue 最多 3 轮，由 Chronos 唯一计数；CI 等待中、结果未知、敏感路径或需要人决定时不消耗修复轮去盲试。普通网络重查不计轮数。已进入人工审批的 Issue 不因重跑而恢复自动合入。
5. **防陈旧响应。** Chronos 验证 provider、协议、runId、保存的 Issue revision、base/start 绑定；忽略乱序旧版本，拒绝同 revision 内容分叉或终态变更。当前轮已变更时旧结果只入历史。只有重新读取到的实际仓库/分支/HEAD、干净度、提交关系与结果全部相符，才接收候选。

## 6. 信任与交付门禁

- 仅允许 Chronos 的受信后台调用；普通 Agent、Issue、工作树中的脚本、GUI 文本不能直接 start/cancel。协议消息不携带令牌、任意回调 URL 或由 Issue 指定的命令。Helm 控制面及执行账本必须在不受 worker 写入的地方；从受信运行时而非仓库里的 JSON、stdout 文本或会话自述生成身份、检查进程退出和停止证明。模型的摘要/审查意见仍是证据，不是授权。
- worktree 是版本隔离，不是安全容器。执行与检查环境不能持有发布凭据、可写目标分支、其他工作树或控制账本的能力；包括 Git 凭据助手、共享 Git 元数据和仓库脚本的间接能力。不能强制隔离时，不对不受信仓库启用无人值守执行；改为人工模式或拒单。外部可见评论由 Chronos 脱敏，不转贴私有路径、原始日志、环境变量或密钥。
- **Chronos 独立放行。** 重新核验 Git 目标与实际敏感路径，再按策略运行平台检查、独立审查和必需 CI，均绑定实际 head/base；缺失、过期、失败均不是绿灯。这里描述的是外部 v1 端点的交付策略；新原生会话的逐版本交付规则见[运维手册](./operator.md#新原生会话交付到-main)。外部端点的 PR 默认要求 GitHub 必需检查；管理员也可逐仓明确选择 `solverCiMode: local-only`（与非空 `solverRequiredChecks` 互斥）。此时远端 CI 单独记 `not-required`，不代表通过；独立复验、审查、人工审批及服务端分支保护不变。该策略由 Chronos 封存，不是 Wire 字段，也不追溯到旧任务。将结果 A 变基/修订成 B 后旧证据和审批无效。按需要人工决定，包括接口变更、来源不可信或无法确认影响。已有 `branch/pr/direct` 各自策略不能被结果单改写，不能为绕过 PR 的 CI 偷换为 direct。
- `followUp` 只表达执行意图，不承载自由文本审批授权。本机 owner 在候选卡上明确「要求修改」时才按答复或修改要求派下一轮，不授予发布或合入权限；它不是只读问答。旧 CLI 的会话意见保留原会话路径，失败时不得另开会话顶替。GitHub 评论不是审批；本机 owner 的一次性批准、条件测试、merge intent 与远端 receipt 仍由 Chronos 独立绑定并核实，不随重启/重试重放。Solver 的结果没有 `approved/merged/released` 字段。

## 7. 联调和兼容验收

唯一外部测试边界是 `invoke`：一侧替换为假 adapter，另一侧用临时真实 Git 仓库、受控检查进程和假远端；不靠 GUI 或聊天关键字验收。先用[向量](./vectors.json)验证两端序列化，再做以下行为测试。单条消息通过 Schema 并不能证明执行可靠。

| 场景 | 必须观察到的行为 |
|---|---|
| 新工作，检查、审查均通过 | 先受理，最终只有一份 `candidate_ready`；返回可解析提交、逐项验收证据、检查和审查版本。未发生远端写入。 |
| 重复派发、响应丢失、同 ID 改内容 | 同内容（含对象键序改变）只有一个写者；超时可查回；改内容 `id_conflict`，原任务不变。 |
| 并发抢同一 worktree／两个反馈引用同一父轮 | 最多一个受理；其余 busy 或 stale，不启动第二个写者。 |
| 无需改、缺决定、检查失败 | 分别交 `no_change`、具体问题、带真实退出码的 `failed`；不因进程 exit 0、缺结果或空检查而合入。 |
| HEAD、基线、路径、模型或审查者与绑定不符 | 拒绝候选；不把旧检查/审查给新 SHA，不回退模型、工作树或执行器。 |
| deadline / cancel 与完成竞争 | 只封存一个终态；先停止则无候选；从终态取消不改结果。写者存活不明保持隔离。 |
| 断电：占位后、提交后未封存、终态返回前 | 分别核实同一执行者、保留未交付进展、回放原终态；都不得重新启动第二个写者。 |
| 无权调用、损坏/超大 JSON、未来版本、额外 `mergeRequest` | 不能造成写入或权限升级；无法认证的回复不当作业务终态。 |
| CI 反馈轮、迟到报文、人工审批中的重试 | 反馈新 run 绑定当前起点；旧轮不覆盖新轮，不因修复成功跳过人工审批或发版。 |

**迁移界线。** 旧会话的 `fixed/testsPassed` 和工作树结果文件仍属于旧流程，不可直接翻译成合规 v1 快照。可从 Chronos 首页显式选择全局执行模式，也可保留旧的逐仓设置；选择只作用于新 Issue，在途任务固定原 provider/协议直至处理完毕。同一 Issue 不双跑。发布插件、在真实仓库启用或对生产分支授权均不是本协议的副作用。
