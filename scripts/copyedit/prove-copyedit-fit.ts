#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { join } from 'node:path'
import { AIR_8, DRAFT, GIB, MAC_16, MAC_48, WIN_16, fixtureRow, oneSentence, placeInBank, reporter, scriptedHost, dispatch } from './fixtures/world.ts'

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
const refusal = async (): Promise<string> => {
  const result = await dispatch(CopyeditTool, { text: DRAFT })
  return result.refused ? result.told : ''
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
check('the best fit needs room, not only a fit on paper: on 8 GB with a GPU no row is the best fit', bestCopyeditFit(COPYEDIT_ROWS, AIR_8) === undefined && copyeditFit(smallest, AIR_8).fits, String(bestCopyeditFit(COPYEDIT_ROWS, AIR_8)))
check('the smallest file earns the mark from 12 GB: a row may take half of the memory, and it needs 4.3 GiB', bestCopyeditFit([smallest], { ramBytes: 12 * GIB, usableBytes: 8 * GIB, gpuBytes: 8 * GIB }) === smallest.id && Math.abs(copyeditFit(smallest, AIR_8).neededBytes / GIB - 4.345) < 0.01, String(copyeditFit(smallest, AIR_8).neededBytes / GIB))
check('on 12 GB the best fit is Q3-QAT, on 16 GB Q4_K_M', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 12 * GIB, usableBytes: 8 * GIB, gpuBytes: 8 * GIB }) === byFile('Q3-QAT').id && bestCopyeditFit(COPYEDIT_ROWS, MAC_16) === byFile('Q4_K_M').id, String(bestCopyeditFit(COPYEDIT_ROWS, MAC_16)))
check('on 16 GB Q6_K fits on paper and is not the best fit', copyeditFit(byFile('Q6_K'), MAC_16).fits && bestCopyeditFit(COPYEDIT_ROWS, MAC_16) !== byFile('Q6_K').id)
check('nothing is the best fit under 8 GB', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 4 * GIB, usableBytes: 2.8 * GIB }) === undefined)
const sentence = copyeditFit(q8, AIR_8).sentence
check('the fit\'s sentence is one sentence', oneSentence(sentence), sentence)
check('it says what the file needs, what this machine has, and what to do', /GiB/.test(sentence) && /\/copyedit/.test(sentence) && sentence.includes(q8.label), sentence)

