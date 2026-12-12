#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtRun, builtWorld } from '../lib/builtProduct.ts'

const world = builtWorld()
const versions = join(world.home, '.mercury', 'versions')
mkdirSync(versions, { recursive: true })
const target = `${process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`
function release(version: string) {
  const name = `mercury-v${version}-${target}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`
  return { tag_name: `v${version}`, assets: [{ name }, { name: 'SHA256SUMS.txt' }] }
}
let releases: ReturnType<typeof release>[] = []
const channel = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch(request: Request) {
    return new URL(request.url).pathname.endsWith('/releases') ? Response.json(releases) : new Response(null, { status: 404 })
  },
})
let failures = 0
async function check(label: string, installed: string, listed: string[], expected: string): Promise<void> {
  releases = listed.map(release)
  writeFileSync(join(versions, 'current.txt'), `${installed}\n`)
  const run = await builtRun(['update', '--check', '--json'], { world, env: {
    MERCURY_UPDATE_API_BASE_URL: channel.url.origin,
    NODE_OPTIONS: '--import=data:text/javascript,Date.now=()=>1797033600000+Math.floor(performance.now())',
  } })
  const result = JSON.parse(run.stdout || '{}') as { state?: string; version?: string }
  const ok = expected === 'invalid-installed-version' ? result.state === expected : run.status === 0 && result.state === 'update-available' && result.version === expected
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${run.stdout.slice(0, 400)} ${run.stderr.slice(-200)}`}`)
}
try {
  await check('the installed version must be exactly representable', '0.9007199254740993.0', ['0.9007199254740992.1'], 'invalid-installed-version')
  await check('the newest canonical stable tag names its own archive', '1.0.0', ['1.01.1', '1.1.0', '1.2.0-beta.2', '1.9007199254740993.0'], '1.1.0')
} finally {
  channel.stop(true)
}
process.exitCode = failures === 0 ? 0 : 1
