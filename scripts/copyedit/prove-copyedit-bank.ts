#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { PYTHON3 } from '../lib/python3.ts'
import { CLOSED_ADDRESS, SEALED_ENV } from '../tensorfold/fixtures/world.ts'
import { oneSentence, reporter } from './fixtures/world.ts'

const { check, section, done } = reporter('change the Bank work in src/tools/copyedit/engines/local/files.ts')
const home = join(proofHome, 'home')
mkdirSync(home, { recursive: true })
const PROFILE = join(import.meta.dir, 'fixtures', 'profile.ts')
type Step = { op: string; row: string; caller?: string; in?: string; fail?: string; stop?: boolean; python?: string; banner?: boolean; pick?: { project: string; global?: string } }
type Place = { folder: string; state: string }
type Installed = { ok: boolean; downloads: number; said?: string[]; words?: string; env?: Record<string, string> }
const inProfile = (profile: string, steps: Step[], homeDir = home, extra: Record<string, string> = {}): unknown[] => {
  const config = join(proofHome, profile)
  mkdirSync(config, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  const ran = spawnSync(process.execPath, [PROFILE, JSON.stringify(steps)], { encoding: 'utf8', env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, MERCURY_CONFIG_DIR: config, MERCURY_LOCAL_PROBE_TARGETS: 'none', ...SEALED_ENV, PIP_INDEX_URL: CLOSED_ADDRESS, ...extra } })
  const line = ran.stdout.split('\n').findLast(row => row.startsWith('RESULT '))
  if (ran.status !== 0 || line === undefined) throw new Error(`the profile run failed (${ran.status}): ${ran.stderr.slice(-1200)}${ran.stdout.slice(-400)}`)
  return JSON.parse(line.slice('RESULT '.length)) as unknown[]
}
const bank = join(home, 'mercury-model-bank')
const fetched = (step: unknown, downloads: number): boolean => (step as Installed).ok === true && (step as Installed).downloads === downloads

section('the first profile downloads once, into the Bank, outside any profile')
const first = inProfile('profile-1', [{ op: 'where', row: 'a' }, { op: 'install', row: 'a' }, { op: 'where', row: 'a' }, { op: 'install', row: 'a' }])
check('with no Bank yet the file goes to ~/mercury-model-bank', (first[0] as Place).folder === bank, JSON.stringify(first[0]))
check('the file is not there before', (first[0] as Place).state === 'absent', JSON.stringify(first[0]))
check('one download', fetched(first[1], 1), JSON.stringify(first[1]))
check('the file is ready after', (first[2] as Place).state === 'ready', JSON.stringify(first[2]))
check('picking it again downloads nothing', fetched(first[3], 0), JSON.stringify(first[3]))
check('the Bank holds the file under the repository\'s folder', existsSync(join(bank, 'fixture--humanizer', 'humanizer-a.gguf')))
check('the file is not inside the profile', !existsSync(join(proofHome, 'profile-1', 'fixture--humanizer')))

section('a second profile finds the banked file, hashes it once and downloads nothing')
const hashed = (step: unknown): boolean => (step as Installed).said?.some(words => /hashing/.test(words)) === true
const second = inProfile('profile-2', [{ op: 'where', row: 'a' }, { op: 'install', row: 'a' }, { op: 'where', row: 'a' }, { op: 'install', row: 'a' }])
check('the second profile finds the same Bank', (second[0] as Place).folder === bank, JSON.stringify(second[0]))
check('the file is there and this profile has not checked it yet', (second[0] as Place).state === 'unchecked', JSON.stringify(second[0]))
check('picking it downloads nothing and hashes it once', fetched(second[1], 0) && hashed(second[1]), JSON.stringify(second[1]))
check('it is ready after', (second[2] as Place).state === 'ready', JSON.stringify(second[2]))
check('picking it again neither downloads nor hashes', fetched(second[3], 0) && !hashed(second[3]), JSON.stringify(second[3]))

