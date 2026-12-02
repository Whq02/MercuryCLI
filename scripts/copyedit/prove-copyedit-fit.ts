#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { join } from 'node:path'
import { AIR_8, DRAFT, GIB, MAC_48, fixtureRow, oneSentence, placeInBank, reporter, scriptedHost } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the fit in src/tools/copyedit/engines/local/fit.ts or the order of checks in src/tools/copyedit/engines/local/host.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { COPYEDIT_ROWS } = await import('../../src/tools/copyedit/engines/table.ts')
const { copyeditFit, bestCopyeditFit } = await import('../../src/tools/copyedit/engines/local/fit.ts')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { adoptCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')

const local = COPYEDIT_ROWS.filter(row => row.kind === 'local')
const byFile = (part: string) => local.find(row => row.file.includes(part))!
const context = { abortController: new AbortController() } as never
const refusal = async (): Promise<string> => {
  try {
    await CopyeditTool.call({ text: DRAFT }, context, (async () => ({ behavior: 'allow' })) as never, {} as never)
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

section('the table: the humanizer in its sizes, and the light humanizer')
check('five humanizer sizes are rows', ['Q8_0', 'Q6_K', 'Q4_K_M', 'Q3-QAT', 'IQ2_XS-QAT'].every(part => local.some(row => row.repo === 'jialinyyzz/humanizer' && row.file.includes(part))), local.map(row => row.file).join(' '))
check('the light humanizer is a row', local.some(row => row.group === 'light'))
check('every local row pins its revision, its bytes and its SHA-256', local.every(row => /^[a-f0-9]{40}$/.test(row.revision) && Number.isSafeInteger(row.bytes) && row.bytes > 1e9 && /^[a-f0-9]{64}$/.test(row.sha256)))
check('ids are unique', new Set(COPYEDIT_ROWS.map(row => row.id)).size === COPYEDIT_ROWS.length)

section('the fit: a small and a large machine')
const q8 = byFile('Q8_0')
const smallest = byFile('IQ2_XS')
check('Q8_0 fits a 48 GB Mac', copyeditFit(q8, MAC_48).fits)
check('Q8_0 does not fit an 8 GB machine', !copyeditFit(q8, AIR_8).fits)
check('the smallest humanizer fits an 8 GB machine', copyeditFit(smallest, AIR_8).fits, copyeditFit(smallest, AIR_8).sentence)
check('the light humanizer fits an 8 GB machine', copyeditFit(local.find(row => row.group === 'light')!, AIR_8).fits)
check('the next size up does not fit 8 GB', !copyeditFit(byFile('Q3-QAT'), AIR_8).fits)
check('the best fit on 48 GB is Q8_0', bestCopyeditFit(COPYEDIT_ROWS, MAC_48) === q8.id, String(bestCopyeditFit(COPYEDIT_ROWS, MAC_48)))
check('the best fit on 8 GB is the smallest humanizer', bestCopyeditFit(COPYEDIT_ROWS, AIR_8) === smallest.id, String(bestCopyeditFit(COPYEDIT_ROWS, AIR_8)))
check('nothing is the best fit under 8 GB', bestCopyeditFit(COPYEDIT_ROWS.filter(row => row.kind === 'local' && row.group === 'humanizer'), { ramBytes: 4 * GIB, usableBytes: 2.8 * GIB }) === undefined)
const sentence = copyeditFit(q8, AIR_8).sentence
check('the fit\'s sentence is one sentence', oneSentence(sentence), sentence)
check('it says what the file needs, what this machine has, and what to do', /GiB/.test(sentence) && /\/copyedit/.test(sentence) && sentence.includes(q8.label), sentence)

section('a file too large for the machine is refused before anything is loaded')
const host = scriptedHost(proofHome, 'toolarge', ['unused'])
const bank = join(proofHome, 'bank')
session.__pinCopyeditForTest({ rows: COPYEDIT_ROWS, host: { ...host.io, bank, machine: AIR_8 } })
session.turnCopyeditOn(q8.id)
const words = await refusal()
check('the tool answers with the fit\'s sentence', words === sentence, words)
check('no engine was started', host.captured().length === 0, JSON.stringify(host.captured()))

section('a file that fits the machine and not the memory free right now is refused before loading')
const row = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
placeInBank(bank, row)
await adoptCopyeditFile(row, bank, new AbortController().signal)
const tight = scriptedHost(proofHome, 'tight', ['unused'])
session.__pinCopyeditForTest({ rows: [row], host: { ...tight.io, bank, machine: MAC_48, availableMemory: async () => 0.2 * GIB } })
session.turnCopyeditOn(row.id)
const busy = await refusal()
check('the sentence says how much is needed and how much is free', oneSentence(busy) && /free/.test(busy) && /GiB/.test(busy), busy)
check('no engine was started', tight.captured().length === 0)
await session.closeCopyeditEngine()

done('prove-copyedit-fit')
