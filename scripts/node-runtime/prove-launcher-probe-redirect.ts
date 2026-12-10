#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- untyped .mjs module
import { cmdLauncher, parseEnginesNode, ps1Launcher } from '../release/launcherTemplates.mjs'

let failures = 0
const check = (name: string, cond: boolean, detail?: string): void => {
  if (cond) console.log(`  [PASS] ${name}`)
  else {
    failures++
    console.log(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''} — change cmdLauncher in scripts/release/launcherTemplates.mjs so the probe line binds stdout capture and stderr sink before the user argv`)
  }
}

const pkg = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')) as { engines?: { node?: string } }
const cmd: string = cmdLauncher(parseEnginesNode(pkg.engines?.node))
const lines = cmd.split('\r\n')
const probeLine = lines.find(l => l.includes('"%NODEBIN%" -e') && l.includes('process.stdin.isTTY')) ?? ''
const argvAt = probeLine.lastIndexOf(' -- %*')
const stdoutAt = probeLine.indexOf('>"%MERCURY_PROBE_OUT%"')
const stderrAt = probeLine.indexOf('2>nul')

console.log('\n── the probe line binds its capture before the user argv ──')
check('the probe line exists on the resolved runtime', probeLine !== '', cmd.slice(0, 200))
check('the user argv is the LAST thing on the probe line, behind the -- terminator', argvAt !== -1 && probeLine.endsWith(' -- %*'), probeLine)
check('the stdout capture is bound BEFORE the argv (a line break in argv ends a cmd line; what follows it is gone)', stdoutAt !== -1 && stdoutAt < argvAt, probeLine)
check('the stderr sink is bound BEFORE the argv for the same reason', stderrAt !== -1 && stderrAt < argvAt, probeLine)
check('the probe JS still precedes the capture (one node start, the same program)', probeLine.indexOf('process.stdin.isTTY') < stdoutAt, probeLine)

console.log('\n── the cmd.exe line cut, modelled over the template text ──')
const twoLinePrompt = 'run --format rows "Line one of this prompt says: reply with the word ALPHA.\nLine two of this prompt says: also reply with the word BRAVO."'
const expanded = probeLine.replace('%*', twoLinePrompt)
const survivor = expanded.split('\n')[0] ?? ''
check('after the cut at the line break the surviving probe command still carries its stdout capture', survivor.includes('>"%MERCURY_PROBE_OUT%"'), survivor)
check('after the cut the surviving probe command still carries its stderr sink', survivor.includes('2>nul'), survivor)
check('after the cut the probe still reads its argv behind the -- terminator', survivor.includes(' -- run '), survivor)

check('exactly one probe line', lines.filter(l => l.includes('"%NODEBIN%" -e') && l.includes('process.stdin.isTTY')).length === 1)

console.log('\n── the heal after a failed child: into the console only, never into redirected output ──')
const RESET = '\x1b[?1049l\x1b[?1004l\x1b[?25h'
const healFix = 'the post-child heal line in scripts/release/launcherTemplates.mjs must write only when its own stdout is a terminal (process.stdout.isTTY): the launcher\'s gate cannot see a redirect made on the one call'
const writtenInConsole = async (program: string): Promise<string> => {
  const scratch = mkdtempSync(join(tmpdir(), 'launcher-heal-'))
  const written = join(scratch, 'written')
  try {
    const watched = `const fs = require('node:fs'); const write = process.stdout.write.bind(process.stdout); process.stdout.write = (chunk, ...rest) => { fs.appendFileSync(${JSON.stringify(written)}, String(chunk)); return write(chunk, ...rest) }; ${program}`
    const child = Bun.spawn([process.execPath, '-e', watched], { terminal: { cols: 80, rows: 24, data() {} } })
    await child.exited
    return existsSync(written) ? readFileSync(written, 'utf8') : ''
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
for (const [name, text] of [['cmd', cmd], ['ps1', ps1Launcher(parseEnginesNode(pkg.engines?.node)) as string]] as const) {
  const program = /-e "(process\.stdout\.[^"]*\?1004l\\x1b\[\?2004l[^"]*)"/.exec(text)?.[1] ?? ''
  check(`${name}: the launcher carries one heal program for a child that ended badly`, program !== '', healFix)
  const redirected = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8' })
  check(`${name}: with stdout redirected (mercury health --json > file) the heal writes nothing`, redirected.status === 0 && redirected.stdout === '', `${JSON.stringify(redirected.stdout)} — ${healFix}`)
  const inConsole = await writtenInConsole(program)
  check(`${name}: with stdout a terminal the heal still writes its reset`, inConsole.includes(RESET), `${JSON.stringify(inConsole)} — ${healFix}`)
}

if (failures > 0) {
  console.log(`\nRED: ${failures} check(s) failed — prove-launcher-probe-redirect`)
  process.exit(1)
}
console.log('\nGREEN: the probe capture is bound before the argv — prove-launcher-probe-redirect')
process.exit(0)