section('a file already present with the right digest is adopted, never fetched')
const adopted = inProfile('profile-2', [{ op: 'place', row: 'b' }, { op: 'where', row: 'b' }, { op: 'install', row: 'b' }, { op: 'where', row: 'b' }, { op: 'sums', row: 'b' }, { op: 'where', row: 'a' }])
check('a file placed by hand is seen as present and unchecked', (adopted[1] as Place).state === 'unchecked', JSON.stringify(adopted[1]))
check('picking it adopts it: no download', fetched(adopted[2], 0), JSON.stringify(adopted[2]))
check('while it is hashed the progress says so', (adopted[2] as Installed).said?.some(words => /hashing/.test(words) && words.includes('humanizer-b.gguf')) === true, JSON.stringify(adopted[2]))
check('it is ready after', (adopted[3] as Place).state === 'ready', JSON.stringify(adopted[3]))
check('SHA256SUMS lists both files of the repository', String(adopted[4]).includes('humanizer-a.gguf') && String(adopted[4]).includes('humanizer-b.gguf'), String(adopted[4]))
check('the first file stays ready', (adopted[5] as Place).state === 'ready', JSON.stringify(adopted[5]))
const third = inProfile('profile-3', [{ op: 'where', row: 'b' }])
check('a third profile finds the adopted file and checks it before its first use', (third[0] as Place).state === 'unchecked', JSON.stringify(third[0]))

section('a file in another Bank folder of this machine is found there, not fetched into the first')
const elsewhere = inProfile('profile-3', [{ op: 'place', row: 'd', in: 'models' }, { op: 'where', row: 'd' }, { op: 'install', row: 'd' }, { op: 'where', row: 'd' }])
check('the file in ~/models is found', (elsewhere[1] as Place).folder === join(home, 'models') && (elsewhere[1] as Place).state === 'unchecked', JSON.stringify(elsewhere[1]))
check('picking it adopts it where it is: no download', fetched(elsewhere[2], 0), JSON.stringify(elsewhere[2]))
check('it is ready in ~/models', (elsewhere[3] as Place).folder === join(home, 'models') && (elsewhere[3] as Place).state === 'ready' && !existsSync(join(bank, 'fixture--humanizer', 'humanizer-d.gguf')), JSON.stringify(elsewhere[3]))
const fourth = inProfile('profile-4', [{ op: 'where', row: 'd' }, { op: 'where', row: 'a' }])
check('a fresh profile finds both Banks\' files, each to be checked once', (fourth[0] as Place).state === 'unchecked' && (fourth[0] as Place).folder === join(home, 'models') && (fourth[1] as Place).state === 'unchecked' && (fourth[1] as Place).folder === bank, JSON.stringify(fourth))

section('a file is taken without hashing only on this profile\'s own receipt')
const forged = inProfile('profile-6', [{ op: 'spoil', row: 'f', in: 'models' }, { op: 'forge', row: 'f', in: 'models' }, { op: 'where', row: 'f' }, { op: 'install', row: 'f' }, { op: 'where', row: 'f' }])
check('a file of the pinned size whose SHA256SUMS row was written by hand is not ready', (forged[2] as Place).state === 'unchecked', JSON.stringify(forged[2]))
check('picking it hashes it and refuses it: nothing is loaded and nothing downloaded', (forged[3] as Installed).ok === false && (forged[3] as Installed).downloads === 0 && /is not the one Copyedit expects/.test((forged[3] as Installed).words ?? ''), JSON.stringify(forged[3]))
check('it stays not ready', (forged[4] as Place).state !== 'ready', JSON.stringify(forged[4]))
const replaced = inProfile('profile-1', [{ op: 'where', row: 'a' }, { op: 'touch', row: 'a' }, { op: 'where', row: 'a' }])
check('a file this profile hashed is ready', (replaced[0] as Place).state === 'ready', JSON.stringify(replaced[0]))
check('once the file changes after that, it is checked again before its next use', (replaced[2] as Place).state === 'unchecked', JSON.stringify(replaced[2]))

