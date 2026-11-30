#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { slashed } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'listings-')))
const RUN = join(scratch, 'run')
mkdirSync(RUN)
mkdirSync(join(scratch, 'home'))
const previousCwd = process.cwd()
process.chdir(RUN)
process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
for (const key of ['MERCURY_HOME', 'MERCURY_SKIP_PERMISSIONS', 'MERCURY_WARDS', 'MERCURY_SHELL_ENGINE', 'MERCURY_WINDOWS_SHELL_ROAD']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { decideToolPermissionWithModes } = await import('../../src/permissions/rules/decision/wrapper.ts')
const { bashToolHasPermission } = await import('../../src/tools/shell/bashPermissions.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
const { setOriginalCwd, setCwdState, setSessionTrustAccepted } = await import('../../src/boot/process-state/processState.ts')
const { shippedBashOnDisk } = await import('../../src/platform/shell/shellRecord.ts')
const { resolveBrushPackDir } = await import('../../src/platform/shell/brushPack.ts')
const { windowsBashCandidates } = await import('../../src/platform/shell/windowsShellRoad.ts')
setSessionTrustAccepted(true)
enableConfigs()
setOriginalCwd(RUN)
setCwdState(RUN)

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks += 1
  if (!ok) failures += 1
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 900)}` : ''}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}`)

const LISTS = [
  ...[...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => `declare -${letter}`),
  'declare -pf', 'declare -p -f', 'declare -fx', 'declare -pX', 'typeset -p', 'typeset -f', 'typeset -F', 'typeset -r',
]
const PRINTS = [
  'declare -p PATH', 'declare -p PATH HOME', 'declare -p kept held arr', 'declare -p nosuch_name', 'declare -p ref', 'declare -p RANDOM',
  'declare -f greet', 'declare -F greet', 'declare -pf greet', 'declare -f nosuch_function',
  'typeset -p PATH', 'typeset -f greet', 'typeset -F greet',
]
const ALIASES = ['alias', 'alias -p', 'alias ll', 'alias ll la', 'alias -p ll', 'alias nosuch', 'alias g++ k9s docker-compose ..']
const PIPED = ['declare -F | wc -l', 'alias | wc -l', 'declare -p PATH && alias ll', 'declare -F greet > /dev/null && echo defined']
const READS = [...LISTS, ...PRINTS, ...ALIASES, ...PIPED]

const WRITES_OR_UNPROVEN = [
  'declare -p X=1', 'declare -f X=1', 'declare -F X=1', "declare -p 'X=1'", 'declare -p "X=1"', 'declare -p X\\=1', 'V=X=1; declare -p $V', 'declare -p $V', 'declare -p "$V"',
  'declare -p X Y=1', 'declare -pX Y', 'declare -p -- X', 'declare +x', 'declare +x PATH', 'declare -p +x', 'declare -p PATH -x',
  'declare -r X', 'declare -i n', 'declare -a list', 'declare -A map', 'declare -n ref', 'declare -l X', 'declare -u X', 'declare -c X',
  'declare -px X', 'declare -pg X', 'declare -pr X', 'declare -fx greet', 'typeset -fx greet', 'declare -f -x greet', 'declare -x -f greet', 'declare -p -r X', 'declare -r -p X',
  "declare -p 'a[1]'", 'declare -p a[1]', "declare -f 'a[$(id)]'", 'declare -p *', 'declare -p9', 'declare -p- X', 'declare --p', 'declare -é', "declare '-p' PATH", 'declare -p my-function', 'declare -',
  'readonly', 'readonly -p', 'readonly -f', 'local', 'local -', 'export -f', 'export -f greet', 'readonly X', 'local X',
  "alias ll='ls -l'", 'alias ll=x', 'alias -p ll=x', "alias 'll=x'", 'alias "ll=x"', 'alias ll\\=x', 'V=ll=x; alias $V', 'alias $V', 'alias "$V"',
  'alias ll la=x', 'alias -p ll la=x', 'alias -x', 'alias -g ll', 'alias --', 'alias -- ll', 'alias +g', 'alias -p9', "alias 'a[1]'", 'alias *', 'alias l?', 'alias ~', "alias 'x$(id)'", "alias 'x`id`'", "alias 'l l'", "alias ''",
  'hash', 'trap -p', 'complete -p', 'bind -p', 'enable -n', "eval 'declare -p'", 'builtin alias', 'command alias',
]

