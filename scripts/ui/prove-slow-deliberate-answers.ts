#!/usr/bin/env bun
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deliberateAnswerKey } from '../../src/permissions/cards/deliberateAnswerKey.ts'
import { modalKeys } from '../../src/screen/concourse/screen/keys/modalKeys.ts'
import { InputEvent } from '../../src/screen/renderer/events/input-event.ts'
import { INITIAL_STATE, parseMultipleKeypresses } from '../../src/screen/renderer/input/input-decoder.ts'
import { defaultSwitches } from '../../src/integrations/extensions/records.ts'
import { posixCaptureDriverOrSkip } from '../lib/captureDriver.ts'
import { freePort } from '../lib/doorPhone.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { key } from '../lib/stagedPageDrive.ts'
import { driveWindow, dropWindowHomes, windowHome, type WindowStep } from '../lib/windowDrive.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'

let failures = 0
const check = (label: string, ok: boolean, detail: string) => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : `: ${detail}`}`)
}
posixCaptureDriverOrSkip('deliberate-answers')
const page = 'src/permissions/cards/deliberateAnswerKey.ts'
const drive = async ({ name, stage, sends, readyText, after }: {
  name: string
  stage: (at: { home: string }) => void
  sends: WindowStep[]
  readyText: string
  after?: (at: { home: string }) => boolean
}) => {
  const at = windowHome(name)
  const home = join(at.home, '.mercury')
  seedFirstRun(home, [at.cwd])
  Object.assign(at.env, standInTailscale(at.home).env, { BROWSER: '/usr/bin/false', MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon') })
  delete at.env.MERCURY_HOME
  stage({ home })
  const result = await driveWindow(at, [], [...sends, key(readyText, '', name)], { total: 90 })
  check(`${name}: each input found its question`, result.reached, `${result.reach} · ${result.last.slice(0, 460)}`)
  return { frame: result.frame, after: after?.({ home }) ?? true }
}
const here = [key('New Session', '\r')]
const chords = [['ctrl-y', '\x19'], ['alt-y', '\x1by'], ['paste', '\x1b[200~y\x1b[201~']] as const
const answers = (question: string) => [...chords.map(([name, data]) => key(question, data, name)), key(question, 'y', 'plain')]
const holds = (name: string, question: string, frame: (label: string) => string) => {
  for (const [index, [label]] of chords.entries()) check(`${name}: ${label} leaves the question standing`, frame(chords[index + 1]?.[0] ?? 'plain').includes(question), page)
}
function keyOf(bytes: string): InputEvent {
  const [keys] = parseMultipleKeypresses(INITIAL_STATE, bytes)
  const first = keys[0]
  if (keys.length !== 1 || first?.kind !== 'key') throw new Error('expected one decoded key')
  return new InputEvent(first)
}

function onlyPlain(label: string, letters: string): void {
  const guards = [...letters].every(letter => {
    const plain = keyOf(letter)
    const other = [String.fromCharCode(letter.toUpperCase().charCodeAt(0) - 64), `\x1b${letter}`, `\x1b[200~${letter}\x1b[201~`]
    return plain.input === letter && deliberateAnswerKey(plain.key) && !other.some(bytes => deliberateAnswerKey(keyOf(bytes).key))
      && !deliberateAnswerKey({ ...plain.key, super: true }) && !deliberateAnswerKey({ ...plain.key, fn: true })
  })
  check(`${label}: the answer guard accepts only the plain ${letters} letters`, guards, page)
}

onlyPlain('exit and image consent', 'yYnN')
onlyPlain('run cancellation and agent deletion or recovery', 'yn')
onlyPlain('session and resume declines', 'n')
onlyPlain('studio conflict', 'lL')
onlyPlain('uninstall choices and source removal', 'yk')
for (const owner of ['daemon', 'capacity', 'trust']) {
  const seen: boolean[] = []
  const record = (answer: boolean) => { seen.push(answer) }
  const args = {
    callbacks: { daemonOfferArmed: () => owner === 'daemon', answerDaemonOffer: record },
    answerCapacityAsk: record, answerTrustAsk: record,
    capacityAskRef: { current: owner === 'capacity' }, trustAskRef: { current: owner === 'trust' ? {} : null },
    groundPickerOpenRef: { current: false }, rowPickRef: { current: null }, gitOfferRef: { current: undefined },
    helpOpenRef: { current: false }, modelDefaultOpenRef: { current: false }, doorNoteRef: { current: null },
  } as unknown as Parameters<typeof modalKeys>[3]
  for (const bytes of [...chords.map(([, data]) => data), 'y', 'n']) {
    const event = keyOf(bytes)
    modalKeys(event.input, event.key, event, args)
  }
  check(`the ${owner} consent takes only the plain yes and no`, JSON.stringify(seen) === '[true,false]', JSON.stringify(seen))
}

try {
  const port = await freePort()
  const first = 'Let your phone reach Mercury?'
  const phone = await drive({
    name: 'phone',
    stage: ({ home }) => writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port } })),
    sends: [...here, key('no prompts yet', '/phone on\r'), ...answers(first)],
    readyText: 'Tailscale published',
  })
  holds('phone', first, phone.frame)
  check('phone: y publishes the bundled app without a folder setting', phone.frame('phone').includes('Tailscale published') && !phone.frame('phone').includes('phone.app'), page)

  const name = 'aaa-card'
  const id = `${name}@local`
  const data = (home: string) => join(home, 'extensions', 'data', id)
  const uninstall = 'y delete data'
  const extension = await drive({
    name: 'extension',
    stage: ({ home }) => {
      const version = '1.0.0'
      const path = join(home, 'extensions', 'installed', id, version)
      const now = new Date().toISOString()
      mkdirSync(path, { recursive: true })
      mkdirSync(data(home), { recursive: true })
      writeFileSync(join(data(home), 'kept'), 'data')
      writeFileSync(join(path, 'mercury-extension.json'), JSON.stringify({ name, version, description: 'A local card', contributes: {} }))
      writeFileSync(join(home, 'extensions', 'installed.json'), JSON.stringify({ [id]: { name, label: 'local', version, path, commit: null, installedAt: now, updatedAt: now, contentHash: '0'.repeat(64), contributionsHash: '0'.repeat(64), previous: null, approval: null, switches: defaultSwitches() } }))
    },
    sends: [...here, key('no prompts yet', '/extensions\r'), key(name, 'f'), key('filter ›', name), key(`filter › ${name}`, '\r'), key(`${name} 1.0.0`, 'x'), ...answers(uninstall)],
    readyText: `uninstalled ${id}`,
    after: ({ home }) => !existsSync(data(home)),
  })
  holds('extension', uninstall, extension.frame)
  check('extension: y removes the disposable extension and its data', extension.after && extension.frame('extension').includes(`uninstalled ${id}`), page)
} finally {
  dropWindowHomes()
}
console.log(`deliberate answers: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
