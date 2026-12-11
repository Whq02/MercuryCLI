#!/usr/bin/env bun
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'readCall in src/tools/read/call/call.ts answers "unchanged" only to the model, and only for a view the model was shown: a call marked calledByProgram always reads, and FileStateCache.forProgram in src/platform/files/fileStateCache.ts records what it read as unseenByModel'
const STUB = 'This file is unchanged since it was last read.'
const project = realpathSync(mkdtempSync(join(tmpdir(), 'cell-read-')))
const body = (word: string): string => `${Array.from({ length: 60 }, (_, i) => `${word} on line ${i + 1} of the file, with words enough to fill the line`).join('\n')}\n`
const fileOf = (word: string): string => {
  const path = join(project, `${word}.txt`)
  writeFileSync(path, body(word))
  return path
}
const shown = fileOf('shown')
const twice = fileOf('twice')
const raw = fileOf('plain')
const edited = fileOf('edited')
const rewritten = fileOf('early')

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 700)} — ${FIX}`}`)
}

const read = (path: string): ToolCall => ({ name: 'Read', input: { file_path: path } })
const cell = (code: string): ToolCall => ({ name: 'Eval', input: { language: 'js', code: `{ const facts = text => [text.length, text.slice(0, 20), text.includes('on line 60 of the file')]; ${code} }` } })
const printed = (verdict: ToolVerdict | undefined): Array<[number, string, boolean]> => {
  try {
    return JSON.parse(verdict?.said.split('\n')[0] ?? '') as Array<[number, string, boolean]>
  } catch {
    return []
  }
}
const sameAs = (got: [number, string, boolean] | undefined, text: string | undefined): boolean => got !== undefined && text !== undefined && got[2] && got[0] === text.length && text.startsWith(got[1])
const wholeFile = (verdict: ToolVerdict | undefined, word: string): boolean => verdict !== undefined && !verdict.refused && verdict.said.startsWith(`1\t${word} on line 1 of the file`) && verdict.said.includes(`${word} on line 60 of the file`)

try {
  const [[first], [afterModel], [inCell], [afterCell], [again], [helper], [afterHelper], [stillShown], [edit], [early], [lateInCell], [late]] = await toolVerdicts(
    [
      { calls: [read(shown)] },
      { calls: [cell(`console.log(JSON.stringify([facts(await tool.Read(${JSON.stringify({ file_path: shown })}))]))`)] },
      { calls: [cell(`const got = []; for (let i = 0; i < 2; i++) got.push(facts(await tool.Read(${JSON.stringify({ file_path: twice })}))); console.log(JSON.stringify(got))`)] },
      { calls: [read(twice)] },
      { calls: [read(twice)] },
      { calls: [cell(`console.log(JSON.stringify([facts(await read_file(${JSON.stringify(raw)}))]))`)] },
      { calls: [read(raw)] },
      { calls: [read(shown)] },
      { calls: [cell(`await tool.Read(${JSON.stringify({ file_path: edited })}); console.log(JSON.stringify(await tool.attempt.Edit(${JSON.stringify({ file_path: edited, old_string: 'edited on line 7 of the file', new_string: 'changed on line 7 of the file' })})).slice(0, 200))`)] },
      { calls: [read(rewritten)] },
      {
        calls: () => {
          writeFileSync(rewritten, body('later'))
          return [cell(`console.log(JSON.stringify([facts(await tool.Read(${JSON.stringify({ file_path: rewritten })}))]))`)]
        },
      },
      { calls: [read(rewritten)] },
    ],
    { cwd: project, argv: ['--sovereign'] },
  )
  check('the model reads a file: it gets the file', wholeFile(first, 'shown'), first?.said)
  check('a cell then reads that file through tool.Read: it gets the same text, never the words "unchanged since it was last read"', sameAs(printed(afterModel)[0], first?.said), afterModel?.said.split('\n')[0])

  const [one, two] = printed(inCell)
  check('a cell reads another file twice: it gets the file both times', one !== undefined && one[2] && two !== undefined && two[2] && one[0] === two[0] && !one[1].startsWith(STUB.slice(0, 20)) && !two[1].startsWith(STUB.slice(0, 20)), inCell?.said.split('\n')[0])
  check('the model then reads that file itself for the first time: it gets the file, which nothing above holds', wholeFile(afterCell, 'twice') && sameAs(one, afterCell?.said), afterCell?.said)
  check('and when the model reads it once more, it is told the file is unchanged', again !== undefined && again.said.startsWith(STUB), again?.said)

  check('a cell reads a third file with read_file: it gets the raw text', sameAs(printed(helper)[0], body('plain')), helper?.said.split('\n')[0])
  check('the model then reads that file itself for the first time: it gets the file', wholeFile(afterHelper, 'plain'), afterHelper?.said)

  check('the model reads the first file again, after the cell read it: it is told the file is unchanged, for it was shown it', stillShown !== undefined && stillShown.said.startsWith(STUB), stillShown?.said)
  check('a cell reads a fourth file and edits it: the edit lands on what the cell read', edit !== undefined && !edit.refused && edit.said.includes('"ok":true') && readFileSync(edited, 'utf8').includes('changed on line 7 of the file'), edit?.said.split('\n')[0])

  check('the model reads a fifth file, the file is rewritten, and a cell reads it: the cell gets the new text', wholeFile(early, 'early') && printed(lateInCell)[0]?.[1].startsWith('1\tlater on line 1') === true, lateInCell?.said.split('\n')[0])
  check('the model then reads it again: it gets the new text, and is not told that its old result is current', wholeFile(late, 'later') && !(late?.said.includes(STUB) ?? true), late?.said)
} finally {
  removeScratch(project)
}
console.log(`a cell's read returns the file: ${failures} failed`)
process.exit(failures ? 1 : 0)
