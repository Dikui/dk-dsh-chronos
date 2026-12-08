/**
 * Parses a slash command from an issue comment. The command must open the
 * comment's first non-empty line; the rest of the comment is the note.
 * Comments carrying the bot marker are the plugin's own and never commands.
 *
 * @returns {{ cmd: 'retry', note: string } | null}
 */
export function parseCommand(body, { botMarker, approveCommand, retryCommand }) {
  if (typeof body !== 'string' || body.includes(botMarker)) return null
  const text = body.replace(/\r\n/g, '\n').trim()
  const [first, ...rest] = text.split('\n')
  const head = first.trim()
  const starts = word => typeof word === 'string' && !!word && (head === word || head.startsWith(word + ' '))
  // Never reinterpret a retired approval word as a retry, even with colliding aliases.
  if (starts('/approve') || starts(approveCommand) || !starts(retryCommand)) return null
  const note = [head.slice(retryCommand.length).trim(), ...rest].join('\n').trim()
  return { cmd:'retry', note }
}

/** Issue number from a comment's `issue_url`. */
export function issueNumberOf(comment) {
  const m = String(comment && comment.issue_url || '').match(/\/issues\/(\d+)$/)
  return m ? Number(m[1]) : 0
}
