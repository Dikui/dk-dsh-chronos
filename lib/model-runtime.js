const errors = Object.freeze({
  CHRONOS_MODEL_SELECTION_INVALID: '请先为仓库配置有效的模型。',
  CHRONOS_MODEL_UNAVAILABLE: '后台 headless profile 没有可用的所选提供方或模型。',
  CHRONOS_MODEL_EFFORT_UNSUPPORTED: '后台模型不支持所选推理强度。',
  CHRONOS_MODEL_CREDENTIAL_UNAVAILABLE: '后台模型凭据缺失或未获授权；请检查 headless 运行环境。',
  CHRONOS_MODEL_UNVERIFIED: '无法验证后台模型绑定；任务已停止。请检查 headless profile 与 DSH 版本。',
})

/** Only these locally authored diagnostics may leave the private run log. */
export function publicModelError(code) {
  return typeof code === 'string' && Object.hasOwn(errors, code) ? errors[code] : undefined
}

export function modelError(code = 'CHRONOS_MODEL_UNVERIFIED') {
  return Object.assign(new Error(publicModelError(code)), { code })
}
