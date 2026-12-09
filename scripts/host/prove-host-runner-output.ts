import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { childChecks } from './fixtures/childChecks.js'
import { proofHome } from '../lib/hermetic.ts'

const windows = process.platform === 'win32'
const shell = windows ? 'powershell.exe' : '/bin/sh'
process.argv.push('--log-stderr')
const { hostRunner } = await import('../../src/models/hosting/ssh.ts')

const scratch = join(proofHome, 'runner-output')
mkdirSync(scratch)
const signal = new AbortController().signal
const gates: string[] = []
const said: string[] = []
const stderrWrite = process.stderr.write
let checks = 0
const check = (name: string, truth: unknown, detail = ''): void => { assert.ok(truth, name + (detail ? ': ' + detail : '')); checks++; console.log('PASS ' + name) }
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (what: string, test: () => boolean): Promise<void> => { for (let turn = 0; turn < 4000; turn++) { if (test()) return; await pause(5) } throw new Error('never came: ' + what + ' (waited 20 s; the stand-in child of scripts/host/prove-host-runner-output.ts did not reach that state, so look at hostRunner.run in src/models/hosting/ssh.ts)') }

type End = { output?: string; error?: string }
const WAIT = 'held() { n=0; while [ ! -e "$1" ] && [ "$n" -lt 6000 ]; do sleep 0.01; n=$((n+1)); done; }; '
const psPath = (file: string): string => "'" + file.replaceAll("'", "''") + "'"
const encoded = (script: string): string => Buffer.from("$ProgressPreference='SilentlyContinue'; " + script, 'utf16le').toString('base64')
const psHeld = (file: string): string => '$until = [DateTime]::Now.AddSeconds(60); while (-not [IO.File]::Exists(' + psPath(file) + ') -and [DateTime]::Now -lt $until) { [Threading.Thread]::Sleep(10) }'
const psSay = (word: string): string => "[Console]::Out.Write('" + word + "' + [char]10)"
function windowsChild(first: string, late: string, keepsPipe: boolean, gate: string, pids: string, last: string): string {
  const descendant = psHeld(gate) + '; ' + psSay(late) + (keepsPipe ? '; ' + psHeld(last) : '')
  return encoded(psSay(first) + "; $start = New-Object System.Diagnostics.ProcessStartInfo 'powershell.exe'; $start.Arguments = '-NoProfile -NonInteractive -EncodedCommand " + encoded(descendant) + "'; $start.UseShellExecute = $false; $descendant = [System.Diagnostics.Process]::Start($start); [IO.File]::WriteAllText(" + psPath(pids + '.part') + ', "$PID $($descendant.Id)"); [IO.File]::Move(' + psPath(pids + '.part') + ', ' + psPath(pids) + ')')
}
function start(name: string, first: string, late: string, keepsPipe: boolean) {
  const [gate, pids, last] = ['gate', 'pids', 'last'].map(part => join(scratch, name + '.' + part)) as [string, string, string]
  gates.push(gate, last)
  const script = WAIT + 'echo ' + first + '; ( held "$1"; echo ' + late + (keepsPipe ? '; held "$3"' : '') + ' ) & echo "$$ $!" > "$2.part"; mv "$2.part" "$2"'
  let settled = false
  const args = windows ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', windowsChild(first, late, keepsPipe, gate, pids, last)] : ['-c', script, 'sh', gate, pids, last]
  const end: Promise<End> = hostRunner.run(shell, args, signal, 20_000).then(output => { settled = true; return { output } }, (error: Error) => { settled = true; return { error: error.message } })
  const exited = async (): Promise<number> => {
    await until('the pids of the child that ' + name, () => existsSync(pids))
    const [child, descendant] = readFileSync(pids, 'utf8').trim().split(' ').map(Number) as [number, number]
    await until('the exit of the child that ' + name, () => !alive(child))
    return descendant
  }
  return { end, exited, release: () => writeFileSync(gate, ''), settled: () => settled }
}

try {
  process.stderr.write = ((chunk: unknown) => { said.push(String(chunk)); return true }) as typeof process.stderr.write
  const ends = start('ends', 'early', 'late', false)
  await ends.exited()
  ends.release()
  const whole = await ends.end
  check('a child whose output is delivered after its exit is read whole', whole.output === 'early\nlate\n', JSON.stringify(whole) + ' — expected early then late; change the exit and close handling of hostRunner.run in src/models/hosting/ssh.ts so output delivered after the child exits is still read')

  const holds = start('holds', 'before', 'after', true)
  const holder = await holds.exited()
  holds.release()
  const clean = await hostRunner.run(windows ? process.execPath : '/bin/sh', windows ? ['-e', "process.stdout.write('clean\\n')"] : ['-c', 'echo clean'], signal, 20_000)
  check('a child that ends cleanly settles at once: a held child that exited before it began is still in its grace', clean === 'clean\n' && !holds.settled(), JSON.stringify({ clean, heldSettled: holds.settled() }) + ' — change the exit handling of hostRunner.run in src/models/hosting/ssh.ts so a cleanly ended child settles at once while a held child stays inside EXIT_OUTPUT_GRACE_MS')
  const atGrace = await holds.end
  const lines = said.filter(line => line.includes(shell + ' exited and its output had not ended'))
  check('a child whose descendant keeps the pipe open settles at the grace with everything written before it, not at the run\'s timeout, and the debug log says so once', atGrace.output === 'before\nafter\n' && alive(holder) && lines.length === 1, JSON.stringify({ atGrace, holderAlive: alive(holder), lines }) + ' — change the exit handler of hostRunner.run in src/models/hosting/ssh.ts so it settles at EXIT_OUTPUT_GRACE_MS with the output read so far and logs the exited-and-output-had-not-ended line once')
  console.log('HOST RUNNER OUTPUT GREEN — ' + checks + ' checks; three stand-in children through hostRunner.run, their late output released by the proof')
} finally {
  process.stderr.write = stderrWrite
  for (const gate of gates) writeFileSync(gate, '')
}

assert.ok(childChecks('cloud-ci/rentalChecks.ts'), 'cloud CI rental and Git synchronization checks failed')
assert.ok(childChecks('cloud-ci/presentationChecks.ts'), 'change the cloud presenter, not the piped rows')
