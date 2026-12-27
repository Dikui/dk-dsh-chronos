import z from '@deepseek-ai/schemastery'

export const ModelSelection = z.object({
  provider: z.string().required().description('DSH provider ID'),
  model: z.string().required().description('Model ID from the DSH catalog'),
  reasoningEffort: z.string().description('Optional reasoning effort supported by the model'),
})

export const StageModels = z.object({
  plan: ModelSelection.default(undefined).description('Optional model override for planning'),
  implement: ModelSelection.default(undefined).description('Optional model override for implementation'),
  review: ModelSelection.default(undefined).description('Optional model override for independent review'),
})

export const PluginEntry = z.object({
  id: z.string().description('Optional stable plugin identifier (defaults to name)'),
  name: z.string().required().description('DSH plugin package name'),
  path: z.string().required().description('Absolute path to the local plugin checkout'),
  remote: z.string().default('origin').description('Git remote name for push delivery'),
  baseBranch: z.string().default('main').description('Target branch for merge and push delivery'),
})

const shape = z.object({
  plugins: z.array(PluginEntry).default([]).description('Registered local DSH plugin repositories'),
  defaultModel: ModelSelection.default(undefined).description('Default model used by pipeline stages'),
  stageModels: StageModels.default(undefined).description('Per-stage model overrides (plan, implement, review)'),
  maxRework: z.number().min(1).max(3).default(2).description('Maximum automatic rework loops before pausing'),
  executionPreset: z.string().default('standard').description('DSH agent preset ID for pipeline sessions'),
  dshDevCommand: z.string().default('').description('Path to dsh-dev CLI (defaults to ~/.local/bin/dsh-dev)'),
  managementAccess: z.union(['local', 'network'])
    .description('Owner management access scope: local (loopback only) or network (authenticated owner without proxies)'),
  pushPolicy: z.union(['auto', 'confirm-t2', 'manual'])
    .default('auto')
    .description('Remote git push policy after verification: auto, confirm-t2, or manual'),
  storageDir: z.string().default('').description('Directory for state.json (defaults to $DSH_HOME/storages/dk-dsh-chronos)'),
  worktreeRoot: z.string().default('').description('Directory for temporary git worktrees (defaults to <storageDir>/worktrees)'),
})

// Keep explicit null rejected: Schemastery otherwise coerces null into default.
export const Config = z.transform(shape, value => {
  if (value.managementAccess === null) {
    throw new Error('managementAccess must be either "local" or "network"')
  }
  return { ...value, managementAccess: value.managementAccess ?? 'local' }
})