section('a file with the wrong digest is refused, not adopted and not overwritten')
const spoiled = inProfile('profile-3', [{ op: 'spoil', row: 'c' }, { op: 'where', row: 'c' }, { op: 'install', row: 'c' }, { op: 'where', row: 'c' }])
const refused = spoiled[2] as Installed
check('it is seen as present and unchecked', (spoiled[1] as Place).state === 'unchecked', JSON.stringify(spoiled[1]))
check('picking it refuses and downloads nothing', refused.ok === false && refused.downloads === 0, JSON.stringify(refused))
check('the refusal is one sentence that says what to do', oneSentence(refused.words ?? '') && /move|remove/i.test(refused.words ?? ''), refused.words)
check('it names the file', (refused.words ?? '').includes(join('fixture--light', 'gguf', 'light-c.gguf')), refused.words)
check('it is not ready after', (spoiled[3] as Place).state !== 'ready', JSON.stringify(spoiled[3]))

section('a file the user placed at an engine\'s path is never deleted: another size or a link is refused, and nothing is downloaded over it')
const links = accountLinks(proofHome)
for (const [label, op, row] of [['a file of another size', 'short', 'd'], ['a link to the right file elsewhere', 'link', 'b']] as const) {
  if (op === 'link' && !links) {
    console.log(`  [SKIP] ${label}: ${LINK_PRIVILEGE}`)
    continue
  }
  const placed = inProfile(`profile-placed-${op}`, [{ op, row }, { op: 'where', row }, { op: 'install', row }, { op: 'kept', row }, { op: 'where', row }], join(proofHome, `home-placed-${op}`))
  const tried = placed[2] as Installed
  check(`${label} reads as in the Bank, never as not downloaded`, (placed[1] as Place).state === 'unchecked', JSON.stringify(placed[1]))
  check(`${label} is refused with the sentence that says to move it away, and no download runs`, !tried.ok && /move it away/.test(tried.words ?? '') && tried.downloads === 0, JSON.stringify(tried))
  const bytes = Buffer.from(`GGUF fixture weights for ${row}`).length
  check(`${label} is still there as it was`, JSON.stringify(placed[3]) === JSON.stringify(op === 'short' ? { link: false, bytes: bytes - 3 } : { link: true, bytes }), JSON.stringify(placed[3]))
}

section('a Bank folder of this machine that cannot be read is passed over')
const shut = join(proofHome, 'home-with-a-shut-folder')
mkdirSync(join(shut, 'mercury-model-bank'), { recursive: true })
mkdirSync(join(shut, 'models'), { recursive: true })
chmodSync(join(shut, 'models'), 0)
let passedBy: unknown[] = []
try {
  passedBy = inProfile('profile-9', [{ op: 'place', row: 'a' }, { op: 'where', row: 'a' }, { op: 'install', row: 'a' }, { op: 'where', row: 'a' }], shut)
} catch (error) {
  passedBy = [String(error)]
} finally {
  chmodSync(join(shut, 'models'), 0o755)
}
check('the file in the Bank is still found beside a folder that cannot be read', (passedBy[1] as Place | undefined)?.state === 'unchecked' && (passedBy[3] as Place | undefined)?.state === 'ready', JSON.stringify(passedBy).slice(0, 600))

