#!/usr/bin/env bun
import { dlopen, FFIType, ptr } from 'bun:ffi'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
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

type Made = Array<{ tool: string; target: string; outcome: string; ms: number }>
const madeIn = (home: string): Made[] =>
  readdirSync(home, { recursive: true, encoding: 'utf8' })
    .filter(name => name.endsWith('.jsonl'))
    .flatMap(name => readFileSync(join(home, name), 'utf8').split('\n'))
    .map(line => (line.includes('"bridgeTools"') ? /"made":(\[[^\]]*\])/.exec(line)?.[1] : undefined))
    .filter((made): made is string => made !== undefined)
    .map(made => JSON.parse(made) as Made)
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
  {
    console.log('the calls a cell made are kept')
    const check = claim('evalCall in src/tools/eval/call.ts keeps each call a cell makes (tool, target, outcome, ms) in the result under bridgeTools.made, and nestedCallsLine in src/tools/engines/eval-kernels/kernelManager.ts lists them, each with its target, and counts the reads made by read_file, only for a cell that did not end well or was run once more')
    const world = builtWorld()
    const [fine, gone, unlike] = ['fine.txt', 'gone.txt', 'unlike.txt'].map(name => join(project, name))
    const [first, second] = ['first.txt', 'second.txt'].map(name => join(project, name))
    for (const path of [fine, gone, first, second]) writeFileSync(path, 'old words\n')
    writeFileSync(unlike, 'other words\n')
    const editing = (paths: string[]): ToolCall => ({
      name: 'Eval',
      input: { language: 'js', code: `{ for (const file_path of ${JSON.stringify(paths)}) { await read_file(file_path); await tool.Edit({ file_path, old_string: 'old', new_string: 'new' }) } console.log('EDITED-ALL') }` },
    })
    const [[well], [failed]] = await toolVerdicts([{ calls: [editing([first, second])] }, { calls: [editing([fine, gone, unlike])] }], { cwd: project, argv: ['--sovereign'], world })
    const text = (path: string): string => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return ''
      }
    }
    check('a cell that makes two edits and ends well adds nothing to its result but its own print and the count', well !== undefined && !well.refused && well.said.startsWith('EDITED-ALL') && !well.said.includes('nested calls') && text(first) === 'new words\n' && text(second) === 'new words\n', well?.said)
    const listed = failed?.said.split('\n').find(line => line.startsWith('[note] nested calls (')) ?? ''
    check('a cell that fails after two edits lists the two it finished, each as tool and target, and the one that failed, and counts its three reads', failed !== undefined && failed.refused && listed.startsWith('[note] nested calls (6, 1 failed): ') && listed.includes(`1 Edit ${fine} ok · 2 Edit ${gone} ok · 3 Edit ${unlike} failed (`) && failed.said.includes(' · and 3 read_file reads\n') && failed.said.includes('[Bridge tools: 6 calls.]'), listed || failed?.said.slice(-600))
    check('…and the two edits it finished are on disk', text(fine) === 'new words\n' && text(gone) === 'new words\n' && text(unlike) === 'other words\n', JSON.stringify([text(fine), text(gone), text(unlike)]))
    const kept = madeIn(world.home)
    const ofFailed = kept.find(made => made.some(call => call.target === unlike))
    check("the session's record keeps every call of both cells with its tool, target, outcome and time, which the model is not sent", kept.length === 2 && ofFailed !== undefined && ofFailed.map(call => `${call.tool} ${call.outcome}`).join(', ') === 'Read ok, Edit ok, Read ok, Edit ok, Read ok, Edit error' && ofFailed.every(call => Number.isInteger(call.ms) && call.ms >= 0) && !(failed?.said ?? '').includes('"ms"'), JSON.stringify(kept))
  }
  {
    console.log('a cell that is cut says what it had done')
    const check = claim('runCellOnce in src/tools/engines/eval-kernels/kernelManager.ts adds nestedCallsLine to the result of every cell that did not end well, was run once more or made a call that failed, the one whose kernel left while it was being interrupted among them, and the line names each run of the cell with the calls it made and the count of its reads by read_file')
    const world = builtWorld()
    const [spun, held] = ['spun.txt', 'held.txt'].map(name => join(project, name))
    for (const path of [spun, held]) writeFileSync(path, 'old words\n')
    const editThen = (path: string, then: string): string => `{ await read_file(${JSON.stringify(path)}); await tool.Edit({ file_path: ${JSON.stringify(path)}, old_string: 'old', new_string: 'new' }); ${then} }`
    const listedIn = (said: string | undefined): string => said?.split('\n').find(line => line.startsWith('[note] nested calls (')) ?? ''

    const [[limit]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'js', timeoutSeconds: 1, code: editThen(spun, 'for (;;) {}') } }] }], { cwd: project, argv: ['--sovereign'], world })
    check('a cell that makes an edit and then never yields is ended at its time limit, and its result lists the edit', limit !== undefined && limit.refused && listedIn(limit.said) === `[note] nested calls (2, 0 failed): 1 Edit ${spun} ok · and 1 read_file read`, listedIn(limit?.said) || limit?.said.slice(0, 600))

    const [[died]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'js', code: `{ await tool.Read(${JSON.stringify({ file_path: notes })}); process.exit(3) }` } }] }], { cwd: project, argv: ['--sovereign'], world })
    check('a cell whose kernel leaves in the middle of it, and again when it is run once more, lists the call each run made', died !== undefined && died.refused && listedIn(died.said) === '[note] nested calls (2, 0 failed): first attempt: 1 Read notes.txt ok; run once more: 1 Read notes.txt ok', listedIn(died?.said) || died?.said.slice(0, 600))

    const rerun = join(project, 'rerun.txt')
    writeFileSync(rerun, 'old words\n')
    const editOnce = `{ const file_path = ${JSON.stringify(rerun)}; const text = await read_file(file_path); if (String(text).includes('old words')) await tool.Edit({ file_path, old_string: 'old', new_string: 'new' }); process.exit(3) }`
    const [[differed]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'js', code: editOnce } }] }], { cwd: project, argv: ['--sovereign'], world })
    const onDisk = readFileSync(rerun, 'utf8')
    check(
      'a cell that edits a file before its kernel leaves, and finds the file edited when it is run once more, says what each run did: the edit stands under the first attempt',
      differed !== undefined && differed.refused && onDisk === 'new words\n' && listedIn(differed.said) === `[note] nested calls (3, 0 failed): first attempt: 1 Edit ${rerun} ok · and 1 read_file read; run once more: 1 read_file read`,
      `${listedIn(differed?.said) || 'no line of nested calls'} · the file holds ${JSON.stringify(onDisk)} · the result: ${differed?.said.slice(0, 420)}`,
    )
    check('…and the count of its calls is the count that line gives', differed?.said.includes('[Bridge tools: 3 calls.]') === true, differed?.said.slice(-300))
    const ofBoth = madeIn(world.home).find(made => made.some(call => call.tool === 'Edit' && call.target === rerun))
    check("…and the session's record keeps the calls of both runs", ofBoth?.map(call => `${call.tool} ${call.outcome}`).join(', ') === 'Read ok, Edit ok, Read ok', JSON.stringify(ofBoth))

    const mended = join(project, 'mended.txt')
    writeFileSync(mended, 'old words\n')
    const editThenLeave = `{ const file_path = ${JSON.stringify(mended)}; const text = String(await read_file(file_path)); if (text.includes('old words')) { await tool.Edit({ file_path, old_string: 'old', new_string: 'new' }); process.exit(3) } console.log('RUN-AGAIN-READ', text.trim()) }`
    const [[ended]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'js', code: editThenLeave } }] }], { cwd: project, argv: ['--sovereign'], world })
    check(
      'a cell whose kernel leaves after an edit, and that ends well when it is run once more, still says what each run did',
      ended !== undefined && !ended.refused && ended.said.startsWith('RUN-AGAIN-READ new words') && listedIn(ended.said) === `[note] nested calls (3, 0 failed): first attempt: 1 Edit ${mended} ok · and 1 read_file read; run once more: 1 read_file read`,
      `${listedIn(ended?.said) || 'no line of nested calls'} · the result: ${ended?.said.slice(0, 420)}`,
    )

    const absent = join(project, 'never-written.txt')
    const [[caught]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'js', code: `{ try { await read_file(${JSON.stringify(absent)}) } catch { console.log('READ-FAILED-AND-WENT-ON') } }` } }] }], { cwd: project, argv: ['--sovereign'], world })
    check(
      'a cell that catches a read_file that failed, and ends well, still says that a call in it failed',
      caught !== undefined && !caught.refused && caught.said.startsWith('READ-FAILED-AND-WENT-ON') && listedIn(caught.said) === '[note] nested calls (1, 1 failed): 1 read_file read, 1 failed' && caught.said.includes('[Bridge tools: 1 calls.]'),
      `${listedIn(caught?.said) || 'no line of nested calls'} · the result: ${caught?.said.slice(0, 420)}`,
    )

    const clock = claim('onCellStarted in src/tools/eval/call.ts keeps one running clock a cell: when a cell is started once more the clock of its first run is stopped, where it went on ticking beside the new one and after the cell had ended')
    const ranOnce = join(project, 'ran-once')
    const twoRuns = `{ const fs = require('node:fs'); const again = fs.existsSync(${JSON.stringify(ranOnce)}); fs.writeFileSync(${JSON.stringify(ranOnce)}, 'ran'); await new Promise(resolve => setTimeout(resolve, 2200)); if (!again) process.exit(3); console.log('RAN-TWICE') }`
    const told = await withFixtureRunner(
      [{ kind: 'tool_use', id: 'cell-clock', name: 'Eval', input: { language: 'js', code: twoRuns }, whenSaid: 'CLOCK: run it.' }, { kind: 'text', text: 'CLOCK-DONE', whenBody: 'cell-clock' }, handoffTurn()],
      async runner => {
        await runner.prompt('CLOCK: run it.')
        await runner.waitFor('the turn of the two runs ends', row => row.type === 'outcome', 60_000)
        return {
          seconds: runner.rows.filter(row => row.type === 'tool_update' && row.call_id === 'cell-clock' && typeof row.elapsed_s === 'number').map(row => Number(row.elapsed_s)),
          said: String(runner.rows.find(row => row.type === 'tool_result' && row.call_id === 'cell-clock')?.output ?? ''),
        }
      },
      { cwd: project, argv: ['--sovereign'], world },
    )
    const wentBack = told.seconds.filter((second, at) => at > 0 && second < told.seconds[at - 1]!).length
    const longest = Math.max(0, ...told.seconds)
    clock(
      'a cell that is run once more has one running clock: it starts again with the second run, so the seconds it reports go back at most once and never count on from the first run to the end',
      told.said.startsWith('RAN-TWICE') && told.seconds.length >= 3 && wentBack <= 1 && longest <= 3,
      `each run lasts 2.2 s · the seconds reported, in order: ${told.seconds.join(', ')} · they went back ${wentBack} times and reached ${longest} · the result: ${told.said.slice(0, 200)}`,
    )

    const cut = await withFixtureRunner(
      [{ kind: 'tool_use', id: 'cell-cut', name: 'Eval', input: { language: 'js', code: editThen(held, 'await new Promise(resolve => setTimeout(resolve, 30_000))') }, whenSaid: 'CUT: run it.' }],
      async runner => {
        await runner.prompt('CUT: run it.')
        const edit = await runner.waitFor('the cell makes its edit', row => row.type === 'tool_call' && row.parent_call_id === 'cell-cut' && row.tool === 'Edit', 60_000)
        await runner.waitFor('the edit ends', row => row.type === 'tool_result' && row.call_id === edit.call_id, 60_000)
        await runner.request('turn/interrupt', {}, 10_000)
        await runner.waitFor('the interrupted turn ends', row => row.type === 'outcome', 60_000)
        return String(runner.rows.find(row => row.type === 'tool_result' && row.call_id === 'cell-cut')?.output ?? '')
      },
      { cwd: project, argv: ['--sovereign'], world },
    )
    check('a cell that makes an edit and is interrupted while it waits lists the edit', listedIn(cut) === `[note] nested calls (2, 0 failed): 1 Edit ${held} ok · and 1 read_file read`, listedIn(cut) || cut.slice(0, 600))
  }
  {
    console.log('a new kernel says it is new')
    const check = claim('getOrSpawn in src/tools/engines/eval-kernels/kernelManager.ts says a kernel is fresh when evalCall in src/tools/eval/call.ts finds an earlier cell of that language in the conversation and no other note says why the kernel is new')
    const world = builtWorld()
    const session = randomUUID()
    const FRESH_NOTE = "[note] a fresh js kernel: earlier cells' variables are gone"
    const keeping: ToolCall = { name: 'Eval', input: { language: 'js', code: "globalThis.kept = 'KEPT'; console.log('SET')" } }
    const reading: ToolCall = { name: 'Eval', input: { language: 'js', code: "console.log(typeof globalThis.kept === 'string' ? 'STILL-KEPT' : 'NOT-KEPT')" } }
    const fresh = (verdict: ToolVerdict | undefined): boolean => verdict?.said.includes(FRESH_NOTE) === true

    const [[set], [same]] = await toolVerdicts([{ calls: [keeping] }, { calls: [reading] }], { cwd: project, argv: ['--sovereign', '--session-id', session], world })
    check("a session's first cell and the next one on the same kernel say nothing of a fresh kernel", set?.said.startsWith('SET') === true && same?.said.startsWith('STILL-KEPT') === true && !fresh(set) && !fresh(same), `${set?.said} | ${same?.said}`)

    const again = await withFixtureRunner(
      [{ kind: 'tool_use', id: 'cell-after-resume', name: 'Eval', input: reading.input, whenSaid: 'AFTER-RESUME: read it.' }, { kind: 'text', text: 'AFTER-RESUME-DONE', whenBody: 'cell-after-resume' }, handoffTurn()],
      async runner => {
        await runner.prompt('AFTER-RESUME: read it.')
        await runner.waitFor('the resumed turn ends', row => row.type === 'outcome', 60_000)
        return String(runner.rows.find(row => row.type === 'tool_result' && row.call_id === 'cell-after-resume')?.output ?? '')
      },
      { cwd: project, argv: ['--sovereign', '--resume', session], world },
    )
    check("resumed, the session's next cell starts a new kernel and its result says that earlier cells' variables are gone", again.startsWith('NOT-KEPT') && again.includes(FRESH_NOTE), again)
  }
  {
    console.log('a program a Python cell starts is handed no input of the kernel')
    const check = claim('the Python runner in src/tools/engines/eval-kernels/pyRunnerSource.ts reads its frames from a copy of its standard input and points the standard input itself at the null device, so a program a cell starts reads the end of input and never the pipe the kernel is read through')
    const code = ['import subprocess, sys', 'ran = subprocess.run([sys.executable, "-c", "import sys; print(repr(sys.stdin.read()))"], capture_output=True, text=True, timeout=10)', 'print("CHILD", ran.returncode, ran.stdout.strip())'].join('\n')
    const python = (process.platform === 'win32' ? ['python3', 'python', 'py'] : ['python3'])
      .map(name => spawnSync(name, ['-c', 'import sys; print(sys.executable if sys.version_info >= (3, 10) else "")'], { encoding: 'utf8' }).stdout?.trim() ?? '')
      .find(path => path !== '')
    if (python === undefined) {
      noteProofSkip('cell-calls', 'no Python 3.10 or later is on this PATH, and a Python cell needs one: the row of a program that a Python cell starts is not driven')
    } else {
      const [[ran]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'py', timeoutSeconds: 30, code } }] }], { cwd: project, argv: ['--sovereign'], world: builtWorld(), env: { MERCURY_EVAL_PYTHON: python } })
      check('a program started with no input of its own, which reads its input to the end, ends at once having read nothing', ran !== undefined && !ran.refused && ran.said.startsWith("CHILD 0 ''"), ran?.said)
    }
  }
  {
    console.log("on Windows the Eval interpreter search never starts the Store's Python installer")
    if (process.platform !== 'win32') {
      noteProofSkip('cell-calls', "App Execution Aliases are Windows only: the rows of the Store's Python installer and of a Store-installed Python are not driven")
    } else {
      const check = claim('runProbe in src/tools/engines/eval-kernels/interpreters.ts asks storePythonInstallerAlias in src/platform/host-os/programs.ts before it starts a candidate: the program a candidate would start is found as libuv finds it, and an App Execution Alias to AppInstallerPythonRedirector.exe is answered without a start')
      const { u32, i32, u64, ptr: pointer } = FFIType
      const { symbols: k } = dlopen('kernel32.dll', {
        CreateFileW: { args: [pointer, u32, u32, pointer, u32, u32, u64], returns: u64 },
        DeviceIoControl: { args: [u64, u32, pointer, u32, pointer, u32, pointer, pointer], returns: i32 },
        CloseHandle: { args: [u64], returns: i32 },
        GetLastError: { args: [], returns: u32 },
      })
      const GENERIC_WRITE = 0x40000000
      const CREATE_ALWAYS = 2
      const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
      const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
      const FSCTL_SET_REPARSE_POINT = 0x000900a4
      const IO_REPARSE_TAG_APPEXECLINK = 0x8000001b
      const executionAlias = (at: string, target: string): void => {
        const family = 'Mercury.Proof.StandIn_0000000000000'
        const strings = Buffer.from(`${family}\0${family}!App\0${target}\0`, 'utf16le')
        const reparse = Buffer.alloc(12 + strings.length)
        reparse.writeUInt32LE(IO_REPARSE_TAG_APPEXECLINK, 0)
        reparse.writeUInt16LE(4 + strings.length, 4)
        reparse.writeUInt32LE(3, 8)
        strings.copy(reparse, 12)
        const handle = k.CreateFileW(ptr(Buffer.from(`${at}\0`, 'utf16le')), GENERIC_WRITE, 0, null, CREATE_ALWAYS, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, 0n)
        if (handle === 0n || handle === 0xffffffffffffffffn) throw new Error(`${at} did not open (error ${k.GetLastError()})`)
        try {
          if (k.DeviceIoControl(handle, FSCTL_SET_REPARSE_POINT, ptr(reparse), reparse.length, null, 0, ptr(Buffer.alloc(4)), null) === 0) throw new Error(`${at} took no App Execution Alias (error ${k.GetLastError()})`)
        } finally {
          k.CloseHandle(handle)
        }
      }
      const stage = join(project, 'python-aliases')
      const folder = (name: string): string => {
        const at = join(stage, name)
        mkdirSync(at, { recursive: true })
        return at
      }
      const installer = join(folder('Microsoft.DesktopAppInstaller'), 'AppInstallerPythonRedirector.exe')
      const storePython = join(folder('PythonSoftwareFoundation.Python.3.12'), 'python3.12.exe')
      writeFileSync(installer, '')
      writeFileSync(storePython, '')
      const installerAliases = folder('installer-aliases'), storeAlias = folder('store-python-alias')
      executionAlias(join(installerAliases, 'python3.exe'), installer)
      executionAlias(join(installerAliases, 'python.exe'), installer)
      executionAlias(join(storeAlias, 'python3.exe'), storePython)
      const census = join(stage, 'spawns.jsonl')
      const spawns = join(stage, 'spawns.cjs')
      writeFileSync(
        spawns,
        `'use strict'
const cp = require('node:child_process')
const { appendFileSync } = require('node:fs')
for (const name of ['spawn', 'execFile', 'spawnSync', 'execFileSync']) {
  const original = cp[name]
  cp[name] = function (file, ...rest) {
    appendFileSync(${JSON.stringify(census)}, JSON.stringify({ file: String(file), args: Array.isArray(rest[0]) ? rest[0].map(String) : [] }) + '\\n')
    return original.call(this, file, ...rest)
  }
}
require('node:module').syncBuiltinESMExports()
`,
      )
      const hostDirs = (process.env.PATH ?? '').split(';').filter(dir => dir !== '' && !/[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(dir) && !['python.exe', 'python3.exe', 'py.exe'].some(name => existsSync(join(dir, name))))
      const searched = async (first: string): Promise<{ cell: ToolVerdict | undefined; asked: string[] }> => {
        rmSync(census, { force: true })
        const [[cell]] = await toolVerdicts([{ calls: [{ name: 'Eval', input: { language: 'js', code: '1 + 1' } }] }], { cwd: project, argv: ['--sovereign'], env: { PATH: [first, ...hostDirs].join(';'), NODE_OPTIONS: `--require="${spawns.replaceAll('\\', '/')}"` } })
        const calls = existsSync(census) ? readFileSync(census, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { file: string; args: string[] }) : []
        return { cell, asked: calls.filter(call => /^py(thon3?)?$/i.test(call.file) && call.args.join(' ') === '--version').map(call => call.file) }
      }
      const stubbed = await searched(installerAliases)
      check("with python3 and python on PATH as App Execution Aliases to the Store's Python installer, the search starts neither and asks py, and the js cell runs", stubbed.cell?.said.startsWith('⇒ 2') === true && stubbed.asked.includes('py') && !stubbed.asked.some(file => /^python3?$/i.test(file)), `asked ${stubbed.asked.join(', ') || 'nothing'}; ${stubbed.cell?.said.slice(0, 200)}`)
      const kept = await searched(storeAlias)
      check('with python3 on PATH as an App Execution Alias to a Store-installed Python, the search still asks python3 first', kept.cell?.said.startsWith('⇒ 2') === true && kept.asked[0] === 'python3', `asked ${kept.asked.join(', ') || 'nothing'}; ${kept.cell?.said.slice(0, 200)}`)
    }
  }
} finally {
  removeScratch(project)
}
console.log(`calls a cell makes: ${failures} failed`)
process.exit(failures ? 1 : 0)
