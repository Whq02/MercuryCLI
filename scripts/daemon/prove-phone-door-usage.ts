#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import type { Login } from '../../src/daemon/phone-door/wire/directory.ts'

const HINT =
  'what a phone is told of usage and of a chat’s crew: a crewmate’s published row is written by src/engine/connector/workRoster.ts from the ledger of src/engine/tasks/local-agent/crewmateTask.ts, and each reply is stamped with the credential it was sent on by src/models/usage/spendCredential.ts; a profile’s logins are made by src/daemon/phone-door/logins.ts, the id of an account by src/daemon/phone-door/accounts.ts under a secret kept in that profile’s own daemon folder, and its billing by src/daemon/phone-door/usage.ts from the terminal’s own view of the source'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-usage-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { projectWorkRoster } = await import('../../src/engine/connector/workRoster.ts')
const { contextFillView } = await import('../../src/engine/context-window/contextFill.ts')
const { createAssistantMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createProgressTracker, getProgressUpdate, updateProgressFromMessage } = await import('../../src/engine/tasks/local-agent/crewmateTask.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const MODEL = 'claude-sonnet-5-5'
const KEY = 'key:0123456789ab'
const LOGINS = resolve(import.meta.dir, '../../src/daemon/phone-door/logins.ts')
const OFFERED = `;(globalThis).MACRO = { VERSION: '1.0.0' }
const { loginsOf } = await import(process.argv[1])
console.log(JSON.stringify(loginsOf({ own: true, daemonDir: process.argv[2] })))`

const daemonDirOf = (home: string): string => join(home, 'daemon')
const offeredBy = (home: string, keys: Record<string, string>): Login[] => {
  mkdirSync(daemonDirOf(home), { recursive: true })
  const ran = spawnSync(process.execPath, ['-e', OFFERED, LOGINS, daemonDirOf(home)], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ...keys },
    encoding: 'utf8',
    timeout: 120_000,
  })
  if (ran.status !== 0) throw new Error(`the logins of ${home} were not read: ${ran.stderr.slice(-800)}`)
  return JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? '[]') as Login[]
}
const everyFileUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? everyFileUnder(join(dir, entry.name)) : [join(dir, entry.name)]))
const fingerprintOf = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 12)

try {
  console.log('§1 what a crewmate’s published row says of the credential that served it and of its window')
  const reply = (id: string, context: number, sentOn?: string) => {
    const made = createAssistantMessage({ content: 'ok' })
    return { ...made, ...(sentOn === undefined ? {} : { sentOn }), message: { ...made.message, id, model: MODEL, usage: { ...made.message.usage, input_tokens: context, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } } as typeof made
  }
  const rowAfter = (...replies: ReturnType<typeof reply>[]) => {
    const tracker = createProgressTracker()
    for (const each of replies) updateProgressFromMessage(tracker, each)
    const task = { id: 'crew-1', type: 'local_agent', status: 'running', startTime: 1, description: 'sorts the photos', agentId: 'agent-1', agentType: 'general', prompt: '', isBackgrounded: true, progress: getProgressUpdate(tracker) }
    return projectWorkRoster({ [task.id]: task } as never)[0]
  }
  const onAKey = rowAfter(reply('msg_1', 4000, KEY))
  const thenTheSignIn = rowAfter(reply('msg_1', 4000, KEY), reply('msg_2', 9000, 'sign-in'))
  const unstamped = rowAfter(reply('msg_1', 4000))
  const mainWindow = contextFillView([], MODEL).window
  check(
    'the row names the credential its last reply was sent on, a key by its fingerprint and a sign-in as a sign-in, and carries the window of the model that served it, the same window the main chat reads for that model; a reply that carries no stamp leaves the row without one',
    onAKey?.sentOn === KEY && thenTheSignIn?.sentOn === 'sign-in' && unstamped !== undefined && !('sentOn' in unstamped) && mainWindow > 0 && onAKey.contextWindow === mainWindow && thenTheSignIn.contextTokens === 9020 && thenTheSignIn.contextWindow === mainWindow,
    JSON.stringify({ onAKey, thenTheSignIn, unstamped, mainWindow }),
  )

  console.log('§2 the id of an account, and how it is billed')
  const FIRST_KEY = 'proof-key-of-the-first-account'
  const SECOND_KEY = 'proof-key-of-the-account-that-replaced-it'
  const one = join(scratch, 'one')
  const other = join(scratch, 'other')
  const loginOf = (logins: readonly Login[]): Login | undefined => logins.find(login => login.id === 'anthropic')
  const first = loginOf(offeredBy(one, { ANTHROPIC_API_KEY: FIRST_KEY }))
  const again = loginOf(offeredBy(one, { ANTHROPIC_API_KEY: FIRST_KEY }))
  const replaced = loginOf(offeredBy(one, { ANTHROPIC_API_KEY: SECOND_KEY }))
  const elsewhere = loginOf(offeredBy(other, { ANTHROPIC_API_KEY: FIRST_KEY }))
  const secretPath = join(daemonDirOf(one), 'phone-account.key')
  const secret = existsSync(secretPath) ? readFileSync(secretPath, 'utf8').trim() : ''
  const secretMode = existsSync(secretPath) ? statSync(secretPath).mode & 0o777 : 0
  const holdingTheSecret = secret === '' ? [] : everyFileUnder(one).filter(path => path !== secretPath && readFileSync(path).includes(secret))
  const said = JSON.stringify([first, again, replaced, elsewhere])
  check(
    'a login held by a key carries an id that stays while the key stays, is another once another key replaces it, and is another again for the same key in another profile; the id is 20 hex made under a secret that only that profile’s own daemon folder holds, readable by its owner alone, and neither the key nor its fingerprint is in what the phone is told; a key is said to be metered, and no account label is given for it',
    first?.account_id !== undefined && /^[0-9a-f]{20}$/.test(first.account_id) && again?.account_id === first.account_id && replaced?.account_id !== undefined && replaced.account_id !== first.account_id && elsewhere?.account_id !== undefined && elsewhere.account_id !== first.account_id &&
      /^[0-9a-f]{64}$/.test(secret) && secretMode === 0o600 && holdingTheSecret.length === 0 && ![FIRST_KEY, SECOND_KEY, fingerprintOf(FIRST_KEY), fingerprintOf(SECOND_KEY), secret].some(held => said.includes(held)) &&
      first.billing === 'metered' && first.by === 'api_key' && first.account === undefined && first.local === undefined,
    JSON.stringify({ first, again, replaced, elsewhere, secretMode, holdingTheSecret }),
  )
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-usage: ALL LAWS HOLD' : `\nprove-phone-door-usage: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