section('a stopped download stops: Escape or the deadline ends the downloader\'s whole tree before the stop is answered and removes the part that pull made, and any pick removes every Copyedit file\'s parts nothing has written for a minute')
{
  type Held = { started: boolean; words: string; hfGone: boolean; sleepGone: boolean; parts: string[] }
  const stopped = inProfile('profile-real-stop', [{ op: 'realstop', row: 'e' }], join(proofHome, 'home-real-stop'))[0] as Held
  check('when Escape is answered, the downloader and the process it started have ended, not only its shell', stopped.started && stopped.hfGone && stopped.sleepGone && /Stopped/.test(stopped.words), JSON.stringify(stopped))
  check('and the part the stopped pull made is gone, so Escape then Enter finds none', stopped.started && stopped.parts.length === 0, JSON.stringify(stopped))
  const late = inProfile('profile-real-deadline', [{ op: 'realdeadline', row: 'e' }], join(proofHome, 'home-real-deadline'))[0] as Held
  check('at the runner\'s deadline the same: the tree has ended when the failure is answered, and the part that pull made is gone', late.started && late.hfGone && late.sleepGone && /timed out/.test(late.words) && late.parts.length === 0, JSON.stringify(late))
  const hung = inProfile('profile-hung-stop', [{ op: 'hungstop', row: 'e' }], join(proofHome, 'home-hung-stop'))[0] as { started: boolean; words: string; answeredMs: number }
  check('a tree end that never returns still lets the stop be answered within two seconds and a little', hung.started && /Stopped/.test(hung.words) && hung.answeredMs < 3_000, `${JSON.stringify(hung)} — the wait for the tree's end is in hostRunner.run, src/models/hosting/ssh.ts`)
  type Pulled = { started: boolean; words: string; parts: string[] }
  for (const caller of ['localsetup', 'llmhost']) {
    const pulled = inProfile(`profile-pull-${caller}`, [{ op: 'pullstop', row: 'e', caller }], join(proofHome, `home-pull-${caller}`))[0] as Pulled
    check(`a stop of the ${caller === 'localsetup' ? '/localsetup' : '/llmhost worker\'s'} Bank pull leaves no part of it: the pull lists its own parts at the stop and removes them once the tree has ended`, pulled.started && /Stopped/.test(pulled.words) && pulled.parts.length === 0, `${JSON.stringify(pulled)} — the part handling is in pullIntoBank, src/models/hosting/bankPull.ts`)
  }
  const two = inProfile('profile-two-sessions', [{ op: 'twosession', row: 'e' }], join(proofHome, 'home-two-sessions'))[0] as Pulled
  check('a part another session makes after the stop, as its downloader takes the lock, is never removed by the stop; the stopped pull\'s own part is', two.started && /Stopped/.test(two.words) && two.parts.length === 1 && two.parts[0]!.includes('.bbbbbbbb.'), `${JSON.stringify(two)} — the part handling is in pullIntoBank, src/models/hosting/bankPull.ts`)
  const reused = inProfile('profile-reused-pid', [{ op: 'reused', row: 'e' }], join(proofHome, 'home-reused-pid'))[0] as { started: boolean; exited: boolean; words: string; walked: boolean; victimAlive: boolean }
  check('Escape after the downloader\'s shell has exited, while a process it started still holds its output, signals nothing: a process under the shell\'s old pid, as if that pid were reused, is left alone', reused.started && reused.exited && /Stopped/.test(reused.words) && !reused.walked && reused.victimAlive, `${JSON.stringify(reused)} — the stop is in hostRunner.run, src/models/hosting/ssh.ts`)
}
const stopping = inProfile('profile-10', [{ op: 'install', row: 'e', stop: true }, { op: 'parts', row: 'e' }, { op: 'leftover', row: 'e' }, { op: 'install', row: 'e' }, { op: 'parts', row: 'e' }, { op: 'where', row: 'e' }, { op: 'aged', row: 'e' }, { op: 'install', row: 'e' }, { op: 'parts', row: 'e' }], join(proofHome, 'home-stopped'))
const named = (step: unknown, stamp: string): boolean => (step as string[]).some(name => name.includes(`.${stamp}.`))
check('right after Escape no part of the stopped pull is left', (stopping[1] as string[]).length === 0, JSON.stringify(stopping[1]))
check('at the next pick the parts nothing has written for a minute are removed, this file\'s and another Copyedit file\'s; one written within the minute stays', named(stopping[4], 'cafebabe') && !named(stopping[4], 'deadbeef') && !named(stopping[4], 'feedface'), JSON.stringify(stopping[4]))
check('the next pick downloads the file whole', (stopping[3] as Installed).ok === true && (stopping[5] as Place).state === 'ready', JSON.stringify([stopping[3], stopping[5]]))
check('a pick of a file that is ready removes such parts too, its own and another file\'s', named(stopping[6], 'agedself') && named(stopping[6], 'agedother') && fetched(stopping[7], 0) && !named(stopping[8], 'agedself') && !named(stopping[8], 'agedother') && named(stopping[8], 'cafebabe'), JSON.stringify([stopping[6], stopping[7], stopping[8]]))
const counted = inProfile('profile-counted', [{ op: 'counted', row: 'f' }], join(proofHome, 'home-counted'))[0] as { words: string; said: string[]; own: string }
const ticks = counted.said.filter(line => line.startsWith('downloading'))
check('the progress counts this file\'s part alone, not another file\'s 2 GB part beside it', counted.words === '' && ticks.length > 0 && ticks.every(line => line === counted.own), JSON.stringify(counted))
const roomy = inProfile('profile-room-after-parts', [{ op: 'room', row: 'k' }], join(proofHome, 'home-room-after-parts'))[0] as string
check('the room on the disk is measured after the stale parts are removed, so a leftover part does not refuse a download that fits', !/free some space/.test(roomy), roomy)

