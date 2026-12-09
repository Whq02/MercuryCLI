#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE_MODEL, builtRun } from '../lib/builtProduct.ts'
import { handoffTurn, startFixtureApi } from '../lib/fixtureApi.ts'
import { METHODS } from '../../sdk/src/index.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

const home = realpathSync(mkdtempSync(join(tmpdir(), 'retired-coord-home-')))
const configDir = join(home, '.mercury')
mkdirSync(configDir, { recursive: true })
writeFileSync(
  join(configDir, '.config.json'),
  JSON.stringify({
    hasCompletedOnboarding: true,
    customApiKeyResponses: { approved: ['fixture-key-000'] },
  }),
)

const api = await startFixtureApi([
  { kind: 'text', text: 'Seed answered.' },
  { kind: 'text', text: 'Resumed cleanly.' },
  handoffTurn(),
  handoffTurn(),
])

const env = {
  HOME: home,
  MERCURY_CONFIG_DIR: configDir,
  ANTHROPIC_API_KEY: 'fixture-key-000',
  ANTHROPIC_BASE_URL: api.url,
}

try {
  const factsSchema = JSON.stringify(METHODS['session/facts'].result)
  check('SDK session/facts schema no longer exposes the retired coordinator origin kind', !factsSchema.includes('"coordinator"'), factsSchema.slice(0, 300))

  const seed = await builtRun(['run', '--model', FIXTURE_MODEL, '--format', 'rows', '--', 'hello seed'], { env })
  check('seed run exits 0', seed.status === 0 && seed.stdout.includes('Seed answered.'), `${seed.status} ${seed.stderr.slice(-300)}`)

  const transcripts = walk(join(configDir, 'projects')).filter(file => /[\\/][0-9a-f-]{36}\.jsonl$/.test(file))
  check('seed left one transcript', transcripts.length === 1, transcripts.join(','))
  const transcriptPath = transcripts[0]!
  const records = readFileSync(transcriptPath, 'utf8')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as Record<string, unknown>)

  let maxOrdinal = 0
  for (const record of records) {
    const ord = Number(record.creationOrdinal ?? 0)
    if (Number.isFinite(ord) && ord > maxOrdinal) maxOrdinal = ord
  }
  const last = [...records].reverse().find(record => {
    const kind = (record.payload as { kind?: string } | undefined)?.kind
    return kind === 'output' || kind === 'input'
  })!
  const firstInput = records.find(record => (record.payload as { kind?: string } | undefined)?.kind === 'input')!
  firstInput.source = { channel: 'coordinator' }

  const attId = randomUUID()
  const attOrd = String(maxOrdinal + 1)
  const attRecord = {
    schemaVersion: 1,
    recordId: attId,
    sessionId: last.sessionId,
    threadId: last.threadId,
    parentId: last.recordId,
    creationOrdinal: attOrd,
    updateOrdinal: attOrd,
    occurredAt: new Date().toISOString(),
    actor: { role: 'system' },
    source: { channel: 'coordinator' },
    payload: {
      kind: 'attachment',
      attachmentType: 'queued_command',
      fields: {
        prompt: 'RETIRED_COORDINATOR_ATTACHMENT_NOTE',
        origin: { kind: 'coordinator' },
      },
    },
    annotations: { uuid: attId },
  }

  const inputId = randomUUID()
  const inputOrd = String(maxOrdinal + 2)
  const inputRecord = {
    schemaVersion: 1,
    recordId: inputId,
    sessionId: last.sessionId,
    threadId: last.threadId,
    parentId: attId,
    creationOrdinal: inputOrd,
    updateOrdinal: inputOrd,
    occurredAt: new Date().toISOString(),
    actor: { role: 'operator' },
    source: { channel: 'coordinator' },
    payload: {
      kind: 'input',
      content: 'RETIRED_COORDINATOR_INPUT_NOTE',
    },
    annotations: { uuid: inputId, origin: { kind: 'coordinator' } },
  }

  writeFileSync(transcriptPath, `${[...records, attRecord, inputRecord].map(r => JSON.stringify(r)).join('\n')}\n`)

  const before = api.messageRequests().length
  const resumed = await builtRun(['run', '--resume', transcriptPath, '--model', FIXTURE_MODEL, '--format', 'rows', '--', 'follow up after retired coordinator'], { env })
  check('resuming a transcript carrying retired coordinator source and origin records exits 0', resumed.status === 0 && resumed.stdout.includes('Resumed cleanly.'), `${resumed.status} ${resumed.stderr.slice(-400)}`)

  const bodies = api.messageRequests().slice(before).map(req => JSON.stringify(req.body)).join('\n')
  check('the retired coordinator queued_command attachment is framed as a runtime notice, not an operator or Session Manager message', bodies.includes('Mercury runtime notice:\\nRETIRED_COORDINATOR_ATTACHMENT_NOTE') && !bodies.includes('The Session Manager sent a message while you were working:') && !bodies.includes('The operator sent a new message while you were working:\\nRETIRED_COORDINATOR_ATTACHMENT_NOTE'), bodies.slice(0, 600))
  check('the retired coordinator input record is preserved on resume without failing', bodies.includes('RETIRED_COORDINATOR_INPUT_NOTE'), bodies.slice(0, 600))
} finally {
  await api.close()
  rmSync(home, { recursive: true, force: true })
}

console.log(failures === 0 ? 'PASS prove-retired-coordinator-record' : `FAIL prove-retired-coordinator-record (${failures} failed)`)
process.exit(failures === 0 ? 0 : 1)
