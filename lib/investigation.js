// This vocabulary routes attention; it never grants publication or merge permission.
export const isDecisionImpact = value => ['public-contract', 'data-migration', 'security-boundary'].includes(value)
export const investigationGuidance = '先自主调查并解决：用现有代码、测试和可用工具复现并定位问题，性能问题先测基线并计时。主动采用最小兼容、可回退的工程实现完成修复与测试，不要让维护者做技术选型、补充细节或先报目标毫秒数。无法复现、缺少环境或验证失败时，如实记录阻塞、已尝试的步骤和证据，不请求审批。只有确实涉及项目深层改动（必须改变公开接口或行为契约、迁移已有持久数据或改变权限安全边界），才用一句话简明说明影响并提出一个具体决定。'
