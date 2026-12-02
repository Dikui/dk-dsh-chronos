/**
 * Parses a slash command from an issue comment. The command must open the
 * comment's first non-empty line; the rest of the comment is the note.
 * Comments carrying the bot marker are the plugin's own and never commands.
 *
 * @returns {{ cmd: 'approve'|'retry', note: string } | null}
 */
export function parseCommand(body, { botMarker, approveCommand, retryCommand }) {
  if (typeof body !== 'string' || body.includes(botMarker)) return null
  const text = body.replace(/\r\n/g, '\n').trim()
  const [first, ...rest] = text.split('\n')
  const head = first.trim()
  for (const [cmd, word] of [['approve', approveCommand], ['retry', retryCommand]]) {
    if (head === word || head.startsWith(word + ' ')) {
      const note = [head.slice(word.length).trim(), ...rest].join('\n').trim()
      return { cmd, note }
    }
  }
  return null
}

/** Issue number from a comment's `issue_url`. */
export function issueNumberOf(comment) {
  const m = String(comment && comment.issue_url || '').match(/\/issues\/(\d+)$/)
  return m ? Number(m[1]) : 0
}
