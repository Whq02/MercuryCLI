#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readDistCliText } from '../lib/copyDistChunks.ts'

const ROOT = join(import.meta.dir, '..', '..')
const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'bare-census-home-')))
const PROJ = realpathSync(mkdtempSync(join(tmpdir(), 'bare-census-proj-')))
const BUILT = realpathSync(mkdtempSync(join(tmpdir(), 'bare-census-built-')))
process.on('exit', () => {
  for (const dir of [HOME, PROJ, BUILT]) rmSync(dir, { recursive: true, force: true })
})
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.MERCURY_BARE
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'
process.env.BROWSER = '/usr/bin/true'
process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const skill = (description: string, hint?: string, body = 'the fixture skill body'): string =>
  `---\ndescription: ${description}\n${hint === undefined ? '' : `argument-hint: "${hint}"\n`}---\n${body}\n`
const skillsDir = join(PROJ, '.mercury', 'skills')
for (const [name, text] of [
  ['needs-thing', skill('a fixture skill whose prompt reads its argument', '<thing to do> [how]')],
  ['takes-nothing', skill('a fixture skill that reads no argument')],
  ['optional-only', skill('a fixture skill with an optional argument', '[focus]')],
] as const) {
  mkdirSync(join(skillsDir, name), { recursive: true })
  writeFileSync(join(skillsDir, name, 'SKILL.md'), text)
}
process.chdir(PROJ)

let failures = 0
let checks = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — for a bare-send or hint failure change requiresArgument or bareUsageLine in src/integrations/skills/argumentHint.ts, or the bare-send branch in src/engine/user-input/processSlashCommand.tsx; for a roster failure change the skill's SKILL.md under mercury-skills${detail ? `: ${detail.slice(0, 300)}` : ''}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)
const guard = setTimeout(() => {
  console.log('\nTIMEOUT — the bare-send census exceeded 120s; look for a hang in the Bun.build of the generated skill wrappers or in processSlashCommand (src/engine/user-input/processSlashCommand.tsx)')
  process.exit(1)
}, 120_000)
guard.unref?.()

const { setSessionTrustAccepted } = await import('../../src/boot/process-state/processState.ts')
setSessionTrustAccepted(true)
const { initBundledSkills } = await import('../../src/integrations/skills/bundled/index.ts')
const { getBundledSkills } = await import('../../src/integrations/skills/bundledSkills.ts')
const { builtinCommands, getCommands, isCommandEnabled, getCommandName } = await import('../../src/commands/catalogue/commands.ts')
const { argumentHintOf, bareSendKindOf, bareUsageLine, requiresArgument } = await import('../../src/integrations/skills/argumentHint.ts')
const { processSlashCommand } = await import('../../src/engine/user-input/processSlashCommand.tsx')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { parseFrontmatter } = await import('../../src/platform/text/frontmatterParser.ts')
const gen = await import('./gen-bundled.ts')
type Command = import('../../src/commands/catalogue/command.ts').Command

const SOURCE_ROOT = join(ROOT, 'mercury-skills')
const BUNDLED_DIR = join(ROOT, 'src', 'integrations', 'skills', 'bundled')

async function buildGeneratedWrappers(names: string[]): Promise<Map<string, Command>> {
  const srcDir = join(BUILT, 'src')
  const outDir = join(BUILT, 'out')
  mkdirSync(srcDir, { recursive: true })
  const entry = join(srcDir, 'entry.ts')
  writeFileSync(
    entry,
    names.map((name, i) => `import * as w${i} from ${JSON.stringify(join(BUNDLED_DIR, `${name}.ts`))}`).join('\n') +
      `\nexport { getBundledSkills } from ${JSON.stringify(join(ROOT, 'src', 'integrations', 'skills', 'bundledSkills.ts'))}\n` +
      `export function registerAll(): void {\n${names.map((_, i) => `  for (const fn of Object.values(w${i})) if (typeof fn === 'function') (fn as () => void)()`).join('\n')}\n}\n`,
  )
  const result = await Bun.build({ entrypoints: [entry], outdir: outDir, target: 'bun', format: 'esm', loader: { ...gen.TEXT_LOADERS }, define: { 'process.env.NODE_ENV': JSON.stringify('test') } })
  if (!result.success) throw new Error(`Bun.build failed: ${result.logs.map(l => String(l)).join('\n')}`)
  const built = (await import(pathToFileURL(join(outDir, 'entry.js')).href)) as { getBundledSkills: () => Command[]; registerAll: () => void }
  built.registerAll()
  return new Map(built.getBundledSkills().map(command => [command.name, command]))
}

