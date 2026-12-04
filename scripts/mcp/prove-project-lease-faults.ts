#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Database } from 'bun:sqlite'
import { Client, type CallToolResult } from '@modelcontextprotocol/client'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const root = join(proofHome, 'work')
mkdirSync(join(root, '.mercury'), { recursive: true, mode: 0o700 })
const store = join(root, '.mercury', 'project-leases.sqlite')
const { switchSession, setOriginalCwd } = await import('../../src/boot/process-state/processState.ts')
setOriginalCwd(root)
switchSession('00000000-0000-4000-8000-000000000053' as never, root)
const leases = await import('../../src/crew/leases/door.ts')
const { setLeaseStoreWaitForTests } = await import('../../src/crew/leases/store.ts')
const { runEngineOp } = await import('../../src/integrations/vulcan/engine/ops.ts')
const { createMercuryServer, mercuryCallMeta } = await import('../../src/integrations/mcp/mercuryServer.ts')
const { createLinkedTransportPair } = await import('../../src/integrations/mcp/InProcessTransport.ts')

let checks = 0
let failures = 0
const FAULT_HINT = 'change the project lease store handling in src/crew/leases/store.ts (takeProjectLeases, describeProjectLeases, releaseProjectLeases) and the lease tools in src/integrations/mcp/mercuryServer.ts so the verb that meets a damaged store sets it aside and answers from a fresh one, a store another writer holds is refused by name after the wait, and the service resumes'
function check(label: string, ok: boolean, detail: unknown = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${FAULT_HINT}; ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 600)}` : ''}`)
}
const escaped: string[] = []
process.on('uncaughtException', error => { escaped.push(`uncaught: ${String(error)}`) })
process.on('unhandledRejection', reason => { escaped.push(`unhandled: ${String(reason)}`) })

const server = await createMercuryServer()
const client = new Client({ name: 'lease-fault-proof', version: '0' })
const [a, b] = createLinkedTransportPair()
type LeaseCallResult = CallToolResult & { structuredContent?: Record<string, unknown> }
const call = (name: string, args: Record<string, unknown>, agentId?: string): Promise<LeaseCallResult> => client.callTool({ name, arguments: args, _meta: mercuryCallMeta(agentId) }) as Promise<LeaseCallResult>
const textOf = (result: LeaseCallResult): string => (result.content as Array<{ text?: string }>).map(block => block.text ?? '').join('')
const refused = (result: LeaseCallResult, verb: string, words: string): boolean => result.isError === true && textOf(result).startsWith(`${verb} failed: `) && textOf(result).includes(words)
const setAside = (): number => readdirSync(join(root, '.mercury')).filter(name => name.includes('.set-aside-')).length
async function everyVerbMends(fault: string, damage: () => void): Promise<void> {
  const before = setAside()
  damage()
  const take = await call('lease_take', { paths: ['src/a.ts'] })
  check(`${fault}: lease_take sets the store aside, takes the lease in a fresh one and says so`, !take.isError && textOf(take).includes('"ok": true') && textOf(take).includes('was set aside') && setAside() === before + 1, textOf(take))
  damage()
  const list = await call('lease_list', {})
  check(`${fault}: lease_list sets the store aside and answers from a fresh one`, !list.isError && list.structuredContent?.total === 0 && setAside() === before + 2, textOf(list))
  damage()
  const release = await call('lease_release', {})
  check(`${fault}: lease_release sets the store aside and answers`, !release.isError && setAside() === before + 3, textOf(release))
}
async function serviceResumes(after: string): Promise<void> {
  const take = await call('lease_take', { paths: ['src/a.ts'] })
  const list = await call('lease_list', {})
  const release = await call('lease_release', {})
  check(`${after}: the same server takes, lists and releases again`, !take.isError && textOf(take).includes('"ok": true') && !list.isError && list.structuredContent?.total === 1 && !release.isError && release.structuredContent?.released === true, { take: textOf(take).slice(0, 200), list: textOf(list).slice(0, 200), release: textOf(release).slice(0, 200) })
}

