#!/usr/bin/env bun
import { existsSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { builtWorld } from '../lib/builtProduct.ts'
import { toolVerdicts, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const world = builtWorld()
const cwd = realpathSync(world.cwd)
const settings = { cwd, world, argv: ['--sovereign'] }
const file = (name: string, text: string) => {
  const path = join(cwd, name)
  writeFileSync(path, text)
  return path
}
const read = (file_path: string) => ({ name: 'Read', input: { file_path } })
const edit = (file_path: string, input: Record<string, unknown>) => ({ name: 'Edit', input: { file_path, ...input } })
const load = { name: 'ToolSearch', input: { query: 'select:ChangeSet' } }
const member = (file_path: string, read: ToolVerdict) => ({ file_path, expected_anchor: /\(anchor: ([^)]*)\)/.exec(read.said)?.[1] ?? '' })
const change = (changes: unknown[], op = 'apply') => ({ name: 'ChangeSet', input: { op, changes } })
const disk = (path: string) => readFileSync(path, 'utf8')
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)}`}`)
}

{
  const cases = [
    ['a whole line takes its break', 'a\nb\nc', 'b', 1, 'a\nc'],
    ['a suffix leaves the next line in place', 'x = 1 // note\ny = 2', ' // note', 1, 'x = 1\ny = 2'],
    ['a blank line stays when its spaces go', 'alpha\n  \nbeta\n', '  ', 1, 'alpha\n\nbeta\n'],
    ['adjacent matches share a break once', '\nx\nx\nZ', '\nx', 2, '\nZ'],
    ['the first line starts after the byte-order mark', '\ufeffx\ny', 'x', 1, '\ufeffy'],
    ['two whole lines are both removed', 'x\nx', 'x', 2, ''],
    ['an explicit break takes no second break', 'x\n\ny', 'x\n', 1, '\ny'],
    ['each occurrence owns its own extent', 'x\nax\nx', 'x', 3, 'a\n'],
  ] as const
  const singles = cases.map(([, before], i) => file(`single-${i}.txt`, before))
  const grouped = cases.map(([, before], i) => file(`grouped-${i}.txt`, before))
  const drops = cases.map(([, , old_string, count]) => ({ old_string, new_string: '', replace_all: count > 1 }))
  const [, results] = await toolVerdicts([
    { calls: [load, ...singles.map(read), ...grouped.map(read)] },
    { calls: rounds => [
      ...singles.map((path, i) => edit(path, drops[i]!)),
      change(grouped.map((path, i) => ({ ...member(path, rounds[0]![1 + singles.length + i]!), edits: [drops[i]!] }))),
    ] },
  ], settings)
  const set = results?.[singles.length]
  cases.forEach(([label, , , count, expected], i) => {
    const answer = results?.[i]
    const words = `${count} occurrence${count === 1 ? '' : 's'} removed`
    check(label, !!answer?.said.includes(words) && disk(singles[i]!) === expected && !!set?.said.includes('verified by reread') && disk(grouped[i]!) === expected, `${answer?.said} ${set?.said}`)
  })
}

{
  const pair = ['replace.txt', 'remove.txt'].map(name => file(name, 'a\nb\nc'))
  const [, [result]] = await toolVerdicts([
    { calls: [load, ...pair.map(read)] },
    { calls: rounds => [change(pair.map((path, i) => {
      const edits = [{ old_string: 'b', new_string: '' }, { old_string: '\nc', new_string: i === 0 ? '\nC' : '' }]
      return { ...member(path, rounds[0]![i + 1]!), edits: i === 0 ? edits : edits.reverse() }
    }))] },
  ], settings)
  check('an adjacent edit owns an explicitly matched line break in either order', !!result?.said.includes('verified by reread') && disk(pair[0]!) === 'a\n\nC' && disk(pair[1]!) === 'a\n', `${JSON.stringify(pair.map(disk))} ${result?.said}`)
}

