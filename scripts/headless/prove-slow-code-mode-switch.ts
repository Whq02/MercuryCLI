#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { startFixtureApi, handoffTurn, isHandoffRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { hostRunner, scratchHome, type HostedRunner } from '../lib/runnerHost.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
const node = Bun.which('node') ?? 'node'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || !detail ? '' : `: ${detail}`}`); if (!ok) failures++ }
const head = (text: string): string => JSON.stringify(text.slice(0, 160))
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
async function until(read: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  do { if (read()) return true; await wait(50) } while (Date.now() < deadline)
  return false
}

const WORDS_HEAD = '# Code mode\n'
const ON = 'Code mode is on for this session.'
const OFF = 'Code mode is off for this session.'
const NEEDS = 'Code mode runs in Flow or Sovereign mode, and this session is in Default. Change the mode (shift+tab), then type /codemode again.'
const USAGE = 'usage: /codemode on|off — turns code mode on or off for this session, from its next turn; /codemode alone flips it'
const FLAG_BEGUN = '--code-mode changes nothing here: it starts a new session in code mode, and this one has begun without it — /codemode on turns it on'
const commandWhere = 'runCodeModeCommand in src/commands/codemode/codemode.ts takes on, off and the bare flip at any time and asks codeModeRunsIn only to turn it on'
const wordsWhere = 'withCodeModeWords in src/engine/system-prompt/codeMode.ts joins the words where runTurn in src/daemon/runner/runnerTurn.ts hands a turn its brief addition, once a turn; the session row is code-mode, read by codeModeOfSession in src/sessions/transcripts/writer.ts'
const queueWhere = 'a typed command is a local command, and getDrainableCommands in src/engine/command-queue/commandQueue.ts hands none to a running turn'
const flagWhere = 'settleBriefs in src/daemon/runner/boot/settleBriefs.ts lets the flag choose only for a session that has no recorded choice and has made no request'

type Scene = ReturnType<typeof scratchHome>
type Door = {
  host: HostedRunner
  systems(): string[]
  send(words: string): Promise<number>
  ended(sent: number): Promise<{ answer?: string }>
  typed(words: string): Promise<string>
  session(): string
  noticed(words: string): number
  stop(): Promise<void>
}

const scenes: Scene[] = []
function scene(prefix: string): Scene {
  const made = scratchHome(prefix)
  mkdirSync(join(made.home, 'tmp'), { recursive: true })
  scenes.push(made)
  return made
}
const text = (words: string): ScriptedTurn => ({ kind: 'text', text: words })
const withoutWords = (system: string): string => { const cut = system.indexOf(`\n\n${WORDS_HEAD}`); return cut < 0 ? system : system.slice(0, cut) }

async function door(place: Scene, turns: ScriptedTurn[], argv: string[] = []): Promise<Door> {
  const api = await startFixtureApi([...turns, handoffTurn(), handoffTurn()])
  const host = hostRunner({ dist, node, cwd: place.cwd, home: place.home, env: { ...place.env, TMPDIR: join(place.home, 'tmp'), MERCURY_TMPDIR: join(place.home, 'tmp'), MERCURY_COMPACT_KEEP_TAIL: '0', ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY }, argv: ['--model', 'claude-opus-4-8', ...argv] })
  host.onAsk(() => ({ outcome: 'allow' }) as never)
  let sent = 0
  const outcomes = (): Array<{ answer?: string }> => host.rows.filter(row => row.type === 'outcome') as Array<{ answer?: string }>
  const ended = async (n: number): Promise<{ answer?: string }> => {
    await host.waitFor(`outcome ${n} of this process`, () => outcomes().length >= n, 90_000)
    return outcomes()[n - 1]!
  }
  const send = async (words: string): Promise<number> => { sent += 1; await host.prompt(words); return sent }
  try {
    await host.initialize({}, 90_000)
  } catch (error) {
    await host.stop()
    await api.close()
    throw error
  }
  return {
    host,
    systems: () => api.requests.filter(request => request.path.includes('/v1/messages') && !request.path.includes('count_tokens') && !isHandoffRequest(request)).map(request => ((request.body ?? {}) as { system?: Array<{ text?: string }> }).system?.map(block => block.text ?? '').join('\n\n') ?? ''),
    send,
    ended,
    typed: async words => (await ended(await send(words))).answer ?? '',
    session: () => String(host.rows.find(row => row.type === 'session')?.session_id ?? ''),
    noticed: words => host.rows.filter(row => row.type === 'notice' && JSON.stringify(row).toLowerCase().includes(words.toLowerCase())).length,
    stop: async () => { await host.stop(); await api.close() },
  }
}

try {
  console.log('§1 the runner door: /codemode turns code mode on and off at any time in a session, and each switch holds from the next request')
  const one = await door(scene('code-mode-switch-'), [text('FIRST_ANSWER'), text('SECOND_ANSWER'), text('THIRD_ANSWER'), text('FOURTH_ANSWER'), text('FIFTH_ANSWER')])
  try {
    const asked = await one.typed('/codemode')
    const offUnchosen = await one.typed('/codemode off')
    check('typed in Default, on is refused in one line that says where code mode runs, off is taken, and no request is made', asked === NEEDS && offUnchosen === OFF && one.systems().length === 0, `${JSON.stringify([asked, offUnchosen])} · ${one.systems().length} requests — ${commandWhere}`)
    await one.host.request('session/set_mode', { mode: 'flow' })
    const on = await one.typed('/codemode')
    const off = await one.typed('/codemode')
    const onAgain = await one.typed('/codemode on')
    check('typed in Flow before the first request, the bare command flips it on and off, one line says which, and no request is made', on === ON && off === OFF && onAgain === ON && one.systems().length === 0, `${JSON.stringify([on, off, onAgain])} · ${one.systems().length} requests — ${commandWhere}`)
    await one.typed('FIRST_PROMPT')
    const coded = one.systems()[0] ?? ''
    const words = coded.includes(WORDS_HEAD) ? coded.slice(coded.indexOf(WORDS_HEAD)) : ''
    check("the session's first request carries the words", one.systems().length === 1 && words !== '', `${one.systems().length} requests · ${head(coded)} — ${wordsWhere}`)
    const laterOff = await one.typed('/codemode off')
    check('typed after the first request, off is taken and makes no request', laterOff === OFF && one.systems().length === 1, `${JSON.stringify(laterOff)} · ${one.systems().length} requests — ${commandWhere}`)
    await one.typed('SECOND_PROMPT')
    const plain = one.systems()[1] ?? ''
    check('the next request sends the system prompt without the words, and nothing else moved', one.systems().length === 2 && words !== '' && !plain.includes(WORDS_HEAD) && coded === `${plain}\n\n${words}`, `${one.systems().length} requests · with ${coded.length} chars · without ${plain.length} chars · words ${words.length} chars — ${wordsWhere}`)
    const flipped = await one.typed('/codemode')
    await one.typed('THIRD_PROMPT')
    check('flipped back on, the next request sends the first system prompt again, byte for byte', flipped === ON && one.systems().length === 3 && one.systems()[2] === coded, `${JSON.stringify(flipped)} · ${one.systems().length} requests · first ${coded.length} chars · third ${(one.systems()[2] ?? '').length} chars — ${wordsWhere}`)
    const same = await one.typed('/codemode on')
    check('on typed while it is on answers the same line and makes no request', same === ON && one.systems().length === 3, `${JSON.stringify(same)} · ${one.systems().length} requests — ${commandWhere}`)
    await one.host.request('session/set_mode', { mode: 'default' })
    await one.typed('FOURTH_PROMPT')
    check('moved to Default the session keeps code mode: its next request still carries the words', one.systems().length === 4 && words !== '' && (one.systems()[3] ?? '').includes(words), `${one.systems().length} requests · words at ${(one.systems()[3] ?? '').indexOf(WORDS_HEAD)} — ${wordsWhere}`)
    const offInDefault = await one.typed('/codemode off')
    const onInDefault = await one.typed('/codemode on')
    const flipInDefault = await one.typed('/codemode')
    await one.typed('FIFTH_PROMPT')
    check('in Default off is taken, then on and the bare flip are refused with the line, and the next request carries no word of code mode', offInDefault === OFF && onInDefault === NEEDS && flipInDefault === NEEDS && one.systems().length === 5 && !(one.systems()[4] ?? '').includes(WORDS_HEAD), `${JSON.stringify([offInDefault, onInDefault, flipInDefault])} · ${one.systems().length} requests · words at ${(one.systems()[4] ?? '').indexOf(WORDS_HEAD)} — ${commandWhere}`)
    const usage = await one.typed('/codemode sideways')
    check('any other word answers with the usage line and makes no request', usage === USAGE && one.systems().length === 5, `${JSON.stringify(usage)} · ${one.systems().length} requests — ${commandWhere}`)
  } finally {
    await one.stop()
  }

  console.log('\n§2 a turn in flight: /codemode typed while a turn runs waits for its end, the running turn keeps the system prompt it began with, and the switch holds from the next turn')
  const heldAt = scene('code-mode-held-')
  const gate = join(heldAt.home, 'gate')
  const two = await door(heldAt, [{ kind: 'tool_use', name: 'Bash', input: { command: `until [ -e '${gate}' ]; do sleep 1; done; echo RELEASED`, description: 'Wait for the gate' } }, text('HELD_ANSWER'), text('NEXT_ANSWER')])
  try {
    await two.host.request('session/set_mode', { mode: 'flow' })
    const armed = await two.typed('/codemode on')
    const heldTurn = await two.send('HELD_PROMPT')
    const began = await until(() => two.systems().length === 1, 60_000)
    const switchTurn = await two.send('/codemode off')
    await wait(1500)
    const waited = began && two.systems().length === 1 && two.host.rows.filter(row => row.type === 'outcome').length === heldTurn - 1
    writeFileSync(gate, '')
    const heldEnd = await two.ended(heldTurn)
    const switched = await two.ended(switchTurn)
    const during = two.systems()
    check('the scene: code mode is on, and a turn is held open by a tool call that waits', armed === ON && began && (heldEnd.answer ?? '').includes('HELD_ANSWER'), `${JSON.stringify(armed)} · began ${began} · ${JSON.stringify(heldEnd.answer ?? null)} — the Bash call of the scripted turn must run in Flow mode and end when the gate file appears`)
    check('typed while the turn runs, /codemode off waits: no turn ends and no request is made until the tool call returns', waited, `${during.length} requests · rows ${JSON.stringify(two.host.rows.filter(row => row.type === 'outcome').map(row => row.turn))} — ${queueWhere}`)
    check('the running turn keeps its system prompt: the request it makes after the command was typed carries the words, as its first did', during.length === 2 && (during[0] ?? '').includes(WORDS_HEAD) && during[1] === during[0], `${during.length} requests · first ${(during[0] ?? '').length} chars · second ${(during[1] ?? '').length} chars — ${wordsWhere}`)
    check('the command answers once the turn has ended', switched.answer === OFF && two.host.rows.indexOf(heldEnd as never) < two.host.rows.indexOf(switched as never), `${JSON.stringify(switched.answer ?? null)} — ${queueWhere}`)
    await two.typed('NEXT_PROMPT')
    const next = two.systems()[2] ?? ''
    check("…and the next turn's request is the same system prompt without the words", two.systems().length === 3 && !next.includes(WORDS_HEAD) && next !== '' && next === withoutWords(during[0] ?? ''), `${two.systems().length} requests · next ${next.length} chars · held ${(during[0] ?? '').length} chars — ${wordsWhere}`)
  } finally {
    await two.stop()
  }

  console.log('\n§3 across a compaction and a resume the session keeps its last choice, off as well as on, and --code-mode given again changes nothing and says nothing')
  const keptAt = scene('code-mode-kept-')
  const long: ScriptedTurn = { kind: 'text', text: `LONG_ANSWER\n${Array.from({ length: 1024 }, (_, index) => createHash('sha256').update(String(index)).digest('hex')).join('\n')}`, usage: { input_tokens: 35000, output_tokens: 24000 } }
  const summary: ScriptedTurn = { kind: 'text', text: 'Where Work Stands: one prompt was answered. Nothing is open.', usage: { input_tokens: 59000, output_tokens: 40 } }
  let session = ''
  const folded = await door(keptAt, [long, summary, text('AFTER_FOLD_ANSWER')])
  try {
    await folded.host.request('session/set_mode', { mode: 'flow' })
    await folded.typed('/codemode on')
    await folded.typed('LONG_PROMPT')
    const offBeforeFold = await folded.typed('/codemode off')
    await folded.typed('/compact')
    const asked = folded.systems().length
    await folded.typed('AFTER_FOLD_PROMPT')
    session = folded.session()
    check('turned off and then compacted, the next request carries no word of code mode', offBeforeFold === OFF && (folded.systems()[0] ?? '').includes(WORDS_HEAD) && asked >= 2 && folded.systems().length === asked + 1 && !(folded.systems()[asked] ?? '').includes(WORDS_HEAD), `${JSON.stringify(offBeforeFold)} · ${asked} requests before, ${folded.systems().length} after · words at ${(folded.systems()[asked] ?? '').indexOf(WORDS_HEAD)} — the compaction must ask the model once for its summary; ${wordsWhere}`)
  } finally {
    await folded.stop()
  }
  const resumed = await door(keptAt, [text('RESUMED_ANSWER'), text('ON_AGAIN_ANSWER')], ['--resume', session, '--code-mode'])
  try {
    await resumed.typed('RESUMED_PROMPT')
    check('resumed in a new process with --code-mode given, the session is the same one and stays off: its recorded choice wins', resumed.session() === session && session !== '' && resumed.systems().length === 1 && !(resumed.systems()[0] ?? '').includes(WORDS_HEAD), `session ${resumed.session()} against ${session} · ${resumed.systems().length} requests · words at ${(resumed.systems()[0] ?? '').indexOf(WORDS_HEAD)} — sealHistoryPart in src/sessions/transcripts/writer/sealPart.ts carries the last code-mode row across the fold; ${flagWhere}`)
    check('…and the runner says nothing of code mode', resumed.noticed('code mode') === 0 && resumed.noticed('--code-mode') === 0, `${JSON.stringify(resumed.host.rows.filter(row => row.type === 'notice'))} — ${flagWhere}`)
    await resumed.host.request('session/set_mode', { mode: 'flow' })
    const onAgain = await resumed.typed('/codemode on')
    await resumed.typed('ON_AGAIN_PROMPT')
    check('turned on there, the next request carries the words', onAgain === ON && resumed.systems().length === 2 && (resumed.systems()[1] ?? '').includes(WORDS_HEAD), `${JSON.stringify(onAgain)} · ${resumed.systems().length} requests · words at ${(resumed.systems()[1] ?? '').indexOf(WORDS_HEAD)} — ${commandWhere}`)
  } finally {
    await resumed.stop()
  }
  const last = await door(keptAt, [text('LAST_ANSWER')], ['--resume', session])
  try {
    await last.typed('LAST_PROMPT')
    check('resumed once more without the flag, the session is on: the choice written after the compaction is the one it keeps', last.session() === session && last.systems().length === 1 && (last.systems()[0] ?? '').includes(WORDS_HEAD), `session ${last.session()} · ${last.systems().length} requests · words at ${(last.systems()[0] ?? '').indexOf(WORDS_HEAD)} — the last code-mode row wins in applyTranscriptEntry of src/sessions/transcripts/fold.ts`)
  } finally {
    await last.stop()
  }

  console.log('\n§4 --code-mode given to a session that has begun without it: one line says the flag starts new sessions and names /codemode on, and /codemode on does it')
  const begunAt = scene('code-mode-begun-')
  let begun = ''
  const plainDoor = await door(begunAt, [text('BEGUN_ANSWER')])
  try {
    await plainDoor.typed('BEGUN_PROMPT')
    begun = plainDoor.session()
  } finally {
    await plainDoor.stop()
  }
  const flagged = await door(begunAt, [text('STILL_OFF_ANSWER'), text('NOW_ON_ANSWER')], ['--resume', begun, '--code-mode'])
  try {
    await flagged.typed('STILL_OFF_PROMPT')
    check('the resumed session stays without code mode, and one notice row carries the line', flagged.session() === begun && begun !== '' && flagged.systems().length === 1 && !(flagged.systems()[0] ?? '').includes(WORDS_HEAD) && flagged.noticed(FLAG_BEGUN) === 1, `session ${flagged.session()} against ${begun} · words at ${(flagged.systems()[0] ?? '').indexOf(WORDS_HEAD)} · ${flagged.noticed(FLAG_BEGUN)} rows of ${JSON.stringify(flagged.host.rows.filter(row => row.type === 'notice'))} — ${flagWhere}`)
    await flagged.host.request('session/set_mode', { mode: 'flow' })
    const turnedOn = await flagged.typed('/codemode on')
    await flagged.typed('NOW_ON_PROMPT')
    check('/codemode on, typed as the line says, turns it on from the next request', turnedOn === ON && flagged.systems().length === 2 && (flagged.systems()[1] ?? '').includes(WORDS_HEAD), `${JSON.stringify(turnedOn)} · ${flagged.systems().length} requests · words at ${(flagged.systems()[1] ?? '').indexOf(WORDS_HEAD)} — ${commandWhere}`)
  } finally {
    await flagged.stop()
  }
} finally {
  for (const made of scenes) {
    rmSync(made.home, { recursive: true, force: true })
    rmSync(made.cwd, { recursive: true, force: true })
  }
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} code-mode-switch: ${checks} checks, ${failures} failed`)
process.exit(failures ? 1 : 0)
