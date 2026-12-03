#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DRAFT, MAC_48, dispatch, engineSide, fixtureRow, placeInBank, reporter, scriptedHost } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the recipe in src/tools/copyedit/engines/local/recipes.ts, the host in src/tools/copyedit/engines/local/host.ts or the result in src/tools/copyedit/CopyeditTool.ts')
const { enableConfigs, saveGlobalConfig } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')
const { copyeditKeepNames } = await import('../../src/tools/copyedit/check.ts')

const bank = join(proofHome, 'bank')
const humanizer = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
placeInBank(bank, humanizer)
await installCopyeditFile(humanizer, { signal: new AbortController().signal, bank })
const call = async (text: string): Promise<{ text: string; check: string; told: string; shown: string }> => {
  const result = await dispatch(CopyeditTool, { text })
  if (result.refused) throw new Error(result.told)
  const [prose, check] = result.shown as Array<{ type: string; text: string }>
  return { text: prose!.text, check: check!.text, told: result.told, shown: (result.shown as Array<{ type: string; text: string }>).map(part => `${part.type}:${part.text}`).join('\n') }
}
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

section('the humanizer: the exact prompt and sampling, on a loopback port that is not the local model\'s')
const NAME_SLIP = 'Merge is a terminal coding harness that makes the work go quicker. It ships 187 suites, and the guide is at https://example.test/docs/start.'
const CLEAN = 'Mercury is a terminal coding harness. 187 suites ship with it. Start with the guide: https://example.test/docs/start.'
const HELD_DRAFT = copyeditKeepNames(DRAFT).text
const first = scriptedHost(proofHome, 'humanizer', [`  ${engineSide(DRAFT, NAME_SLIP)}\n`, `  ${engineSide(DRAFT, CLEAN)}\n`])
session.__pinCopyeditForTest({ rows: [humanizer], host: { ...first.io, bank, machine: MAC_48 }, idleMs: 600 })
session.turnCopyeditOn(humanizer.id)
const answered = await call(`\n${DRAFT}  `)
const started = first.captured().find(row => row.started)?.started ?? []
const after = (flag: string): string | undefined => (started.includes(flag) ? started[started.indexOf(flag) + 1] : undefined)
check('the engine was started on demand with the banked file', after('-m') === join(bank, 'fixture--fixture-humanizer', 'fixture-humanizer.gguf'), started.join(' '))
check('it listens on loopback', after('--host') === '127.0.0.1', started.join(' '))
check('its port is not 8080, the local model\'s', after('--port') !== undefined && after('--port') !== '8080' && Number(after('--port')) > 1023, String(after('--port')))
check('one slot, with a window sized to one piece of prose and its rewrite: 4,096 tokens', after('-c') === '4096' && after('-np') === '1', started.join(' '))
check('the engine is left to place the layers: none is forced onto the GPU', !started.includes('-ngl') && !started.includes('--no-repack'), started.join(' '))
const requests = first.captured().filter(row => row.path === '/completion')
check('the first try dropped the placeholder of a name and failed its checks, the second passed: two requests to /completion', requests.length === 2 && requests.every(row => row.path === '/completion'), JSON.stringify(requests.map(row => row.path)))
const body = requests[0]?.body ?? {}
const prompt = String(body.prompt ?? '')
check('the prompt carries the trimmed draft, its name and link held back as {1} and {2}', prompt.includes(`\n\n${HELD_DRAFT}\n\n`) && !prompt.includes(`${HELD_DRAFT}  `) && !prompt.includes('Mercury') && /\{1\}/.test(HELD_DRAFT) && /\{2\}/.test(HELD_DRAFT), HELD_DRAFT)
check('around the draft, the prompt is the card\'s: fingerprint cc51d66b4c593fbe', createHash('sha256').update(prompt.replace(HELD_DRAFT, 'X')).digest('hex').slice(0, 16) === 'cc51d66b4c593fbe', createHash('sha256').update(prompt.replace(HELD_DRAFT, 'X')).digest('hex').slice(0, 16))
const counted = first.captured().find(row => row.path === '/tokenize')
const draftTokens = HELD_DRAFT.split(/\s+/).length
check('the held draft was counted in the engine\'s own tokens first', counted?.body?.content === HELD_DRAFT, JSON.stringify(counted))
check('its sampling is the card\'s: temperature 1.0, top_p 0.95, top_k 0, min_p 0, repeat_penalty 1.0', body.temperature === 1 && body.top_p === 0.95 && body.top_k === 0 && body.min_p === 0 && body.repeat_penalty === 1, JSON.stringify({ ...body, prompt: '…' }))
check('the one departure from the card: n_predict is twice the draft\'s tokens, at least 32 and at most the card\'s 2,048', body.n_predict === Math.max(32, 2 * draftTokens) && draftTokens > 16, JSON.stringify({ n_predict: body.n_predict, draftTokens }))
check('a short draft gets the floor of 32, and the longest gets the card\'s 2,048', HUMANIZER_RECIPE.body('Set up.', 3).n_predict === 32 && HUMANIZER_RECIPE.body('word', 1900).n_predict === 2048, JSON.stringify([HUMANIZER_RECIPE.body('Set up.', 3).n_predict, HUMANIZER_RECIPE.body('word', 1900).n_predict]))
check('nothing else is sent: no stop string, no system prompt', Object.keys(body).sort().join(',') === 'min_p,n_predict,prompt,repeat_penalty,temperature,top_k,top_p', Object.keys(body).sort().join(','))

