#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const home = mkdtempSync(join(tmpdir(), 'bundled-roster-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.HOME = home
process.env.USERPROFILE = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { getInstalledFile } = await import('../../src/integrations/extensions/paths.ts')
const { computeRoster } = await import('../../src/integrations/extensions/roster.ts')
const file = getInstalledFile()
const roster = () => computeRoster({ cwd: home, sessionPaths: [] }).entries.filter(entry => entry.home === 'bundled')
let failures = 0
function check(label: string, ok: boolean): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}`)
}
try {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'incomplete')
  const unreadable = computeRoster({ cwd: home, sessionPaths: [] })
  const invalid = unreadable.entries.filter(entry => entry.home === 'bundled')
  check('an unreadable record says shipped extensions stay off and how to restore them', unreadable.problems.some(line => line.includes('installed.json') && line.includes('shipped extensions are off until you repair or remove the file')))
  check('an unreadable installed file grants no new bundled approval', invalid.length > 0 && invalid.every(entry => !entry.approved) && readFileSync(file, 'utf8') === 'incomplete')
  rmSync(file)
  const { readRosterInstalled } = await import('../../src/integrations/extensions/records.ts')
  const { withBundledApprovals } = await import('../../src/integrations/extensions/install.ts')
  const { bundledRoster } = await import('../../src/integrations/extensions/bundled/index.ts')
  const { durableAtomicPublishSync } = await import('../../src/platform/substrate/durablePublish.ts')
  const defs = bundledRoster()
  let writes = 0
  const sync = () => readRosterInstalled(current => withBundledApprovals(current, defs, 'test'), (path, text) => {
    writes++
    durableAtomicPublishSync(path, text)
  })
  const fresh = sync()
  if (!fresh.ok) throw new Error(fresh.error)
  check('all shipped approvals publish together exactly once', writes === 1 && Object.keys(fresh.data).length === defs.length)
  const same = sync()
  check('no new publish when the complete map is current', same.ok && writes === 1)
  const first = roster()
  check('a new home records all available bundled approvals', first.length > 1 && first.every(entry => entry.approved))
  const [id, other] = Object.keys(fresh.data)
  const old = fresh.data[id!]!
  const switches = { ...old.switches, hooks: false }
  const external = { ...old, name: 'external', label: 'fixture' }
  if (!same.ok) throw new Error(same.error)
  const edited = { ...same.data, [id!]: { ...old, switches, contributionsHash: 'prior' }, 'external@fixture': external }
  const stored = JSON.stringify(edited)
  writeFileSync(file, stored)
  process.env.MERCURY_FAULT_INJECT = 'rename@installed.json:throw'
  const failed = computeRoster({ cwd: home, sessionPaths: [] })
  delete process.env.MERCURY_FAULT_INJECT
  check('a failed write names the affected extensions and when they can run', failed.problems.some(line => line.includes('installed.json') && line.includes('shipped extensions needing approval are off until Mercury can update the file')))
  check('a failed publication is reported and grants no new approval', failed.problems.some(p => p.includes('installed.json')) && failed.entries.some(e => e.id === id && !e.approved) && readFileSync(file, 'utf8') === stored)
  check('the existing unrelated approvals still stand on failure', failed.entries.some(e => e.id === other && e.approved) && failed.entries.some(e => e.id === 'external@fixture'))
  const changed = sync()
  if (!changed.ok) throw new Error(changed.error)
  const updated = changed.data[id!]!
  check('a mixed map changes only the outdated record, in one more publish', writes === 2 && updated.contributionsHash === old.contributionsHash && updated.bundledNote === 'updated with Mercury test' && updated.installedAt === old.installedAt && updated.switches.hooks === false && JSON.stringify(changed.data[other!]) === JSON.stringify(same.data[other!]) && changed.data['external@fixture']?.contentHash === external.contentHash)
} finally {
  delete process.env.MERCURY_FAULT_INJECT
  rmSync(home, { recursive: true, force: true })
}
process.exitCode = failures === 0 ? 0 : 1