const generatedNames = gen.discoverSkills().names
const builtGenerated = await buildGeneratedWrappers(generatedNames)
const generatedFrontmatter = new Map<string, { description?: string; argumentHint?: string }>()
for (const name of generatedNames) {
  const { frontmatter } = parseFrontmatter(readFileSync(join(SOURCE_ROOT, name, 'SKILL.md'), 'utf8'))
  const description = typeof frontmatter.description === 'string' && frontmatter.description.trim() !== '' ? frontmatter.description : undefined
  const argumentHint = typeof frontmatter['argument-hint'] === 'string' && frontmatter['argument-hint'].trim() !== '' ? frontmatter['argument-hint'] : undefined
  generatedFrontmatter.set(name, { description, argumentHint })
}

initBundledSkills()
const bundled = getBundledSkills().map(command => builtGenerated.get(command.name) ?? command)
const disk = (await getCommands(PROJ)).filter(command => command.loadedFrom !== 'bundled' && command.source !== 'builtin' && ['needs-thing', 'takes-nothing', 'optional-only'].includes(command.name))
const builtins = [...builtinCommands()]
const builtinNames = new Set(builtins.map(command => command.name))
const seen = new Set<string>()
const roster: Command[] = []
for (const command of [...bundled.filter(c => !builtinNames.has(c.name)), ...disk, ...builtins]) {
  if (seen.has(command.name)) continue
  seen.add(command.name)
  roster.push(command)
}