try {
  await Promise.all([server.connect(a), client.connect(b)])
  await serviceResumes('before any fault')

  await everyVerbMends('a store that is not a database', () => writeFileSync(store, randomBytes(4096)))
  await serviceResumes('after a store that was not a database')

  await everyVerbMends('a directory in the store\'s place', () => {
    rmSync(store, { recursive: true, force: true })
    mkdirSync(store)
  })
  await serviceResumes('after a directory stood in the store\'s place')

  const writer = new Database(store)
  writer.exec('BEGIN IMMEDIATE')
  const asideBefore = setAside()
  setLeaseStoreWaitForTests(2_000)
  const started = performance.now()
  const locked = await call('lease_take', { paths: ['src/a.ts'] })
  const waited = performance.now() - started
  setLeaseStoreWaitForTests(null)
  writer.exec('ROLLBACK')
  writer.close()
  const untouched = await call('lease_list', {})
  check('a lease call that meets a store another writer holds waits its turn, and past the wait is refused by name, writing nothing and setting nothing aside', refused(locked, 'lease_take', 'project-leases.sqlite stayed locked by another process for 2 seconds, so this lease call changed nothing') && waited >= 2_000 && waited < 15_000 && untouched.structuredContent?.total === 0 && setAside() === asideBefore, { text: textOf(locked), waited: Math.round(waited), leases: untouched.structuredContent?.total, setAside: setAside() - asideBefore })
  await serviceResumes('after the other writer lets go')

  const reader = new Database(store)
  reader.exec('BEGIN')
  reader.query('SELECT count(*) AS held FROM leases').get()
  const asideBeforeReader = setAside()
  setLeaseStoreWaitForTests(2_000)
  const readStarted = performance.now()
  const behindReader = await call('lease_take', { paths: ['src/a.ts'] })
  const readWaited = performance.now() - readStarted
  setLeaseStoreWaitForTests(null)
  reader.exec('ROLLBACK')
  reader.close()
  const unwritten = await call('lease_list', {})
  check('a lease call that meets a store another reader holds waits its turn, and past the wait is refused by name, writing nothing and setting nothing aside', refused(behindReader, 'lease_take', 'project-leases.sqlite stayed locked by another process for 2 seconds, so this lease call changed nothing') && readWaited >= 2_000 && readWaited < 15_000 && unwritten.structuredContent?.total === 0 && setAside() === asideBeforeReader, { text: textOf(behindReader), waited: Math.round(readWaited), leases: unwritten.structuredContent?.total, setAside: setAside() - asideBeforeReader })

  const seeded = new Database(store)
  seeded.prepare('INSERT INTO leases (path, record) VALUES (?, ?)').run('broken/not-json.ts', 'not json')
  seeded.prepare('INSERT INTO leases (path, record) VALUES (?, ?)').run('broken/no-holder.ts', JSON.stringify({ path: 'broken/no-holder.ts', holder: { sessionId: '', agentId: 'x', pid: 0 }, acquiredAt: 'now' }))
  seeded.close()
  const afterRows = await call('lease_list', {})
  check('rows whose holder cannot be read are dropped by the next operation instead of failing every operation', !afterRows.isError && afterRows.structuredContent?.total === 0, textOf(afterRows).slice(0, 300))
  const retaken = await call('lease_take', { paths: ['broken/not-json.ts'] })
  check('their paths are free again', !retaken.isError && textOf(retaken).includes('"ok": true'), textOf(retaken).slice(0, 200))
  await call('lease_release', {})

  const gone = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
  await once(gone, 'close')
  const dead = await leases.takeProjectLeases(root, ['src/a.ts'], { sessionId: 'c0ffee00-0000-4000-8000-000000000003', agentId: 'departed', pid: gone.pid! }).then(() => 'took', error => (error as Error).message)
  check('a holder whose process has ended is refused by name in the engine', dead === 'the lease holder process has ended', dead)
  const viaOp = await runEngineOp('lease_take', { paths: ['../outside.ts'] }, root).then(text => `returned: ${text}`, error => `threw: ${(error as Error).message}`)
  check('the Godot operation road surfaces a bad path as an error the tool turns into "lease_take failed: …"', viaOp === 'threw: lease path is outside the project: ../outside.ts', viaOp)

  const badHolder = await leases.releaseProjectLeases(root, { sessionId: '', agentId: 'x', pid: 0 }).then(() => 'released', error => (error as Error).message)
  check('an untrusted holder identity is refused before the store is touched', badHolder === 'a lease needs a trusted session, agent and process holder', badHolder)

  await serviceResumes('at the end')
  check('no fault escaped the lease road as an uncaught exception or unhandled rejection', escaped.length === 0, escaped)
} finally {
  await leases.releaseProjectLeases(root, leases.projectLeaseHolder(), undefined, { all: true }).catch(() => undefined)
  await server.close()
  await client.close()
  rmSync(proofHome, { recursive: true, force: true })
}
console.log(`${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
