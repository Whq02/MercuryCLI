#!/usr/bin/env bun
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { FIXTURE_MODEL } from '../lib/builtProduct.ts'
import { ask, startGateDaemon, stopGateDaemon } from '../lib/controlGateDaemon.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { driveWindow, dropWindowHomes, windowHome } from '../lib/windowDrive.ts'

const at = windowHome('window-and-daemon-sharing-one-address-in-a-home-too-long-for-a-control-socket')
const windowTemp = join(at.home, 'window-temp')
mkdirSync(windowTemp)
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)} — the daemon and its clients must choose the same control address in src/daemon/control/controlSocket.ts`}`)
}

async function drive(name: string, daemonTemp: string, screenTemp: string): Promise<string> {
  const prompt = `Where are you, ${name}?`
  const answer = `MEETING-${name}-CONFIRMED`
  const api = await startFixtureApi([{ kind: 'text', whenSaid: prompt, text: answer }])
  try {
    const credentials = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: api.url }
    const daemon = await startGateDaemon(join(at.home, 'service'), { ...credentials, TMPDIR: daemonTemp }, at.home)
    try {
      const before = await ask(daemon.sock, { op: 'hello' })
      const screen = await driveWindow({ ...at, name, env: { ...at.env, ...credentials, TMPDIR: screenTemp } }, ['--model', FIXTURE_MODEL], [
        { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 2, data: '\r' },
        { awaitText: '? for shortcuts', awaitSettleTicks: 3, data: `${prompt}\r` },
        { awaitText: answer, awaitSettleTicks: 2, data: '', mark: 'answer' },
      ])
      const after = await ask(daemon.sock, { op: 'hello' })
      check(`${name}: a window opened from another folder gets its answer while the same daemon serves`,
        at.cwd !== daemon.cwd && before.ready === true && after.ready === true && before.pid !== undefined && before.pid === after.pid && screen.reached && screen.frame('answer').includes(answer),
        { before: before.pid, after: after.pid, reach: screen.reach, screen: screen.last.slice(-500) })
      return daemon.sock
    } finally { await stopGateDaemon(daemon) }
  } finally { await api.close() }
}

try {
  const absolute = await drive('distinct-absolute-temps', tmpdir(), windowTemp)
  const relative = await drive('same-relative-temp', '.', '.')
  check('the address in the same long daemon home is absolute and independent of both temp folders', isAbsolute(absolute) && absolute === relative, { absolute, relative })
} finally { dropWindowHomes() }
process.exitCode = failures === 0 ? 0 : 1
