export function parseStageJson(text, fallback = null) {
  if (typeof text !== 'string' || !text.trim()) return fallback
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
  for (let i = fenced.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(fenced[i][1].trim())
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // Keep scanning earlier blocks.
    }
  }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // Ignore parse failure.
    }
  }
  return fallback
}

function releaseRules(plannedVersion) {
  return [
    `交付版本 ${plannedVersion || '由流水线确定'}。正式验收前由 Chronos 统一更新 package.json、package-lock.json 和 VERSION 的发布版本。实现与审查时这些字段必须保持各自的基线值，即使原锁文件版本滞后。请勿要求提前改版或硬编码本次发布号作为长期测试条件。`,
    '客户端等非托管版本字段按交付版本同步。自检会在临时副本中安装锁定依赖并应用计划版本。保留版本一致性测试。',
    '保留原有脚本和推送规则，工具仅执行原有 build/check/lint/test。无需调用 verify。只验证本次需求，优先用直接断言，不复刻通用库。',
  ].join('\n')
}

export function buildPlanPrompt({ pluginName, requirement, isNew, tier = 'T1', baseVersion, plannedVersion, reworkFeedback, ownerInstruction }) {
  const sections = [
    `你正在为 DSH 插件「${pluginName}」执行【规划】阶段（只读，等级 ${tier}）。`,
    `任务类型：${isNew ? '从零新建插件首版（已生成最小骨架，目标 v0.1.0）' : `迭代已有插件（当前 v${baseVersion}，计划 v${plannedVersion}）`}。`,
    '',
    releaseRules(plannedVersion),
    `用户需求：`,
    requirement,
  ]
  if (reworkFeedback) {
    sections.push('', `需要修正的上轮反馈：\n${reworkFeedback}`)
  }
  if (ownerInstruction) {
    sections.push('', `维护者补充指示/澄清答复：\n${ownerInstruction}`)
  }
  sections.push(
    '',
    '请先使用只读工具检查仓库现有结构、package.json、CONTRACT.md/AGENTS.md（如有）、代码风格和测试入口。不要修改文件。',
    '如果需求缺少关键复现条件、验收标准或存在产品歧义，请在 needsClarification 中列出具体问题。',
  )
  if (tier === 'T2') {
    sections.push('T2 任务请额外做「DSH 原生能力差集核对」：说明哪些能力复用 DSH 原生插槽/服务，哪些由本插件补充，并在 invariants 中列出本轮不可破坏的核心不变量。')
  }
  sections.push(
    '最后请附上一个 fenced json 代码块：',
    '```json',
    '{',
    '  "summary": "一句中文概括方案",',
    '  "filesToChange": ["相对路径1", "相对路径2"],',
    '  "invariants": ["不可破坏的不变量1"],',
    '  "checklist": ["验收项1", "验收项2"],',
    '  "needsClarification": []',
    '}',
    '```',
  )
  return sections.join('\n')
}

export function buildArchReviewPrompt({ plannedVersion, pluginName, requirement, plan, isNew }) {
  return [
    `你正在为 DSH 插件「${pluginName}」执行 T2【独立架构预审】（只读）。`,
    `任务类型：${isNew ? '新建插件首版' : '高风险/架构级迭代'}。`,
    '',
    releaseRules(plannedVersion),
    `用户需求：\n${requirement}`,
    '',
    `规划摘要：${plan?.summary || '(无)'}`,
    `计划改动文件：${(plan?.filesToChange || []).join(', ') || '(无)'}`,
    plan?.invariants?.length ? `声明不变量：\n${plan.invariants.map(i => `- ${i}`).join('\n')}` : '',
    plan?.checklist?.length ? `验收清单：\n${plan.checklist.map(c => `- ${c}`).join('\n')}` : '',
    '',
    '请用只读工具对照仓库实际代码与 DSH 宿主契约审查规划：是否存在重复造轮子（未复用原生能力）、鉴权/来源漏洞、生命周期未成对清理、破坏现有数据或接口兼容、遗漏边界或测试缺失。',
    '无 P0/P1 架构缺陷才返回 "approved": true。',
    '最后请附上一个 fenced json 代码块：',
    '```json',
    '{',
    '  "approved": false,',
    '  "summary": "一句中文预审结论",',
    '  "findings": ["发现的架构风险（通过时为空数组）"]',
    '}',
    '```',
  ].filter(Boolean).join('\n')
}

