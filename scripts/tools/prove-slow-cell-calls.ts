#!/usr/bin/env bun
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const project = realpathSync(mkdtempSync(join(tmpdir(), 'cell-calls-')))
const notes = join(project, 'notes.txt')
writeFileSync(notes, `${Array.from({ length: 60 }, (_, i) => `needle on line ${i + 1} of the notes, with words enough to fill the line`).join('\n')}\n`)
const grepInput = { pattern: 'needle', output_mode: 'content', path: notes }
const grep: ToolCall = { name: 'Grep', input: grepInput }

let failures = 0
const claim = (fix: string) => (label: string, ok: boolean, detail: string | undefined): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 700)} — ${fix}`}`)
}

try {
  {
    console.log('a call a cell makes returns its result')
    const check = claim('runToolUse in src/engine/tool-dispatch/toolExecution.ts keeps a call the Eval bridge marks calledByProgram out of the loop guard, so its result is never swapped for a pointer and never remembered for one')
    const POINTER = 'Identical result:'
    const cell = (times: number): ToolCall => ({
      name: 'Eval',
      input: { language: 'js', code: `{ const got = []; for (let i = 0; i < ${times}; i++) got.push(await tool.Grep(${JSON.stringify(grepInput)})); console.log(JSON.stringify(got.map(text => [text.length, text.slice(0, 17)]))) }` },
    })
    const printed = (verdict: ToolVerdict | undefined): Array<[number, string]> => {
      try {
        return JSON.parse(verdict?.said.split('\n')[0] ?? '') as Array<[number, string]>
      } catch {
        return []
      }
    }
    const whole = (got: [number, string] | undefined, chars: number): boolean => got !== undefined && got[0] === chars && got[1] !== POINTER

    const [sent] = await toolVerdicts([{ calls: [grep, grep] }], { cwd: project, argv: ['--sovereign'] })
    const kept = sent?.find(verdict => !verdict.said.startsWith(POINTER))
    const pointed = sent?.find(verdict => verdict.said.startsWith(POINTER))
    const result = kept?.said ?? ''
    check('the model sends one Grep twice in a message: one answer is whole', kept !== undefined && !kept.refused && result.length > 2000 && result.includes('needle on line 60'), sent?.map(verdict => verdict.said.slice(0, 200)).join(' | '))
    check('and the other is the pointer to it, which the model holds', pointed !== undefined && kept !== undefined && pointed.said.includes(kept.id), sent?.map(verdict => verdict.said.slice(0, 300)).join(' | '))

    const [[twice]] = await toolVerdicts([{ calls: [cell(2)] }], { cwd: project, argv: ['--sovereign'] })
    const [first, second] = printed(twice)
    check('a cell makes that Grep twice: it gets the whole result both times', whole(first, result.length) && whole(second, result.length), twice?.said.split('\n')[0])

    const [[, after]] = await toolVerdicts([{ calls: [grep, cell(1)] }], { cwd: project, argv: ['--sovereign'] })
    check('the model sends the Grep, then a cell makes it in the same message: the cell gets the whole result', whole(printed(after)[0], result.length), after?.said.split('\n')[0])

    const [[before, later]] = await toolVerdicts([{ calls: [cell(1), grep] }], { cwd: project, argv: ['--sovereign'] })
    check('a cell makes the Grep, then the model sends it in the same message: the cell gets the whole result', whole(printed(before)[0], result.length), before?.said.split('\n')[0])
    check('and the model gets the whole result too, never a pointer to a call it was not shown', later !== undefined && !later.refused && result !== '' && later.said.startsWith(result) && !later.said.includes('evalb_'), later?.said.slice(0, 260))
  }
  {
    console.log('a read a cell makes returns the file')
    const check = claim('readCall in src/tools/read/call/call.ts answers "unchanged" only to the model, and only for a view the model was shown: a call marked calledByProgram always reads, and FileStateCache.forProgram in src/platform/files/fileStateCache.ts records what it read as unseenByModel')
    const STUB = 'This file is unchanged since it was last read.'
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
  }
  {
    console.log("the loop guard counts the model's calls")
    const check = claim('runToolUse in src/engine/tool-dispatch/toolExecution.ts joins a call to the loop guard\'s round only when the model issued it: a call the Eval bridge marks calledByProgram is neither opened, recorded nor closed there')
    const THIRD = 'Loop check: this is the third identical tool call'
    const AGAIN = 'failed again with the same arguments'
    const STOPPED = 'Stopped after 3 failed Read calls'
    const PROMPT = 'Make the calls, one after the other.'
    type Block = { type?: string; tool_use_id?: string; content?: unknown }
    type Turn = { status: string; requests: number; told: string; answers: string[]; seen: string }

    function textOf(content: unknown): string {
      if (typeof content === 'string') return content
      return Array.isArray(content) ? content.map(block => String((block as { text?: unknown }).text ?? '')).join('') : ''
    }

    async function turnOf(calls: ToolCall[]): Promise<Turn> {
      const ids = calls.map((_, at) => `toolu_step_${at}`)
      const script: ScriptedTurn[] = calls.map((call, at) => ({ kind: 'tool_use', id: ids[at]!, name: call.name, input: call.input, ...(at === 0 ? { whenSaid: PROMPT } : { whenBody: ids[at - 1]! }) }))
      return withFixtureRunner(
        [...script, { kind: 'text', text: 'The calls are done.', whenBody: ids.at(-1)! }, handoffTurn()],
        async (runner, api) => {
          await runner.prompt(PROMPT)
          const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 90_000)
          const requests = api.messageRequests().filter(request => !request.path.includes('count_tokens') && request.raw.includes(PROMPT))
          const last = requests.at(-1)
          const results = new Map<string, string>()
          for (const message of (last?.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
            if (!Array.isArray(message.content)) continue
            for (const block of message.content as Block[]) if (block.type === 'tool_result' && block.tool_use_id !== undefined) results.set(block.tool_use_id, textOf(block.content))
          }
          const told = last?.raw ?? ''
          const answers = ids.map(id => results.get(id) ?? '')
          return { status: String(outcome.status), requests: requests.length, told, answers, seen: `status ${String(outcome.status)}, ${requests.length} requests, answers ${JSON.stringify(answers.map(answer => answer.slice(0, 90)))}, ${[THIRD, AGAIN, STOPPED].filter(words => told.includes(words) || JSON.stringify(outcome).includes(words)).join(' + ') || 'no loop words'}` }
        },
        { cwd: project, argv: ['--sovereign'] },
      )
    }

    const cell = (code: string): ToolCall => ({ name: 'Eval', input: { language: 'js', code: `{ ${code} }` } })
    const absent = { file_path: join(project, 'absent.txt') }
    const read: ToolCall = { name: 'Read', input: absent }
    const tries = cell(`const ok = []; for (let i = 0; i < 3; i++) ok.push((await tool.attempt.Read(${JSON.stringify(absent)})).ok); console.log(JSON.stringify(ok))`)
    const search = cell(`console.log((await tool.Grep(${JSON.stringify(grepInput)})).length)`)

    const failing = await turnOf([read, read, read])
    check('the model sends one failing Read three times: the turn is stopped', failing.status === 'loop_stopped' && failing.seen.includes(STOPPED), failing.seen)

    const same = await turnOf([grep, grep, grep])
    check('the model sends one Grep three times: the loop check comes at the third', same.status === 'completed' && same.told.includes(THIRD), same.seen)

    const polled = await turnOf([tries])
    check('a cell tries one failing Read three times: the turn goes on', polled.status === 'completed' && polled.requests === 2, polled.seen)
    check('and the model gets the cell\'s result, with no word of a loop', polled.answers[0]!.startsWith('[false,false,false]') && !polled.told.includes(AGAIN) && !polled.told.includes(STOPPED), polled.seen)

    const repeated = await turnOf([search, search, search])
    check('the model sends one cell three times, with a call inside it: the loop check comes at the third', repeated.status === 'completed' && repeated.told.includes(THIRD) && repeated.answers.every(answer => /^\d{4,}\n/.test(answer)), repeated.seen)

    const mixed = await turnOf([grep, grep, search])
    check('the model sends one Grep twice, then a cell makes it: no loop check, and the cell has the whole result', mixed.status === 'completed' && !mixed.told.includes(THIRD) && /^\d{4,}\n/.test(mixed.answers[2]!), mixed.seen)
  }
} finally {
  removeScratch(project)
}
console.log(`calls a cell makes: ${failures} failed`)
process.exit(failures ? 1 : 0)
