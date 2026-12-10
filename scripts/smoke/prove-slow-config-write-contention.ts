#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  const contentionHint = ' | fix: the user-scope write of mcp add and mcp remove is addMcpConfig and removeMcpConfig in src/integrations/mcp/serverConfigs.ts (the command is src/commands/mcp/addCommand.ts), which write through saveGlobalConfig in src/platform/config/globalConfig.ts; a lost or ghost registration means that write is not serialised across processes'
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}${cond ? '' : contentionHint}`)
  if (!cond) failures++
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

if (!existsSync(DIST)) {
  console.error('  [FAIL] dist/mercury.mjs missing — run bun run build.ts first')
  process.exit(1)
}

const HOME = mkdtempSync(join(tmpdir(), 'config-contention-'))

type Run = { rc: number; out: string }
const runMercury = (args: string[], onSaid?: (out: string) => void): Promise<Run> =>
  new Promise(resolve => {
    const child = spawn('node', [DIST, ...args], {
      env: { ...process.env, MERCURY_CONFIG_DIR: HOME },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', d => {
      out += String(d)
      onSaid?.(out)
    })
    child.stderr.on('data', d => (out += String(d)))
    child.on('close', rc => resolve({ rc: rc ?? -1, out }))
  })

type SavedConfig = { mcpServers?: Record<string, unknown>; projects?: Record<string, { mcpServers?: Record<string, unknown> }> }
const savedConfig = (): SavedConfig => {
  try {
    return JSON.parse(readFileSync(join(HOME, '.mercury.json'), 'utf8')) as SavedConfig
  } catch {
    return {}
  }
}
const registeredServers = (): string[] => Object.keys(savedConfig().mcpServers ?? {})
const registeredProjectServers = (): string[] => Object.values(savedConfig().projects ?? {}).flatMap(project => Object.keys(project.mcpServers ?? {}))

section('§1 SIXTEEN CONCURRENT ADDS')
{
  const runs = await Promise.all(
    Array.from({ length: 16 }, (_, i) => runMercury(['mcp', 'add', '--scope', 'user', `srv_${i + 1}`, '--', 'echo', `cmd_${i + 1}`])),
  )
  const successes = runs.filter(r => r.rc === 0 && /Added/i.test(r.out)).length
  const survivors = registeredServers().filter(name => name.startsWith('srv_')).length
  check('all sixteen adds report success', successes === 16, `successes=${successes}`)
  check(
    'every reported success is a REAL registration (FC-011: none silently lost)',
    survivors === 16,
    `survivors=${survivors}/16`,
  )
}

section('§2 THE REMOVE/ADD RACE')
{
  const raced = await Promise.all([
    runMercury(['mcp', 'remove', 'srv_1', '--scope', 'user']),
    runMercury(['mcp', 'remove', 'srv_2', '--scope', 'user']),
    runMercury(['mcp', 'remove', 'srv_3', '--scope', 'user']),
    runMercury(['mcp', 'add', '--scope', 'user', 'srv_17', '--', 'echo', 'cmd_17']),
    runMercury(['mcp', 'add', '--scope', 'user', 'srv_18', '--', 'echo', 'cmd_18']),
    runMercury(['mcp', 'add', '--scope', 'user', 'srv_19', '--', 'echo', 'cmd_19']),
  ])
  const after = new Set(registeredServers())
  const removedReported = raced.slice(0, 3).filter(r => r.rc === 0 && /Removed/i.test(r.out)).length
  const addedReported = raced.slice(3).filter(r => r.rc === 0 && /Added/i.test(r.out)).length
  check('the three removes report removed', removedReported === 3, `reported=${removedReported}`)
  check(
    'a reported remove IS removed (no ghost registrations)',
    !after.has('srv_1') && !after.has('srv_2') && !after.has('srv_3'),
    JSON.stringify([...after].filter(n => /^srv_[123]$/.test(n))),
  )
  check('the three raced adds report added', addedReported === 3, `reported=${addedReported}`)
  check(
    'a reported raced add IS registered',
    after.has('srv_17') && after.has('srv_18') && after.has('srv_19'),
    JSON.stringify([...after].filter(n => /^srv_1[789]$/.test(n))),
  )
}

section('§3 A LOCK LEFT BEHIND BY A MERCURY THAT WAS KILLED MID-WRITE')
{
  const orphanLock = join(HOME, '.mercury.json.lock')
  mkdirSync(orphanLock, { recursive: true })
  const res = await runMercury(['mcp', 'add', '--scope', 'user', 'srv_orphan', '--', 'echo', 'cmd_orphan'])
  check('the add after the left-behind lock reports added', res.rc === 0 && /Added/i.test(res.out), `rc=${res.rc} ${res.out.slice(-200)}`)
  check(
    'that reported add IS registered, and the left-behind lock is gone',
    registeredServers().includes('srv_orphan') && !existsSync(orphanLock),
    `registered=${registeredServers().includes('srv_orphan')} lockLeft=${existsSync(orphanLock)}`,
  )
}

section('§4 A LOCK ANOTHER MERCURY HOLDS FOR LONGER THAN THE SAVE WAITS')
{
  const heldLock = join(HOME, '.mercury.json.lock')
  mkdirSync(heldLock, { recursive: true })
  let taken = false
  let released = false
  const keepHeld = setInterval(() => {
    try {
      utimesSync(heldLock, new Date(), new Date())
    } catch {
      taken = true
    }
  }, 500)
  const letGo = (): void => {
    if (released) return
    released = true
    clearInterval(keepHeld)
    rmSync(heldLock, { recursive: true, force: true })
  }
  const answered = new Set<string>()
  const heldAdd = (scope: 'user' | 'local'): Promise<Run> =>
    runMercury(['mcp', 'add', '--scope', scope, `srv_held_${scope}`, '--', 'echo', `cmd_held_${scope}`], out => {
      if (/Added/i.test(out)) answered.add(scope)
      if (answered.size === 2) letGo()
    })
  const [user, local] = await Promise.all([heldAdd('user'), heldAdd('local')])
  const heldUntilBothAnswered = released && !taken
  letGo()
  check(
    'a user-scope and a local-scope add both answer while the other Mercury still holds the lock, and neither takes the lock from it',
    heldUntilBothAnswered && user.rc === 0 && local.rc === 0,
    `answered=${[...answered].join(',')} taken=${taken} rc=${user.rc},${local.rc} ${user.out.slice(-160)} ${local.out.slice(-160)}`,
  )
  check('the user-scope add IS registered once the holder lets go (the save is kept, not dropped)', registeredServers().includes('srv_held_user'), JSON.stringify(registeredServers().filter(name => name.startsWith('srv_held'))))
  check('the local-scope add IS registered once the holder lets go (the save is kept, not dropped)', registeredProjectServers().includes('srv_held_local'), JSON.stringify(registeredProjectServers()))
}

rmSync(HOME, { recursive: true, force: true })
if (failures > 0) {
  console.error(`\nprove-config-write-contention: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-config-write-contention: all green')
