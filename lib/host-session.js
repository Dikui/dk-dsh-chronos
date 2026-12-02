// In 0.2.2-rc.5, membership requires header.cwd === workspace.path,
// and workspace-write uses that same immutable header.cwd as its root.
// workingDirectory.set changes neither; registerWritableRoot only adds grants.
// Do not create an idle placeholder or send an issue in the default GUI context.
export function assertHostSessionSupported() {
  const error = new Error('Chronos host Session unavailable: DSH must support original repo workspace membership with a separately confined worktree sandbox. No Session created or prompt sent.')
  error.code = 'CHRONOS_HOST_ISOLATION_UNAVAILABLE'
  throw error
}

export async function runHostSession() {
  assertHostSessionSupported()
}
