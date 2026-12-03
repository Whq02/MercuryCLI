#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { reporter } from './fixtures/world.ts'

const home = join(proofHome, 'home')
mkdirSync(home, { recursive: true })
process.env.HOME = home
process.env.USERPROFILE = home
process.chdir(home)

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the roster row in src/tools/kit/toolList.ts, the switch in src/tools/copyedit/session.ts or the lines in src/tools/copyedit/prompt.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { getTools } = await import('../../src/tools/kit/toolList.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { builtinCommands, commandSeat } = await import('../../src/commands/catalogue/commands.ts')
const { computeHarnessMapLines } = await import('../../src/screen/cockpit-gauges/harnessMap.ts')
const { getSystemPrompt } = await import('../../src/engine/system-prompt/defaultSystemPrompt.ts')

const roster = (): ReturnType<typeof getTools> => getTools(getEmptyToolPermissionContext())
const told = async (): Promise<string> => {
  const tools = roster()
  const prompts = await Promise.all(tools.map(tool => tool.prompt({ getToolPermissionContext: async () => getEmptyToolPermissionContext(), tools, agents: [] })))
  return [...(await getSystemPrompt(tools, 'fable-5')), ...computeHarnessMapLines(), ...prompts, ...tools.map(tool => tool.name)].join('\n')
}

section('the command: /copyedit is a screen command with the words the session seat answers')
const command = builtinCommands().find(row => row.name === 'copyedit')
check('/copyedit is in the catalogue', command !== undefined)
check('/copyedit opens on the screen', command !== undefined && commandSeat(command) === 'screen')
check('use, off and status travel to the session seat', command?.type === 'local-jsx' && ['use', 'off', 'status'].every(verb => command.headlessVerbs?.includes(verb)), JSON.stringify(command?.type === 'local-jsx' ? command.headlessVerbs : null))

section('Copyedit off: the tool is not in the roster and the model is told nothing of it')
check('no Copyedit tool in the roster', !roster().some(tool => tool.name === 'Copyedit'))
check('no word of Copyedit in the system prompt, the harness map or any tool prompt', !/copyedit/i.test(await told()))

const session = await import('../../src/tools/copyedit/session.ts')
const { runCopyeditVerb } = await import('../../src/commands/copyedit/copyedit.tsx')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { locateCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')
const { copyeditFit } = await import('../../src/tools/copyedit/engines/local/fit.ts')
const { COPYEDIT_ROWS } = await import('../../src/tools/copyedit/engines/table.ts')
const { AIR_8, fixtureRow, placeInBank } = await import('./fixtures/world.ts')
const row = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
const spoiled = fixtureRow('fixture-spoiled', HUMANIZER_RECIPE)
const q8 = COPYEDIT_ROWS.find(candidate => candidate.file.includes('Q8_0'))!
session.__pinCopyeditForTest({ rows: [row, spoiled, q8], host: { machine: AIR_8 } })

section('Copyedit on: the tool is there with its lines')
check('status says it is off and what turns it on', /off/i.test(await runCopyeditVerb('status')) && /\/copyedit/.test(await runCopyeditVerb('status')), await runCopyeditVerb('status'))
const refused = await runCopyeditVerb('use no-such-engine')
check('an engine that is not in the table is refused with what to do', !session.copyeditOn() && /\/copyedit/.test(refused), refused)
const absent = await runCopyeditVerb('use fixture-humanizer')
check('an engine whose file is not downloaded is refused with what to do', !session.copyeditOn() && absent.includes(row.label) && /\/copyedit/.test(absent), absent)
check('with no Bank yet the file is looked for in ~/mercury-model-bank', locateCopyeditFile(row).folder === join(home, 'mercury-model-bank'), locateCopyeditFile(row).folder)
const notFitting = await runCopyeditVerb('use humanizer-q8-0')
check('an engine that does not fit this machine is refused with the panel\'s own sentence', !session.copyeditOn() && notFitting === copyeditFit(q8, AIR_8).sentence, notFitting)
placeInBank(locateCopyeditFile(spoiled).folder, spoiled, Buffer.from(spoiled.data.toString('latin1').toUpperCase(), 'latin1'))
const wrong = await runCopyeditVerb('use fixture-spoiled')
check('a file in the Bank with another digest is checked, refused with what to do, and left as it is', !session.copyeditOn() && /is not the one Copyedit expects/.test(wrong) && /move it away/.test(wrong) && locateCopyeditFile(spoiled).state === 'unchecked', wrong)
placeInBank(locateCopyeditFile(row).folder, row)
check('the placed file is in the Bank and not checked yet', locateCopyeditFile(row).state === 'unchecked', locateCopyeditFile(row).state)
const onWords = await runCopyeditVerb('use fixture-humanizer')
check('use <engine> checks a file that is in the Bank and not checked yet, then turns Copyedit on', session.copyeditOn() && onWords.includes(row.label) && locateCopyeditFile(row).state === 'ready', onWords)
const onStatus = await runCopyeditVerb('status')
check('status says it is on, with which engine, and what turns it off', onStatus.includes(row.label) && /\/copyedit off/.test(onStatus), onStatus)
check('words that are no verb get the usage line', /usage: \/copyedit/.test(await runCopyeditVerb('louder')) && session.copyeditOn(), await runCopyeditVerb('louder'))
const tool = roster().find(candidate => candidate.name === 'Copyedit')
check('the Copyedit tool is in the roster', tool !== undefined)
check('it is loaded in full, not deferred behind tool search', tool !== undefined && tool.shouldDefer !== true)
const lines = tool === undefined ? '' : await tool.prompt({ getToolPermissionContext: async () => getEmptyToolPermissionContext(), tools: roster(), agents: [] })
for (const [what, pattern] of [
  ['prose paragraphs of user-facing text are what it is for', /prose paragraphs of user-facing text/i],
  ['what comes back is the engine\'s writing, unless it is returned as written', /separate from you[^.]*its writing, unless it is returned as written/i],
  ['list items, table cells and headings stay as written and are not sent', /leave list items, table cells and headings as written and do not send them/i],
  ['never code, identifiers, commands or a code block', /never[^.]*code[^.]*identifiers[^.]*commands[^.]*code block/i],
  ['when the user asks for less AI, more natural or more human', /less like AI[^.]*natural[^.]*human/i],
  ['offer it once after page copy, otherwise say nothing', /offer[^.]*once[^.]*page copy[^.]*otherwise say nothing/i],
  ['put what comes back in place', /in place/i],
  ['correct it as a user\'s draft, smallest change, keeping its wording', /user's draft[^.]*smallest change[^.]*keeping its wording/i],
  ['never rewrite it in your own voice', /never rewrite it in your own voice/i],
  ['when the tool answers with an error, tell the user what it said and do not rewrite the prose yourself', /answers with an error[^.]*tell the user what it said[^.]*do not rewrite the prose yourself/i],
  ['a piece the tool returns as written stays as written and is not rewritten by the model', /returns the piece as written[^.]*keep it as written[^.]*do not rewrite the prose yourself/i],
] as const) check(`the lines say: ${what}`, pattern.test(lines), lines)
check('the lines are few', lines.split('\n').filter(Boolean).length <= 8 && lines.length < 1200, `${lines.length} characters`)
check('the input is one piece of prose: { text }', tool !== undefined && tool.inputSchema.safeParse({ text: 'A line of copy.' }).success && !tool.inputSchema.safeParse({ text: 'A line of copy.', engine: 'x' }).success)
check('the system prompt and the harness map still say nothing: the lines ride the tool', !/copyedit/i.test([...(await getSystemPrompt(roster(), 'fable-5')), ...computeHarnessMapLines()].join('\n')))

section('off again: the tool leaves the roster')
const offWords = await runCopyeditVerb('off')
check('off turns Copyedit off', !session.copyeditOn() && /off/i.test(offWords), offWords)
check('no Copyedit tool in the roster', !roster().some(candidate => candidate.name === 'Copyedit'))

section('typed in a session, the words run through the slash-command door and answer in the transcript')
const { processSlashCommand } = await import('../../src/engine/user-input/processSlashCommand.tsx')
const typed = async (line: string): Promise<string> => {
  const context = { options: { commands: builtinCommands(), isNonInteractiveSession: true } }
  const rows = (await processSlashCommand(line, [], [], context as never, () => {})).messages as Array<{ type: string; content?: unknown; message?: { content?: unknown } }>
  return rows.map(row => (typeof row.content === 'string' ? row.content : typeof row.message?.content === 'string' ? row.message.content : '')).join('\n')
}
const typedOn = await typed('/copyedit use fixture-humanizer')
check('/copyedit use <engine> turns Copyedit on and says so', session.copyeditOn() && typedOn.includes(`Copyedit is on with ${row.label}`), typedOn)
check('/copyedit status answers with the engine', (await typed('/copyedit status')).includes(row.label))
const typedOff = await typed('/copyedit off')
check('/copyedit off turns it off and says so', !session.copyeditOn() && typedOff.includes('Copyedit is off'), typedOff)
const bare = await typed('/copyedit')
check('bare /copyedit where there is no screen to open answers with the words it takes', !session.copyeditOn() && bare.includes('usage: /copyedit use <engine>|voice <file>|voice off|off|status'), bare)

section('in a run with no screen, /copyedit voice answers like the other typed forms')
{
  const { setIsInteractive, getIsNonInteractiveSession } = await import('../../src/boot/process-state/processState.ts')
  const was = getIsNonInteractiveSession()
  setIsInteractive(false)
  const headless = await typed('/copyedit voice')
  setIsInteractive(!was)
  check('/copyedit voice is a headless form, not refused as interactive', headless.includes('Copyedit has no voice') && !/interactive in this form/.test(headless), headless)
  const copyedit = builtinCommands().find(command => command.name === 'copyedit') as { argumentHint?: string } | undefined
  check('its hint names voice beside use, off and status', copyedit?.argumentHint === '[use <engine>|voice <file>|voice off|off|status]', String(copyedit?.argumentHint))
}

section('the switch belongs to the session: a second process of the same session finds it on, and off removes its file')
const { copyeditSwitchOf } = session
const { getSessionId } = await import('../../src/boot/process-state/processState.ts')
await runCopyeditVerb('use fixture-humanizer')
check('the screen can read the switch of this session', copyeditSwitchOf(String(getSessionId())) === 'fixture-humanizer', String(copyeditSwitchOf(String(getSessionId()))))
check('another session reads none', copyeditSwitchOf('00000000-0000-4000-8000-000000000000') === undefined)
await runCopyeditVerb('off')
check('off leaves no file behind', copyeditSwitchOf(String(getSessionId())) === undefined)

section('/copyedit voice <file> sets a voice for every session of this user, and /copyedit voice off clears it')
{
  const { writeFileSync } = await import('node:fs')
  const { getGlobalConfig } = await import('../../src/platform/settings/config.ts')
  const { toTildePath } = await import('../../src/platform/files/path.ts')
  const voiceFile = join(home, 'my-voice.json')
  const shown = toTildePath(voiceFile)
  writeFileSync(voiceFile, JSON.stringify({ pairs: [{ bland: 'The application provides a comprehensive set of features.', words: 'It does a lot.' }, { bland: 'Users are able to configure the settings.', words: 'You can change the settings.' }] }))
  check('with none set, it says there is none and what sets one', (await runCopyeditVerb('voice')) === 'Copyedit has no voice: /copyedit voice <file> sets one.', await runCopyeditVerb('voice'))
  const set = await runCopyeditVerb('voice my-voice.json')
  check('a readable file is set, by its full path, and the answer names it and its examples', getGlobalConfig().copyeditVoice === voiceFile && set === `Copyedit now writes in the voice of ${shown}, from its 2 examples: /copyedit voice off clears it.`, JSON.stringify([getGlobalConfig().copyeditVoice, set]))
  check('asked again, it says which voice is set and how many examples it holds', (await runCopyeditVerb('voice')) === `Voice: ${shown}, 2 examples.`, await runCopyeditVerb('voice'))
  writeFileSync(join(home, 'not-a-voice.json'), JSON.stringify({ pairs: [{ bland: 'Only a plain version.' }] }))
  const refusedVoice = await runCopyeditVerb('voice not-a-voice.json')
  check('a file whose pair lacks the person\'s own words is refused with the shape a voice takes, and the set voice stays', refusedVoice.includes(`pair 1 of ${toTildePath(join(home, 'not-a-voice.json'))} does not hold "bland" and one more field`) && /A voice file is JSON with a "pairs" list/.test(refusedVoice) && getGlobalConfig().copyeditVoice === voiceFile, refusedVoice)
  writeFileSync(join(home, 'broken-voice.json'), '{"pairs": [\n  {"bland": "the secret plan", "words": "mine"}\n  {"bland": "b", "words": "c"}\n]}')
  const broken = await runCopyeditVerb(`voice ${join(home, 'broken-voice.json')}`)
  check('a file that does not parse is refused with where it fails, and none of its text', broken.includes(`${toTildePath(join(home, 'broken-voice.json'))} is not valid JSON at line 3, column 3`) && !broken.includes('secret') && getGlobalConfig().copyeditVoice === voiceFile, broken)
  const missingVoice = await runCopyeditVerb(`voice ${join(home, 'nowhere.json')}`)
  check('a file that does not exist is refused', missingVoice.includes(`${toTildePath(join(home, 'nowhere.json'))} does not exist`), missingVoice)
  const cleared = await runCopyeditVerb('voice off')
  check('off clears it', getGlobalConfig().copyeditVoice === undefined && cleared === 'Copyedit has no voice now: the engine writes in its own manner.', JSON.stringify([getGlobalConfig().copyeditVoice, cleared]))
}

done('prove-copyedit-roster')
