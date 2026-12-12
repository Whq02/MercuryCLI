#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { atATime } from '../lib/atATime.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureDriverOrExit, noteProofSkip } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { hostLauncher } from '../lib/hostLauncher.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'
import { shellTreeChain, shellTreeWords, windowsProcessesNamingUntil } from '../lib/toolShellTree.ts'
import { driveKept, place, type Kept, type KeptSend, type Place } from '../lib/windowDrive.ts'

const driver = captureDriverOrExit()
const HINT = 'SetupScreenHost in src/boot/setupScreens.tsx takes the exit chord for every start card and gives it an exit that shuts Mercury down; a card that calls useExitChord under it hands its own leave up and draws the notice in its own place, and the host draws it under a card that does not (useExitChordHold in src/screen/keys/useExitChord.ts)'
const AGAIN = { c: 'press ctrl+c again to close Mercury', d: 'press ctrl+d again to close Mercury' }
const KEY = { c: '\x03', d: '\x04' }
const UNSEEN_KEY = 'proof-key-start-card-not-a-real-key-9d4c1e7a2b6f'
const TRUST_LEFT = 'Setup stopped. Run mercury again to finish.'
const STABLE_CHAIN = ['mercury.exe', 'mercury.exe', 'node.exe']
const STABLE_HINT = 'the launcher that stands in %LOCALAPPDATA%\\Mercury\\bin follows current.txt to the version’s own launcher and waits for it (follow_current_version in native/windows-launcher/src/windows.rs), and neither leaves on Ctrl+C or Ctrl+Break before its child has (control, there)'
type Send = KeptSend
type Drive = Kept

const tail = (text: string): string => text.split('\n').filter(Boolean).slice(-5).join(' / ')

type Check = (label: string, ok: boolean, detail?: string) => void

const chord = (cardText: string, key: 'c' | 'd'): Send[] => [
  { awaitText: cardText, requireAwait: true, awaitSettleTicks: 4, data: KEY[key], mark: 'card' },
  { awaitText: AGAIN[key], awaitSettleTicks: 1, afterPrevTicks: 8, data: '', mark: 'after-first' },
  { afterPrevTicks: 1, data: KEY[key], mark: 'second' },
]

const driveAt = (at: Place, name: string, sends: Send[], opts: { argv?: string[]; env?: Record<string, string>; hostProfile?: string; command?: string } = {}): Promise<Drive> => driveKept(at, name, sends, { ...opts, total: 200, budgetMs: 90_000 })

const chordAt = (at: Place, name: string, cardText: string, key: 'c' | 'd', opts: { argv?: string[]; env?: Record<string, string>; hostProfile?: string; command?: string } = {}): Promise<Drive> =>
  driveAt(at, name, chord(cardText, key), opts)

function leaves(check: Check, run: Drive, card: string, cardText: string, key: 'c' | 'd', hint: string): void {
  check(`${card} is on the screen`, run.frame('card').includes(cardText), `engine ${run.code}: ${run.text.slice(-300)} · screen: ${tail(run.frame())}`)
  check(`after one ctrl+${key} it reads "${AGAIN[key]}"`, run.frame('after-first').includes(AGAIN[key]), `${tail(run.frame('after-first'))} — ${hint}`)
  check(`after the second ctrl+${key} Mercury has ended`, run.endReason === 'eof', `endReason ${run.endReason} — ${hint}`)
}

