#!/usr/bin/env bun
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { withLiveRunner } from '../lib/builtProduct.ts'
import { cueListener, fireCue } from '../lib/faultCue.ts'
import { readDistCliChunks } from '../lib/copyDistChunks.ts'
import { searchPath } from '../lib/platformPath.ts'

const ROOT = resolve(import.meta.dir, '..', '..')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

console.log('============================================================')
console.log(' Boot crash surface — a module the artifact cannot load fails LOUD')
console.log('============================================================')



const nodeBin = Bun.which('node')
if (!nodeBin) {
  console.log('❌ no node binary on PATH — the product runtime is the subject of this proof')
  process.exit(1)
}
const work = mkdtempSync(join(tmpdir(), 'boot-crash-surface-'))
const isoHome = join(work, 'home')
const cleanEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  HOME: isoHome,
  PATH: searchPath('/usr/bin', '/bin', dirname(nodeBin)),
  TERM: 'dumb',
  MERCURY_CONFIG_DIR: join(isoHome, '.mercury'),
  ...extra,
})
type Run = { status: number | null; signal: string | null; stdout: string; stderr: string; ms: number }
const run = (args: string[], env: Record<string, string>, timeoutMs: number, cwd = work): Run => {
  const t0 = Date.now()
  const r = spawnSync(nodeBin, args, { cwd, env, encoding: 'utf8', timeout: timeoutMs })
  return { status: r.status, signal: r.signal as string | null, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ms: Date.now() - t0 }
}
const CARD = 'MERCURY COULD NOT START'

section('§2 — faults in a live session of the built product: a module the runtime cannot load fails LOUD, anything else is logged')
{
  const faults = join(work, 'session-faults.cjs')
  writeFileSync(
    faults,
    [
      `const moduleErr = () => Object.assign(new Error("Cannot find module 'undici'\\nRequire stack:\\n- /x/runtime/dist/mercury.mjs"), { code: 'MODULE_NOT_FOUND' })`,
      cueListener(work, [
        '() => {',
        '  const mode = process.env.PROOF_MODE',
        "  if (mode === 'reject-module') void Promise.reject(moduleErr())",
        "  else if (mode === 'reject-plain') void Promise.reject(new Error('background warm-up hiccup'))",
        "  else if (mode === 'throw-module') setImmediate(() => { throw moduleErr() })",
        '}',
      ].join('\n')),
    ].join('\n'),
  )
  const fault = (mode: string, waitMs: number) =>
    withLiveRunner(
      async runner => {
        const signalled = Date.now()
        await fireCue(work, runner.child.pid!)
        const status = await Promise.race([runner.exited, new Promise<'alive'>(resume => setTimeout(() => resume('alive'), waitMs))])
        return { status, ms: Date.now() - signalled, stderr: runner.stderr() }
      },
      { env: { NODE_OPTIONS: `--require ${faults}`, PROOF_MODE: mode } },
    )
  const [a, b, d] = await Promise.all([fault('reject-module', 8000), fault('reject-plain', 1500), fault('throw-module', 8000)])
  check('a MODULE_NOT_FOUND rejection in a live session exits 1', a.status === 1, `status ${a.status}`)
  check('…inside the bound (never an idle)', a.ms < 6000, `${a.ms}ms`)
  check('…with the card: cause names the module, consequence, next, report', a.stderr.includes(CARD) && /cause:\s+Cannot find module 'undici'/.test(a.stderr) && /consequence:\s+the session was stopped/.test(a.stderr) && /next:\s+redeploy the runtime/.test(a.stderr) && /report:\s+\S+crash-\d+-boot\.json/.test(a.stderr), a.stderr.slice(-400))
  check('a plain background rejection keeps the log-only posture: the session lives on, no card', b.status === 'alive' && !b.stderr.includes(CARD), `status ${b.status} stderr ${b.stderr.slice(-200)}`)
  check('a MODULE_NOT_FOUND uncaught exception in a live session exits 1 with the card', d.status === 1 && d.stderr.includes(CARD) && /Cannot find module 'undici'/.test(d.stderr), `status ${d.status} ${d.stderr.slice(-300)}`)
}

