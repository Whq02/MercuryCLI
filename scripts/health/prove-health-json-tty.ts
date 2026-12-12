#!/usr/bin/env bun

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { machineJsonText } from '../../src/platform/text/machineJson.ts'

const REPO = join(import.meta.dir, '..', '..')
const BIN = join(REPO, 'dist', 'mercury.mjs')

let failures = 0
function check(name: string, cond: boolean, detail?: string): void {
  if (cond) console.log(`  ✅ ${name}`)
  else {
    failures++
    console.log(`  ❌ ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  }
}

type Check = { id: string; status: string; evidence?: unknown; fix?: unknown }
type Cert = { verdict: string; sections: Array<{ id: string; checks: Check[] }> }
const allChecks = (c: Cert): Check[] => c.sections.flatMap(s => s.checks)
const byId = (c: Cert, id: string): Check | undefined => allChecks(c).find(x => x.id === id)
const nonPass = (cert: Cert): string =>
  allChecks(cert)
    .filter(r => r.status !== 'ok' && r.status !== 'info' && r.status !== 'off')
    .map(r => `${r.id}:${r.status}`)
    .join(' ')

const scratchHome = mkdtempSync(join(tmpdir(), 'health-tty-home-'))
const scratch = mkdtempSync(join(tmpdir(), 'health-tty-'))
const NO_CREDENTIAL = { ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined, MERCURY_OAUTH_TOKEN: undefined }
const POSIX_PTY_ONLY = process.platform === 'win32'
const PTY_DRIVER = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
while True:
    try:
        data = os.read(fd, 65536)
    except OSError:
        break
    if not data:
        break
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
st = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 128 + os.WTERMSIG(st))
`

const firstJsonObject = (text: string): Cert | null => {
  const out = text.replace(/\r/g, '')
  const first = out.indexOf('{')
  if (first === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = first; i < out.length; i++) {
    const c = out[i] as string
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(out.slice(first, i + 1)) as Cert
      } catch {
        return null
      }
    }
  }
  return null
}

function ptyRun(cwd: string, args: string[], env: Record<string, string | undefined>): { out: string; threw: boolean } {
  try {
    const out = execFileSync('python3', ['-c', PTY_DRIVER, 'node', BIN, ...args], {
      cwd,
      env: { ...process.env, MERCURY_CONFIG_DIR: join(scratchHome, '.mercury'), TERM: 'xterm-256color', COLORTERM: 'truecolor', ...env },
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { out, threw: false }
  } catch (error) {
    return { out: String((error as { stdout?: unknown }).stdout ?? ''), threw: true }
  }
}

function pipedRun(cwd: string, args: string[], env: Record<string, string | undefined>): { out: string; cert: Cert | null } {
  let out = ''
  try {
    out = execFileSync('node', [BIN, ...args], {
      cwd,
      env: { ...process.env, MERCURY_CONFIG_DIR: join(scratchHome, '.mercury'), ...env },
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    out = String((error as { stdout?: unknown }).stdout ?? '')
  }
  return { out, cert: firstJsonObject(out) }
}

console.log('health --json under a real pseudo-terminal')
let piped: { out: string; cert: Cert | null } = { out: '', cert: null }
try {
  console.log('\n§1 the piped verdict equals the TTY verdict (the profile row never flips it)')
  {
    const dir = join(scratch, 'piped-vs-tty')
    mkdirSync(dir, { recursive: true })
    piped = pipedRun(dir, ['health', '--json'], NO_CREDENTIAL)
    const pipedCert = piped.cert
    check('the piped run produced a record', pipedCert !== null, 'run node dist/mercury.mjs health --json piped (build first with bun run build.ts) and make src/commands/verbs/healthJson.ts print one balanced JSON object on stdout')
    if (POSIX_PTY_ONLY) noteProofSkip('health-json-tty', 'the tty legs drive a POSIX python pty (pty.fork needs fork and termios); on win32 the piped leg runs alone')
    const tty = POSIX_PTY_ONLY ? null : ptyRun(dir, ['health', '--json'], NO_CREDENTIAL)
    const ttyCert = tty === null ? null : firstJsonObject(tty.out)
    if (tty !== null) check('the tty run produced a record (a python pty)', ttyCert !== null, `no balanced record in the transcript — tail: ${JSON.stringify(tty.out.slice(-300))} — src/commands/verbs/healthJson.ts must print the JSON record even when stdout is a TTY, with no interactive view parked first`)
    if (pipedCert !== null && ttyCert !== null) {
      const pipedRow = byId(pipedCert, 'iface-terminal')
      const ttyRow = byId(ttyCert, 'iface-terminal')
      check("piped: the profile row reads neutral 'info' naming the environmental condition", pipedRow?.status === 'info' && /environmental/.test(String(pipedRow?.evidence)), `${JSON.stringify(pipedRow)} — the not-isTTY branch of the iface-terminal check in src/platform/health/sections/interface.ts must return status info with evidence starting environmental`)
      check('tty: the profile row is NOT the environmental form', !/environmental/.test(String(ttyRow?.evidence)), `${String(ttyRow?.evidence)} — under a pty process.stdout.isTTY must be true so the iface-terminal check in src/platform/health/sections/interface.ts takes its TTY branch, not the environmental one`)
      check(
        "the piped run's verdict equals the TTY run's (the profile row no longer flips it)",
        pipedCert.verdict === ttyCert.verdict,
        `piped=${pipedCert.verdict} [${nonPass(pipedCert)}] tty=${ttyCert.verdict} [${nonPass(ttyCert)}] — the rows listed in brackets differ between the runs; the iface-terminal check in src/platform/health/sections/interface.ts must not change the verdict on a pipe`,
      )
    }
  }

  console.log('\n§2 `health --only <id>` under a pty exits unaided with the one row')
  {
    const dir = join(scratch, 'only-tty')
    mkdirSync(dir, { recursive: true })
    if (POSIX_PTY_ONLY) noteProofSkip('health-json-tty', 'the --only leg drives the same POSIX python pty; it runs on a POSIX host')
    else {
      const r = ptyRun(dir, ['health', '--only', 'build-identity'], {})
      const out = r.out.replace(/\r/g, '')
      check('PTY --only exits unaided (no parked interactive view)', !r.threw, `threw; tail: ${JSON.stringify(out.slice(-200))} — health --only must print its row and exit without opening an interactive view: see the only handling in src/commands/verbs/healthJson.ts`)
      check('…printing the one check, not the panel', out.includes('Mercury build'), `${out.slice(0, 200)} — health --only build-identity must print the Mercury build row alone: see the only handling in src/commands/verbs/healthJson.ts`)
    }
  }

  console.log('\n§3 machine JSON reads the same through any code page')
  {
    const aboveTilde = (text: string): number => [...text].filter(ch => ch.charCodeAt(0) > 0x7e).length
    const sample = { remedy: 'install it — then retry · → é 😀 \u2028', plain: 'ascii' }
    const own = JSON.stringify(sample, null, 2)
    const toPipe = machineJsonText(sample, 2, { isTTY: false }, 'win32')
    check(
      'on Windows, to an output that is not a console, the one writer gives every character above U+007E as a \\u escape, and the text reads back as the same value',
      aboveTilde(toPipe) === 0 && JSON.stringify(JSON.parse(toPipe), null, 2) === own,
      `${toPipe} — machine JSON leaves through machineJsonText in src/platform/text/machineJson.ts, which on win32 escapes every character above U+007E when the output is not a console`,
    )
    const asIs = [machineJsonText(sample, 2, { isTTY: true }, 'win32'), machineJsonText(sample, 2, { isTTY: false }, 'darwin'), machineJsonText(sample, 2, { isTTY: false }, 'linux')]
    check(
      'on a Windows console, and on macOS and Linux to any output, the one writer gives the text JSON.stringify gives',
      asIs.every(text => text === own),
      `${JSON.stringify(asIs)} — machineJsonText in src/platform/text/machineJson.ts changes nothing but a win32 output that is not a console`,
    )
    const record = piped.out.replace(/\r/g, '').trimEnd()
    if (process.platform === 'win32') {
      check(
        'health --json piped on Windows holds no character above U+007E, and the value read from it still holds its characters above U+007E',
        record !== '' && aboveTilde(record) === 0 && piped.cert !== null && aboveTilde(JSON.stringify(piped.cert)) > 0,
        `${aboveTilde(record)} character(s) above U+007E in ${record.length} — src/commands/verbs/healthJson.ts must write its record through machineJsonText (src/platform/text/machineJson.ts)`,
      )
    } else {
      check(
        'health --json piped off Windows is the text JSON.stringify writes',
        piped.cert !== null && record === JSON.stringify(piped.cert, null, 2),
        'the piped record differs from JSON.stringify of its own value — machineJsonText in src/platform/text/machineJson.ts must leave a non-Windows output as JSON.stringify writes it',
      )
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
  rmSync(scratchHome, { recursive: true, force: true })
}

if (failures > 0) {
  console.log(`\n❌ ${failures} tty check(s) failed`)
  process.exit(1)
}
console.log('\n✅ health --json holds under a real pseudo-terminal')