section('the result: the engine\'s prose, and what to check beside it')
check('the tool returns the engine\'s prose from the try that passed, trimmed', answered.text === CLEAN, answered.text)
check('the try that lost a name is never handed back', !answered.text.includes('Merge') && !answered.told.includes('Merge'), answered.told)
check('a number and a link that survived are not listed', !answered.check.includes('187') && !answered.check.includes('example.test'), answered.check)
check('the model is handed the prose, marked off from the list', answered.told === `<prose>\n${CLEAN}\n</prose>\n${answered.check}` && !answered.told.includes(DRAFT), answered.told)
check('the screen is handed the prose and the list as two plain texts, with no markup', answered.shown === `text:${CLEAN}\ntext:${answered.check}`, answered.shown)

section('a try that loses a number or a link fails, and the next one that passes every check is returned')
first.reply([engineSide(DRAFT, 'Mercury is a harness with 190 suites. The guide is on the site.'), engineSide(DRAFT, CLEAN)])
const before = first.captured().filter(row => row.path === '/completion').length
const second = await call(DRAFT)
check('two samples were taken', first.captured().filter(row => row.path === '/completion').length - before === 2)
check('the one that kept the number and the link is returned', second.text === CLEAN, JSON.stringify(second))
check('with nothing listed the result says what it compared and never "Nothing to check"', second.check === 'Of the 1 name, 1 number and 1 link this check read in your draft, none is missing or changed.' && second.told.endsWith(second.check), second.check)
first.reply(['a plain line with nothing in it'])
const bare = await call('a plain line with nothing to read in it')
check('with nothing it can read, the result says it compared nothing', bare.check === 'This check read no name, number or link in your draft, so it compared nothing.', bare.check)
first.reply(['Merge deletes nothing.'])
const slip = await call('Mercury deletes nothing.')
check('the trial\'s own slip is listed: Mercury gone from "Mercury deletes nothing."', /\bMercury\b/.test(slip.check) && /^Check against your draft/.test(slip.check), slip.check)

section('an English draft that comes back in Chinese is sampled again')
first.reply(['这是一段完全用中文写成的改写文本，里面没有英文。', engineSide(DRAFT, CLEAN)])
const mark = first.captured().filter(row => row.path === '/completion').length
const third = await call(DRAFT)
check('the Chinese answer was dropped and the English one returned', third.text === CLEAN && first.captured().filter(row => row.path === '/completion').length - mark === 2, third.text)

section('a long piece is rewritten part by part at sentence ends, and its paragraph breaks come back')
const SENTENCE = 'Mercury ships 187 suites and the guide is at https://example.test/docs/start for every reader who wants one today.'
const LONG = [Array(12).fill(SENTENCE).join(' '), Array(12).fill(SENTENCE).join(' ')].join('\n\n')
const REWRITTEN = Array(12).fill('There are 187 suites in Mercury, and anyone after the guide can find it today at https://example.test/docs/start.').join(' ')
first.reply([engineSide(LONG, REWRITTEN)])
const mark2 = first.captured().filter(row => row.path === '/completion').length
const long = await call(LONG)
const sent = first.captured().filter(row => row.path === '/completion').slice(mark2)
check('the piece went as two requests, each within the recipe\'s part size', sent.length === 2 && sent.every(row => String(row.body?.prompt).split(/\s+/).length < 450), String(sent.length))
check('no request cuts a sentence', sent.every(row => String(row.body?.prompt).includes('wants one today.\n\n### Rewritten:')), sent.map(row => String(row.body?.prompt).slice(-60)).join(' | '))
check('the paragraph break is back between the two rewrites', long.text === `${REWRITTEN}\n\n${REWRITTEN}`, long.text.slice(0, 200))
let tooLong = ''
try {
  await call(Array(1500).fill('word').join(' '))
} catch (error) {
  tooLong = error instanceof Error ? error.message : String(error)
}
check('one sentence too long for the engine is refused with what to do, and nothing is sent', /1500 words/.test(tooLong) && /break it up/.test(tooLong) && first.captured().filter(row => row.path === '/completion').length === mark2 + 2, tooLong)