const SECTIONS_AT_ONCE = 3
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'start-cards-exit-chord-')))
const SECTIONS: Array<{ title: string; drive: (check: Check) => Promise<void> }> = [
  {
    title: '§1 the terminal check card',
    async drive(check) {
      if (driver.kind === 'windows-conpty') {
        const at = place(SCRATCH, 'terminal', false)
        const cardText = 'This window cannot show Mercury the way it is designed'
        const run = await chordAt(at, 'terminal', cardText, 'c', { hostProfile: 'none', env: { TERM_PROGRAM: 'mintty' } })
        leaves(check, run, 'the terminal check card', cardText, 'c', HINT)
      } else {
        noteProofSkip('start-cards-exit-chord-drive (§1 the terminal check card)', `the leg names a window the profile refuses through the ConPTY engine's hostProfile, and this host captures through ${driver.kind}`)
      }
    },
  },
  {
    title: '§2 the sovereign mode card',
    async drive(check) {
      const at = place(SCRATCH, 'sovereign')
      const cardText = 'Mercury running in Sovereign Mode'
      const run = await chordAt(at, 'sovereign', cardText, 'c', { argv: ['--sovereign'] })
      leaves(check, run, 'the sovereign mode card', cardText, 'c', HINT)
      const settings = join(at.home, 'settings.json')
      const written = existsSync(settings) ? readFileSync(settings, 'utf8') : ''
      check('sovereign mode was not accepted on the way out', !written.includes('sovereignConsentSeen'), written.slice(0, 300))
    },
  },
  {
    title: '§3 the API key card',
    async drive(check) {
      const at = place(SCRATCH, 'api-key')
      const cardText = 'An Anthropic API key is set in your environment'
      const run = await chordAt(at, 'api-key', cardText, 'c', { env: { ANTHROPIC_API_KEY: UNSEEN_KEY } })
      leaves(check, run, 'the API key card', cardText, 'c', HINT)
      const config = readFileSync(join(at.home, '.mercury.json'), 'utf8')
      check('no answer about the key was recorded on the way out', !config.includes(UNSEEN_KEY.slice(-20)), config.slice(0, 300))
    },
  },
  {
    title: '§4 the project settings card',
    async drive(check) {
      const at = place(SCRATCH, 'project-settings')
      const settings = join(at.work, '.mercury', 'settings.json')
      mkdirSync(dirname(settings), { recursive: true })
      writeFileSync(settings, '{}\n')
      const sealed = await chordAt(at, 'sealed', 'New Session', 'c')
      check('a first start seals the project settings and reaches the launcher', sealed.frame('card').includes('New Session') && sealed.endReason === 'eof', `engine ${sealed.code}: ${sealed.text.slice(-300)} · screen: ${tail(sealed.frame())}`)
      writeFileSync(settings, JSON.stringify({ environment: { values: { START_CARD_PROOF: '1' } } }))
      const cardText = 'Project settings changed'
      const run = await chordAt(at, 'changed', cardText, 'c')
      leaves(check, run, 'the project settings card', cardText, 'c', `${HINT}`)
    },
  },
  {
    title: '§5 the settings warning card, built on Dialog',
    async drive(check) {
      for (const key of ['c', 'd'] as const) {
        const at = place(SCRATCH, `settings-warning-${key}`)
        mkdirSync(join(at.work, '.mercury'), { recursive: true })
        writeFileSync(join(at.work, '.mercury', 'settings.json'), JSON.stringify({ notAMercurySetting: true }))
        const cardText = 'Settings Warning'
        const run = await chordAt(at, `settings-warning-${key}`, cardText, key)
        leaves(check, run, 'the settings warning card', cardText, key, HINT)
      }
    },
  },
  {
    title: '§6 the first-run theme card, which gives its own leave and draws the notice in its own footer',
    async drive(check) {
      const first = place(SCRATCH, 'first-run', false)
      leaves(check, await chordAt(first, 'first-run', 'Choose your theme', 'c'), 'the first-run theme card', 'Choose your theme', 'c', HINT)
    },
  },
  {
    title: '§7 the workspace trust card: ctrl+c twice, esc and "No, exit" leave it the same way',
    async drive(check) {
      const cardText = 'Trust this folder?'
      const ways: Array<{ name: string; sends: Send[] }> = [
        { name: 'ctrl+c twice', sends: chord(cardText, 'c') },
        { name: 'esc', sends: [{ awaitText: cardText, requireAwait: true, awaitSettleTicks: 4, data: '\x1b', mark: 'card' }] },
        { name: 'No, exit', sends: [{ awaitText: cardText, requireAwait: true, awaitSettleTicks: 4, data: '\x1b[B', mark: 'card' }, { afterPrevTicks: 2, data: '\r' }] },
      ]
      const left: string[] = []
      for (const [index, way] of ways.entries()) {
        const at = place(SCRATCH, `trust-${index}`, false)
        seedFirstRun(at.home, [])
        const run = await driveAt(at, 'trust', way.sends)
        check(`${way.name}: the trust card is on the screen and Mercury ends`, run.frame('card').includes(cardText) && run.endReason === 'eof', `engine ${run.code}: ${run.text.slice(-300)} · endReason ${run.endReason} · screen: ${tail(run.frame())} — ${HINT}`)
        check(`${way.name}: it leaves with "${TRUST_LEFT}"`, run.frame().includes(TRUST_LEFT), `${tail(run.frame())} — ${HINT}`)
        left.push(run.exit)
      }
      check(`the three ways end with one exit code (${left.join(', ')})`, left.every(code => code === left[0] && /^\d+$/.test(code)), `${ways.map((way, index) => `${way.name}: ${left[index]}`).join(' · ')} — ${HINT}`)
    },
  },
  {
    title: '§8 the first-run theme card, started through the stable command of a Windows install',
    async drive(check) {
      const proof = 'start-cards-exit-chord-drive (§8 the stable command)'
      if (process.platform !== 'win32') {
        noteProofSkip(proof, 'the hop under proof is Windows’ own: there the stable mercury.exe starts the version’s launcher and that starts node, and both launchers wait under the keys. On macOS and Linux the launcher becomes node (native/windows-launcher/src/unix.rs ends in exec), so no process stands between the shell and Mercury; scripts/headless/prove-slow-launcher-signal.ts and scripts/ui/prove-slow-launcher-job-control.ts drive that launcher there')
        return
      }
      const launcher = hostLauncher()
      if (launcher.state !== 'built') {
        noteProofSkip(proof, launcher.skip)
        return
      }
      const dir = join(SCRATCH, 'stable')
      const staged = stageInstall('release', join(dir, 'profile'), dirname(builtDist()))
      const at = { dir, home: staged.home, work: join(dir, 'work') }
      mkdirSync(at.work, { recursive: true })
      const cardText = 'Choose your theme'
      let ended = false
      const driven = chordAt(at, 'stable', cardText, 'c', { command: staged.command, env: { USERPROFILE: staged.env.USERPROFILE!, LOCALAPPDATA: staged.env.LOCALAPPDATA! } }).finally(() => (ended = true))
      const up = await windowsProcessesNamingUntil(staged.userHome, rows => ended || shellTreeChain(rows, STABLE_CHAIN).length > 0, 60_000)
      const run = await driven
      check('the stable mercury.exe starts the version’s launcher, and that starts node: two launchers stand between the shell and Mercury', shellTreeChain(up, STABLE_CHAIN).length > 0, `the processes that named the staged install while Mercury started: ${shellTreeWords(up) || 'none'} — ${STABLE_HINT}`)
      leaves(check, run, 'the first-run theme card', cardText, 'c', `${HINT}; had a launcher left at the first ctrl+c the capture would have ended there, since the shell’s stand-in gets its child back the moment the stable command leaves — ${STABLE_HINT}`)
      check(`the shell’s stand-in gets the stable command back with an exit code (${run.exit})`, /^\d+$/.test(run.exit), `${run.exit} — ${STABLE_HINT}`)
      const left = await windowsProcessesNamingUntil(staged.userHome, rows => rows.length === 0, 15_000)
      check('no process that names the staged install is left', left.length === 0, `${shellTreeWords(left)} — ${STABLE_HINT}`)
    },
  },
]

let failures = 0
try {
  const said = await atATime(SECTIONS_AT_ONCE, SECTIONS, async section => {
    const lines = [section.title]
    await section.drive((label, ok, detail = '') => {
      if (!ok) failures++
      lines.push(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
    })
    return lines.join('\n')
  })
  console.log(said.join('\n'))
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? 'prove-slow-start-cards-exit-chord-drive: ALL HOLD' : `prove-slow-start-cards-exit-chord-drive: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
