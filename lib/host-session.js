// In 0.2.2-rc.5, membership requires header.cwd === workspace.path,
// and workspace-write uses that same immutable header.cwd as its root.
// workingDirectory.set changes neither; registerWritableRoot only adds grants.
// Do not create an idle placeholder or send an issue in the default GUI context.
export function assertHostSessionSupported() {
  const error = new Error('Chronos host Session unavailable: DSH must support original repo workspace membership with a separately confined worktree sandbox. No Session created or prompt sent.')
  error.code = 'CHRONOS_HOST_ISOLATION_UNAVAILABLE'
  throw error
}

// Observe an existing desktop turn; never load a cold session or infer work
// from an open tab. The original CLI cwd is the dedicated worktree.
export function issueSessionWorking(ctx, rec) {
  if (rec.sessionBackend !== 'cli' || !rec.sessionId || !rec.worktree) return false
  const agent = ctx.get('agents')?.get(rec.sessionId)
  return agent?.status === 'running' && agent.session.header.cwd === rec.worktree
}

export async function runHostSession() {
  assertHostSessionSupported()
}