section('idle: the engine is stopped, and the next call starts it again')
await pause(2500)
check('the engine was stopped after its idle time', first.captured().some(row => row.stopped === true), JSON.stringify(first.captured().map(row => Object.keys(row)[0])))
first.reply([engineSide(DRAFT, CLEAN)])
const again = await call(DRAFT)
check('the next call starts it again and answers', again.text === CLEAN && first.captured().filter(row => row.started).length === 2)
await session.closeCopyeditEngine()
check('closing the session\'s engine stops it', first.captured().filter(row => row.stopped === true).length === 2)

section('a machine where no GPU can hold the file: the engine is started on the CPU, with no repacked copy of the weights')
const cpuHost = scriptedHost(proofHome, 'cpu', [engineSide(DRAFT, CLEAN)])
session.__pinCopyeditForTest({ rows: [humanizer], host: { ...cpuHost.io, bank, machine: { ...MAC_48, gpuBytes: 0 } }, idleMs: 60_000 })
const onCpu = await call(DRAFT)
const cpuArgs = cpuHost.captured().find(row => row.started)?.started ?? []
check('it answers', onCpu.text === CLEAN, onCpu.text)
check('no layer is sent to a GPU', cpuArgs.includes('-ngl') && cpuArgs[cpuArgs.indexOf('-ngl') + 1] === '0', cpuArgs.join(' '))
check('the weights are not repacked', cpuArgs.includes('--no-repack'), cpuArgs.join(' '))
await session.closeCopyeditEngine()
check('the engine is stopped at close', cpuHost.captured().some(row => row.stopped === true))

section('names, links and code are held back from the engine; an echo of the draft is no rewrite and comes back as written')
{
  const echo = scriptedHost(proofHome, 'echo', ['unused'], ['--echo'])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...echo.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  const DENSE = 'Search with Brave or Tavily keys through `mercury run`, and read https://example.test/docs/start for the rest.'
  const answered = await call(DENSE)
  const sent = String(echo.captured().find(row => row.path === '/completion')?.body?.prompt ?? '')
  check('the engine is sent placeholders, not the names, the code or the link', !/Brave|Tavily|mercury run|example\.test/.test(sent) && /\{\d+\}/.test(sent), sent.slice(-260))
  check('an echo is the draft unchanged in every try, so the piece comes back as written and the line says so', answered.text === DENSE && /^Copyedit returned this as written: none of its 4 tries passed every check \(the draft handed back unchanged in 4\)/.test(answered.check), JSON.stringify(answered))
  await session.closeCopyeditEngine()
}