section('/localsetup and /llmhost do not offer a Copyedit file as a model')
const listed = inProfile('profile-11', [{ op: 'place', row: 'h' }, { op: 'install', row: 'h' }, { op: 'where', row: 'h' }, { op: 'localsetup', row: 'h' }, { op: 'llmhost', row: 'h' }], join(proofHome, 'home-localsetup'))
const road = listed[3] as { offered: string[]; ending: string }
check('the Copyedit file is ready in the Bank', (listed[2] as Place).state === 'ready', JSON.stringify(listed[2]))
check('the GGUF road\'s Bank list leaves it out', !road.offered.some(tag => tag.includes('jialinyyzz/humanizer')) && /No GGUF models in the Bank/.test(road.ending), JSON.stringify(road))

check('/llmhost\'s list of models to host leaves it out too', !(listed[4] as string[]).includes('jialinyyzz/humanizer'), JSON.stringify(listed[4]))

section('a download of this public repository sends no Hugging Face token')
const tokenless = inProfile('profile-8', [{ op: 'install', row: 'e' }], join(proofHome, 'home-with-a-token'), { HF_TOKEN: 'hf_proof_token_not_real' })[0] as Installed
check('with a Hugging Face token set, the download is handed none', tokenless.ok === true && tokenless.downloads === 1 && !Object.keys(tokenless.env ?? {}).includes('HF_TOKEN'), JSON.stringify(tokenless.env))

section('the real downloader runs with Hugging Face\'s implicit token off, even with the user\'s own token in the shell')
{
  const real = inProfile('profile-real-child', [{ op: 'realinstall', row: 'e' }], join(proofHome, 'home-real-child'), { HF_TOKEN: 'hf_users_own_token_in_the_shell' })[0] as { words: string; implicitTokenOff: string | null; sealed: Record<string, string | null>; state: string }
  check('the downloader\'s own environment holds HF_HUB_DISABLE_IMPLICIT_TOKEN=1', real.implicitTokenOff === '1', JSON.stringify(real))
  check('the profile run is sealed from the network: the real downloader finds Hugging Face, every proxy and the package index at a closed address', Object.values(real.sealed).every(value => value === CLOSED_ADDRESS), `${JSON.stringify(real.sealed)} — the seal is inProfile in scripts/copyedit/prove-copyedit-bank.ts`)
  check('and the download it ran is in the Bank and checked', real.words === '' && real.state === 'ready', JSON.stringify(real))
}

section('a download started in a project folder takes nothing of that folder for Python\'s own: a venv.py or a runpy.py there never runs')
if (spawnSync(PYTHON3, ['-I', '-c', 'import venv'], { cwd: proofHome, stdio: 'ignore' }).status !== 0) console.log(`  [SKIP] no ${PYTHON3} with venv on this machine`)
else {
  const clt = '/Library/Developer/CommandLineTools/usr/bin/python3'
  const pythons = [undefined, ...(process.platform === 'darwin' && existsSync(clt) ? [clt] : [])]
  for (const caller of process.platform === 'win32' ? ['copyedit'] : ['copyedit', 'box']) {
    for (const python of pythons) {
      const name = `${caller}-${python === undefined ? 'path' : 'clt'}`
      const planted = inProfile(`profile-planted-${name}`, [{ op: 'planted', row: 'e', caller, ...(python === undefined ? {} : { python }) }], join(proofHome, `home-planted-${name}`), { PIP_NO_INDEX: '1' })[0] as { ran: string[]; made: boolean; words: string }
      check(`${caller === 'box' ? '/llmhost\'s download on this computer' : 'Copyedit\'s download, the Bank pull of /localsetup and /llmhost'} with ${python ?? `the ${PYTHON3} on the PATH`}: no module of the project ran, and Python's own venv made Mercury's folder`, planted.ran.length === 0 && planted.made, `${JSON.stringify(planted)} — start Python with -I in Mercury's own folder: ${caller === 'box' ? 'startBoxEngine in src/models/hosting/boxEngine.ts' : 'bankDownloadScript in src/models/hosting/bank.ts'}`)
    }
  }
}