section('the fit reads the GPU as well as the memory')
check('on a machine with the memory and no GPU that can hold a file, no row is the best fit', bestCopyeditFit(COPYEDIT_ROWS, WIN_16) === undefined, String(bestCopyeditFit(COPYEDIT_ROWS, WIN_16)))
check('the rows that fit its memory still fit: it is a recommendation, never a refusal', copyeditFit(smallest, WIN_16).fits && copyeditFit(byFile('Q6_K'), WIN_16).fits && !copyeditFit(q8, WIN_16).fits)
check('every row would run on its CPU', local.every(row => copyeditOnCpu(row, WIN_16)))
check('where the GPU cannot be read, no row is the best fit, and none is sent to the processor alone', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 16 * GIB, usableBytes: 11.2 * GIB }) === undefined && !copyeditOnCpu(smallest, { ramBytes: 16 * GIB, usableBytes: 11.2 * GIB }), String(bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 16 * GIB, usableBytes: 11.2 * GIB })))
check('with a GPU smaller than the memory, the best fit is the largest file the GPU holds', bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 32 * GIB, usableBytes: 22.4 * GIB, gpuBytes: 6 * GIB }) === byFile('Q3-QAT').id, String(bestCopyeditFit(COPYEDIT_ROWS, { ramBytes: 32 * GIB, usableBytes: 22.4 * GIB, gpuBytes: 6 * GIB })))
const BOX = (gpu: string): string => ['OS windows', 'ARCH AMD64', 'HOME C:\\Users\\proof', 'MEMORY ' + 16 * GIB, ...(gpu === '' ? [] : ['GPU ' + gpu])].join('\r\n') + '\r\n'
const windows = async (adapters: () => Promise<string>) => readCopyeditMachine({ platform: 'win32', ramBytes: 16 * GIB, adapters })
const integrated = await windows(async () => BOX('Intel(R) HD Graphics 530, 1024'))
check('on Windows the adapters the box detector lists are read: integrated graphics hold no file', integrated.gpuBytes === 1 * GIB && bestCopyeditFit(COPYEDIT_ROWS, integrated) === undefined, JSON.stringify(integrated))
const card = await windows(async () => BOX('NVIDIA GeForce RTX 3060, 12288'))
check('a 12 GB card holds a file and the best fit is the largest with room', card.gpuBytes === 12 * GIB && bestCopyeditFit(COPYEDIT_ROWS, card) === byFile('Q4_K_M').id, JSON.stringify(card) + ' ' + String(bestCopyeditFit(COPYEDIT_ROWS, card)))
const none = await windows(async () => BOX(''))
check('no adapter at all reads as no GPU', none.gpuBytes === 0 && bestCopyeditFit(COPYEDIT_ROWS, none) === undefined, JSON.stringify(none))
const silent = await windows(async () => { throw new Error('powershell is not here') })
check('when the detector does not answer, the GPU is unread and no row is the best fit', silent.gpuBytes === undefined && bestCopyeditFit(COPYEDIT_ROWS, silent) === undefined, JSON.stringify(silent))
const ceiling = await windows(async () => BOX('AMD Radeon RX 7800 XT, 4095.99999904633'))
check('a card that is not NVIDIA and reads at the 4 GiB ceiling of AdapterRAM is unread', ceiling.gpuBytes === undefined && bestCopyeditFit(COPYEDIT_ROWS, ceiling) === undefined, JSON.stringify(ceiling))
const linux = await readCopyeditMachine({ platform: 'linux', ramBytes: 32 * GIB, run: async () => undefined })
check('on Linux with no answer from nvidia-smi the GPU is unread and no row is the best fit', linux.gpuBytes === undefined && bestCopyeditFit(COPYEDIT_ROWS, linux) === undefined, JSON.stringify(linux))
const { llamaGpuOf } = await import('../../src/models/local-engine/server/llama.ts')
const carded = await readCopyeditMachine({ platform: 'linux', ramBytes: 64 * GIB, run: async file => (file === 'nvidia-smi' ? 'NVIDIA GeForce RTX 3070, 8192\n' : undefined) })
const served = llamaGpuOf('  CUDA0: NVIDIA GeForce RTX 3070 (8192 MiB, 8192 MiB free)')
check("on Linux beside an NVIDIA card the share for a model is the card less what Mercury's engine keeps of one, a tenth and 1 GiB at most: 7.2 GiB of an 8 GiB card (readAcceleratorTruth in src/models/local-server/acceleratorTruth.ts takes it from llamaCardKeptBytes)", carded.gpuBytes === 8 * GIB && carded.usableBytes === served?.usableBytes, JSON.stringify({ copyedit: carded, engine: served }))
const mac = await readCopyeditMachine({ platform: 'darwin', ramBytes: 32 * GIB, run: async () => undefined })
check('on a Mac the GPU shares the memory, so a mark stands even when Metal gives no reading', mac.gpuBytes === mac.usableBytes && bestCopyeditFit(COPYEDIT_ROWS, mac) !== undefined, JSON.stringify(mac))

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
check('the sentence says how much is needed, how much is free and what to do, and names /paraphrase', oneSentence(busy) && /needs \d+(\.\d)? [MG]iB free/.test(busy) && /0\.2 GiB is free right now/.test(busy) && /close other apps/.test(busy) && /\/paraphrase, which sends the text to Scribbr's site/.test(busy), busy)
check('no engine was started', tight.captured().length === 0)
await session.closeCopyeditEngine()

done('prove-copyedit-fit')