{
  const crlf = file('partial-crlf.txt', 'a\r\nb\r\nc\r\nd\r\n')
  const [[window], [answer]] = await toolVerdicts([
    { calls: [{ name: 'Read', input: { file_path: crlf, offset: 2, limit: 2 } }] },
    { calls: [edit(crlf, { old_string: 'b\nc', new_string: '' })] },
  ], settings)
  check('a partial read of two CRLF lines covers their deletion in Edit', !!window?.said.includes('ra:') && !!answer?.said.includes('1 occurrence removed') && disk(crlf) === 'a\r\nd\r\n', `${window?.said} ${answer?.said}`)
}

{
  const repeated = file('repeated.txt', 'a\na\na\na')
  const shorter = 'a\na\na'
  const [, [answer]] = await toolVerdicts([
    { calls: [load, read(repeated)] },
    { calls: rounds => {
      writeFileSync(repeated, shorter)
      return [change([{ ...member(repeated, rounds[0]![1]!), hunks: [{ lines: '1', replace: 'b' }] }])]
    } },
  ], settings)
  check('relocation requires unique context in the original snapshot too', !!answer?.said.includes('stale-anchor') && disk(repeated) === shorter, answer?.said)
}

{
  const blank = file('blank.txt', '\n')
  const [, [same, tail]] = await toolVerdicts([
    { calls: [{ name: 'Read', input: { file_path: blank, line_anchors: true } }] },
    { calls: rounds => [1, 2].map(end => edit(blank, { hunks: [{ lines: `${rounds[0]![0]!.said.split('\t')[0]}-${end}#0000`, replace: 'x' }] })) },
  ], settings)
  check('both content anchors must name the addressed lines', !!same?.said.includes('stale line anchor') && !!tail?.said.includes('stale line anchor') && disk(blank) === '\n', `${same?.said} ${tail?.said}`)
}

