#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { shippedExtension } from '../lib/shippedExtension.ts'

if (process.platform === 'win32') {
  console.log('prove-slow-photocraft-first-launch-drive: [SKIP] its stand-in app is a POSIX shell script')
  process.exit(0)
}

const SCAN_S = 12
const CAUSE = "macOS checks a newly installed app's programs on their first run (about 12 s for PhotoCraft 0.24.6), and the launch's version check must wait for that without holding the bridge: versionOf in src/integrations/extensions/bundled/photocraft/server/install.mjs"

let checks = 0
let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
}

const node = nodeBinPath()
const scratch = mkdtempSync(join(tmpdir(), 'photocraft-first-launch-'))
const installer = pathToFileURL(join(shippedExtension('photocraft', join(scratch, 'extension')), 'server', 'install.mjs')).href
const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
const bridge = join(scratch, 'stand-in-bridge.mjs')
writeFileSync(bridge, `const [installer, context, abortAfter] = process.argv.slice(2)
const { adapter } = await import(installer)
const controller = new AbortController()
if (abortAfter !== '') setTimeout(() => controller.abort(), Number(abortAfter))
let ticks = 0
const ticker = setInterval(() => { ticks++ }, 1000)
const started = Date.now()
const said = await adapter.launch({ ...JSON.parse(context), signal: controller.signal }).then(() => '(the launch resolved)', error => error.name + ': ' + error.message)
clearInterval(ticker)
process.stdout.write(JSON.stringify({ said, ms: Date.now() - started, ticks }) + '\\n')
process.exit(0)
`)

function standIn(name: string, version: string, firstRunSeconds: number): string {
  const folder = mkdtempSync(join(scratch, 'app-'))
  const mark = join(folder, 'checked')
  const path = join(folder, name)
  writeFileSync(path, `#!/bin/sh
if [ "$1" = "--version" ]; then
  if [ ! -f '${mark}' ]; then
    sleep ${firstRunSeconds} &
    trap 'kill $! 2>/dev/null; exit 143' TERM
    wait $!
    touch '${mark}'
  fi
  echo '${version}'
  exit 0
fi
exit 3
`, { mode: 0o755 })
  return path
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise<void>(done => server.close(() => done()))
  return port
}

async function launchWith(gui: string, abortAfterMs?: number): Promise<{ said: string; ms: number; ticks: number }> {
  const cli = standIn('photocraft-cli', 'photocraft-cli 0.24.6', 0)
  const root = mkdtempSync(join(scratch, 'launch-'))
  const folders = { data: join(root, 'data'), read: join(root, 'pictures'), write: join(root, 'outputs') }
  for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const context = {
    endpoint: `127.0.0.1:${await freePort()}`,
    dataDir: folders.data,
    installation: { gui, cli, manifest: { version: '0.24.6', guiSha256: sha(gui), cliSha256: sha(cli) } },
    input: { mode: 'launch', readRoot: folders.read, writeRoot: folders.write },
  }
  const ran = spawnSync(node, [bridge, installer, JSON.stringify(context), abortAfterMs === undefined ? '' : String(abortAfterMs)], {
    env: { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root },
    encoding: 'utf8',
    timeout: 120_000,
  })
  const line = ran.stdout.trim().split('\n').at(-1) ?? ''
  try {
    return JSON.parse(line) as { said: string; ms: number; ticks: number }
  } catch {
    return { said: `the stand-in bridge printed no answer (status ${ran.status}, stderr ${ran.stderr.trim()})`, ms: Number.NaN, ticks: 0 }
  }
}

try {
  console.log(`\n§ The first launch right after an install: the app takes ${SCAN_S} s to answer its version while macOS checks it`)
  const first = await launchWith(standIn('PhotoCraft', 'PhotoCraft 0.24.6', SCAN_S))
  check(
    `the launch waits for the ${SCAN_S} s answer and goes past the version check`,
    first.said.includes('exited before its control connection was ready'),
    `${CAUSE}. After ${first.ms} ms the launch said: ${first.said}`,
  )
  check(`the bridge is not held while it waits: its timers ran ${first.ticks} times in those ${Math.round(first.ms / 1000)} s`, first.ticks >= SCAN_S - 2, CAUSE)

  console.log('\n§ Stopping during that wait, and a version that does not match')
  const stopped = await launchWith(standIn('PhotoCraft', 'PhotoCraft 0.24.6', SCAN_S), 2000)
  check(`a stop two seconds into the wait lands at once (after ${stopped.ms} ms)`, stopped.ms < 4000 && stopped.said.startsWith('AbortError'), `${CAUSE}. After ${stopped.ms} ms the launch said: ${stopped.said}`)
  const wrong = await launchWith(standIn('PhotoCraft', 'PhotoCraft 0.24.5', 0))
  check('a version that does not match is still refused', wrong.said.includes('must both be version 0.24.6'), `the launch said: ${wrong.said}`)
} finally {
  removeScratch(scratch)
}

console.log(`\n${checks - failures}/${checks} checks passed`)
console.log(failures === 0 ? 'photocraft-first-launch-drive: GREEN' : `photocraft-first-launch-drive: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
