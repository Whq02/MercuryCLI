#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { join } from 'node:path'
import { AIR_8, DRAFT, GIB, MAC_48, WIN_16, fixtureRow, oneSentence, placeInBank, reporter, scriptedHost } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the fit in src/tools/copyedit/engines/local/fit.ts or the order of checks in src/tools/copyedit/engines/local/host.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { COPYEDIT_ROWS } = await import('../../src/tools/copyedit/engines/table.ts')
const { copyeditFit, bestCopyeditFit, copyeditOnCpu, readCopyeditMachine } = await import('../../src/tools/copyedit/engines/local/fit.ts')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')

const local = COPYEDIT_ROWS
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

section('the table: the humanizer in its sizes')
check('five humanizer sizes are rows', ['Q8_0', 'Q6_K', 'Q4_K_M', 'Q3-QAT', 'IQ2_XS-QAT'].every(part => local.some(row => row.repo === 'jialinyyzz/humanizer' && row.file.includes(part))), local.map(row => row.file).join(' '))
check('the table is the humanizer and nothing else', local.length === 5 && local.every(row => row.repo === 'jialinyyzz/humanizer'), local.map(row => row.repo + '/' + row.file).join(' '))
check('every local row pins its revision, its bytes and its SHA-256', local.every(row => /^[a-f0-9]{40}$/.test(row.revision) && Number.isSafeInteger(row.bytes) && row.bytes > 1e9 && /^[a-f0-9]{64}$/.test(row.sha256)))
check('ids are unique', new Set(COPYEDIT_ROWS.map(row => row.id)).size === COPYEDIT_ROWS.length)

section('the fit: a small and a large machine')
const q8 = byFile('Q8_0')
const smallest = byFile('IQ2_XS')
check('Q8_0 fits a 48 GB Mac', copyeditFit(q8, MAC_48).fits)
check('Q8_0 does not fit an 8 GB machine', !copyeditFit(q8, AIR_8).fits)
check('the smallest humanizer fits an 8 GB machine', copyeditFit(smallest, AIR_8).fits, copyeditFit(smallest, AIR_8).sentence)
check('the next size up does not fit 8 GB', !copyeditFit(byFile('Q3-QAT'), AIR_8).fits)
check('the best fit on 48 GB is Q8_0', bestCopyeditFit(COPYEDIT_ROWS, MAC_48) === q8.id, String(bestCopyeditFit(COPYEDIT_ROWS, MAC_48)))
check('the best fit on 8 GB is the smallest humanizer', bestCopyeditFit(COPYEDIT_ROWS, AIR_8) === smallest.id, String(bestCopyeditFit(COPYEDIT_ROWS, AIR_8)))
check('nothing is the best fit under 8 GB', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 4 * GIB, usableBytes: 2.8 * GIB }) === undefined)
const sentence = copyeditFit(q8, AIR_8).sentence
check('the fit\'s sentence is one sentence', oneSentence(sentence), sentence)
check('it says what the file needs, what this machine has, and what to do', /GiB/.test(sentence) && /\/copyedit/.test(sentence) && sentence.includes(q8.label), sentence)

section('the fit reads the GPU as well as the memory')
check('on a machine with the memory and no GPU that can hold a file, no row is the best fit', bestCopyeditFit(COPYEDIT_ROWS, WIN_16) === undefined, String(bestCopyeditFit(COPYEDIT_ROWS, WIN_16)))
check('the rows that fit its memory still fit: it is a recommendation, never a refusal', copyeditFit(smallest, WIN_16).fits && copyeditFit(byFile('Q6_K'), WIN_16).fits && !copyeditFit(q8, WIN_16).fits)
check('every row would run on its CPU', local.every(row => copyeditOnCpu(row, WIN_16)))
check('where the tree cannot tell what GPU there is, the best fit goes by memory', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 16 * GIB, usableBytes: 11.2 * GIB }) === byFile('Q6_K').id && !copyeditOnCpu(smallest, { ramBytes: 16 * GIB, usableBytes: 11.2 * GIB }))
check('with a GPU smaller than the memory, the best fit is the largest file the GPU holds', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 32 * GIB, usableBytes: 22.4 * GIB, gpuBytes: 6 * GIB }) === byFile('Q3-QAT').id, String(bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 32 * GIB, usableBytes: 22.4 * GIB, gpuBytes: 6 * GIB })))
const BOX = (gpu: string): string => ['OS windows', 'ARCH AMD64', 'HOME C:\\Users\\proof', 'MEMORY ' + 16 * GIB, ...(gpu === '' ? [] : ['GPU ' + gpu])].join('\r\n') + '\r\n'
const windows = async (adapters: () => Promise<string>) => readCopyeditMachine({ platform: 'win32', ramBytes: 16 * GIB, adapters })
const integrated = await windows(async () => BOX('Intel(R) HD Graphics 530, 1024'))
check('on Windows the adapters the box detector lists are read: integrated graphics hold no file', integrated.gpuBytes === 1 * GIB && bestCopyeditFit(COPYEDIT_ROWS, integrated) === undefined, JSON.stringify(integrated))
const card = await windows(async () => BOX('NVIDIA GeForce RTX 3060, 12288'))
check('a 12 GB card holds a file and the best fit is the largest it holds', card.gpuBytes === 12 * GIB && bestCopyeditFit(COPYEDIT_ROWS, card) === byFile('Q6_K').id, JSON.stringify(card) + ' ' + String(bestCopyeditFit(COPYEDIT_ROWS, card)))
const none = await windows(async () => BOX(''))
check('no adapter at all reads as no GPU', none.gpuBytes === 0 && bestCopyeditFit(COPYEDIT_ROWS, none) === undefined, JSON.stringify(none))
const silent = await windows(async () => { throw new Error('powershell is not here') })
check('when the detector does not answer, nothing is claimed about the GPU', silent.gpuBytes === undefined && bestCopyeditFit(COPYEDIT_ROWS, silent) !== undefined, JSON.stringify(silent))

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
await installCopyeditFile(row, { signal: new AbortController().signal, bank })
const tight = scriptedHost(proofHome, 'tight', ['unused'])
session.__pinCopyeditForTest({ rows: [row], host: { ...tight.io, bank, machine: MAC_48, availableMemory: async () => 0.2 * GIB } })
session.turnCopyeditOn(row.id)
const busy = await refusal()
check('the sentence says how much is needed and how much is free', oneSentence(busy) && /free/.test(busy) && /GiB/.test(busy), busy)
check('no engine was started', tight.captured().length === 0)
await session.closeCopyeditEngine()

done('prove-copyedit-fit')