type Road = 'default' | 'an allow rule for Bash' | 'headless under an allow rule for Bash'
type Decision = { behavior: string; message?: string; decisionReason?: { type?: string; reason?: string } }
const bash = {
  name: 'Bash',
  inputSchema: z.object({ command: z.string() }),
  checkPermissions: (input: { command: string }, context: { getAppState: () => { toolPermissionContext: unknown } }) => bashToolHasPermission(input, context.getAppState().toolPermissionContext as never),
} as never

async function decide(command: string, road: Road): Promise<Decision> {
  const state = {
    toolPermissionContext: {
      ...getEmptyToolPermissionContext(),
      mode: 'default',
      alwaysAllowRules: road === 'default' ? {} : { cliArg: ['Bash'] },
      shouldAvoidPermissionPrompts: road === 'headless under an allow rule for Bash',
    },
  }
  const context = { abortController: new AbortController(), getAppState: () => state, setAppState: () => {}, messages: [], options: {} } as never
  const outcome = await decideToolPermissionWithModes(bash, { command }, context, { message: { id: 'listings' } } as never, 'listings')
  return outcome.decision as Decision
}
const said = (decision: Decision): string => `${decision.behavior}${decision.decisionReason?.type ? ` (${decision.decisionReason.type})` : ''}${decision.message ? `: ${decision.message.replaceAll('\n', ' ').slice(0, 200)}` : ''}`
const DOOR = 'declaration() in src/permissions/rules/decision/command-analysis/exactCommands.ts lets a declare or typeset that only lists or prints pass, and evaluatingBuiltin in src/platform/shell/bash/ast.ts an alias that only prints'

console.log('prove-declare-and-alias-listings — the reading forms of declare, typeset and alias pass the shell door, and only read in every shell the product runs')