section('§3 — the shipped artifact out of tree: the real boot path, unshimmed and with an injected boot failure')
{
  const dist = join(ROOT, 'dist', 'mercury.mjs')
  if (!existsSync(dist)) {
    check('dist/mercury.mjs present (run `bun run build.ts`; the build suite prebuilds it)', false)
  } else {
    const iso = join(work, 'iso')
    mkdirSync(iso, { recursive: true })
    mkdirSync(isoHome, { recursive: true })
    copyFileSync(dist, join(iso, 'mercury.mjs'))
    for (const chunk of readDistCliChunks(dirname(dist))) copyFileSync(join(dirname(dist), chunk), join(iso, chunk))
    const bundle = join(iso, 'mercury.mjs')

    const plain = run([bundle, 'health', '--json'], cleanEnv({ CI: 'true' }), 90_000, iso)
    check('health --json out of tree exits 0|3 (init() ran through the bundled transport owners; 3 = the signed-out verdict fault)', plain.status === 0 || plain.status === 3, `status ${plain.status} signal ${plain.signal} ${plain.stderr.slice(0, 300)}`)
    check('…with no module-load failure and no card on stderr', !/Cannot find module|MERCURY COULD NOT START/.test(plain.stderr), plain.stderr.slice(0, 300))

    const shim = join(work, 'boot-fault.cjs')
    writeFileSync(
      shim,
      [
        "const Module = require('node:module')",
        'const original = Module.prototype.require',
        'Module.prototype.require = function patched(id) {',
        "  if (id === 'node:tls' && process.env.PROOF_BOOT_FAULT === 'module') {",
        "    const err = new Error(\"Cannot find module 'node:tls' (proof injection: a module the artifact cannot load)\")",
        "    err.code = 'MODULE_NOT_FOUND'",
        '    throw err',
        '  }',
        "  if (id === 'node:tls' && process.env.PROOF_BOOT_FAULT === 'plain') throw new Error('boot seam threw')",
        '  return original.apply(this, arguments)',
        '}',
        '',
      ].join('\n'),
    )
    const pem = join(work, 'extra-ca.pem')
    writeFileSync(pem, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n')
    const injected = run(['--require', shim, bundle, 'health', '--json'], cleanEnv({ CI: 'true', NODE_EXTRA_CA_CERTS: pem, PROOF_BOOT_FAULT: 'module' }), 30_000, iso)
    check('an injected module-load failure on the real boot path exits 1 (never idles)', injected.status === 1, `status ${injected.status} signal ${injected.signal}`)
    check('…inside the bound', injected.ms < 20_000, `${injected.ms}ms`)
    check('…with the card naming the module and the next action', injected.stderr.includes(CARD) && /Cannot find module 'node:tls'/.test(injected.stderr) && /next:\s+redeploy the runtime/.test(injected.stderr), injected.stderr.slice(0, 400))
    const seam = run(['--require', shim, bundle, 'health', '--json'], cleanEnv({ CI: 'true', NODE_EXTRA_CA_CERTS: pem, PROOF_BOOT_FAULT: 'plain' }), 30_000, iso)
    check('the boot catch exits 1 with the card for a non-module error', seam.status === 1 && seam.stderr.includes(CARD) && /cause:\s+Error: boot seam threw/.test(seam.stderr) && /next:\s+run again with --debug/.test(seam.stderr), `status ${seam.status} ${seam.stderr.slice(0, 300)}`)
    check('…inside the bound', seam.ms < 6000, `${seam.ms}ms`)
  }
}

rmSync(work, { recursive: true, force: true })

console.log('\n' + '═'.repeat(76))
if (failures === 0) console.log('✅ ALL BOOT-CRASH-SURFACE PROOFS PASS')
else console.log(`❌ ${failures} BOOT-CRASH-SURFACE PROOF(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
