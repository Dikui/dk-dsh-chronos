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

export function buildPlanPrompt({ pluginName, requirement, isNew, baseVersion, plannedVersion }) {
  return [
    `你正在为 DSH 插件「${pluginName}」执行【规划】阶段（只读）。`,
    `任务类型：${isNew ? '从零新建插件首版（已生成最小骨架，目标 v0.1.0）' : `迭代已有插件（当前 v${baseVersion}，计划 v${plannedVersion}）`}。`,
    '',
    `用户需求：`,
    requirement,
    '',
    '请先使用只读工具检查仓库现有结构、package.json、代码风格和测试入口，然后产出精简清晰的实施计划。不要修改文件。',
    '最后请附上一个 fenced json 代码块：',
    '```json',
    '{',
    '  "summary": "一句中文概括方案",',
    '  "filesToChange": ["相对路径1", "相对路径2"],',
    '  "checklist": ["验收项1", "验收项2", "验收项3"]',
    '}',
    '```',
  ].join('\n')
}

export function buildImplementPrompt({ pluginName, requirement, plan, reworkFeedback, ownerInstruction, isNew }) {
  const sections = [
    `你正在为 DSH 插件「${pluginName}」执行【实现与测试】阶段（独立工作树）。`,
    `任务类型：${isNew ? '新建插件首版 v0.1.0' : '迭代已有插件'}。`,
    '',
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
    '1. 仅修改当前工作树内的插件代码与测试；不要手动修改 package.json/package-lock.json 版本号（由流水线在验收前统一更新）。',
    '2. 补充或更新自动化测试，并在结束前调用 chronos_run_tests 确认本地测试通过。',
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

export function buildReviewPrompt({ pluginName, requirement, plan, diffSummary }) {
  return [
    `你正在对 DSH 插件「${pluginName}」的改动执行【独立审查】阶段（只读，独立视角）。`,
    '',
    `用户需求：\n${requirement}`,
    plan?.summary ? `\n原规划摘要：${plan.summary}` : '',
    '',
    `改动文件：${(diffSummary?.filesChanged || []).join(', ') || '(无)'}`,
    diffSummary?.stat ? `\nDiff stat:\n${diffSummary.stat}` : '',
    diffSummary?.diffExcerpt ? `\nDiff 节选：\n${diffSummary.diffExcerpt}` : '',
    '',
    '请结合只读工具检查改动是否存在功能缺陷、边界遗漏、缺少测试、DSH 插件 exports/cordis.patch.yml 不一致或越界修改。',
    '只有无硬伤且测试充分时才返回 "approved": true；否则列出具体可修复的 findings。',
    '最后请附上一个 fenced json 代码块：',
    '```json',
    '{',
    '  "approved": false,',
    '  "summary": "一句中文审查结论",',
    '  "findings": ["发现的具体问题（通过时可为空数组）"]',
    '}',
    '```',
  ].filter(Boolean).join('\n')
}
