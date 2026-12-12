import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const WORDS = 'A Vast.ai machine is itself a container and runs no Docker, so --image cannot be used with --target vast: the command runs on the machine itself. Leave --image off. Nothing was rented.'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const work = mkdtempSync(join(tmpdir(), 'cloud-vast-image-'))
try {
  const config = join(work, 'config'), repo = join(work, 'repo')
  mkdirSync(config); mkdirSync(repo)
  execFileSync('git', ['init', '-q'], { cwd: repo })
  writeFileSync(join(repo, 'Dockerfile'), 'FROM scratch\n')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.name=Proof', '-c', 'user.email=proof@localhost', 'commit', '-qm', 'base'], { cwd: repo })
  seedFirstRun(config, [repo])
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'auto' } }))
  const ci = (...args: string[]) => spawnSync(nodeBinPath(), [builtDist(), 'cloud', 'ci', ...args, '--', 'true'], { cwd: repo, encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH, HOME: join(work, 'home'), TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none' } })
  const refusedAs = (out: string): boolean => out === `${JSON.stringify({ type: 'failed', words: WORDS })}\n${WORDS}\n`

  const picked = ci('--target', 'vast', '--image', 'debian:12')
  const named = ci('--target', 'vast:12345', '--image', 'debian:12')
  check('cloud ci --target vast with --image is refused in words before a key is asked for or anything is rented, for the default pick and for a named offer, in a row and in a line', picked.status === 1 && named.status === 1 && refusedAs(picked.stdout) && refusedAs(named.stdout) && !existsSync(join(config, 'host', 'runners')), { picked: picked.stdout + picked.stderr, named: named.stdout + named.stderr })

  const without = ci('--target', 'vast')
  check('without --image the same start goes on to the rental, which here stops at the missing Vast.ai key and names the row of /cloud that attaches one', without.status === 1 && !without.stdout.includes('--image') && without.stdout.includes('No Vast.ai API key is connected') && without.stdout.includes('/cloud, VAST.AI'), { out: without.stdout + without.stderr })
} finally {
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ cloud vast runs on the machine: --image is refused for a Vast.ai target before anything is rented' : `❌ cloud vast runs on the machine: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