{
  const changed = file('changed.txt', 'a\nu\nb')
  const collision = file('collision.txt', '157')
  const files = [changed, collision]
  const [, results] = await toolVerdicts([
    { calls: files.map(file_path => ({ name: 'Read', input: { file_path, line_anchors: true } })) },
    { calls: rounds => files.map((path, i) => {
      writeFileSync(path, i === 0 ? 'a\nv\nb' : '251')
      utimesSync(path, 1, 1)
      const names = rounds[0]![i]!.said.match(/\d+#[0-9a-f]{4}/g) ?? []
      const lines = i === 0 ? `${names[0]}-${names[2]}` : names[0]
      return edit(path, { hunks: [{ lines, replace: 'x' }] })
    }) },
  ], settings)
  check('content anchors require a current read even on an older timestamp', !!results?.every(answer => answer.refused && /changed/.test(answer.said)) && disk(changed) === 'a\nv\nb' && disk(collision) === '251', results?.map(answer => answer.said).join(' '))
}

{
  const original = 'a\nb\nc\nd\n'
  const tail = file('tail.txt', original)
  const whole = file('whole.txt', original)
  const partial = file('range.txt', original)
  const write = (file_path: string) => ({ name: 'Write', input: { file_path, content: 'done\n' } })
  const [, [added, first], [second], [refused, kept, allowed]] = await toolVerdicts([
    { calls: [load, read(whole), { name: 'Read', input: { file_path: partial, offset: 2, limit: 1 } }] },
    { calls: rounds => [edit(tail, { append: 'e' }), edit(whole, { old_string: 'a', new_string: 'A' }), change([{ ...member(partial, rounds[0]![2]!), hunks: [{ lines: '2', replace: 'B' }] }])] },
    { calls: [edit(whole, { old_string: 'd', new_string: 'D' })] },
    { calls: [write(tail), write(partial), write(whole)] },
  ], settings)
  check('a returned tail and a range edit give Write only the lines covered', !!added?.said.includes('ra:') && !!refused?.refused && !!kept?.refused && disk(tail) === original + 'e\n' && disk(partial) === 'a\nB\nc\nd\n', `${added?.said} ${refused?.said} ${kept?.said}`)
  check('a whole read still covers Write after two edits', !!first?.said.includes('1 occurrence replaced') && !!second?.said.includes('1 occurrence replaced') && !!allowed && !allowed.refused && disk(whole) === 'done\n', `${first?.said} ${second?.said} ${allowed?.said}`)
}

{
  const blank = file('empty-lines.txt', '\r\n\n')
  const match = file('exact.txt', 'a\r\n\na\r\n')
  const repeated = file('same.txt', 'a\r\na\n')
  const hunks = [{ lines: '1', replace: '' }]
  const [, [edited, preview], [answer]] = await toolVerdicts([
    { calls: [load, read(blank), read(match), read(repeated)] },
    { calls: rounds => [edit(blank, { ...member(blank, rounds[0]![1]!), hunks }), change([{ ...member(match, rounds[0]![2]!), edits: [{ old_string: 'a\n', new_string: '', replace_all: true }] }, { ...member(repeated, rounds[0]![3]!), hunks }], 'preview')] },
    { calls: rounds => [{ name: 'ChangeSet', input: { op: 'apply', plan_id: /cs-[a-f0-9]+/.exec(rounds[1]![1]!.said)?.[0] ?? '' } }] },
  ], settings)
  check('mixed line endings stay with the addressed rows through Edit and a reviewed set', !edited?.refused && !!answer?.said.includes('verified by reread') && disk(blank) === '\n' && disk(match) === '\n' && disk(repeated) === 'a\n', `${edited?.said} ${preview?.said} ${answer?.said}`)
}

{
  const notes = file('notes.txt', 'a\r\n')
  const [[added]] = await toolVerdicts([{ calls: [edit(notes, { append: 'b\r\n' })] }], settings)
  check('a CRLF append adds one terminated row to a CRLF file', !added?.refused && disk(notes) === 'a\r\nb\r\n', added?.said)
}

{
  const fenced = file('fenced.md', '\ufeff```\n#\n```\n#\n## deep\n# next')
  const first = file('first.md', '\ufeff#')
  const separator = file('example.md', '~~~\u2028\n#')
  const section = (path: string) => edit(path, { section: '#', new_string: 't' })
  const [, [later, top, inside]] = await toolVerdicts([
    { calls: [fenced, first, separator].map(read) },
    { calls: [fenced, first, separator].map(section) },
  ], settings)
  check('section replacement keeps a leading byte-order mark and skips fenced headings', disk(fenced) === '\ufeff```\n#\n```\nt\n# next' && disk(first) === '\ufefft' && !!inside?.refused && disk(separator) === '~~~\u2028\n#', `${later?.said} ${top?.said} ${inside?.said}`)
}

{
  const encoded = [Buffer.from('a\r\nb\r\n'), Buffer.from('\ufeffa\nb'), Buffer.from('\ufeffa\nb\n', 'utf16le')]
  const paths = encoded.map((bytes, i) => {
    const path = join(cwd, `bytes-${i}.txt`)
    writeFileSync(path, bytes)
    return path
  })
  const destinations = paths.map(path => `${path}.moved`)
  const later = file('later.txt', 'a\nb')
  const clipped = file('clipped.txt', 'x'.repeat(2001))
  let sameBytes = false
  const [seen, [moved], reread, [deleted]] = await toolVerdicts([
    { calls: [load, ...paths.map(read), { name: 'Read', input: { file_path: later, offset: 2, limit: 1 } }, read(clipped)] },
    { calls: rounds => [change(paths.map((path, i) => ({ ...member(path, rounds[0]![i + 1]!), op: 'move', new_path: destinations[i] })))] },
    { calls: () => {
      sameBytes = destinations.every((path, i) => existsSync(path) && readFileSync(path).equals(encoded[i]!))
      return [...destinations.map(read), { name: 'Read', input: { file_path: clipped, offset: 1, limit: 1, lossless: true } }]
    } },
    { calls: rounds => [change(destinations.map((path, i) => ({ ...member(path, rounds[2]![i]!), op: 'delete' })))] },
  ], settings)
  check('whole Read anchors cover moves and deletions across CRLF, BOM and UTF-16LE', !!seen?.slice(1, 4).every(v => v.said.includes('(anchor: fa:')) && !!moved?.said.includes('verified by reread') && sameBytes && !!deleted?.said.includes('verified by reread') && [...paths, ...destinations].every(path => !existsSync(path)), `${seen?.map(v => v.said.slice(-90))} ${moved?.said} ${deleted?.said}`)
  check('a later or clipped Read keeps a range anchor, a complete lossless Read gives a file anchor', !!seen?.slice(4).every(v => v.said.includes('(anchor: ra:')) && !!reread?.[3]?.said.includes('(anchor: fa:'), `${seen?.map(v => v.said.slice(-90))} ${reread?.[3]?.said.slice(-90)}`)
}

{
  const source = file('source-to-move.txt', 'a\nb')
  const clipped = file('limited.txt', 'x'.repeat(2001))
  const [, , results] = await toolVerdicts([
    { calls: [load, { name: 'Read', input: { file_path: source, offset: 2, limit: 1 } }, read(clipped)] },
    { calls: [read(source), { name: 'Read', input: { file_path: clipped, offset: 1, limit: 1, lossless: true } }] },
    { calls: rounds => [source, clipped].flatMap((path, i) => [{ op: 'move', new_path: `${path}.moved` }, { op: 'delete' }].map(op => change([{ ...member(path, rounds[0]![i + 1]!), ...op }], 'preview'))) },
  ], settings)
  check('moves and deletions require a full-file anchor even after another Read', !!results?.every(answer => answer.said.includes('full-file anchor')) && disk(source) === 'a\nb' && disk(clipped).length === 2001, results?.map(answer => answer.said).join(' '))
}

{
  const files = ['edit.txt', 'write.txt', 'set.txt'].map(name => file(name, 'a'))
  const text = '\ud800'
  const [, results] = await toolVerdicts([
    { calls: [load, ...files.map(read)] },
    { calls: rounds => [edit(files[0]!, { old_string: 'a', new_string: text }), { name: 'Write', input: { file_path: files[1], content: text } }, change([{ ...member(files[2]!, rounds[0]![3]!), hunks: [{ lines: '1', replace: text }] }])] },
  ], settings)
  check('all three text tools require a lossless UTF-8 result', !!results?.every(answer => answer.said.includes('UTF-8')) && files.every(path => disk(path) === 'a'), results?.map(answer => answer.said).join(' '))
}

{
  const source = file('source.txt', 'x')
  const target = join(cwd, 'target.txt')
  const literal = "$&$`$'$$$1\\n \t"
  const [, results] = await toolVerdicts([
    { calls: [read(source)] },
    { calls: [edit(source, { old_string: 'x', new_string: literal }), { name: 'Write', input: { file_path: target, content: literal } }] },
  ], settings)
  check('replacement symbols and trailing spaces and tabs stay literal', !!results?.every(answer => !answer.refused) && disk(source) === literal && disk(target) === literal, results?.map(answer => answer.said).join(' '))
}

{
  const tie = 'one\r\ntwo\nthree\r\n'
  const majority = 'one\r\ntwo\r\nthree\r\n'
  const cases = [
    ['inserting after a final LF row in a tie', tie + 'last\n', 'last', 'last\nfour', tie + 'last\nfour\n'],
    ['inserting after a final LF row', majority + 'last\n', 'last', 'last\nfour', majority + 'last\nfour\r\n'],
    ['inserting before a final LF row', majority + 'last\n', 'last', 'four\nlast', majority + 'four\r\nlast\n'],
    ['inserting among three lines', tie, 'one\ntwo\nthree', 'one\ntwo\nfour\nthree', 'one\r\ntwo\nfour\r\nthree\r\n'],
    ['shrinking three lines', tie, 'one\ntwo\nthree', 'one\ntwo', 'one\r\ntwo\n'],
  ] as const
  const paths = cases.map(([, before], i) => file(`height-${i}.txt`, before))
  const [, results] = await toolVerdicts([
    { calls: paths.map(read) },
    { calls: cases.map(([, , old_string, new_string], i) => edit(paths[i]!, { old_string, new_string })) },
  ], settings)
  cases.forEach(([label, , , , expected], i) => {
    const actual = disk(paths[i]!)
    check(`${label} keeps each surviving ending`, !!results?.[i] && !results[i]!.refused && actual === expected, JSON.stringify({ actual, expected }))
  })
}

{
  const marker = '1#e3b0\t'
  const text = file('marker.txt', 'a')
  const fresh = join(cwd, 'fresh.txt')
  const echo = file('echo.txt', 'a')
  const other = file('numbered.txt', 'a\nz')
  const anchored = (file_path: string) => ({ name: 'Read', input: { file_path, line_anchors: true } })
  const [, [empty, made, changed, mismatch]] = await toolVerdicts([
    { calls: [load, read(text), anchored(echo), anchored(other)] },
    { calls: rounds => [
      change([{ ...member(text, rounds[0]![1]!), edits: [{ old_string: marker, new_string: 'b' }] }]),
      { name: 'Write', input: { file_path: fresh, content: marker + 'data' } },
      edit(echo, { old_string: '1#ca97\ta', new_string: '1#ca97\tb' }),
      edit(other, { old_string: '1#ca97\tz', new_string: 'x' }),
    ] },
  ], settings)
  check('a numbered search must match the read row', !!empty?.said.includes('Nothing was written') && disk(text) === 'a' && !!mismatch?.refused && disk(other) === 'a\nz', `${empty?.said} ${mismatch?.said}`)
  check('new files keep numbered data and verified echoes omit the displayed prefixes', !made?.refused && disk(fresh) === marker + 'data' && !changed?.refused && disk(echo) === 'b', `${made?.said} ${changed?.said}`)
}

const patchSettings = { ...settings, env: { MERCURY_ANCHOR_PATCH: '1' } }
const patch = (patch: string) => ({ name: 'ChangeSet', input: { op: 'apply', patch } })
const header = (path: string, read: ToolVerdict) => `file ${path} ${member(path, read).expected_anchor}`
{
  const single = file('single.txt', 'a\n')
  const cut = file('cut.txt', '\nb\n')
  const tail = file('blank-tail.txt', 'a\r\n')
  const [, [replaced, moved, added]] = await toolVerdicts([
    { calls: [load, read(single), read(cut), read(tail)] },
    { calls: rounds => [
      patch(`${header(single, rounds[0]![1]!)}\nreplace 1\n|`),
      patch(`${header(cut, rounds[0]![2]!)}\ncut 1\npaste after 2`),
      patch(`${header(tail, rounds[0]![3]!)}\r\ninsert 1\r\n| b\r\n|\r\n`),
    ] },
  ], patchSettings)
  check('a bare patch row and a pasted blank line each occupy one line', disk(single) === '\n' && disk(cut) === 'b\n\n', `${replaced?.said} ${moved?.said}`)
  check('a CRLF patch keeps its last blank body row', disk(tail) === 'a\r\nb\r\n\r\n', added?.said)
}

{
  const good = file('echo-hunk.txt', 'a')
  const literal = file('row-data.txt', '1#abcd\tb\na')
  const bad = file('unknown-prefix.txt', 'a')
  const [, [preview, wrong, plain], [applied]] = await toolVerdicts([
    { calls: [load, ...[good, literal, bad].map(file_path => ({ name: 'Read', input: { file_path, line_anchors: true } }))] },
    { calls: rounds => {
      const hunk = (path: string, index: number, lines: string, replace: string) => ({ ...member(path, rounds[0]![index]!), hunks: [{ lines, replace }] })
      return [
        change([hunk(good, 1, '1', '1#ca97\tb'), hunk(literal, 2, '2', '1#abcd\tb')], 'preview'),
        change([hunk(bad, 3, '1', '1#abcd\tb')], 'preview'),
        change([hunk(bad, 3, '1', '1\tb')]),
      ]
    } },
    { calls: rounds => [{ name: 'ChangeSet', input: { op: 'apply', plan_id: /cs-[a-f0-9]+/.exec(rounds[1]![0]!.said)?.[0] ?? '' } }] },
  ], settings)
  check('reviewed hunks strip verified read prefixes and keep literal file data', !!applied?.said.includes('verified by reread') && disk(good) === 'b' && disk(literal) === '1#abcd\tb\n1#abcd\tb', `${preview?.said} ${applied?.said}`)
  check('hunk preview and direct apply both require verified prefixes', !!wrong?.said.includes('cannot be verified') && !!plain?.said.includes('cannot be verified') && disk(bad) === 'a', `${wrong?.said} ${plain?.said}`)
}

{
  const before = 'a\nb\nc\nd'
  const after = `q\n${before}`
  const direct = file('direct.txt', before)
  const moved = file('move.txt', before)
  const plain = file('plain.txt', before)
  const range = file('range-cut.txt', `p\n${before}`)
  const block = 'p()\nfunction f(){\nfunction g(){\n}\n}\nx()'
  const nested = file('nested.ts', block)
  const atEnd = file('at-end.txt', before)
  const atStart = file('at-start.txt', before)
  const [, [json, compact, cut, node, relocated, end, start]] = await toolVerdicts([
    { calls: [load, read(direct), read(moved), read(plain), { name: 'Read', input: { file_path: range, offset: 2, limit: 3 } }, { name: 'Read', input: { file_path: nested, offset: 2, limit: 4 } }, read(atEnd), read(atStart)] },
    { calls: rounds => {
      for (const path of [direct, moved, plain, range, nested]) writeFileSync(path, `q\n${disk(path)}`)
      writeFileSync(atEnd, `${before}\nr`)
      writeFileSync(atStart, after)
      const seen = rounds[0]!
      return [
        change([{ ...member(direct, seen[1]!), op: 'move', new_path: `${direct}.moved`, hunks: [{ lines: '1', replace: 'B' }] }]),
        patch(`${header(moved, seen[2]!)}\nreplace 1\n| B\nmove-to ${moved}.moved`),
        patch(`${header(range, seen[4]!)}\ncut 2\npaste after 4`),
        patch(`${header(nested, seen[5]!)}\nreplace-block 2\n| f()`),
        patch(`${header(plain, seen[3]!)}\nreplace 1\n| B`),
        patch(`${header(atEnd, seen[6]!)}\ninsert end\n| E`),
        patch(`${header(atStart, seen[7]!)}\nprepend start\n| S`),
      ]
    } },
  ], patchSettings)
  check('a move needs a current file even when its hunk can relocate', [json, compact].every(v => v?.said.includes('re-read')) && [direct, moved].every(path => !existsSync(`${path}.moved`) && disk(path) === after), `${json?.said} ${compact?.said}`)
  check('cuts and blocks require current coordinates', [cut, node].every(v => v?.said.includes('stale-anchor')) && disk(range) === `q\np\n${before}` && disk(nested) === `q\n${block}`, `${cut?.said} ${node?.said}`)
  check('the start and end of a file need current coordinates', [end, start].every(v => v?.said.includes('stale-anchor')) && disk(atEnd) === `${before}\nr` && disk(atStart) === after, `${end?.said} ${start?.said}`)
  check('a uniquely placed text hunk can still relocate', !!relocated?.said.includes('stale anchor recovered') && disk(plain) === 'q\nB\nb\nc\nd', relocated?.said)
}

{
  const marked = file('marked.txt', '\ufeffa\nb\n')
  const [, [result]] = await toolVerdicts([
    { calls: [load, read(marked)] },
    { calls: rounds => [patch(`${header(marked, rounds[0]![1]!)}\ncut 1\npaste after 2`)] },
  ], patchSettings)
  check('the byte-order mark stays on the file when the first row moves', disk(marked) === '\ufeffb\na\n', result?.said)
}

{
  const code = 'function f(){\n}x()'
  const source = file('shared.ts', code)
  const separate = file('separate.ts', 'function f(){\n\u2028}\ng()')
  const [, [answer, replaced]] = await toolVerdicts([
    { calls: [load, read(source), read(separate)] },
    { calls: rounds => [source, separate].map((path, i) => patch(`${header(path, rounds[0]![i + 1]!)}\nreplace-block 1\n| f()`)) },
  ], patchSettings)
  check('a block replacement requires its own lines', !!answer?.said.includes('patch rejected [block]') && disk(source) === code, answer?.said)
  check('a block follows the same numbered rows as Read', !!replaced?.said.includes('lines 1-2') && disk(separate) === 'f()\ng()', replaced?.said)
}

{
  const old = file('old.txt', 'a')
  const twice = file('twice.txt', 'b')
  const [, results] = await toolVerdicts([
    { calls: [load, read(old), read(twice)] },
    { calls: rounds => [old, twice].map((path, i) => {
      const section = header(path, rounds[0]![i + 1]!)
      const first = i === 0 ? 'delete-file' : `move-to ${path}.other`
      return patch(`${section}\n${first}\n${section}\nmove-to ${path}.new`)
    }) },
  ], patchSettings)
  check('all patch sections for one file share a single file operation', !!results?.every(answer => answer.said.includes('file-op-conflict')) && disk(old) === 'a' && disk(twice) === 'b', results?.map(answer => answer.said).join(' '))
}

{
  const alias = file('alias.txt', 'a\nb')
  const [, [result]] = await toolVerdicts([
    { calls: [load, read(alias)] },
    { calls: rounds => [patch(`${header(alias, rounds[0]![1]!)}\nreplace 1\n| A\nfile alias.txt fa:000000000000\nreplace 2\n| B`)] },
  ], patchSettings)
  check('absolute and relative patch sections must agree on the snapshot', !!result?.said.includes('anchor-conflict') && disk(alias) === 'a\nb', result?.said)
}

{
  const first = file('wrapped.txt', 'a')
  const second = join(cwd, 'extra.txt')
  const control = join(cwd, 'whole.txt.new')
  const [, [trailing, whole]] = await toolVerdicts([
    { calls: [load, read(first)] },
    { calls: rounds => [
      patch(['```', header(first, rounds[0]![1]!), 'replace 1', '| b', '```', `create ${second}`, '| c'].join('\n')),
      patch(['```', `create ${control}`, '| c', '```', ''].join('\n')),
    ] },
  ], patchSettings)
  check('a patch wrapper must enclose every operation', !!trailing?.said.includes('Nothing was written') && disk(first) === 'a' && !existsSync(second) && !!whole?.said.includes('verified by reread') && disk(control) === 'c', `${trailing?.said} ${whole?.said}`)
}

{
  const files = ['drift', 'current', 'in-range'].map(name => file(`${name}.txt`, 'a\nb0'))
  const [, , [stale, current, inside]] = await toolVerdicts([
    { calls: [load, ...files.map(file_path => ({ name: 'Read', input: { file_path, offset: 1, limit: 1 } }))] },
    { calls: files.map(read) },
    { calls: rounds => files.map((path, i) => {
      if (i !== 1) {
        writeFileSync(path, 'a\nb1')
        utimesSync(path, 1, 1)
      }
      return change([{ ...member(path, rounds[0]![i + 1]!), edits: [{ old_string: i === 2 ? 'a' : 'b', new_string: 'X' }] }])
    }) },
  ], settings)
  check('an exact edit outside the anchor needs a current read', !!stale?.said.includes('changed on disk after your last read') && disk(files[0]!) === 'a\nb1', stale?.said)
  check('a current additional read covers an exact change outside the anchor', !!current?.said.includes('verified by reread') && disk(files[1]!) === 'a\nX0', current?.said)
  check('the range still covers an exact change inside it', !!inside?.said.includes('verified by reread') && disk(files[2]!) === 'X\nb1', inside?.said)
}

console.log(`text edits: ${failures} failed`)
process.exit(failures ? 1 : 0)
