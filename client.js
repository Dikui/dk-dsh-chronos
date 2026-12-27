// Browser entry: keep all declarations inside the IIFE so DSH can replay this script safely.
;(() => {
  window.__ModuleLoader__.load({
    id: 'dk-dsh-chronos',
    factory(require) {
      const { createElement: h, useCallback, useEffect, useRef, useState } = require('react')
      const ID = 'dk-dsh-chronos'
      const API = '/api/dk-dsh-chronos/pipeline'
      const STYLE_ID = 'dk-dsh-chronos-styles'

      const EXISTING_STAGES = ['plan', 'implement', 'review', 'verify', 'deliver']
      const EXISTING_T2_STAGES = ['plan', 'arch_review', 'implement', 'review', 'verify', 'deliver']
      const NEW_STAGES = ['scaffold', ...EXISTING_T2_STAGES]

      function stagesForRun(run) {
        if (run?.mode === 'new') return NEW_STAGES
        return run?.tier === 'T2' ? EXISTING_T2_STAGES : EXISTING_STAGES
      }

      const MESSAGES = {
        zh: {
          title: 'Chronos 流水线',
          subtitle: '面向 DSH 插件开发的本地自动化流水线：规划、实现、独立审查、隔离验收与交付。',
          registerPlugin: '+ 登记本地插件',
          newPlugin: '+ 新建插件',
          fleetSweep: '舰队体检',
          settings: '模型与规则',
          refresh: '刷新',
          launchPlaceholder: '输入一句插件需求，启动自动化流水线…',
          launch: '启动流水线',
          launching: '启动中…',
          patch: '补丁 +1',
          minor: '小版本 +1',
          none: '不升版',
          tierT0: 'T0 小修',
          tierT1: 'T1 常规',
          tierT2: 'T2 大改',
          pushPolicy: '远端推送策略',
          pushAuto: '自动推送',
          pushConfirmT2: 'T2 需确认',
          pushManual: '全部需确认',
          fleetTitle: '全舰队 DSH 兼容体检',
          fleetTargetVer: '目标 DSH 版本',
          fleetQuick: '快速体检 (L1)',
          fleetFull: '完整体检 (L1+L2)',
          fleetRunning: '体检中…',
          fleetEmpty: '尚未运行舰队体检，点击上方按钮并行检查全部已登记插件。',
          fleetGreen: '绿灯',
          fleetYellowRange: '黄灯·待同步/放宽',
          fleetYellowApi: '黄灯·接口/测试',
          fleetRed: '红灯·受阻',
          fleetFixBtn: '派发修复',
          isolationWarn: '警告：日常 DSH 环境疑似直接链接到当前源码',
          syncBehindWarn: '本地落后远端 {n} 个提交，请先同步',
          emptyTitle: '还没有登记任何 DSH 插件',
          emptyHint: '先登记一个已有的本地插件目录，或者直接新建最小标准插件骨架。',
          pluginName: '插件包名',
          pluginPath: '本地目录（绝对路径）',
          remoteName: 'Git 远端',
          baseBranch: '目标分支',
          addPlugin: '加入列表',
          removePlugin: '移除',
          template: '骨架类型',
          backendTpl: '纯后台',
          uiLightTpl: '轻量界面',
          uiTpl: '带界面',
          firstReq: '首版需求（固定 v0.1.0，本地闭环不建远端仓）',
          createAndRun: '生成骨架并启动',
          close: '收起',
          cancelRun: '取消任务',
          defaultModel: '全局默认模型',
          stageModels: '按阶段覆盖模型',
          planStage: '规划',
          archReviewStage: '架构预审',
          implementStage: '实现与测试',
          reviewStage: '独立审查',
          verifyStage: '隔离验收',
          deliverStage: '合入推送',
          scaffoldStage: '生成骨架',
          inheritDefault: '沿用默认',
          chooseModel: '请选择模型…',
          maxRework: '最大自动返工上限',
          preset: '会话执行模式',
          saveSettings: '保存设置',
          saved: '设置已保存。',
          loading: '正在读取流水线状态…',
          loadModels: '刷新模型目录',
          modelsUnavailable: '暂未能读取 DSH 模型目录。',
          missingModelWarn: '尚未配置默认模型，请先在「模型与规则」中选择后再启动流水线。',
          reworkBadge: '自动返工 {count}/{max}',
          reworkHint: '审查打回或验收失败时自动返工（最多 {max} 轮）',
          statusRunning: '运行中',
          statusPaused: '等待接管',
          statusQueued: '排队中',
          statusCompleted: '已完成',
          statusCancelled: '已取消',
          statusIdle: '空闲',
          noRemote: '仅本地闭环',
          hasRemote: '远端同步',
          takeoverTitle: '流水线已暂停，等待你接管',
          takeoverPlaceholder: '输入补充指示（提交后重跑对应阶段，返工计数保持上限）…',
          retryWithNote: '补指示重跑',
          openSession: '打开工作区 DSH 会话',
          manualContinue: '手调完成，补审并验收',
          skipReviewContinue: '跳过补审，直接重跑验收',
          approvePush: '确认推送远端',
          deliverContinue: '已处理冲突，继续交付',
          filesReviewedLabel: '审查覆盖',
          safetyBlockTitle: '安全扫描阻断',
          safetyWarnTitle: '安全提示',
          skippedNonCoreLabel: '已跳过非核心文件',
          recentRuns: '队列与近期记录',
          noRuns: '当前插件还没有运行记录。',
          filesChanged: '改动文件',
          planChecklist: '验收标准',
          reviewApproved: '审查通过',
          reviewRejected: '审查打回',
          deliverReceipt: '交付回执',
          localOnlyNote: '新建插件暂未绑定远端，已完成本地合入与标签（未擅自创建 GitHub 仓库）。',
          pushedNote: '已同步推送主分支与版本标签（未发布 npm，未触碰日常 DSH 环境）。',
          worktreeCleaned: '临时工作树已清理',
          noCommit: '尚未生成提交',
          accessDenied: '仅限已登录的所有者窗口管理 Chronos 流水线。如在非回环地址使用，请在配置中检查 managementAccess。',
          conflict: '配置已在别处变更，已刷新或请点击刷新后重试。',
          stageDone: '已通过',
          stageActive: '进行中…',
          stagePaused: '暂停待接管',
          stageRework: '已打回返工',
          stagePending: '待执行',
          stageCancelled: '已取消',
        },
        en: {
          title: 'Chronos Pipeline',
          subtitle: 'Automated local pipeline for DSH plugins: plan, implement, review, isolated verify, and deliver.',
          registerPlugin: '+ Register plugin',
          newPlugin: '+ New plugin',
          fleetSweep: 'Fleet sweep',
          settings: 'Models & rules',
          refresh: 'Refresh',
          launchPlaceholder: 'Describe a plugin change to start the pipeline…',
          launch: 'Start pipeline',
          launching: 'Starting…',
          patch: 'Patch +1',
          minor: 'Minor +1',
          none: 'No bump',
          tierT0: 'T0 Small',
          tierT1: 'T1 Standard',
          tierT2: 'T2 Major',
          pushPolicy: 'Remote push policy',
          pushAuto: 'Auto push',
          pushConfirmT2: 'Confirm T2',
          pushManual: 'Confirm all',
          fleetTitle: 'Fleet DSH compatibility sweep',
          fleetTargetVer: 'Target DSH version',
          fleetQuick: 'Quick sweep (L1)',
          fleetFull: 'Full sweep (L1+L2)',
          fleetRunning: 'Sweeping…',
          fleetEmpty: 'No fleet sweep yet. Run one above to inspect all registered plugins.',
          fleetGreen: 'Green',
          fleetYellowRange: 'Yellow · Sync/Range',
          fleetYellowApi: 'Yellow · API/Test',
          fleetRed: 'Red · Blocked',
          fleetFixBtn: 'Dispatch fix',
          isolationWarn: 'Warning: daily DSH profile links into this source tree',
          syncBehindWarn: 'Local branch is {n} commit(s) behind remote',
          emptyTitle: 'No DSH plugins registered yet',
          emptyHint: 'Register an existing local plugin checkout, or scaffold a brand-new plugin.',
          pluginName: 'Package name',
          pluginPath: 'Local path (absolute)',
          remoteName: 'Git remote',
          baseBranch: 'Base branch',
          addPlugin: 'Add plugin',
          removePlugin: 'Remove',
          template: 'Template',
          backendTpl: 'Backend only',
          uiLightTpl: 'Light UI',
          uiTpl: 'With UI',
          firstReq: 'Initial requirement (v0.1.0, local-only loop)',
          createAndRun: 'Scaffold & start',
          close: 'Close',
          cancelRun: 'Cancel run',
          defaultModel: 'Default model',
          stageModels: 'Per-stage overrides',
          planStage: 'Plan',
          archReviewStage: 'Arch review',
          implementStage: 'Implement',
          reviewStage: 'Review',
          verifyStage: 'Verify',
          deliverStage: 'Deliver',
          scaffoldStage: 'Scaffold',
          inheritDefault: 'Use default',
          chooseModel: 'Select model…',
          maxRework: 'Max auto-rework',
          preset: 'Execution preset',
          saveSettings: 'Save settings',
          saved: 'Settings saved.',
          loading: 'Loading pipeline status…',
          loadModels: 'Refresh models',
          modelsUnavailable: 'DSH model catalog is unavailable.',
          missingModelWarn: 'No default model configured. Open Models & rules before starting a run.',
          reworkBadge: 'Rework {count}/{max}',
          reworkHint: 'Auto-rework on review/verify failure (max {max})',
          statusRunning: 'Running',
          statusPaused: 'Needs takeover',
          statusQueued: 'Queued',
          statusCompleted: 'Completed',
          statusCancelled: 'Cancelled',
          statusIdle: 'Idle',
          noRemote: 'Local only',
          hasRemote: 'Remote sync',
          takeoverTitle: 'Pipeline paused — takeover required',
          takeoverPlaceholder: 'Add instructions to rerun this stage (keeps rework counter at cap)…',
          retryWithNote: 'Rerun with note',
          openSession: 'Open DSH workspace',
          manualContinue: 'Done editing, review & verify',
          skipReviewContinue: 'Skip review, verify only',
          approvePush: 'Approve remote push',
          deliverContinue: 'Conflict resolved, retry deliver',
          filesReviewedLabel: 'Reviewed coverage',
          safetyBlockTitle: 'Safety scan blocked',
          safetyWarnTitle: 'Safety warnings',
          skippedNonCoreLabel: 'Skipped non-core files',
          recentRuns: 'Queue & recent runs',
          noRuns: 'No pipeline runs for this plugin yet.',
          filesChanged: 'Files changed',
          planChecklist: 'Checklist',
          reviewApproved: 'Review approved',
          reviewRejected: 'Review requested changes',
          deliverReceipt: 'Delivery receipt',
          localOnlyNote: 'No remote configured. Completed local merge and tag without creating a GitHub repo.',
          pushedNote: 'Pushed base branch and tag. Did not publish npm or modify your daily DSH profile.',
          worktreeCleaned: 'Temporary worktree cleaned',
          noCommit: 'No commit recorded',
          accessDenied: 'Owner DSH window required to manage Chronos pipeline.',
          conflict: 'Settings changed elsewhere. Refresh and try again.',
          stageDone: 'Passed',
          stageActive: 'Running…',
          stagePaused: 'Paused',
          stageRework: 'Reworked',
          stagePending: 'Pending',
          stageCancelled: 'Cancelled',
        },
      }

      const CSS = `
        .dkc-root {
          box-sizing: border-box;
          width: 100%;
          height: 100%;
          overflow: auto;
          padding: 20px 24px 36px;
          color: var(--dsw-alias-label-primary, #eef1f6);
          background: var(--dsw-alias-bg-base, #12151a);
          font-size: 13px;
          line-height: 1.65;
          display: flex;
          flex-direction: column;
          gap: 20px;
        }
        .dkc-root *, .dkc-root *::before, .dkc-root *::after { box-sizing: border-box; }
        .dkc-root code {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 0.875em;
          padding: 1px 5px;
          border-radius: 5px;
          background: rgba(128, 134, 148, 0.14);
        }
        .dkc-num { font-variant-numeric: tabular-nums; }
        .dkc-muted { color: var(--dsw-alias-label-secondary, #9aa3b2); }
        .dkc-small { font-size: 12px; line-height: 1.6; }
        .dkc-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px 16px; }
        .dkc-title { margin: 0 0 4px; font-size: 16px; font-weight: 600; line-height: 1.2; text-wrap: balance; }
        .dkc-h2 { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.2; text-wrap: balance; }
        .dkc-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .dkc-between { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
        .dkc-stack { display: flex; flex-direction: column; gap: 14px; }
        .dkc-stack-sm { display: flex; flex-direction: column; gap: 6px; }
        .dkc-card {
          padding: 18px 20px;
          border-radius: var(--dsw-radius-md, 12px);
          border: 1px solid var(--dsw-alias-settings-card-stroke, rgba(255,255,255,0.09));
          background: var(--dsw-alias-settings-card-fill, #181c23);
        }
        .dkc-sub {
          padding: 14px 16px;
          border-radius: var(--dsw-radius-sm, 10px);
          background: rgba(128, 134, 148, 0.08);
        }
        .dkc-term {
          padding: 14px 16px;
          border-radius: var(--dsw-radius-sm, 10px);
          background: rgba(0, 0, 0, 0.34);
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 12px;
          line-height: 1.65;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          max-height: 260px;
          overflow: auto;
        }
        .dkc-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          padding: 6px 12px;
          border-radius: var(--dsw-radius-sm, 8px);
          border: 1px solid var(--dsw-alias-border-l4, rgba(255,255,255,0.16));
          background: var(--dsw-alias-bg-layer-1, #1f252f);
          color: var(--dsw-alias-label-primary, #eef1f6);
          font: inherit;
          font-size: 12px;
          font-weight: 500;
          line-height: 1.4;
          cursor: pointer;
          white-space: nowrap;
        }
        .dkc-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, #2a313e); }
        .dkc-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .dkc-btn-primary {
          border-color: transparent;
          background: var(--dsw-alias-button-primary-fill, #5299e5);
          color: var(--dsw-alias-label-primary-foreground, #0b1118);
          font-weight: 600;
        }
        .dkc-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, #6aadf2); }
        .dkc-btn-warn {
          border-color: transparent;
          background: rgba(226, 167, 65, 0.22);
          color: var(--dsw-alias-state-warn-primary, #e2a741);
        }
        .dkc-btn-ok {
          border-color: transparent;
          background: rgba(69, 185, 130, 0.2);
          color: var(--dsw-alias-state-success-primary, #45b982);
        }
        .dkc-btn-ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary, #9aa3b2); }
        .dkc-input, .dkc-select, .dkc-textarea {
          width: 100%;
          padding: 7px 10px;
          border-radius: var(--dsw-radius-sm, 8px);
          border: 1px solid var(--dsw-alias-border-l4, rgba(255,255,255,0.16));
          background: var(--dsw-alias-bg-base, #12151a);
          color: var(--dsw-alias-label-primary, #eef1f6);
          font: inherit;
          font-size: 13px;
          line-height: 1.5;
        }
        .dkc-textarea { min-height: 62px; resize: vertical; }
        .dkc-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 3px 10px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 500;
          line-height: 1.4;
          font-variant-numeric: tabular-nums;
          background: rgba(128, 134, 148, 0.14);
          color: var(--dsw-alias-label-secondary, #9aa3b2);
          white-space: nowrap;
        }
        .dkc-pill[data-tone="run"] { background: rgba(82, 153, 229, 0.16); color: var(--dsw-alias-state-business-primary, #5ca4f6); }
        .dkc-pill[data-tone="ok"] { background: rgba(69, 185, 130, 0.16); color: var(--dsw-alias-state-success-primary, #45b982); }
        .dkc-pill[data-tone="warn"] { background: rgba(226, 167, 65, 0.18); color: var(--dsw-alias-state-warn-primary, #e2a741); }
        .dkc-pill[data-tone="err"] { background: rgba(229, 115, 121, 0.16); color: var(--dsw-alias-state-error-primary, #e57379); }
        .dkc-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-secondary, #7d8590); flex-shrink: 0; }
        .dkc-dot[data-tone="run"] { background: var(--dsw-alias-state-business-primary, #5ca4f6); }
        .dkc-dot[data-tone="ok"] { background: var(--dsw-alias-state-success-primary, #45b982); }
        .dkc-dot[data-tone="warn"] { background: var(--dsw-alias-state-warn-primary, #e2a741); }
        .dkc-plugin-tab {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 6px 12px;
          border-radius: 999px;
          border: 1px solid var(--dsw-alias-settings-card-stroke, rgba(255,255,255,0.1));
          background: transparent;
          color: var(--dsw-alias-label-secondary, #9aa3b2);
          font: inherit;
          font-size: 12px;
          font-weight: 500;
          line-height: 1.4;
          cursor: pointer;
          white-space: nowrap;
        }
        .dkc-plugin-tab[data-selected="true"] {
          background: var(--dsw-alias-settings-card-fill, #1f252f);
          color: var(--dsw-alias-label-primary, #eef1f6);
          border-color: var(--dsw-alias-state-business-primary, #5ca4f6);
        }
        .dkc-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .dkc-grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
        .dkc-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
        .dkc-field > label { font-size: 12px; color: var(--dsw-alias-label-secondary, #9aa3b2); }
        .dkc-alert {
          padding: 12px 14px;
          border-radius: var(--dsw-radius-sm, 10px);
          background: rgba(226, 167, 65, 0.14);
          color: var(--dsw-alias-label-primary, #eef1f6);
          font-size: 13px;
        }
        .dkc-alert[data-tone="err"] { background: rgba(229, 115, 121, 0.14); }
        .dkc-alert[data-tone="ok"] { background: rgba(69, 185, 130, 0.14); }
        .dkc-flow-wrap { width: 100%; overflow-x: auto; }
        .dkc-flow-inner { position: relative; min-width: 620px; padding-top: 4px; }
        .dkc-flow-inner[data-nodes="7"] { min-width: 760px; }
        .dkc-flow-links { position: absolute; inset: 0 0 auto 0; width: 100%; height: 82px; pointer-events: none; z-index: 1; }
        .dkc-flow-arc { display: block; width: 100%; height: 50px; pointer-events: none; }
        .dkc-nodes { position: relative; z-index: 2; display: grid; gap: 16px; }
        .dkc-nodes-5 { grid-template-columns: repeat(5, minmax(0, 1fr)); }
        .dkc-nodes-6 { grid-template-columns: repeat(6, minmax(0, 1fr)); }
        .dkc-nodes-7 { grid-template-columns: repeat(7, minmax(0, 1fr)); }
        .dkc-node {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 4px;
          padding: 11px 12px;
          border-radius: 10px;
          border: 1px solid var(--dsw-alias-settings-card-stroke, rgba(255,255,255,0.1));
          background: var(--dsw-alias-bg-layer-1, #1e232c);
          color: var(--dsw-alias-label-primary, #eef1f6);
          text-align: left;
          cursor: pointer;
          font: inherit;
        }
        .dkc-node[data-viewed="true"] { box-shadow: 0 0 0 2px rgba(92, 164, 246, 0.45); }
        .dkc-node[data-status="done"] { border-color: rgba(69, 185, 130, 0.55); background: rgba(69, 185, 130, 0.1); }
        .dkc-node[data-status="running"] { border-color: var(--dsw-alias-state-business-primary, #5ca4f6); background: rgba(82, 153, 229, 0.12); }
        .dkc-node[data-status="paused"], .dkc-node[data-status="rework"] { border-color: var(--dsw-alias-state-warn-primary, #e2a741); background: rgba(226, 167, 65, 0.14); }
        .dkc-node-title { font-size: 13px; font-weight: 600; line-height: 1.3; }
        .dkc-node-sub { font-size: 12px; line-height: 1.35; color: var(--dsw-alias-label-secondary, #9aa3b2); }
        .dkc-node[data-status="done"] .dkc-node-sub { color: var(--dsw-alias-state-success-primary, #45b982); }
        .dkc-node[data-status="running"] .dkc-node-sub { color: var(--dsw-alias-state-business-primary, #5ca4f6); }
        .dkc-node[data-status="paused"] .dkc-node-sub, .dkc-node[data-status="rework"] .dkc-node-sub { color: var(--dsw-alias-state-warn-primary, #e2a741); }
        .dkc-run-item {
          width: 100%;
          text-align: left;
          padding: 12px 14px;
          border-radius: 10px;
          border: 1px solid transparent;
          background: rgba(128, 134, 148, 0.06);
          color: var(--dsw-alias-label-primary, #eef1f6);
          font: inherit;
          cursor: pointer;
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 8px 16px;
        }
        .dkc-run-item[data-selected="true"] { border-color: var(--dsw-alias-state-business-primary, #5ca4f6); background: rgba(82, 153, 229, 0.1); }
        @keyframes dkcDash { to { stroke-dashoffset: -28; } }
        @keyframes dkcDashBack { to { stroke-dashoffset: 28; } }
        .dkc-anim-fwd { stroke-dasharray: 7 7; animation: dkcDash 0.9s linear infinite; }
        .dkc-anim-back { stroke-dasharray: 7 7; animation: dkcDashBack 0.8s linear infinite; }
        @media (max-width: 760px) {
          .dkc-root { padding: 14px; }
          .dkc-grid-2, .dkc-grid-3 { grid-template-columns: minmax(0, 1fr); }
        }
        @media (prefers-reduced-motion: reduce) {
          .dkc-anim-fwd, .dkc-anim-back { animation: none !important; }
        }
      `

      function ensureStyles() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        document.head.appendChild(style)
      }

      async function apiPost(payload, signal) {
        const res = await fetch(API, {
          method: 'POST',
          mode: 'same-origin',
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal,
          headers: { 'Content-Type': 'application/json', 'x-dk-chronos': '1' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok) {
          const err = new Error(data?.error || `HTTP ${res.status}`)
          err.status = res.status
          err.code = data?.code
          throw err
        }
        return data
      }

      function modelKey(sel) {
        if (!sel || !sel.provider || !sel.model) return ''
        return `${sel.provider}::${sel.model}${sel.reasoningEffort ? `::${sel.reasoningEffort}` : ''}`
      }

      function parseModelKey(key) {
        if (!key) return undefined
        const parts = key.split('::')
        if (parts.length < 2) return undefined
        return {
          provider: parts[0],
          model: parts[1],
          ...(parts[2] ? { reasoningEffort: parts[2] } : {}),
        }
      }

      function formatModelLabel(r) {
        return r.reasoningEffort ? `${r.provider} / ${r.model} (${r.reasoningEffort})` : `${r.provider} / ${r.model}`
      }

      function runTone(status) {
        if (status === 'paused') return 'warn'
        if (status === 'running' || status === 'queued') return 'run'
        if (status === 'completed') return 'ok'
        if (status === 'cancelled') return 'err'
        return ''
      }

      function pluginTone(runs, pluginId) {
        const list = runs.filter(r => r.pluginId === pluginId)
        if (list.some(r => r.status === 'paused')) return 'warn'
        if (list.some(r => r.status === 'running' || r.status === 'queued')) return 'run'
        if (list.some(r => r.status === 'completed')) return 'ok'
        return ''
      }

      function statusLabel(t, status) {
        if (status === 'running') return t('statusRunning')
        if (status === 'paused') return t('statusPaused')
        if (status === 'queued') return t('statusQueued')
        if (status === 'completed') return t('statusCompleted')
        if (status === 'cancelled') return t('statusCancelled')
        return t('statusIdle')
      }

      function stageLabel(t, id) {
        if (id === 'scaffold') return t('scaffoldStage')
        if (id === 'plan') return t('planStage')
        if (id === 'arch_review') return t('archReviewStage')
        if (id === 'implement') return t('implementStage')
        if (id === 'review') return t('reviewStage')
        if (id === 'verify') return t('verifyStage')
        return t('deliverStage')
      }

      function stageStateLabel(t, status) {
        if (status === 'done') return t('stageDone')
        if (status === 'running') return t('stageActive')
        if (status === 'paused') return t('stagePaused')
        if (status === 'rework') return t('stageRework')
        if (status === 'cancelled') return t('stageCancelled')
        return t('stagePending')
      }

      function Icon() {
        return h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('circle', { cx: 12, cy: 12, r: 9 }),
          h('path', { d: 'M12 7v5l3 2' }))
      }

      function PipelineGraph({ run, viewedStage, onSelectStage, t }) {
        const stages = stagesForRun(run)
        const n = stages.length
        const W = 1000
        const gap = 16
        const nodeW = (W - gap * (n - 1)) / n

        const links = []
        for (let i = 0; i < n - 1; i++) {
          const x1 = i * (nodeW + gap) + nodeW
          const x2 = (i + 1) * (nodeW + gap)
          const ls = run.artifacts?.[stages[i]]?.status
          const rs = run.artifacts?.[stages[i + 1]]?.status
          let color = 'rgba(128,134,148,0.28)'
          let cls = ''
          if (ls === 'done' && rs === 'done') color = '#45b982'
          else if (ls === 'done' && rs === 'running') { color = '#5ca4f6'; cls = 'dkc-anim-fwd' }
          else if (ls === 'done' && (rs === 'paused' || rs === 'rework')) color = '#e2a741'
          links.push(h('line', { key: i, x1, y1: 40, x2, y2: 40, stroke: color, strokeWidth: 2.5, strokeLinecap: 'round', className: cls }))
        }

        const centerOf = id => {
          const idx = stages.indexOf(id)
          return idx < 0 ? 0 : idx * (nodeW + gap) + nodeW / 2
        }
        const reworkActive = run.reworkCount > 0 || run.artifacts?.review?.status === 'rework' || run.artifacts?.verify?.status === 'rework' ||
          (run.status === 'paused' && (run.stage === 'review' || run.stage === 'verify'))
        const fromId = run.stage === 'verify' || run.artifacts?.verify?.status === 'rework' ? 'verify' : 'review'
        const fromX = centerOf(fromId)
        const toX = centerOf('implement')
        const midX = (fromX + toX) / 2
        const arcColor = reworkActive ? '#e2a741' : 'rgba(128,134,148,0.26)'
        const arcText = reworkActive
          ? t('reworkBadge', { count: run.reworkCount, max: run.maxRework })
          : t('reworkHint', { max: run.maxRework })

        return h('div', { className: 'dkc-flow-wrap' },
          h('div', { className: 'dkc-flow-inner', 'data-nodes': String(n) },
            h('svg', { className: 'dkc-flow-links', viewBox: '0 0 1000 82', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, ...links),
            h('div', { className: `dkc-nodes dkc-nodes-${n}` },
              stages.map((st, idx) => {
                const art = run.artifacts?.[st] || { status: 'pending' }
                return h('button', {
                  key: st,
                  type: 'button',
                  className: 'dkc-node',
                  'data-status': art.status,
                  'data-viewed': viewedStage === st ? 'true' : 'false',
                  onClick: () => onSelectStage(st),
                },
                h('span', { className: 'dkc-small dkc-muted dkc-num' }, `${run.mode === 'new' && idx === 0 ? '0' : (run.mode === 'new' ? idx : idx + 1)}`),
                h('span', { className: 'dkc-node-title' }, stageLabel(t, st)),
                h('span', { className: 'dkc-node-sub' }, stageStateLabel(t, art.status)))
              })),
            h('svg', { className: 'dkc-flow-arc', viewBox: '0 0 1000 50', 'aria-hidden': 'true' },
              h('path', {
                d: `M ${fromX} 2 C ${fromX} 34, ${toX} 34, ${toX} 4`,
                fill: 'none',
                stroke: arcColor,
                strokeWidth: reworkActive ? 2.5 : 1.5,
                strokeLinecap: 'round',
                className: reworkActive && run.status === 'running' ? 'dkc-anim-back' : '',
              }),
              h('rect', { x: midX - 150, y: 22, width: 300, height: 22, rx: 11, fill: reworkActive ? 'rgba(226,167,65,0.18)' : 'rgba(128,134,148,0.1)' }),
              h('text', { x: midX, y: 37, textAnchor: 'middle', fill: reworkActive ? '#e2a741' : '#9aa3b2', fontSize: 12, fontWeight: reworkActive ? 600 : 400 }, arcText))))
      }

      function StageViewport({ run, stageId, t, busy, note, setNote, onRetry, onContinue, onSkipReviewContinue, onApprovePush, onOpenWorkspace }) {
        const art = run.artifacts?.[stageId] || { status: 'pending', summary: '', details: null }
        const isPausedHere = run.status === 'paused' && run.stage === stageId
        const details = art.details
        const awaitPushConfirm = isPausedHere && run.stage === 'deliver' && details?.code === 'AWAIT_PUSH_CONFIRM'
        const canManualCodeContinue = ['implement', 'review', 'verify'].includes(run.stage)

        const body = []
        if (stageId === 'scaffold' && details?.filesCreated?.length) {
          body.push(h('div', { key: 'sc', className: 'dkc-sub dkc-stack-sm' },
            h('div', { className: 'dkc-small dkc-muted' }, details.filesCreated.join(' · ')),
            details.initialCommit && h('div', { className: 'dkc-small dkc-num' }, `commit: ${String(details.initialCommit).slice(0, 12)}`)))
        }
        if (stageId === 'plan' && details) {
          body.push(h('div', { key: 'pl', className: 'dkc-grid-2' },
            h('div', { className: 'dkc-sub dkc-stack-sm' },
              h('strong', { className: 'dkc-small' }, t('filesChanged')),
              (details.filesToChange || []).length
                ? details.filesToChange.map((f, i) => h('div', { key: i, className: 'dkc-small' }, h('code', null, f)))
                : h('span', { className: 'dkc-small dkc-muted' }, '—')),
            h('div', { className: 'dkc-sub dkc-stack-sm' },
              h('strong', { className: 'dkc-small' }, t('planChecklist')),
              (details.checklist || []).length
                ? details.checklist.map((c, i) => h('div', { key: i, className: 'dkc-small' }, `• ${c}`))
                : h('span', { className: 'dkc-small dkc-muted' }, '—'))))
        }
        if (stageId === 'implement' && details) {
          if (details.testsSummary) {
            body.push(h('div', { key: 'it', className: 'dkc-small dkc-muted' }, details.testsSummary))
          }
          if (details.diffExcerpt || details.stat) {
            body.push(h('div', { key: 'id', className: 'dkc-term' }, details.diffExcerpt || details.stat))
          }
        }
        if (stageId === 'arch_review' && details) {
          body.push(h('div', { key: 'ar', className: 'dkc-sub dkc-stack-sm' },
            h('span', { className: 'dkc-pill', 'data-tone': details.approved ? 'ok' : 'warn' }, details.approved ? t('reviewApproved') : t('reviewRejected')),
            ...(details.findings || []).map((f, i) => h('div', { key: i, className: 'dkc-small' }, `• ${f}`))))
        }
        if (stageId === 'review' && details) {
          const reviewedCount = Array.isArray(details.filesReviewed) ? details.filesReviewed.length : 0
          const totalCount = Array.isArray(details.filesChanged) ? details.filesChanged.length : 0
          body.push(h('div', { key: 'rv', className: 'dkc-sub dkc-stack-sm' },
            h('div', { className: 'dkc-row' },
              h('span', { className: 'dkc-pill', 'data-tone': details.approved ? 'ok' : 'warn' }, details.approved ? t('reviewApproved') : t('reviewRejected')),
              totalCount > 0 && h('span', { className: 'dkc-pill dkc-num' }, `${t('filesReviewedLabel')} ${reviewedCount}/${totalCount}`)),
            ...(details.findings || []).map((f, i) => h('div', { key: i, className: 'dkc-small' }, `• ${f}`))))
        }
        if (stageId === 'verify' && details) {
          if (details.layers) {
            body.push(h('div', { key: 'vl', className: 'dkc-row' },
              ['l1', 'l2', 'l3'].map(k => {
                const v = details.layers[k]
                const tone = v === true ? 'ok' : v === false ? 'err' : ''
                const txt = v === true ? `${k.toUpperCase()} PASS` : v === false ? `${k.toUpperCase()} FAIL` : `${k.toUpperCase()} SKIP`
                return h('span', { key: k, className: 'dkc-pill dkc-num', 'data-tone': tone }, txt)
              })))
          }
          if (Array.isArray(details.blockers) && details.blockers.length > 0) {
            body.push(h('div', { key: 'vb', className: 'dkc-alert dkc-stack-sm', 'data-tone': 'err' },
              h('strong', { className: 'dkc-small' }, t('safetyBlockTitle')),
              ...details.blockers.map((b, i) => h('div', { key: i, className: 'dkc-small' }, `• ${b.file}:${b.line} ${b.message}`))))
          }
          if (Array.isArray(details.safetyWarnings) && details.safetyWarnings.length > 0) {
            body.push(h('div', { key: 'vw', className: 'dkc-sub dkc-stack-sm' },
              h('strong', { className: 'dkc-small' }, t('safetyWarnTitle')),
              ...details.safetyWarnings.slice(0, 6).map((w, i) => h('div', { key: i, className: 'dkc-small dkc-muted' }, `• ${w.message}`))))
          }
          if (Array.isArray(details.skippedNonCore) && details.skippedNonCore.length > 0) {
            body.push(h('div', { key: 'vs', className: 'dkc-small dkc-muted' }, `${t('skippedNonCoreLabel')}: ${details.skippedNonCore.slice(0, 6).join(', ')}`))
          }
          if (details.outputTail) {
            body.push(h('div', { key: 'vt', className: 'dkc-term' }, details.outputTail))
          }
        }
        if (stageId === 'deliver' && run.status === 'completed') {
          body.push(h('div', { key: 'dl', className: 'dkc-sub dkc-stack-sm' },
            h('div', { className: 'dkc-row' },
              h('span', { className: 'dkc-pill', 'data-tone': 'ok' }, t('deliverReceipt')),
              h('span', { className: 'dkc-small dkc-num' }, run.deliveredCommit ? `HEAD ${run.deliveredCommit.slice(0, 12)}` : t('noCommit')),
              run.deliveredTag && h('span', { className: 'dkc-pill dkc-num' }, run.deliveredTag),
              run.worktreeCleaned && h('span', { className: 'dkc-small dkc-muted' }, t('worktreeCleaned'))),
            h('div', { className: 'dkc-small dkc-muted' }, run.pushedRemote ? t('pushedNote') : t('localOnlyNote'))))
        }

        return h('div', { className: 'dkc-card dkc-stack' },
          h('div', { className: 'dkc-between' },
            h('div', { className: 'dkc-row' },
              h('h3', { className: 'dkc-h2' }, stageLabel(t, stageId)),
              h('span', { className: 'dkc-pill', 'data-tone': runTone(art.status === 'rework' ? 'paused' : art.status === 'done' ? 'completed' : art.status) }, stageStateLabel(t, art.status)),
              art.model && h('span', { className: 'dkc-pill' }, art.model)),
            art.durationMs != null && h('span', { className: 'dkc-small dkc-muted dkc-num' }, `${Math.max(1, Math.round(art.durationMs / 1000))}s`)),
          art.summary && h('p', { style: { margin: 0 } }, art.summary),
          ...body,
          isPausedHere && h('div', { className: 'dkc-alert dkc-stack' },
            h('strong', null, t('takeoverTitle')),
            run.pauseReason && h('div', { className: 'dkc-small' }, run.pauseReason),
            h('textarea', {
              className: 'dkc-textarea',
              value: note,
              onChange: e => setNote(e.target.value),
              placeholder: t('takeoverPlaceholder'),
            }),
            h('div', { className: 'dkc-row' },
              awaitPushConfirm
                ? h('button', { type: 'button', className: 'dkc-btn dkc-btn-ok', disabled: busy, onClick: onApprovePush }, t('approvePush'))
                : h('button', { type: 'button', className: 'dkc-btn dkc-btn-warn', disabled: busy || !note.trim(), onClick: onRetry }, t('retryWithNote')),
              h('button', { type: 'button', className: 'dkc-btn', disabled: busy || !run.worktreeDir, onClick: onOpenWorkspace }, t('openSession')),
              !awaitPushConfirm && (run.stage === 'deliver' || canManualCodeContinue) && h('button', { type: 'button', className: 'dkc-btn dkc-btn-ok', disabled: busy, onClick: onContinue }, run.stage === 'deliver' ? t('deliverContinue') : t('manualContinue')),
              !awaitPushConfirm && canManualCodeContinue && h('button', { type: 'button', className: 'dkc-btn dkc-btn-ghost', disabled: busy, onClick: onSkipReviewContinue }, t('skipReviewContinue')))))
      }

      function waitForWorkspace(workspaceCatalog, workspaceId, timeoutMs = 4000) {
        const list = workspaceCatalog?.list
        const has = () => !!list?.getSnapshot?.()?.items?.some(item => item.workspaceId === workspaceId)
        if (!list || typeof list.subscribe !== 'function' || has()) return Promise.resolve()
        return new Promise(resolve => {
          let done = false
          let unsub
          const cleanup = () => {
            clearTimeout(timer)
            if (typeof unsub === 'function') unsub()
          }
          const finish = () => { if (!done) { done = true; cleanup(); resolve() } }
          const timer = setTimeout(finish, timeoutMs)
          unsub = list.subscribe(() => { if (has()) finish() })
          if (has()) finish()
        })
      }

      function Panel({ t, startSession, workspaceCatalog }) {
        const [data, setData] = useState(null)
        const [models, setModels] = useState([])
        const [modelsError, setModelsError] = useState('')
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const [busy, setBusy] = useState(false)
        const [drawer, setDrawer] = useState('') // '' | 'register' | 'new' | 'settings' | 'fleet'
        const [selectedPluginId, setSelectedPluginId] = useState('')
        const [selectedRunId, setSelectedRunId] = useState('')
        const [viewedStage, setViewedStage] = useState('')
        const [reqText, setReqText] = useState('')
        const [bump, setBump] = useState('patch')
        const [tier, setTier] = useState('T1')
        const [fleetTargetVer, setFleetTargetVer] = useState('')
        const [note, setNote] = useState('')
        const [regForm, setRegForm] = useState({ name: '', path: '', remote: 'origin', baseBranch: 'main' })
        const [newForm, setNewForm] = useState({ name: '', path: '', template: 'with-ui', requirement: '' })
        const [settingsDraft, setSettingsDraft] = useState({ defaultModel: '', plan: '', implement: '', review: '', maxRework: 2, executionPreset: 'standard', pushPolicy: 'auto' })
        const pollRef = useRef(null)

        const loadOverview = useCallback(async (quiet = false) => {
          try {
            const res = await apiPost({ action: 'overview' })
            setData(res)
            if (!quiet) setError('')
            setSelectedPluginId(prev => {
              if (prev && res.config.plugins.some(p => p.id === prev)) return prev
              return res.config.plugins[0]?.id || ''
            })
            if (!quiet) {
              setSettingsDraft({
                defaultModel: modelKey(res.config.defaultModel),
                plan: modelKey(res.config.stageModels?.plan),
                implement: modelKey(res.config.stageModels?.implement),
                review: modelKey(res.config.stageModels?.review),
                maxRework: res.config.maxRework || 2,
                executionPreset: res.config.executionPreset || 'standard',
                pushPolicy: res.config.pushPolicy || 'auto',
              })
              if (res.dshVersion) setFleetTargetVer(prev => prev || res.dshVersion)
            }
          } catch (err) {
            if (err.status === 403) setError(t('accessDenied'))
            else setError(err.message)
          }
        }, [t])

        const loadModels = useCallback(async () => {
          try {
            const res = await apiPost({ action: 'models' })
            const expanded = []
            for (const r of res.routes || []) {
              expanded.push({ ...r })
              for (const eff of r.efforts || []) {
                expanded.push({ provider: r.provider, model: r.model, reasoningEffort: eff })
              }
            }
            setModels(expanded)
            setModelsError('')
          } catch {
            setModelsError(t('modelsUnavailable'))
          }
        }, [t])

        useEffect(() => {
          ensureStyles()
          void loadOverview(false)
          void loadModels()
        }, [loadOverview, loadModels])

        useEffect(() => {
          const hasActive = (data?.runs || []).some(r => r.status === 'running' || r.status === 'queued')
          const ms = hasActive ? 3000 : 15000
          pollRef.current = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return
            void loadOverview(true)
          }, ms)
          return () => clearInterval(pollRef.current)
        }, [data, loadOverview])

        async function runAction(fn) {
          setBusy(true)
          setError('')
          setNotice('')
          try {
            await fn()
            await loadOverview(true)
          } catch (err) {
            if (err.code === 'CONFIG_CONFLICT') setError(t('conflict'))
            else if (err.status === 403) setError(t('accessDenied'))
            else setError(err.message)
          } finally {
            setBusy(false)
          }
        }

        const plugins = data?.config?.plugins || []
        const runs = data?.runs || []
        const presets = data?.presets || []
        const activePlugin = plugins.find(p => p.id === selectedPluginId) || plugins[0] || null
        const pluginRuns = activePlugin ? runs.filter(r => r.pluginId === activePlugin.id) : []
        const activeRun = pluginRuns.find(r => r.id === selectedRunId)
          || pluginRuns.find(r => r.status === 'paused')
          || pluginRuns.find(r => r.status === 'running')
          || pluginRuns[0]
          || null
        const shownStage = activeRun
          ? ((viewedStage && stagesForRun(activeRun).includes(viewedStage)) ? viewedStage : activeRun.stage)
          : null

        const buildModelOptions = (currentKey, emptyLabel) => {
          const opts = [h('option', { key: '__empty', value: '' }, emptyLabel)]
          const seen = new Set()
          for (const r of models) {
            const k = modelKey(r)
            seen.add(k)
            opts.push(h('option', { key: k, value: k }, formatModelLabel(r)))
          }
          if (currentKey && !seen.has(currentKey)) {
            const saved = parseModelKey(currentKey)
            opts.push(h('option', { key: currentKey, value: currentKey }, saved ? formatModelLabel(saved) : currentKey))
          }
          return opts
        }

        const openSettingsDrawer = () => {
          if (drawer === 'settings') return setDrawer('')
          if (data?.config) {
            setSettingsDraft({
              defaultModel: modelKey(data.config.defaultModel),
              plan: modelKey(data.config.stageModels?.plan),
              implement: modelKey(data.config.stageModels?.implement),
              review: modelKey(data.config.stageModels?.review),
              maxRework: data.config.maxRework || 2,
              executionPreset: data.config.executionPreset || 'standard',
              pushPolicy: data.config.pushPolicy || 'auto',
            })
          }
          setDrawer('settings')
        }

        const handleOpenWorkspace = () => runAction(async () => {
          const res = await apiPost({ action: 'open-workspace', runId: activeRun.id })
          await waitForWorkspace(workspaceCatalog, res.workspaceId)
          if (typeof startSession === 'function') {
            startSession(res.workspaceId, { prompt: res.prompt, whenDraftExists: 'keep' })
          }
          setNotice(res.worktree)
        })

        if (!data && !error) {
          return h('div', { className: 'dkc-root' }, h('div', { className: 'dkc-muted' }, t('loading')))
        }

        return h('div', { className: 'dkc-root' },
          // Header
          h('header', { className: 'dkc-head' },
            h('div', null,
              h('h1', { className: 'dkc-title' }, t('title')),
              h('p', { className: 'dkc-small dkc-muted', style: { margin: 0 } }, t('subtitle'))),
            h('div', { className: 'dkc-row' },
              h('button', { type: 'button', className: 'dkc-btn', onClick: () => { void loadOverview(false); void loadModels() } }, t('refresh')),
              h('button', { type: 'button', className: 'dkc-btn', onClick: () => setDrawer(d => d === 'fleet' ? '' : 'fleet') }, t('fleetSweep')),
              h('button', { type: 'button', className: 'dkc-btn', onClick: openSettingsDrawer }, t('settings')),
              h('button', { type: 'button', className: 'dkc-btn', onClick: () => setDrawer(d => d === 'register' ? '' : 'register') }, t('registerPlugin')),
              h('button', { type: 'button', className: 'dkc-btn dkc-btn-primary', onClick: () => setDrawer(d => d === 'new' ? '' : 'new') }, t('newPlugin')))),

          error && h('div', { className: 'dkc-alert', 'data-tone': 'err' }, error),
          notice && h('div', { className: 'dkc-alert', 'data-tone': 'ok' }, notice),
          data && !data.config.defaultModel && drawer !== 'settings' && h('div', { className: 'dkc-alert' }, t('missingModelWarn')),

          // Drawers
          drawer === 'register' && h('section', { className: 'dkc-card dkc-stack' },
            h('div', { className: 'dkc-between' }, h('h2', { className: 'dkc-h2' }, t('registerPlugin')), h('button', { type: 'button', className: 'dkc-btn dkc-btn-ghost', onClick: () => setDrawer('') }, t('close'))),
            h('div', { className: 'dkc-grid-2' },
              h('div', { className: 'dkc-field' }, h('label', null, t('pluginName')), h('input', { className: 'dkc-input', value: regForm.name, onChange: e => setRegForm({ ...regForm, name: e.target.value }), placeholder: 'dk-dsh-example' })),
              h('div', { className: 'dkc-field' }, h('label', null, t('pluginPath')), h('input', { className: 'dkc-input', value: regForm.path, onChange: e => setRegForm({ ...regForm, path: e.target.value }), placeholder: '/path/to/dk-dsh-example' })),
              h('div', { className: 'dkc-field' }, h('label', null, t('remoteName')), h('input', { className: 'dkc-input', value: regForm.remote, onChange: e => setRegForm({ ...regForm, remote: e.target.value }) })),
              h('div', { className: 'dkc-field' }, h('label', null, t('baseBranch')), h('input', { className: 'dkc-input', value: regForm.baseBranch, onChange: e => setRegForm({ ...regForm, baseBranch: e.target.value }) }))),
            h('div', { className: 'dkc-row' },
              h('button', {
                type: 'button', className: 'dkc-btn dkc-btn-primary', disabled: busy,
                onClick: () => runAction(async () => {
                  await apiPost({ action: 'plugin-add', revision: data.revision, ...regForm })
                  setSelectedPluginId(regForm.name.trim())
                  setRegForm({ name: '', path: '', remote: 'origin', baseBranch: 'main' })
                  setDrawer('')
                }),
              }, t('addPlugin')))),

          drawer === 'new' && h('section', { className: 'dkc-card dkc-stack' },
            h('div', { className: 'dkc-between' }, h('h2', { className: 'dkc-h2' }, t('newPlugin')), h('button', { type: 'button', className: 'dkc-btn dkc-btn-ghost', onClick: () => setDrawer('') }, t('close'))),
            h('div', { className: 'dkc-grid-2' },
              h('div', { className: 'dkc-field' }, h('label', null, t('pluginName')), h('input', { className: 'dkc-input', value: newForm.name, onChange: e => setNewForm({ ...newForm, name: e.target.value }), placeholder: 'dk-dsh-quick-notes' })),
              h('div', { className: 'dkc-field' }, h('label', null, t('pluginPath')), h('input', { className: 'dkc-input', value: newForm.path, onChange: e => setNewForm({ ...newForm, path: e.target.value }), placeholder: '/path/to/dk-dsh-quick-notes' }))),
            h('div', { className: 'dkc-row' },
              ['with-ui', 'ui-light', 'backend'].map(tpl => h('button', {
                key: tpl, type: 'button',
                className: `dkc-btn ${newForm.template === tpl ? 'dkc-btn-primary' : ''}`,
                onClick: () => setNewForm({ ...newForm, template: tpl }),
              }, tpl === 'with-ui' ? t('uiTpl') : tpl === 'ui-light' ? t('uiLightTpl') : t('backendTpl')))),
            h('div', { className: 'dkc-field' }, h('label', null, t('firstReq')), h('input', { className: 'dkc-input', value: newForm.requirement, onChange: e => setNewForm({ ...newForm, requirement: e.target.value }) })),
            h('div', { className: 'dkc-row' },
              h('button', {
                type: 'button', className: 'dkc-btn dkc-btn-primary', disabled: busy,
                onClick: () => runAction(async () => {
                  const res = await apiPost({ action: 'start-new', revision: data.revision, ...newForm })
                  setSelectedPluginId(newForm.name.trim())
                  setSelectedRunId(res.run.id)
                  setViewedStage('')
                  setNewForm({ name: '', path: '', template: 'with-ui', requirement: '' })
                  setDrawer('')
                }),
              }, t('createAndRun')))),

          drawer === 'fleet' && h('section', { className: 'dkc-card dkc-stack' },
            h('div', { className: 'dkc-between' },
              h('h2', { className: 'dkc-h2' }, t('fleetTitle')),
              h('button', { type: 'button', className: 'dkc-btn dkc-btn-ghost', onClick: () => setDrawer('') }, t('close'))),
            h('div', { className: 'dkc-row' },
              h('input', {
                className: 'dkc-input', style: { maxWidth: 200 },
                value: fleetTargetVer,
                onChange: e => setFleetTargetVer(e.target.value),
                placeholder: t('fleetTargetVer'),
              }),
              h('button', {
                type: 'button', className: 'dkc-btn', disabled: busy,
                onClick: () => runAction(() => apiPost({ action: 'fleet-sweep', targetDshVersion: fleetTargetVer.trim(), runL2: false })),
              }, busy ? t('fleetRunning') : t('fleetQuick')),
              h('button', {
                type: 'button', className: 'dkc-btn dkc-btn-primary', disabled: busy,
                onClick: () => runAction(() => apiPost({ action: 'fleet-sweep', targetDshVersion: fleetTargetVer.trim(), runL2: true })),
              }, busy ? t('fleetRunning') : t('fleetFull'))),
            data?.fleetSweep
              ? h('div', { className: 'dkc-stack-sm' },
                h('div', { className: 'dkc-row' },
                  h('span', { className: 'dkc-pill dkc-num', 'data-tone': 'ok' }, `${t('fleetGreen')} ${data.fleetSweep.summary.green}`),
                  h('span', { className: 'dkc-pill dkc-num', 'data-tone': 'warn' }, `${t('fleetYellowRange')} ${data.fleetSweep.summary.yellowRange}`),
                  h('span', { className: 'dkc-pill dkc-num', 'data-tone': 'warn' }, `${t('fleetYellowApi')} ${data.fleetSweep.summary.yellowApi}`),
                  h('span', { className: 'dkc-pill dkc-num', 'data-tone': 'err' }, `${t('fleetRed')} ${data.fleetSweep.summary.red}`)),
                ...(data.fleetSweep.items || []).map(item => h('div', { key: item.pluginId, className: 'dkc-sub dkc-between' },
                  h('div', { className: 'dkc-stack-sm' },
                    h('div', { className: 'dkc-row' },
                      h('strong', { style: { fontWeight: 600 } }, item.name),
                      item.version && h('span', { className: 'dkc-small dkc-muted dkc-num' }, `v${item.version}`),
                      h('span', { className: 'dkc-pill', 'data-tone': item.status === 'green' ? 'ok' : item.status === 'red_blocked' ? 'err' : 'warn' },
                        item.status === 'green' ? t('fleetGreen') : item.status === 'red_blocked' ? t('fleetRed') : item.status === 'yellow_sync_or_range' ? t('fleetYellowRange') : t('fleetYellowApi'))),
                    item.reasons?.length > 0 && h('div', { className: 'dkc-small dkc-muted' }, item.reasons.join('；'))),
                  item.status !== 'red_blocked' && item.recommendedRequirement && h('button', {
                    type: 'button', className: 'dkc-btn', disabled: busy,
                    onClick: () => runAction(async () => {
                      const res = await apiPost({ action: 'start-existing', pluginId: item.pluginId, requirement: item.recommendedRequirement, versionBump: 'patch', tier: item.recommendedTier || 'T1' })
                      setSelectedPluginId(item.pluginId)
                      setSelectedRunId(res.run.id)
                      setDrawer('')
                    }),
                  }, `${t('fleetFixBtn')} (${item.recommendedTier || 'T1'})`))))
              : h('p', { className: 'dkc-small dkc-muted', style: { margin: 0 } }, t('fleetEmpty'))),

          drawer === 'settings' && h('section', { className: 'dkc-card dkc-stack' },
            h('div', { className: 'dkc-between' },
              h('h2', { className: 'dkc-h2' }, t('settings')),
              h('div', { className: 'dkc-row' },
                h('button', { type: 'button', className: 'dkc-btn', onClick: () => void loadModels() }, t('loadModels')),
                h('button', { type: 'button', className: 'dkc-btn dkc-btn-ghost', onClick: () => setDrawer('') }, t('close')))),
            modelsError && h('div', { className: 'dkc-small dkc-muted' }, modelsError),
            h('div', { className: 'dkc-grid-3' },
              h('div', { className: 'dkc-field' }, h('label', null, t('defaultModel')), h('select', { className: 'dkc-select', value: settingsDraft.defaultModel, onChange: e => setSettingsDraft({ ...settingsDraft, defaultModel: e.target.value }) }, ...buildModelOptions(settingsDraft.defaultModel, t('chooseModel')))),
              h('div', { className: 'dkc-field' }, h('label', null, t('maxRework')), h('select', { className: 'dkc-select dkc-num', value: String(settingsDraft.maxRework), onChange: e => setSettingsDraft({ ...settingsDraft, maxRework: Number(e.target.value) }) }, [1, 2, 3].map(n => h('option', { key: n, value: String(n) }, `${n}`)))),
              h('div', { className: 'dkc-field' }, h('label', null, t('preset')), h('select', { className: 'dkc-select', value: settingsDraft.executionPreset, onChange: e => setSettingsDraft({ ...settingsDraft, executionPreset: e.target.value }) },
                h('option', { value: 'standard' }, 'standard'),
                ...presets.filter(p => p.id !== 'standard').map(p => h('option', { key: p.id, value: p.id }, p.name || p.id))))),
            h('div', { className: 'dkc-grid-3' },
              h('div', { className: 'dkc-field' }, h('label', null, `${t('stageModels')} · ${t('planStage')}`), h('select', { className: 'dkc-select', value: settingsDraft.plan, onChange: e => setSettingsDraft({ ...settingsDraft, plan: e.target.value }) }, ...buildModelOptions(settingsDraft.plan, t('inheritDefault')))),
              h('div', { className: 'dkc-field' }, h('label', null, `${t('stageModels')} · ${t('implementStage')}`), h('select', { className: 'dkc-select', value: settingsDraft.implement, onChange: e => setSettingsDraft({ ...settingsDraft, implement: e.target.value }) }, ...buildModelOptions(settingsDraft.implement, t('inheritDefault')))),
              h('div', { className: 'dkc-field' }, h('label', null, `${t('stageModels')} · ${t('reviewStage')}`), h('select', { className: 'dkc-select', value: settingsDraft.review, onChange: e => setSettingsDraft({ ...settingsDraft, review: e.target.value }) }, ...buildModelOptions(settingsDraft.review, t('inheritDefault'))))),
            h('div', { className: 'dkc-field', style: { maxWidth: 260 } },
              h('label', null, t('pushPolicy')),
              h('select', { className: 'dkc-select', value: settingsDraft.pushPolicy, onChange: e => setSettingsDraft({ ...settingsDraft, pushPolicy: e.target.value }) },
                h('option', { value: 'auto' }, t('pushAuto')),
                h('option', { value: 'confirm-t2' }, t('pushConfirmT2')),
                h('option', { value: 'manual' }, t('pushManual')))),
            h('div', { className: 'dkc-row' },
              h('button', {
                type: 'button', className: 'dkc-btn dkc-btn-primary', disabled: busy,
                onClick: () => runAction(async () => {
                  await apiPost({
                    action: 'save-settings',
                    revision: data.revision,
                    defaultModel: parseModelKey(settingsDraft.defaultModel),
                    stageModels: {
                      ...(settingsDraft.plan ? { plan: parseModelKey(settingsDraft.plan) } : {}),
                      ...(settingsDraft.implement ? { implement: parseModelKey(settingsDraft.implement) } : {}),
                      ...(settingsDraft.review ? { review: parseModelKey(settingsDraft.review) } : {}),
                    },
                    maxRework: settingsDraft.maxRework,
                    executionPreset: settingsDraft.executionPreset,
                    pushPolicy: settingsDraft.pushPolicy,
                  })
                  setNotice(t('saved'))
                  setDrawer('')
                }),
              }, t('saveSettings')))),

          // Empty state
          !plugins.length && h('section', { className: 'dkc-card dkc-stack-sm' },
            h('h2', { className: 'dkc-h2' }, t('emptyTitle')),
            h('p', { className: 'dkc-small dkc-muted', style: { margin: 0 } }, t('emptyHint'))),

          // Plugin pills + quick launch bar
          plugins.length > 0 && h('section', { className: 'dkc-card dkc-stack' },
            h('div', { className: 'dkc-between' },
              h('div', { className: 'dkc-row' },
                plugins.map(p => h('button', {
                  key: p.id, type: 'button', className: 'dkc-plugin-tab',
                  'data-selected': activePlugin?.id === p.id ? 'true' : 'false',
                  onClick: () => { setSelectedPluginId(p.id); setSelectedRunId(''); setViewedStage('') },
                },
                h('span', { className: 'dkc-dot', 'data-tone': pluginTone(runs, p.id) }),
                h('span', null, p.name),
                p.version && h('span', { className: 'dkc-muted dkc-num' }, `v${p.version}`)))),
              activePlugin && h('button', {
                type: 'button', className: 'dkc-btn dkc-btn-ghost', disabled: busy,
                onClick: () => runAction(async () => {
                  await apiPost({ action: 'plugin-remove', revision: data.revision, id: activePlugin.id })
                  setSelectedPluginId('')
                }),
              }, t('removePlugin'))),
            activePlugin && h('div', { className: 'dkc-stack-sm' },
              h('div', { className: 'dkc-row dkc-small dkc-muted' },
                h('code', null, activePlugin.path),
                h('span', null, activePlugin.hasRemote ? t('hasRemote') : t('noRemote')),
                activePlugin.isolated === false && h('span', { style: { color: '#e57379' } }, t('isolationWarn')),
                activePlugin.behind > 0 && h('span', { style: { color: '#e2a741' } }, t('syncBehindWarn', { n: activePlugin.behind })),
                !activePlugin.repoOk && activePlugin.repoError && h('span', { style: { color: '#e57379' } }, activePlugin.repoError)),
              h('div', { className: 'dkc-row' },
                h('input', {
                  className: 'dkc-input', style: { flex: '1 1 260px' },
                  value: reqText, onChange: e => setReqText(e.target.value),
                  placeholder: t('launchPlaceholder'),
                }),
                ['T0', 'T1', 'T2'].map(lv => h('button', {
                  key: lv, type: 'button',
                  className: `dkc-btn ${tier === lv ? 'dkc-btn-primary' : ''}`,
                  onClick: () => setTier(lv),
                }, t(`tier${lv}`))),
                ['patch', 'minor', 'none'].map(b => h('button', {
                  key: b, type: 'button',
                  className: `dkc-btn ${bump === b ? 'dkc-btn-primary' : ''}`,
                  onClick: () => setBump(b),
                }, t(b))),
                h('button', {
                  type: 'button', className: 'dkc-btn dkc-btn-primary',
                  disabled: busy || !reqText.trim(),
                  onClick: () => runAction(async () => {
                    const res = await apiPost({ action: 'start-existing', pluginId: activePlugin.id, requirement: reqText.trim(), versionBump: bump, tier })
                    setSelectedRunId(res.run.id)
                    setViewedStage('')
                    setReqText('')
                  }),
                }, busy ? t('launching') : t('launch'))))),

          // Hero Connected Pipeline Graph
          activeRun && h('section', { className: 'dkc-card dkc-stack' },
            h('div', { className: 'dkc-between' },
              h('div', { className: 'dkc-row' },
                h('h2', { className: 'dkc-h2' }, activeRun.pluginName),
                h('span', { className: 'dkc-pill', 'data-tone': runTone(activeRun.status) }, statusLabel(t, activeRun.status)),
                activeRun.tier && h('span', { className: 'dkc-pill dkc-num' }, activeRun.tier),
                h('span', { className: 'dkc-pill dkc-num' }, activeRun.mode === 'new' ? 'v0.1.0' : `v${activeRun.baseVersion} → v${activeRun.plannedVersion}`),
                h('span', { className: 'dkc-pill dkc-num', 'data-tone': activeRun.reworkCount > 0 ? 'warn' : '' }, t('reworkBadge', { count: activeRun.reworkCount, max: activeRun.maxRework }))),
              ['queued', 'running', 'paused'].includes(activeRun.status) && h('button', {
                type: 'button', className: 'dkc-btn dkc-btn-ghost', disabled: busy,
                onClick: () => runAction(() => apiPost({ action: 'cancel-run', runId: activeRun.id })),
              }, t('cancelRun'))),
            h('p', { style: { margin: 0 } }, activeRun.requirement),
            h(PipelineGraph, { run: activeRun, viewedStage: shownStage, onSelectStage: setViewedStage, t })),

          // Live Stage Artifact Viewport
          activeRun && shownStage && h(StageViewport, {
            run: activeRun,
            stageId: shownStage,
            t, busy, note, setNote,
            onRetry: () => runAction(async () => {
              await apiPost({ action: 'retry-instruction', runId: activeRun.id, instruction: note.trim() })
              setNote('')
              setViewedStage('')
            }),
            onContinue: () => runAction(async () => {
              await apiPost({ action: 'manual-continue', runId: activeRun.id })
              setViewedStage('')
            }),
            onSkipReviewContinue: () => runAction(async () => {
              await apiPost({ action: 'manual-continue', runId: activeRun.id, acknowledgeSkipReview: true })
              setViewedStage('')
            }),
            onApprovePush: () => runAction(async () => {
              await apiPost({ action: 'manual-continue', runId: activeRun.id, approvePush: true })
              setViewedStage('')
            }),
            onOpenWorkspace: handleOpenWorkspace,
          }),

          // Queued & recent runs
          activePlugin && h('section', { className: 'dkc-card dkc-stack-sm' },
            h('h2', { className: 'dkc-h2' }, t('recentRuns')),
            pluginRuns.length === 0
              ? h('p', { className: 'dkc-small dkc-muted', style: { margin: 0 } }, t('noRuns'))
              : pluginRuns.slice(0, 12).map(r => h('button', {
                key: r.id, type: 'button', className: 'dkc-run-item',
                'data-selected': activeRun?.id === r.id ? 'true' : 'false',
                onClick: () => { setSelectedRunId(r.id); setViewedStage('') },
              },
              h('div', { className: 'dkc-row' },
                h('span', { className: 'dkc-dot', 'data-tone': runTone(r.status) }),
                h('strong', { style: { fontWeight: 500 } }, r.requirement)),
              h('div', { className: 'dkc-row dkc-small dkc-muted dkc-num' },
                h('span', null, statusLabel(t, r.status)),
                h('span', null, r.mode === 'new' ? 'v0.1.0' : `v${r.plannedVersion}`),
                h('span', null, `${r.reworkCount}/${r.maxRework}`))))))
      }

      return {
        name: ID,
        inject: ['locale', 'slots'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(ID, MESSAGES), `${ID}: dictionaries`)
          const t = ctx.locale.bind(ID)
          const panelProps = () => {
            const workspace = ctx.get('uiWorkspace')
            return {
              startSession: workspace?.startSession?.bind(workspace),
              workspaceCatalog: ctx.get('workspaces'),
            }
          }
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID, locale: ID, inject: panelProps }, Panel))
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: ID, order: 30, locale: ID, label: () => t('title') }, Icon))
        },
      }
    },
  })
})()
