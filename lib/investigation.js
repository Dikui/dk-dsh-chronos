// This vocabulary routes attention; it never grants publication or merge permission.
export const isDecisionImpact = value => ['public-contract', 'data-migration', 'security-boundary'].includes(value)
export const investigationGuidance = '先自行调查：用现有代码、测试和可用工具复现问题，性能问题先测基线并计时。选择最小兼容、可回退的实现，不要让维护者选技术方案、先报目标毫秒数或提供你能自行取得的日志。无法复现、缺少环境或验证失败时，如实记录阻塞、已尝试的步骤和证据，不请求审批。只有确实必须改变公开接口或行为契约、迁移已有数据或改变权限安全边界，才说明影响并提出一个具体决定。'