try {
  section(`§1 under an allow rule for Bash, each of the ${READS.length} reading forms runs`)
  for (const command of READS) {
    const decision = await decide(command, 'an allow rule for Bash')
    check(`runs: ${command}`, decision.behavior === 'allow', `${said(decision)} — ${DOOR}`)
  }

  section(`§2 each of the ${WRITES_OR_UNPROVEN.length} forms that can assign, define or evaluate, or that the door cannot read, still asks under that rule`)
  for (const command of WRITES_OR_UNPROVEN) {
    const decision = await decide(command, 'an allow rule for Bash')
    check(`asks: ${command}`, decision.behavior === 'ask' && decision.decisionReason?.type === 'safetyCheck', `${said(decision)} — it must go on asking: tighten ${DOOR}`)
  }

  section('§3 what each road does with the row\'s two commands, a print and a definition')
  {
    const table: Array<[string, Record<Road, string>]> = [
      ['declare -F | wc -l', { default: 'ask', 'an allow rule for Bash': 'allow', 'headless under an allow rule for Bash': 'allow' }],
      ['declare -p PATH', { default: 'ask', 'an allow rule for Bash': 'allow', 'headless under an allow rule for Bash': 'allow' }],
      ['alias | wc -l', { default: 'allow', 'an allow rule for Bash': 'allow', 'headless under an allow rule for Bash': 'allow' }],
      ['alias ll', { default: 'ask', 'an allow rule for Bash': 'allow', 'headless under an allow rule for Bash': 'allow' }],
      ['alias ll=x', { default: 'ask', 'an allow rule for Bash': 'ask', 'headless under an allow rule for Bash': 'deny' }],
      ['declare -r X', { default: 'ask', 'an allow rule for Bash': 'ask', 'headless under an allow rule for Bash': 'deny' }],
    ]
    for (const [command, wanted] of table) {
      for (const road of ['default', 'an allow rule for Bash', 'headless under an allow rule for Bash'] as const) {
        const decision = await decide(command, road)
        check(`${road}: ${command} → ${wanted[road]}`, decision.behavior === wanted[road], `${said(decision)} — ${DOOR}`)
      }
    }
    const listed = await decide('declare -F | wc -l', 'default')
    check('with no rule a listing is asked for as an ordinary command is, not as an unproven one', listed.behavior === 'ask' && listed.decisionReason?.type !== 'safetyCheck', said(listed))
  }

  section('§4 where alias still asks, the reason says what alias can do, of a line that defines and of one that does not')
  for (const command of ['alias ll=x', 'alias --help']) {
    const asked = await decide(command, 'an allow rule for Bash')
    check(`${command}: alias can define a name that later commands run`, asked.behavior === 'ask' && (asked.message ?? '').startsWith('alias can define a name that later commands run'), `${said(asked)} — the alias branch of evaluatingBuiltin in src/platform/shell/bash/ast.ts`)
  }

  section('§5 in every shell the product can run a command under on this machine, each reading form leaves the variable, function and alias tables as they were')
  {
    const VOLATILE = /^(?:declare -[-A-Za-z]+ )?(?:_|BASH_LINENO|PIPESTATUS|LINENO|RANDOM|SRANDOM|SECONDS|EPOCHSECONDS|EPOCHREALTIME|BASH_COMMAND|BASH_ARGC|BASH_ARGV|FUNCNAME)(?:=|$)/
    const CONTROLS: Array<[string, string]> = [
      ['a new variable', 'fresh=1'],
      ['a new function', 'fresh_function() { :; }'],
      ['a new alias', 'alias fresh_alias=ls'],
      ['an attribute alone', 'declare -r kept'],
    ]
    const canary = slashed(join(scratch, 'canary'))
    const canaryControl = slashed(join(scratch, 'canary-control'))
    const steps = [...READS.map((command): [string, string] => [command, command]), ...CONTROLS]
    const script = [
      'greet() { echo hi; }',
      "alias ll='ls -l'",
      "alias la='ls -a'",
      'arr=(1 2)',
      'kept=1',
      'export held=2',
      `declare -n ref='arr[$(: > "$CANARY")]' 2>/dev/null`,
      'snap() { set; compgen -v; compgen -A function; compgen -a; export -p; readonly -p; declare -p; declare -f; declare -F; alias; }',
      ...steps.flatMap(([, command], index) => [`printf '\\001before ${index}\\n'; snap 2>&1`, `{ ${command}; } >/dev/null 2>&1`, `printf '\\001after ${index}\\n'; snap 2>&1`]),
      ': "$(: > "$CANARY_CONTROL")"',
      "printf '\\001end\\n'",
    ].join('\n')
    const scriptPath = join(scratch, 'listings.sh')
    writeFileSync(scriptPath, `${script}\n`)

    const BASH_FLAGS = ['--norc', '--noprofile']
    const shells: Array<{ label: string; path: string; flags: string[] }> = []
    const offer = (label: string, path: string | null | undefined, flags: string[]): void => {
      if (!path || !existsSync(path)) return
      const real = realpathSync(path)
      if (!shells.some(shell => shell.path === real)) shells.push({ label, path: real, flags })
    }
    offer('the bash Mercury ships', shippedBashOnDisk()?.path, BASH_FLAGS)
    if (process.platform === 'win32') {
      const candidates = windowsBashCandidates()
      offer('the bash MERCURY_GIT_BASH_PATH names', candidates.pinned, BASH_FLAGS)
      for (const candidate of candidates.installed()) offer(`an installed bash at ${candidate.path}`, candidate.path, BASH_FLAGS)
    } else {
      const onPath = spawnSync('/bin/sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim()
      for (const path of [onPath, '/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash']) offer(`a system bash at ${path}`, path, BASH_FLAGS)
    }
    const engine = resolveBrushPackDir()
    offer('the bundled engine', engine.state === 'ok' ? engine.binaryPath : null, ['--norc', '--noprofile', '--no-config', '--disable-color'])
    check('the bash Mercury ships and its bundled engine are both here to be run', shells.some(shell => shell.label === 'the bash Mercury ships') && shells.some(shell => shell.label === 'the bundled engine'), `found: ${shells.map(shell => `${shell.label} ${shell.path}`).join(' · ') || 'none'} — run bun run setup so vendor/bash and vendor/brush are fetched`)

    for (const shell of shells) {
      const version = (spawnSync(shell.path, ['--version'], { encoding: 'utf8' }).stdout ?? '').split('\n')[0]?.trim() ?? ''
      const name = `${shell.label} (${version || shell.path})`
      const ran = spawnSync(shell.path, [...shell.flags, slashed(scriptPath)], {
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        timeout: 120_000,
        cwd: RUN,
        env: { PATH: process.env.PATH ?? '', HOME: slashed(join(scratch, 'home')), CANARY: canary, CANARY_CONTROL: canaryControl, ...(process.platform === 'win32' ? { SYSTEMROOT: process.env.SYSTEMROOT ?? '', TEMP: process.env.TEMP ?? '' } : {}) },
      })
      const parts = new Map<string, string[]>()
      for (const part of (ran.stdout ?? '').split('\u0001').slice(1)) {
        const end = part.indexOf('\n')
        parts.set(part.slice(0, end), part.slice(end + 1).split('\n').filter(line => !VOLATILE.test(line)).sort())
      }
      const whole = parts.has('end') && steps.every((_, index) => parts.has(`before ${index}`) && parts.has(`after ${index}`))
      check(`${name}: the whole script ran, a table before and after each form`, whole, `exit ${ran.status} signal ${ran.signal} · ${parts.size} parts of ${steps.length * 2 + 1} · ${(ran.stderr ?? '').slice(0, 300)}`)
      if (!whole) continue
      const moved = (index: number): string | null => {
        const before = parts.get(`before ${index}`) ?? []
        const after = parts.get(`after ${index}`) ?? []
        if (before.join('\n') === after.join('\n')) return null
        return `gained ${JSON.stringify(after.filter(line => !before.includes(line)).slice(0, 2))}, lost ${JSON.stringify(before.filter(line => !after.includes(line)).slice(0, 2))}`
      }
      check(`${name}: the tables it prints hold the fixture's variable, function and alias`, ['kept=1', 'greet ()', "alias ll='ls -l'"].every(needle => (parts.get('before 0') ?? []).some(line => line.includes(needle))), (parts.get('before 0') ?? []).slice(0, 12).join(' | '))
      const changed = READS.map((command, index) => ({ command, how: moved(index) })).filter(row => row.how !== null)
      check(`${name}: each of the ${READS.length} reading forms left the variable, function and alias tables as they were`, changed.length === 0, `${changed.map(row => `${row.command}: ${row.how}`).join(' · ')} — this form changes the shell's state in this shell, so it must ask: tighten ${DOOR}`)
      for (const [what, command] of CONTROLS) {
        check(`${name}: the same tables do show ${what} (${command})`, moved(steps.findIndex(step => step[1] === command)) !== null, 'the tables read the same before and after a command that changes them, so they prove nothing — mend snap() in this proof')
      }
    }
    check('nothing was run from an operand: the file a nameref\'s subscript would have made is not there', !existsSync(canary), `${canary} exists — a print evaluated what it named: declare -p of a name must ask`)
    check('and a substitution that does run makes its file (the canary can be seen)', existsSync(canaryControl), `${canaryControl} is absent`)
  }
} finally {
  process.chdir(previousCwd)
  removeScratch(scratch)
}

console.log(failures === 0 ? `\nprove-declare-and-alias-listings: ALL HOLD (${checks} checks)` : `\nprove-declare-and-alias-listings: ${failures} FAIL of ${checks}`)
process.exit(failures === 0 ? 0 : 1)