section('a download builds its Python folder with the interpreter the session\'s folder picks, as a version manager reads that folder, and still takes nothing of that folder for Python\'s own')
if (process.platform === 'win32' || spawnSync(PYTHON3, ['-I', '-c', 'import venv'], { cwd: proofHome, stdio: 'ignore' }).status !== 0) console.log(`  [SKIP] ${process.platform === 'win32' ? 'the stand-in version manager is a POSIX shell script; the Windows string follows the same rule' : `no ${PYTHON3} with venv on this machine`}`)
else {
  const asked = (python: string, code: string): string => spawnSync(python, ['-I', '-c', code], { cwd: proofHome, encoding: 'utf8' }).stdout.trim()
  const versions = new Map<string, string>()
  const version = (python: string): string => versions.get(python) ?? versions.set(python, asked(python, 'import platform; print(platform.python_version())')).get(python)!
  const onPath = asked(PYTHON3, 'import sys; print(sys.executable)')
  const clt = '/Library/Developer/CommandLineTools/usr/bin/python3'
  const legs: Array<{ name: string; pick: { project: string; global?: string }; words: string }> = [{ name: 'alone', pick: { project: onPath }, words: `a project that pins its Python (${version(onPath)}) where nothing else is picked` }]
  if (process.platform === 'darwin' && existsSync(clt) && version(clt) !== version(onPath)) legs.push({ name: 'global', pick: { project: clt, global: onPath }, words: `a project that pins ${version(clt)} beside a global pick of ${version(onPath)}` })
  for (const caller of ['copyedit', 'box']) {
    for (const leg of legs) {
      const picked = inProfile(`profile-picked-${caller}-${leg.name}`, [{ op: 'planted', row: 'e', caller, pick: leg.pick }], join(proofHome, `home-picked-${caller}-${leg.name}`), { PIP_NO_INDEX: '1' })[0] as { ran: string[]; made: boolean; version: string | null; words: string }
      check(`${caller === 'box' ? '/llmhost\'s download on this computer' : 'Copyedit\'s download, the Bank pull of /localsetup and /llmhost'} in ${leg.words}: the project's Python builds Mercury's folder, and no module of the project ran`, picked.made && picked.version === version(leg.pick.project) && picked.ran.length === 0, `${JSON.stringify(picked)} — resolve the interpreter in the session's folder with -I, then run it with -I -m venv in Mercury's own folder: ${caller === 'box' ? 'startBoxEngine in src/models/hosting/boxEngine.ts' : 'bankDownloadScript in src/models/hosting/bank.ts'}`)
    }
    const bannered = inProfile(`profile-bannered-${caller}`, [{ op: 'planted', row: 'e', caller, python: onPath, banner: true }], join(proofHome, `home-bannered-${caller}`), { PIP_NO_INDEX: '1' })[0] as { ran: string[]; made: boolean; version: string | null; words: string }
    check(`${caller === 'box' ? '/llmhost\'s download on this computer' : 'Copyedit\'s download, the Bank pull of /localsetup and /llmhost'} with a python3 that prints a line of its own before it starts: that Python still builds Mercury's folder, and no module of the project ran`, bannered.made && bannered.version === version(onPath) && bannered.ran.length === 0, `${JSON.stringify(bannered)} — take the last line the interpreter prints, and fall back when it is not a program: hfVenvSteps in src/models/hosting/bank.ts`)
  }
}

