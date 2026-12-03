#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { join } from 'node:path'
import { DRAFT, MAC_48, fixtureRow, oneSentence, placeInBank, reporter, scriptedHost, dispatch } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the sentence in src/tools/copyedit/session.ts or src/tools/copyedit/engines/local/host.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')

const bank = join(proofHome, 'bank')
const row = { ...fixtureRow('fixture-humanizer', HUMANIZER_RECIPE), needsBuild: 11335 }
const refusal = async (): Promise<string> => {
  const result = await dispatch(CopyeditTool, { text: DRAFT })
  return result.refused ? result.told : ''
}
const tells = (label: string, words: string, pattern: RegExp): void => {
  check(`${label}: the error is one sentence`, oneSentence(words), words)
  check(`${label}: it says what to do`, pattern.test(words), words)
}

section('no engine picked')
const host = scriptedHost(proofHome, 'none', ['unused'])
session.__pinCopyeditForTest({ rows: [row], host: { ...host.io, bank, machine: MAC_48 } })
await session.turnCopyeditOff()
tells('Copyedit off', await refusal(), /\/copyedit/)

section('the picked engine is no longer in the table')
session.turnCopyeditOn(row.id)
session.__pinCopyeditForTest({ rows: [], host: { ...host.io, bank, machine: MAC_48 } })
tells('engine gone', await refusal(), /\/copyedit/)

section('the picked engine is not installed: its file is not in the Bank')
session.__pinCopyeditForTest({ rows: [row], host: { ...host.io, bank, machine: MAC_48 } })
const missing = await refusal()
tells('no file', missing, /\/copyedit/)
check('no file: it names the engine', missing.includes(row.label), missing)
check('no file: nothing was started', host.captured().length === 0)

section('the file is there and llama.cpp is not installed')
placeInBank(bank, row)
await installCopyeditFile(row, { signal: new AbortController().signal, bank })
session.__pinCopyeditForTest({ rows: [row], host: { bank, machine: MAC_48, home: join(proofHome, 'empty-home'), which: async () => undefined, exists: () => false, availableMemory: async () => 64 * 1024 ** 3, cwd: proofHome } })
const noServer = await refusal()
tells('no llama.cpp', noServer, /install/i)
check('no llama.cpp: it names llama.cpp', /llama\.cpp/.test(noServer), noServer)

section('an engine too old for the file: the build found, the build needed and what to do')
const old = scriptedHost(proofHome, 'old', ['unused'], ['--old-build'])
session.__pinCopyeditForTest({ rows: [row], host: { ...old.io, bank, machine: MAC_48, startWaitMs: 20_000 } })
const tooOld = await refusal()
tells('old build', tooOld, /update/i)
check('old build: it names the build found and the build needed', tooOld.includes('11146') && tooOld.includes('11335'), tooOld)
check('old build: the load was tried once', old.captured().filter(entry => entry.started).length === 1)

section('the engine answers nothing: four empty tries, and the piece comes back as written with one line')
const empty = scriptedHost(proofHome, 'empty', ['   '])
session.__pinCopyeditForTest({ rows: [row], host: { ...empty.io, bank, machine: MAC_48 } })
const nothing = await dispatch(CopyeditTool, { text: DRAFT })
const [kept, line] = nothing.shown as Array<{ type: string; text: string }>
check('empty answer: no error, the draft as written', !nothing.refused && kept?.text === DRAFT, nothing.told)
check('empty answer: one line says no try passed and why', line?.text?.startsWith('Copyedit returned this as written: none of its 4 tries passed every check (a name, number, link or code of the draft missing in 4, too short or too long in 4, too little of the draft in it in 4 and a name\'s placeholder made up, doubled or lost in 4). Keep it as written; do not rewrite it yourself.'), line?.text ?? '')
check('empty answer: four tries were asked for', empty.captured().filter(entry => entry.path === '/completion').length === 4, JSON.stringify(empty.captured().map(entry => entry.path ?? 'start')))
await session.closeCopyeditEngine()

done('prove-copyedit-no-engine')