section('§1 THE CENSUS — every slash name the roster can carry, by what a bare send does (name · kind · source · hint · bare send · enabled · hidden)')
{
  const kinds = new Set(roster.map(command => command.type))
  check('the roster carries the three kinds and no other', [...kinds].every(kind => kind === 'local' || kind === 'local-jsx' || kind === 'prompt'), [...kinds].join(','))
  check('the fifteen bundled skills register', bundled.length === 15, `bundled=${bundled.length}: ${bundled.map(command => command.name).join(' ')}`)
  console.log(`  ${builtGenerated.size} generated wrappers were compiled with the build's text loader, so their description and hint are the ones the build ships: ${[...builtGenerated.keys()].join(' ')}`)
  check('the eight generated skills are the ones with a SKILL.md source, every one built', generatedNames.length === 8 && builtGenerated.size === 8 && generatedNames.every(name => builtGenerated.has(name)), `${generatedNames.length} sources, ${builtGenerated.size} built`)
  check('every built wrapper registers the description and hint its SKILL.md declares (extension-maker alone declares no hint)', [...generatedFrontmatter.entries()].every(([name, fields]) => fields.description !== undefined && builtGenerated.get(name)?.description === fields.description && builtGenerated.get(name)?.argumentHint === fields.argumentHint && (fields.argumentHint !== undefined || name === 'extension-maker')), [...generatedFrontmatter.entries()].map(([name, fields]) => `${name}:${fields.argumentHint ?? 'none'}=${builtGenerated.get(name)?.argumentHint ?? 'none'}`).join(' '))
  const dist = join(ROOT, 'dist', 'mercury.mjs')
  if (existsSync(dist)) {
    const built = readDistCliText(dirname(dist))
    const missing = [...generatedFrontmatter.entries()].filter(([, fields]) => fields.argumentHint !== undefined && !built.includes(fields.argumentHint)).map(([name]) => name)
    check('the built bundle carries every generated skill\'s argument hint verbatim', missing.length === 0, missing.join(' '))
  } else {
    console.log('  no dist/mercury.mjs beside this tree: the built bundle\'s inlined hints are read at the fold')
  }
  check('the three fixture disk skills load', disk.length === 3, disk.map(command => command.name).join(' '))
  const width = Math.max(...roster.map(command => getCommandName(command).length))
  const bareWords: Record<string, string> = {
    local: 'answers, no turn',
    'local-jsx': 'opens, no turn',
    usage: 'answers its usage, no turn',
    turn: 'a turn',
  }
  const rows = roster.map(command => {
    const hint = argumentHintOf(command)
    const kind = bareSendKindOf(command)
    const source = command.loadedFrom === 'bundled' ? 'bundled' : command.source === 'builtin' || command.source === undefined ? 'built-in' : String(command.source)
    const hidden = command.isHidden === true || command.userInvocable === false
    return `  /${getCommandName(command).padEnd(width)}  ${command.type.padEnd(9)}  ${source.padEnd(8)}  ${(hint ?? '—').padEnd(44).slice(0, 44)}  ${bareWords[kind].padEnd(26)}  ${isCommandEnabled(command) ? 'on ' : 'off'}  ${hidden ? 'hidden' : ''}`
  })
  console.log(rows.join('\n'))
  const usageCount = roster.filter(command => bareSendKindOf(command) === 'usage').length
  const turnCount = roster.filter(command => bareSendKindOf(command) === 'turn').length
  console.log(`\n  ${roster.length} names: ${roster.filter(c => c.type === 'local').length} local · ${roster.filter(c => c.type === 'local-jsx').length} local-jsx · ${usageCount} prompt answering usage bare · ${turnCount} prompt running bare`)
  check('no built-in prompt command declares a required hint (the rule changes no built-in verb)', builtins.every(command => command.type !== 'prompt' || !requiresArgument(command)), builtins.filter(command => command.type === 'prompt' && requiresArgument(command)).map(command => command.name).join(' '))
}

section('§2 THE LAW OF THE HINT — a required first token <…> answers bare; no hint or [optional] runs bare')
{
  const byName = new Map(roster.map(command => [command.name, command]))
  const expectRequired = ['update-config', 'debug', 'mcp-smithy', 'skill-forge', 'image-generation', 'deep-research', 'needs-thing']
  const expectBare = ['skillify', 'provider-apis', 'loop', 'extension-maker', 'code-review', 'takes-nothing', 'optional-only', 'verify', 'review', 'orient']
  for (const name of expectRequired) {
    const command = byName.get(name)
    check(`/${name} declares a required argument (RED on the base for update-config and debug: no hint / [issue description])`, command !== undefined && requiresArgument(command), `hint=${command === undefined ? 'absent' : argumentHintOf(command) ?? 'none'}`)
  }
  for (const name of expectBare) {
    const command = byName.get(name)
    check(`/${name} runs bare (no hint or an optional one)`, command !== undefined && command.type === 'prompt' && !requiresArgument(command), `hint=${command === undefined ? 'absent' : argumentHintOf(command) ?? 'none'}`)
  }
  check('the discriminator reads the first token only: "[interval] <prompt>" runs bare, "<x> [y]" answers', !requiresArgument({ type: 'prompt', argumentHint: '[interval] <prompt or /slash-command>' }) && requiresArgument({ type: 'prompt', argumentHint: '<x> [y]' }) && !requiresArgument({ type: 'local', argumentHint: '<path>' }))
  const updateConfig = byName.get('update-config')
  check('/keybindings is the built-in local command (a bare send opens the bindings file, no turn) and keybindings-help is the hidden skill', byName.get('keybindings')?.type === 'local' && byName.get('keybindings-help')?.type === 'prompt' && byName.get('keybindings-help')?.userInvocable === false)
  check('/schedule is the built-in local-jsx board command (a bare send opens the board, no turn)', byName.get('schedule')?.type === 'local-jsx')
  check('the usage row of /update-config fits its width and carries the description and the hint', updateConfig !== undefined && bareUsageLine(updateConfig).length <= 178 && bareUsageLine(updateConfig).startsWith('/update-config — ') && bareUsageLine(updateConfig).includes(' · usage: /update-config <'), updateConfig === undefined ? 'absent' : bareUsageLine(updateConfig))
}

