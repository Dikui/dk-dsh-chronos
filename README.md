# dk-dsh-chronos

面向 **DSH 插件开发** 的本地自动化流水线插件：从侧栏选中已有插件或从零生成标准骨架，输入需求后自动完成规划、编码补测、独立只读审查、版本号更新与 `dsh-dev test` 隔离安装验收，通过后快进合入本地主分支、打版本标签；已配置 GitHub 远端的仓库自动推送（拒绝强推）。

> 旧版 GitHub 议题自动修复实现已归档在分支 `archive/issue-healer-v0` 与标签 `v0.0.56-legacy`。新版不兼容旧配置、旧任务记录与旧接口。

## 流水线阶段（6 步闭环，含 T0 / T1 / T2 分级）

1. **前置对齐与隔离检查**：启动前检测日常 `~/.dsh` 未直接软链到源码，并执行 `git fetch` 确认本地基线未落后远端、主检出目录干净。
2. **需求规划与架构预审（T2）**：只读原生会话产出文件清单、不变量与 `needsClarification`（缺信息直接暂停反问）；T2 任务额外执行「DSH 原生能力差集核对」与独立架构预审。
3. **生成骨架（仅新建插件）**：按 `backend` / `ui-light` / `with-ui` 生成最小标准骨架，内置 `scripts/verify.mjs`、`docs/agents/push-rules.md` 与 `.github/workflows/test.yml`。
4. **独立工作树实现与自检**：在独立 `git worktree` 中修改代码与测试，提供白名单 `chronos_run_check`（`build` / `check` / `lint` / `test`），本地全绿后再交卷。
5. **独立只读审查**：对照 6 项 DSH 插件不变量逐一核查全部改动文件（输出 `filesReviewed` 覆盖清单）；T2 额外核查 7 个攻击面。
6. **三层隔离验收与安全交付**：
   - 按 `docs/agents/push-rules.md` 更新全部版本文件并执行声明的构建命令；
   - **逐路径精准暂存**（按核心路径清单分批暂存，跳过 `.scratch/` 等非核心文件）；
   - 执行 **safe-push 安全扫描**（阻断密钥、凭据文件、个人 `~/.dsh` 路径与 >50 MiB 文件，支持 `safe-push-allow` 精准豁免）；
   - 执行 **L1（静态+`npm pack --dry-run`）→ L2（`dsh-dev test`）→ L3（无头 client 重复加载/清理 + host 冒烟，T1/T2 必跑）**；
   - 快进合入本地主分支、打版本标签并按 `pushPolicy`（`auto` / `confirm-t2` / `manual`）推送远端（绝不强推、不自动安装到日常环境）。

## 暂停与接管

- **补指示重跑**：附带说明回到对应阶段重跑（返工计数保持上限，避免无限循环）。
- **打开工作区 DSH 会话**：直接在 DSH 中打开对应独立工作树会话查看现场或手动修改。
- **手调完成，补审并验收**：默认先补跑独立差异审查再进入验收门禁；另提供显式「跳过补审，直接重跑验收」按钮并记录审计标记。
- **确认推送远端**：在 `confirm-t2` / `manual` 策略下暂停于交付阶段等待维护者确认。

## 全舰队 DSH 兼容体检（Fleet Sweep）

点击页头「舰队体检」可并行只读检查全部已登记插件（隔离状态、远端同步、`engines.dsh`/`peerDependencies` 范围、L1 打包检查及可选 L2 `dsh-dev test`），按绿灯 / 黄灯（待同步或放宽范围）/ 黄灯（接口或测试）/ 红灯（受阻）分类，并一键派发对应等级的修复流水线。

## 同插件串行排队

不同插件可同时运行流水线；同一插件同时只运行一条任务，新发起的迭代自动进入串行队列并在前序完成后自动启动。宿主重启时未完成的运行中任务会自动转为暂停，避免卡死状态。

## 安装与验收

```bash
dsh plugin --profile desktop add /path/to/dk-dsh-chronos
```

开发验收（包根目录执行）：

```bash
npm run verify
```

`npm run verify` 调用 `~/.local/bin/dsh-dev test .`，验证 `npm ci --ignore-scripts`、`npm test`、临时插件挂载与配置合成。

## 主要配置项

| 字段 | 默认 | 说明 |
|---|---|---|
| `plugins` | `[]` | 已登记的本地 DSH 插件 `{ name, path, remote, baseBranch }` |
| `defaultModel` | 无 | 全局默认模型 `{ provider, model, reasoningEffort? }` |
| `stageModels` | 无 | 按阶段覆盖模型：`plan` / `implement` / `review` |
| `maxRework` | `2` | 最大自动返工轮次（1–3） |
| `executionPreset` | `standard` | DSH 原生会话执行模式预设 |
| `dshDevCommand` | `~/.local/bin/dsh-dev` | 隔离插件验收脚本绝对路径 |
| `pushPolicy` | `auto` | 推送策略：`auto` / `confirm-t2` / `manual` |
| `managementAccess` | `local` | `local` 仅限本机回环所有者窗口；`network` 允许已登录所有者且拒绝任何转发头 |
