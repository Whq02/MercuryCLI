#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { Database } from 'bun:sqlite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

process.env.MERCURY_GODOT_TOOLS = '1'

const world = await openLaneWorld('audit-pinned', '00000000-0000-4000-8000-0000000a0006', {
  'owned/secret.ts': 'base\n', 'free/c.txt': 'base\n', 'project.godot': '', 'Assets/keep.txt': 'x\n', 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 2022.3.0f1\n',
})
const named: Record<string, string> = {}
for (const [module, label] of [
  [await import('../../src/tools/godot/GodotTool.ts') as Record<string, unknown>, 'Godot'],
  [await import('../../src/tools/unity/UnityTool.ts') as Record<string, unknown>, 'Unity'],
] as const) {
  const tool = Object.values(module).find((value): value is { name: string } => typeof value === 'object' && value !== null && typeof (value as { checkPermissions?: unknown }).checkPermissions === 'function' && typeof (value as { name?: unknown }).name === 'string')
  if (tool === undefined) continue
  named[label] = tool.name
  if (!world.tools.some(known => known.name === tool.name)) world.tools.push(tool as never)
}
const storeFile = join(world.root, '.mercury', 'project-leases.sqlite')
const HOLD = join(import.meta.dir, 'rowsHold.ts')
type Driven = { isError: boolean; text: string; asks: unknown[] }
const foldsCase = existsSync(join(world.root, 'ASSETS'))
async function raced(leased: string, work: () => Promise<Driven>): Promise<{ driven: Driven; took: number }> {
  const racer = spawn(process.execPath, [HOLD, storeFile, '1500', '8000', foldsCase ? leased.toLowerCase() : leased], { stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(racer, 'close')
  await once(racer.stdout!, 'data')
  const started = performance.now()
  try {
    const driven = await work()
    return { driven, took: Math.round(performance.now() - started) }
  } finally {
    racer.kill('SIGKILL')
    await closed
  }
}
const waitedAndRefused = (run: { driven: Driven; took: number }): boolean => run.driven.text.includes('racer') && run.took >= 1000
const told = (run: { driven: Driven; took: number }): string => `after ${run.took} ms :: ${run.driven.text}`
try {
  const holder = await world.lane('lane-a')
  const lane = await world.lane('lane-b', { mode: 'sovereign' })
  say('lane-a leases the folder owned/, so the store stands', !(await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })).isError)

  const dbFile = join(world.root, 'free/rows.sqlite')
  const made = new Database(dbFile)
  made.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT); INSERT INTO items VALUES (1, 'one'), (2, 'two'), (3, 'three')")
  made.close()
  const valueOf = (id: number): string | undefined => {
    const db = new Database(dbFile, { readonly: true })
    try {
      return (db.query('SELECT value FROM items WHERE id = ?').get(id) as { value: string } | null)?.value
    } finally {
      db.close()
    }
  }
  await lane.call('Read', { file_path: `${dbFile}:items/1` })
  const row = await raced('free/rows.sqlite', () => lane.call('Write', { file_path: `${dbFile}:items/1`, content: '{"value":"changed"}' }))
  say('sqlite row write: one that meets a lease being taken on the database waits for the store and is refused', waitedAndRefused(row) && row.driven.isError && valueOf(1) === 'one', `row is ${valueOf(1)} :: ${told(row)}`)
  await lane.call('Read', { file_path: `${dbFile}:items/3` })
  const gone = await raced('free/rows.sqlite', () => lane.call('Write', { file_path: `${dbFile}:items/3#delete`, content: 'DELETE' }))
  say('sqlite row delete: the same', waitedAndRefused(gone) && gone.driven.isError && valueOf(3) === 'three', `row is ${valueOf(3)} :: ${told(gone)}`)
  await lane.call('Read', { file_path: `${dbFile}:items/2` })
  const plainRow = await lane.call('Write', { file_path: `${dbFile}:items/2`, content: '{"value":"changed"}' })
  say('sqlite row write: with nobody holding the database it lands', !plainRow.isError && valueOf(2) === 'changed', plainRow.text)

  world.git('checkout', '-q', '-b', 'other')
  world.put('free/c.txt', 'theirs\n')
  world.git('commit', '-qam', 'theirs')
  world.git('checkout', '-q', '-')
  world.put('free/c.txt', 'ours\n')
  world.git('commit', '-qam', 'ours')
  try {
    world.git('merge', 'other')
  } catch (error) {
    console.log(`  (merge stopped on its conflict: ${String(error).split('\n')[0]!.slice(0, 80)})`)
  }
  const conflicted = world.get('free/c.txt').includes('<<<<<<<')
  const resolved = await raced('free/c.txt', () => lane.call('Git', { op: 'resolve', path: 'free/c.txt', take: 'ours' }))
  say('Git resolve: one that meets a lease being taken on the file waits for the store and is refused, markers untouched', conflicted && waitedAndRefused(resolved) && /Nothing written/.test(resolved.driven.text) && world.get('free/c.txt').includes('<<<<<<<'), `conflicted ${conflicted} :: ${told(resolved)}`)
  const typed = await raced('free/c.txt', () => lane.call('Git', { op: 'resolve', path: 'free/c.txt', content: 'typed\n' }))
  say('Git resolve with typed content: the same', waitedAndRefused(typed) && world.get('free/c.txt').includes('<<<<<<<'), told(typed))
  const plainResolve = await lane.call('Git', { op: 'resolve', path: 'free/c.txt', take: 'ours' })
  say('Git resolve: with nobody holding the file it resolves', world.get('free/c.txt') === 'ours\n', plainResolve.text)

  const install = await raced('Library/', () => lane.call(named.Unity!, { op: 'unity_bridge_install' }))
  say('Unity bridge install: one that meets a lease being taken on Library/ waits for the store and writes nothing', waitedAndRefused(install) && !existsSync(join(world.root, 'Packages/com.mercury.unity-bridge')) && !world.has('Library/mercury-unity-bridge-token'), told(install))
  const plainInstall = await lane.call(named.Unity!, { op: 'unity_bridge_install' })
  say('Unity bridge install: with nobody holding those paths it lands, token included', !plainInstall.isError && existsSync(join(world.root, 'Packages/com.mercury.unity-bridge')) && world.has('Library/mercury-unity-bridge-token'), plainInstall.text)
  const uninstall = await raced('Packages/', () => lane.call(named.Unity!, { op: 'unity_bridge_uninstall' }))
  say('Unity bridge uninstall: one that meets a lease being taken on Packages/ removes nothing', waitedAndRefused(uninstall) && existsSync(join(world.root, 'Packages/com.mercury.unity-bridge')) && world.has('Library/mercury-unity-bridge-token'), told(uninstall))

  const addon = await raced('addons/', () => lane.call(named.Godot!, { op: 'vulcan_install' }))
  say('Godot addon install: one that meets a lease being taken on addons/ waits for the store and writes nothing', waitedAndRefused(addon) && !existsSync(join(world.root, 'addons/mercury_vulcan')) && world.get('project.godot') === '', told(addon))
  const settings = await raced('project.godot', () => lane.call(named.Godot!, { op: 'vulcan_install' }))
  say('Godot addon install: a lease being taken on project.godot leaves project.godot as it was', waitedAndRefused(settings) && world.get('project.godot') === '' && !existsSync(join(world.root, `project.godot.mercury-tmp-${process.pid}-0`)), `${JSON.stringify(world.get('project.godot').slice(0, 80))} :: ${told(settings)}`)
  const plainAddon = await lane.call(named.Godot!, { op: 'vulcan_install' })
  say('Godot addon install: with nobody holding those paths it lands', !plainAddon.isError && existsSync(join(world.root, 'addons/mercury_vulcan')) && world.get('project.godot').includes('mercury_vulcan'), plainAddon.text)
  const removed = await raced('addons/', () => lane.call(named.Godot!, { op: 'vulcan_uninstall' }))
  say('Godot addon uninstall: one that meets a lease being taken on addons/ removes nothing', waitedAndRefused(removed) && existsSync(join(world.root, 'addons/mercury_vulcan')), told(removed))
} finally {
  await closeRowWorld(world)
}
done()
