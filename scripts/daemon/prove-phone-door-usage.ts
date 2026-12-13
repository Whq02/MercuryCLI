#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT =
  'what a phone is told of usage and of a chat’s crew: a crewmate’s published row is written by src/engine/connector/workRoster.ts from the ledger of src/engine/tasks/local-agent/crewmateTask.ts, and each reply is stamped with the credential it was sent on by src/models/usage/spendCredential.ts'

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
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-usage: ALL LAWS HOLD' : `\nprove-phone-door-usage: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
