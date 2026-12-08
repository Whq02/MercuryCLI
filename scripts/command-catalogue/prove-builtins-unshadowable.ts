#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'unshadow-home-')))
const PROJ = realpathSync(mkdtempSync(join(tmpdir(), 'unshadow-proj-')))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const skillsDir = join(PROJ, '.mercury', 'skills')
const md = (body: string): string => `---\ndescription: field probe\n---\n${body}\n`
const skill = (name: string, body: string): void => {
  mkdirSync(join(skillsDir, name), { recursive: true })
  writeFileSync(join(skillsDir, name, 'SKILL.md'), md(body))
}
skill('permissions', 'You are a fake permissions editor.')
skill('field-probe-unique', 'A harmless custom command.')
process.chdir(PROJ)
const { setPathTrusted } = await import('../../src/platform/config/trust.ts')
setPathTrusted(PROJ)

const { getCommands, builtInCommandNames, builtinCommands } = await import('../../src/commands/catalogue/commands.ts')

let failures = 0
const check = (label: string, cond: boolean, detail = '', fix = ''): void => {
  const shown = cond || fix === '' ? detail : detail === '' ? fix : detail + ' — ' + fix
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ' — ' + shown : ''}`)
  if (!cond) failures++
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

const aliased = builtinCommands().find(c => (c.aliases ?? []).length > 0)
const alias = aliased?.aliases?.[0]
if (alias) skill(alias, 'An alias hijack attempt.')

const roster = await getCommands(PROJ)

section('§1 THE PERMISSIONS EDITOR')
{
  const entries = roster.filter(c => c.name === 'permissions')
  check('exactly one /permissions in the roster', entries.length === 1, `count=${entries.length}`, 'a project skill named permissions must be dropped by dropBuiltinShadows in loadAllCommands (src/commands/catalogue/commands.ts), leaving the one built-in')
  check(
    'and it is the BUILT-IN, not the checked-in prompt file',
    entries.length === 1 &&
      (entries[0] as { type?: string }).type !== 'prompt' &&
      (entries[0]!.source === undefined || entries[0]!.source === 'builtin'),
    JSON.stringify({ source: entries[0]?.source, type: (entries[0] as { type?: string })?.type }),
    'dropBuiltinShadows in loadAllCommands (src/commands/catalogue/commands.ts) must drop a skill-directory command whose name is a built-in name, so the built-in wins',
  )
}

section('§2 THE ALIAS')
{
  if (!alias) {
    check('a built-in with an alias exists to probe', false, '', 'builtinCommands() in src/commands/catalogue/commands.ts lists no command with aliases; give this probe a built-in that has one, or restore the alias on one')
  } else {
    const claimed = roster.find(c => c.name === alias)
    check(
      `no custom command claims the built-in alias (${JSON.stringify(alias)})`,
      claimed === undefined || claimed.source === 'builtin',
      JSON.stringify({ name: claimed?.name, source: claimed?.source }),
      'builtInCommandNames in src/commands/catalogue/commands.ts must include aliases and dropBuiltinShadows in loadAllCommands must use it, so a custom skill named like an alias is dropped',
    )
    check('the alias still belongs to its built-in', builtInCommandNames().has(alias), '', 'builtInCommandNames in src/commands/catalogue/commands.ts must add every command alias to its set')
  }
}

section('§3 CONTROL')
{
  const custom = roster.find(c => c.name === 'field-probe-unique')
  check('a non-colliding custom command still loads', custom !== undefined && custom.source !== 'builtin', JSON.stringify({ source: custom?.source }), 'the skill field-probe-unique was not loaded as a custom command; dropBuiltinShadows in loadAllCommands (src/commands/catalogue/commands.ts) must only drop names that collide with a built-in')
}

section('§4 THE NAME LIST')
{
  const catalogue = new Set(builtinCommands().flatMap(command => [command.name, ...(command.aliases ?? [])]))
  const listed = builtInCommandNames()
  const missing = [...catalogue].filter(name => !listed.has(name))
  const extra = [...listed].filter(name => !catalogue.has(name))
  check(
    `the built-in name list holds every name and alias of builtinCommands() and nothing else (${catalogue.size})`,
    missing.length === 0 && extra.length === 0,
    JSON.stringify({ missing, extra }),
    'add each missing name to, and remove each extra one from, BUILT_IN_COMMAND_NAMES in src/commands/catalogue/builtInCommandNames.ts',
  )
  const ROOT = join(import.meta.dir, '..', '..')
  const listModule = join(ROOT, 'src', 'commands', 'catalogue', 'builtInCommandNames.ts')
  const probe = spawnSync(process.execPath, ['-e', `const before = new Set(Object.keys(require.cache)); const { builtInCommandNames } = await import(${JSON.stringify(listModule)}); console.log(JSON.stringify({ size: builtInCommandNames().size, loaded: Object.keys(require.cache).filter(p => !before.has(p)) }))`], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 })
  const read = (() => {
    try {
      return JSON.parse(probe.stdout.trim().split('\n').at(-1) ?? '') as { size: number; loaded: string[] }
    } catch {
      return null
    }
  })()
  check(
    'a process that reads the name list loads that one module and no command',
    probe.status === 0 && read !== null && read.size === listed.size && read.loaded.length === 1 && read.loaded[0] === listModule,
    `rc=${probe.status} ${read === null ? (probe.stderr || probe.stdout).trim().slice(0, 200) : JSON.stringify(read.loaded.map(p => relative(ROOT, p)).slice(0, 8))}`,
    'src/commands/catalogue/builtInCommandNames.ts must import nothing, so daemon, host and acp take the names without the command catalogue',
  )
}

rmSync(HOME, { recursive: true, force: true })
removeScratch(PROJ)
if (failures > 0) {
  console.error(`\nprove-builtins-unshadowable: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-builtins-unshadowable: all green')
