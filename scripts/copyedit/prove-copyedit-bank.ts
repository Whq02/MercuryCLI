#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { oneSentence, reporter } from './fixtures/world.ts'

const { check, section, done } = reporter('change the Bank work in src/tools/copyedit/engines/local/files.ts')
const home = join(proofHome, 'home')
mkdirSync(home, { recursive: true })
const PROFILE = join(import.meta.dir, 'fixtures', 'profile.ts')
type Step = { op: string; row?: string }
const inProfile = (profile: string, steps: Step[]): unknown[] => {
  const config = join(proofHome, profile)
  mkdirSync(config, { recursive: true })
  const ran = spawnSync(process.execPath, [PROFILE, JSON.stringify(steps)], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: config, MERCURY_LOCAL_PROBE_TARGETS: 'none' } })
  const line = ran.stdout.split('\n').findLast(row => row.startsWith('RESULT '))
  if (ran.status !== 0 || line === undefined) throw new Error(`the profile run failed (${ran.status}): ${ran.stderr.slice(-1200)}${ran.stdout.slice(-400)}`)
  return JSON.parse(line.slice('RESULT '.length)) as unknown[]
}
const bank = join(home, 'mercury-model-bank')

section('the first profile downloads once, into the Bank, outside any profile')
const first = inProfile('profile-1', [{ op: 'bank' }, { op: 'state', row: 'a' }, { op: 'install', row: 'a' }, { op: 'state', row: 'a' }, { op: 'install', row: 'a' }])
check('with no Bank yet the file goes to ~/mercury-model-bank', first[0] === bank, String(first[0]))
check('the file is not there before', first[1] === 'absent', String(first[1]))
check('one download', JSON.stringify(first[2]) === JSON.stringify({ ok: true, downloads: 1 }), JSON.stringify(first[2]))
check('the file is ready after', first[3] === 'ready', String(first[3]))
check('picking it again downloads nothing', JSON.stringify(first[4]) === JSON.stringify({ ok: true, downloads: 0 }), JSON.stringify(first[4]))
check('the Bank holds the file under the repository\'s folder', existsSync(join(bank, 'fixture--humanizer', 'humanizer-a.gguf')))
check('the file is not inside the profile', !existsSync(join(proofHome, 'profile-1', 'fixture--humanizer')))

section('a second profile finds the banked file and downloads nothing')
const second = inProfile('profile-2', [{ op: 'bank' }, { op: 'state', row: 'a' }, { op: 'install', row: 'a' }])
check('the second profile finds the same Bank', second[0] === bank, String(second[0]))
check('the file is ready there with no download and no hashing', second[1] === 'ready', String(second[1]))
check('picking it downloads nothing', JSON.stringify(second[2]) === JSON.stringify({ ok: true, downloads: 0 }), JSON.stringify(second[2]))

section('a file already present with the right digest is adopted, never fetched')
const adopted = inProfile('profile-2', [{ op: 'place', row: 'b' }, { op: 'state', row: 'b' }, { op: 'install', row: 'b' }, { op: 'state', row: 'b' }, { op: 'sums', row: 'b' }, { op: 'state', row: 'a' }])
check('a file placed by hand is seen as present and unchecked', adopted[1] === 'unchecked', String(adopted[1]))
check('picking it adopts it: no download', JSON.stringify(adopted[2]) === JSON.stringify({ ok: true, downloads: 0 }), JSON.stringify(adopted[2]))
check('it is ready after', adopted[3] === 'ready', String(adopted[3]))
check('SHA256SUMS lists both files of the repository', String(adopted[4]).includes('humanizer-a.gguf') && String(adopted[4]).includes('humanizer-b.gguf'), String(adopted[4]))
check('the first file stays ready', adopted[5] === 'ready', String(adopted[5]))
const third = inProfile('profile-3', [{ op: 'state', row: 'b' }])
check('a third profile finds the adopted file ready', third[0] === 'ready', String(third[0]))

section('a file with the wrong digest is refused, not adopted and not overwritten')
const spoiled = inProfile('profile-3', [{ op: 'spoil', row: 'c' }, { op: 'state', row: 'c' }, { op: 'install', row: 'c' }, { op: 'state', row: 'c' }])
const refused = spoiled[2] as { ok: boolean; downloads: number; words?: string }
check('it is seen as present and unchecked', spoiled[1] === 'unchecked', String(spoiled[1]))
check('picking it refuses and downloads nothing', refused.ok === false && refused.downloads === 0, JSON.stringify(refused))
check('the refusal is one sentence that says what to do', oneSentence(refused.words ?? '') && /move|remove/i.test(refused.words ?? ''), refused.words)
check('it names the file', (refused.words ?? '').includes(join('fixture--light', 'gguf', 'light-c.gguf')), refused.words)
check('it is not ready after', spoiled[3] !== 'ready', String(spoiled[3]))

done('prove-copyedit-bank')
