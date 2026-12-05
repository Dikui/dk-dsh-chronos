// small/spec — The Chronos read-only report must keep the author's words as display data.
import test from 'node:test'
import assert from 'node:assert/strict'
import { reportBlocks, inlineParts } from '../lib/report-format.js'

test('HTML and unsupported markup stay display text, not active content', () => {
  const source = '<b>evidence</b> ![image](https://example.test/pic) [outer [inner]](https://example.test)'
  assert.deepEqual(reportBlocks(source), [{ type: 'paragraph', lines: [source] }])
  assert.deepEqual(inlineParts(source), [{ kind: 'text', text: source }])
  assert.deepEqual(inlineParts('[<b>details</b>](https://example.test/)'), [
    { kind: 'link', text: '<b>details</b>', href: 'https://example.test/' },
  ])
})

test('empty fenced blocks still supply a string line to display', () => {
  assert.deepEqual(reportBlocks('```\n```'), [{ type: 'code', lines: [''] }])
  assert.deepEqual(reportBlocks(' \t\n'), [])
  assert.deepEqual(inlineParts(''), [])
})

test('unsafe or incomplete destinations remain visible text without href', () => {
  for (const destination of ['javascript:example', 'data:text/plain,test', '//example.test/', '/local',
    'file:///local', 'https://demo%40name@[2001:db8::1]', 'http://:demo@[2001:db8::1]', 'https://@example.test',
    'https://', 'https:///example.test', 'http://example.test:65536', 'https://ex\tample.test', 'https://example.test\\other']) {
    const line = `[details](${destination})`
    assert.deepEqual(inlineParts(line), [{ kind: 'text', text: line }])
  }
  const clipped = '[details](https://example.test/part'
  assert.deepEqual(inlineParts(clipped), [{ kind: 'text', text: clipped }])
})

test('HTTP links expose a validated destination and a readable label', () => {
  assert.deepEqual(inlineParts('[修复 #42](HTTPS://Example.test/wiki/Func_(test)) + [log](http://example.test/?q=1#log).'), [
    { kind: 'link', text: '修复 #42', href: 'https://example.test/wiki/Func_(test)' },
    { kind: 'text', text: ' + ' }, { kind: 'link', text: 'log', href: 'http://example.test/?q=1#log' },
    { kind: 'text', text: '.' },
  ])
})

test('code spans stay literal, including shorter backticks and apparent links', () => {
  assert.deepEqual(inlineParts('Run ``a`b [doc](https://example.test/)`` or `c`, then `unfinished'), [
    { kind: 'text', text: 'Run ' }, { kind: 'code', text: 'a`b [doc](https://example.test/)' },
    { kind: 'text', text: ' or ' }, { kind: 'code', text: 'c' }, { kind: 'text', text: ', then `unfinished' },
  ])
})

test('only a matching fence ends literal code, even when the report is clipped', () => {
  const input = ['````md', '  # raw', '', '```', '~~~', '````', 'after', '~~~js', '  - unfinished'].join('\n')
  assert.deepEqual(reportBlocks(input), [
    { type: 'code', lines: ['  # raw', '', '```', '~~~'] },
    { type: 'paragraph', lines: ['after'] },
    { type: 'code', lines: ['  - unfinished'] },
  ])
})

test('list items keep nested indentation and explicit step numbers', () => {
  assert.deepEqual(reportBlocks('Run:\n- first\n  * nested\n3. third\n  continuation\n\n+ next'), [
    { type: 'paragraph', lines: ['Run:'] },
    { type: 'list', lines: ['first', '  nested', '3. third'] },
    { type: 'paragraph', lines: ['  continuation'] },
    { type: 'list', lines: ['next'] },
  ])
})

test('report headings retain their full titles between paragraphs', () => {
  assert.deepEqual(reportBlocks('intro\r\nsecond line\r\n  \r\n  ### 修复 C# / #42 ###\r\n# Next\r\n#not-a-heading'), [
    { type: 'paragraph', lines: ['intro', 'second line'] },
    { type: 'heading', lines: ['修复 C# / #42'] },
    { type: 'heading', lines: ['Next'] },
    { type: 'paragraph', lines: ['#not-a-heading'] },
  ])
})
