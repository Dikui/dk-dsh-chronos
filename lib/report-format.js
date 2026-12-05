// Display data only: render strings as text children, never HTML.
export function reportBlocks(markdown) {
  const blocks = []
  let current, fence
  for (const line of markdown.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) { fence = current = undefined }
      else current.lines.push(line)
      continue
    }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1]
      blocks.push(current = { type: 'code', lines: [] })
      continue
    }
    if (!line.trim()) { current = undefined; continue }
    const heading = /^ {0,3}#{1,6}[ \t]+(.*)$/u.exec(line)
    if (heading) {
      blocks.push({ type: 'heading', lines: [heading[1].replace(/[ \t]+#+[ \t]*$/, '').trim()] })
      current = undefined
      continue
    }
    const item = /^([ \t]*)([-+*]|\d+[.)])[ \t]+(.*)$/u.exec(line)
    const type = item ? 'list' : 'paragraph'
    if (current?.type !== type) blocks.push(current = { type, lines: [] })
    // The flat block has no ordered-list start or nesting metadata.
    current.lines.push(item && !/^\d/.test(item[2]) ? item[1] + item[3] : line)
  }
  for (const block of blocks) if (!block.lines.length) block.lines.push('')
  return blocks
}

function reportHref(raw) {
  // Reject ambiguous authorities (including empty userinfo) before URL normalizes them.
  if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(raw) || /[\s\x00-\x1f\x7f\\<>"`]/u.test(raw)) return
  try {
    const url = new URL(raw)
    if (!url.username && !url.password) return url.href
  } catch { /* Invalid URLs stay visible as text. */ }
}

function appendText(parts, source) {
  let start = 0
  // A plain label and destination (including one level of parentheses); no HTML or images.
  const links = /(?<!!)\[([^\[\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))*)\)/gu
  for (const link of source.matchAll(links)) {
    const href = reportHref(link[2])
    if (!href) continue
    if (start < link.index) parts.push({ kind: 'text', text: source.slice(start, link.index) })
    parts.push({ kind: 'link', text: link[1], href })
    start = link.index + link[0].length
  }
  if (start < source.length) parts.push({ kind: 'text', text: source.slice(start) })
}

export function inlineParts(line) {
  const parts = []
  let start = 0, open
  for (const tick of line.matchAll(/`+/g)) {
    if (!open) { open = tick; continue }
    if (tick[0] !== open[0]) continue
    appendText(parts, line.slice(start, open.index))
    parts.push({ kind: 'code', text: line.slice(open.index + open[0].length, tick.index) })
    start = tick.index + tick[0].length
    open = undefined
  }
  appendText(parts, line.slice(start))
  return parts
}