section('the first download checks the room on the disk before the Bank folder exists')
const roomless = inProfile('profile-7', [{ op: 'where', row: 'g' }, { op: 'install', row: 'g' }], join(proofHome, 'home-with-no-bank'))
check('with no Bank folder yet the download would make ~/mercury-model-bank', (roomless[0] as Place).folder === join(proofHome, 'home-with-no-bank', 'mercury-model-bank') && (roomless[0] as Place).state === 'absent', JSON.stringify(roomless[0]))
check('a file larger than the room on that disk is refused before anything is downloaded', (roomless[1] as Installed).ok === false && (roomless[1] as Installed).downloads === 0 && /free some space/.test((roomless[1] as Installed).words ?? ''), JSON.stringify(roomless[1]))

section('a download that cannot run says what to do')
const noPython = inProfile('profile-4', [{ op: 'install', row: 'e', fail: 'sh: python3: command not found' }])[0] as Installed
check('with no Python the sentence says to install it', noPython.ok === false && oneSentence(noPython.words ?? '') && /Python 3/.test(noPython.words ?? '') && /install/i.test(noPython.words ?? ''), noPython.words)
const offline = inProfile('profile-4', [{ op: 'install', row: 'e', fail: 'Traceback\nhttpx.ConnectError: [Errno 8] nodename nor servname provided, or not known' }, { op: 'where', row: 'e' }])
const cut = offline[0] as Installed
check('with no connection the sentence carries the reason and says the pick resumes it', cut.ok === false && oneSentence(cut.words ?? '') && /ConnectError/.test(cut.words ?? '') && /again/.test(cut.words ?? ''), cut.words)
check('the file is still not there', (offline[1] as Place).state === 'absent', JSON.stringify(offline[1]))

section('a Windows download whose script fails says the script\'s own words, and a failed venv stops it before pip')
if (process.platform !== 'win32') console.log('  [SKIP] the download script is PowerShell only on Windows')
else {
  type Failed = { words: string; ran: string[]; state: string }
  const pipFailed = inProfile('profile-pip-fails', [{ op: 'pipfail', row: 'e' }], join(proofHome, 'home-pip-fails'))[0] as Failed
  check('when pip fails, the sentence carries the script\'s own words and no PowerShell error record', pipFailed.words.includes('(pip install failed)') && !pipFailed.words.includes('<Objs') && !pipFailed.words.includes('CLIXML'), `${pipFailed.words} — PowerShell's error record is read in hostRunner.run, src/models/hosting/ssh.ts`)
  const venvFailed = inProfile('profile-venv-fails', [{ op: 'venvfail', row: 'e' }], join(proofHome, 'home-venv-fails'))[0] as Failed
  check('when python -I -m venv fails, the script stops there: pip never starts, and the sentence says the venv failed', venvFailed.ran.includes('python') && !venvFailed.ran.includes('pip') && venvFailed.words.includes('python -m venv failed'), `${JSON.stringify(venvFailed)} — the Windows script is bankDownloadScript in src/models/hosting/bank.ts`)
}

section('the Bank\'s drive is not connected: a download goes to the home folder and the Bank is not re-pointed')
const unplugged = join(home, 'unplugged', 'mercury-model-bank')
const away = inProfile('profile-5', [{ op: 'remember', row: 'e', in: join('unplugged', 'mercury-model-bank') }, { op: 'disconnected', row: 'e' }, { op: 'where', row: 'e' }, { op: 'install', row: 'e' }, { op: 'registry', row: 'e' }, { op: 'where', row: 'e' }])
check('the profile\'s Bank folder is read as not connected', away[1] === unplugged, JSON.stringify(away[1]))
check('the download would go to ~/mercury-model-bank', (away[2] as Place).folder === bank && (away[2] as Place).state === 'absent', JSON.stringify(away[2]))
check('it is downloaded there once', fetched(away[3], 1) && (away[5] as Place).folder === bank && (away[5] as Place).state === 'ready', JSON.stringify([away[3], away[5]]))
check('the profile still names its own Bank folder: nothing re-pointed it', away[4] === unplugged, JSON.stringify(away[4]))
const connected = inProfile('profile-1', [{ op: 'disconnected', row: 'a' }])
check('a profile whose Bank is there reads none as disconnected', connected[0] === null, JSON.stringify(connected[0]))

done('prove-copyedit-bank')