section('an English draft that comes back in another script is sampled again')
{
  const russian = scriptedHost(proofHome, 'russian', [engineSide(DRAFT, 'Mercury — это терминальная среда для программистов: 187 наборов проверок, руководство здесь: https://example.test/docs/start.'), engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...russian.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  const answered = await call(DRAFT)
  check('the Russian answer was dropped and the English one returned', answered.text === CLEAN && russian.captured().filter(row => row.path === '/completion').length === 2, answered.text)
  await session.closeCopyeditEngine()
}

section('a piece that is mostly names, links and code is returned as written, and one at 63% is still sent')
{
  const CATALOGUE = 'See [docs/README.md](docs/README.md) for the full documentation catalogue ([docs/TRUST.md](docs/TRUST.md), [docs/KIT.md](docs/KIT.md), [docs/EXTENSIONS.md](docs/EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](docs/HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](docs/APOLLO-MODE.md), [docs/DURABILITY.md](docs/DURABILITY.md), [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)).'
  const AUTHOR = 'Developed by **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)'
  const LICENCE = 'The Mercury CLI is licensed under the Apache License 2.0 (`Apache-2.0`); see [LICENSE.md](LICENSE.md). The TypeScript and Python SDKs use the same licence ([sdk/LICENSE](sdk/LICENSE) and [sdk-py/LICENSE](sdk-py/LICENSE)).'
  const names = scriptedHost(proofHome, 'mostly-names', ['unused'], ['--echo'])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...names.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  for (const [label, piece, share] of [['the README\'s catalogue line', CATALOGUE, 85], ['the README\'s author line', AUTHOR, 84]] as const) {
    const answered = await call(piece)
    check(`${label} comes back unchanged`, answered.text === piece, answered.text)
    check(`${label} carries one line that says why: ${share}% of it is names, links and code`, answered.check === `Copyedit returned this as written: ${share}% of it is names, links and code, which never go to its engine, so too little prose was left to rewrite. Keep it as written; do not rewrite it yourself.` && answered.told.endsWith(answered.check), answered.check)
  }
  check('for them no engine was started and nothing was sent', names.captured().length === 0, JSON.stringify(names.captured().map(row => row.path ?? 'start')))
  const sent = await call(LICENCE)
  check('the README\'s licence line, 63% names, links and code, is still sent', names.captured().some(row => row.path === '/completion') && sent.text === LICENCE, JSON.stringify(names.captured().map(row => row.path ?? 'start')))
  await session.closeCopyeditEngine()
}

section('an answer that reaches its length limit fails its length check like any answer too long')
{
  const capped = (content: string): { content: string; stop_type: string } => ({ content, stop_type: 'limit' })
  const RAMBLE = engineSide(DRAFT, `${CLEAN} ${CLEAN} Mercury is a terminal`)
  const limits = scriptedHost(proofHome, 'limits', [engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...limits.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  const asked = (): number => limits.captured().filter(row => row.path === '/completion').length
  const within = await call(DRAFT)
  check('an answer that ends on its own and passes every check is returned, from one request', within.text === CLEAN && asked() === 1, JSON.stringify([within.text, asked()]))
  limits.reply([capped(RAMBLE), engineSide(DRAFT, CLEAN)])
  const once = await call(DRAFT)
  check('an answer cut at its limit fails, and the next try is returned', once.text === CLEAN && asked() === 3, JSON.stringify([once.text, asked()]))
  limits.reply([capped(RAMBLE)])
  const twice = await call(DRAFT)
  check('four cut in a row: the piece comes back as written after four tries', twice.text === DRAFT && asked() === 7, JSON.stringify([twice.text, asked()]))
  check('with one line that names the check every try failed', twice.check === "Copyedit returned this as written: none of its 4 tries passed every check (too short or too long in 4 and a name's placeholder made up, doubled or lost in 4). Keep it as written; do not rewrite it yourself." && twice.told.endsWith(twice.check), twice.check)
  await session.closeCopyeditEngine()
}

section('a try that makes up a placeholder fails, so nothing of the form reaches the page')
{
  const stray = scriptedHost(proofHome, 'stray', [`${engineSide(DRAFT, CLEAN)} See {7}.`, engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...stray.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  const answered = await call(DRAFT)
  check('the try with {7} failed and the next was returned', answered.text === CLEAN && stray.captured().filter(row => row.path === '/completion').length === 2 && !/\{\d+\}/.test(answered.told), JSON.stringify(answered))
  await session.closeCopyeditEngine()
}

section('a machine whose GPU cannot be read: the engine is left to place its layers')
{
  const unread = scriptedHost(proofHome, 'unread', [engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...unread.io, bank, machine: { ramBytes: MAC_48.ramBytes, usableBytes: MAC_48.usableBytes } }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  const answered = await call(DRAFT)
  const args = unread.captured().find(row => row.started)?.started ?? []
  check('it answers, with no layer count forced and no repack switch', answered.text === CLEAN && !args.includes('-ngl') && !args.includes('--no-repack'), args.join(' '))
  await session.closeCopyeditEngine()
}

section('with a voice: the worked examples go before the piece, at temperature 0.6, with stop strings')
const INSTRUCTION = String(HUMANIZER_RECIPE.body('XXXX', 1).prompt).split('\n\nXXXX')[0]!
const VOICE = [
  { bland: 'The application provides a comprehensive set of features for its users.', words: 'It does a lot, and it does it well enough.' },
  { bland: 'Users are able to configure the settings according to their preferences.', words: 'Change the settings to suit yourself.' },
]
const voiceFile = join(proofHome, 'voice.json')
writeFileSync(voiceFile, JSON.stringify({ pairs: VOICE.map(pair => ({ bland: pair.bland, words: pair.words })) }))
saveGlobalConfig(current => ({ ...current, copyeditVoice: voiceFile }))
{
  const voiced = scriptedHost(proofHome, 'voiced', [engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...voiced.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  const answered = await call(DRAFT)
  const sent = voiced.captured().find(row => row.path === '/completion')?.body ?? {}
  const prompt = String(sent.prompt ?? '')
  const shots = VOICE.map(pair => `${INSTRUCTION}\n\n${pair.bland}\n\n### Rewritten:\n\n${pair.words}\n\n\n`).join('')
  check('each example is the instruction, its bland version, the separator, the person\'s words and three newlines, and then come the instruction, the piece and the separator', prompt === `${shots}${INSTRUCTION}\n\n${HELD_DRAFT}\n\n### Rewritten:\n\n`, prompt.slice(0, 400))
  check('temperature 0.6, the card\'s top_p and the rest, and n_predict as without a voice', sent.temperature === 0.6 && sent.top_p === 0.95 && sent.top_k === 0 && sent.min_p === 0 && sent.repeat_penalty === 1 && sent.n_predict === Math.max(32, 2 * HELD_DRAFT.split(/\s+/).length), JSON.stringify({ ...sent, prompt: '…' }))
  check('the stop strings end the answer if the engine starts another example', JSON.stringify(sent.stop) === JSON.stringify(['\n\n\nRewrite the text below', 'Rewrite the text below so it reads', '### Rewritten:']), JSON.stringify(sent.stop))
  check('the answer comes back', answered.text === CLEAN, answered.text)
  voiced.reply([engineSide(DRAFT, `${CLEAN} It does a lot, and it does it well enough.`), engineSide(DRAFT, CLEAN)])
  const before = voiced.captured().filter(row => row.path === '/completion').length
  const copied = await call(DRAFT)
  check('a try with five words in a row from the examples fails, and the next is returned', copied.text === CLEAN && voiced.captured().filter(row => row.path === '/completion').length - before === 2, JSON.stringify(copied))
  await session.closeCopyeditEngine()
}

section('a voice too big for the window is refused with what to cut, and nothing is asked of the engine')
{
  const longVoice = join(proofHome, 'long-voice.json')
  writeFileSync(longVoice, JSON.stringify({ pairs: [{ bland: Array(2200).fill('word').join(' '), words: Array(2200).fill('mine').join(' ') }, { bland: 'Short.', words: 'Shorter.' }] }))
  saveGlobalConfig(current => ({ ...current, copyeditVoice: longVoice }))
  const crowded = scriptedHost(proofHome, 'crowded', [engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...crowded.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  let refusal = ''
  try {
    await call(DRAFT)
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error)
  }
  check('it is refused with how much the examples take and how much to cut', /^The voice's 2 examples take \d+ of the engine's 4096 tokens, which leaves too little for this piece and its answer: cut about \d+ tokens from the examples, or send a shorter piece\.$/.test(refusal), refusal)
  check('no answer was asked for', crowded.captured().every(row => row.path !== '/completion'), JSON.stringify(crowded.captured().map(row => row.path ?? 'start')))
  await session.closeCopyeditEngine()
}

section('a voice file that cannot be read is refused with what to do, before any engine starts')
{
  const gone = join(proofHome, 'gone-voice.json')
  saveGlobalConfig(current => ({ ...current, copyeditVoice: gone }))
  const idle = scriptedHost(proofHome, 'voice-gone', [engineSide(DRAFT, CLEAN)])
  session.__pinCopyeditForTest({ rows: [humanizer], host: { ...idle.io, bank, machine: MAC_48 }, idleMs: 60_000 })
  session.turnCopyeditOn(humanizer.id)
  let refusal = ''
  try {
    await call(DRAFT)
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error)
  }
  check('the refusal names the file and says to fix it or clear the voice', refusal.startsWith("Copyedit's voice cannot be used: ") && refusal.includes('does not exist') && refusal.endsWith('Fix the file, or clear the voice with /copyedit voice off.'), refusal)
  check('no engine was started', idle.captured().length === 0, JSON.stringify(idle.captured()))
  saveGlobalConfig(current => ({ ...current, copyeditVoice: undefined }))
}

done('prove-copyedit-request')