section('§3 THE DISPATCHER — a bare send of every user-invocable prompt command (RED on the base: every <required> skill starts a turn today)')
{
  const makeContext = (commands: Command[]): unknown => ({
    options: { commands, tools: [], mcpClients: [], mcpResources: {}, engineModel: 'fixture-model', agentDefinitions: { activeAgents: [], allAgents: [] }, debug: false, verbose: false, isNonInteractiveSession: false },
    abortController: new AbortController(),
    readFileState: new Map(),
    getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext(), mcp: { clients: [] }, sessionHooks: new Map() }),
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    nestedMemoryAttachmentTriggers: new Set<string>(),
    dynamicSkillDirTriggers: new Set<string>(),
    messages: [],
    agentId: 'bare-census-agent',
  })
  const send = async (command: Command, input: string): Promise<{ calls: number; shouldQuery: boolean; resultText: string | undefined; rows: number; error: string }> => {
    let calls = 0
    const spied = {
      ...command,
      isEnabled: () => true,
      getPromptForCommand: async (args: string) => {
        calls++
        return [{ type: 'text', text: `fixture expansion for ${command.name} (${args})` }]
      },
    } as Command
    try {
      const result = await processSlashCommand(input, [], [], makeContext([spied]) as never, () => {})
      const stderr = result.messages
        .map(message => (message.type === 'user' && typeof message.message.content === 'string' ? message.message.content : ''))
        .find(text => text.includes('<local-command-stderr>'))
      return { calls, shouldQuery: result.shouldStartTurn, resultText: result.resultText, rows: result.messages.length, error: stderr ?? '' }
    } catch (error) {
      return { calls, shouldQuery: false, resultText: undefined, rows: 0, error: error instanceof Error ? error.message : String(error) }
    }
  }
  const prompts = roster.filter(command => command.type === 'prompt' && command.userInvocable !== false)
  let usage = 0
  let turns = 0
  for (const command of prompts) {
    const name = getCommandName(command)
    const bare = await send(command, `/${name}`)
    if (requiresArgument(command)) {
      usage++
      check(`/${name} bare answers its usage row and builds no prompt`, bare.error === '' && bare.calls === 0 && bare.shouldQuery === false && bare.resultText === bareUsageLine(command), `calls=${bare.calls} shouldQuery=${bare.shouldQuery} rows=${bare.rows} text=${bare.resultText ?? bare.error}`)
      const withArgument = await send(command, `/${name} the argument`)
      check(`/${name} with an argument builds its prompt`, withArgument.error === '' && withArgument.calls === 1 && withArgument.shouldQuery === true, `calls=${withArgument.calls} shouldQuery=${withArgument.shouldQuery} ${withArgument.error}`)
    } else {
      turns++
      check(`/${name} bare builds its prompt (a turn, as today)`, bare.error === '' && bare.calls === 1 && bare.shouldQuery === true, `calls=${bare.calls} shouldQuery=${bare.shouldQuery} ${bare.error}`)
    }
  }
  console.log(`\n  ${prompts.length} user-invocable prompt commands: ${usage} answer bare, ${turns} run bare`)
  check('the dispatcher was exercised over the whole prompt roster', prompts.length === 19 && usage === 8 && turns === 11, `prompts=${prompts.length} usage=${usage} turns=${turns}`)
}

console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