export function buildImplementPrompt({ plannedVersion, pluginName, requirement, plan, reworkFeedback, ownerInstruction, isNew }) {
  const sections = [
    `你正在为 DSH 插件「${pluginName}」执行【实现与测试】阶段（独立工作树）。`,
    `任务类型：${isNew ? '新建插件首版 v0.1.0' : '迭代已有插件'}。`,
    '',
    releaseRules(plannedVersion),
    `用户需求：\n${requirement}`,
  ]
  if (plan?.summary || plan?.filesToChange?.length || plan?.checklist?.length) {
    sections.push('', '规划参考：')
    if (plan.summary) sections.push(`- 方案：${plan.summary}`)
    if (Array.isArray(plan.filesToChange) && plan.filesToChange.length) {
      sections.push(`- 计划文件：${plan.filesToChange.join(', ')}`)
    }
    if (Array.isArray(plan.checklist) && plan.checklist.length) {
      sections.push(`- 验收项：${plan.checklist.map(c => `\n  - ${c}`).join('')}`)
    }
  }
  if (reworkFeedback) {
    sections.push('', `需要修复的返工问题：\n${reworkFeedback}`)
  }
  if (ownerInstruction) {
    sections.push('', `维护者补充指示：\n${ownerInstruction}`)
  }
  sections.push(
    '',
    '要求：',
    '1. 仅修改当前工作树内与需求相关的代码、测试和文档。',
    '2. 补充或更新最小充分测试（主路径 + 关键失败路径），结束前调用 chronos_run_check（无参数会依次跑 build/check/lint/test）确认本地全部通过。',
    '3. 不要执行 git push 或修改主检出目录。',
    '最后请附上一个 fenced json 代码块：',
    '```json',
    '{',
    '  "summary": "一句中文概括改动与修复",',
    '  "testsSummary": "测试结果摘要",',
    '  "changedFiles": ["相对路径1"]',
    '}',
    '```',
  )
  return sections.join('\n')
}

export function buildReviewPrompt({ plannedVersion, pluginName, requirement, plan, diffSummary, tier = 'T1' }) {
  const files = diffSummary?.filesChanged || []
  const sections = [
    `你正在对 DSH 插件「${pluginName}」的改动执行【独立审查】阶段（只读，等级 ${tier}）。`,
    '',
    releaseRules(plannedVersion),
    `用户需求：\n${requirement}`,
    plan?.summary ? `原规划摘要：${plan.summary}` : '',
    '',
    `全部待审改动文件（共 ${files.length} 个，必须逐一核查，不可仅依赖截断 diff）：`,
    files.length ? files.map(f => `- ${f}`).join('\n') : '(无)',
    diffSummary?.stat ? `\nDiff stat:\n${diffSummary.stat}` : '',
    diffSummary?.diffExcerpt ? `\nDiff 节选（可能被截断）：\n${diffSummary.diffExcerpt}` : '',
    '',
    '请使用只读工具 chronos_git / chronos_read 逐个核查上述文件，并对照 6 项 DSH 插件不变量：',
    '1. Manifest 与打包一致性：package.json 的 main/exports/files/dsh.bundle.patch/dsh.client/engines/peerDependencies 与 cordis.patch.yml 对齐。',
    '2. 鉴权与来源边界：不写死 loopback 阻断合法远程 Owner、不用 process.env.DSH_PROFILE_DIR 替代 ctx.profileContext、拒绝伪造 actor/转发头、403 带稳定错误码。',
    '3. Client 纯脚本与 UI 卫生：IIFE 隔离可重复加载、不 require 非声明依赖、使用 --dsw-alias-* 主题变量、避免顶栏遮挡。',
    '4. 生命周期对称性：apply() 注册的 DOM/style/Observer/监听/定时器/连接在 dispose()/ctx.effect 中成对清理。',
    '5. 跨插件与隐私边界：全局标识/工具/路由带插件前缀，外部或子代理会话不污染主侧栏或共享存储。',
    '6. 无越界/死代码/敏感泄露：不改无关模块、无调试代码、无真实密钥或本机绝对路径。',
  ]
  if (tier === 'T2') {
    sections.push(
      '',
      'T2 对抗审查额外必查 7 个攻击面：',
      '1. 边界值与空输入 2. 并发与竞态 3. 部分失败/重试/回滚 4. 配额与性能开销 5. 权限/授权/摘要校验 6. 未定义边角场景 7. 与现有功能交互。',
    )
  }
  sections.push(
    '',
    '只有全部改动文件已核查且无硬伤、测试充分时才返回 "approved": true；否则列出具体可修复的 findings。',
    '最后请附上一个 fenced json 代码块：',
    '```json',
    '{',
    '  "approved": false,',
    '  "summary": "一句中文审查结论",',
    '  "filesReviewed": ["已核查的相对路径1"],',
    '  "findings": ["发现的具体问题（通过时可为空数组）"]',
    '}',
    '```',
  )
  return sections.filter(Boolean).join('\n')
}
