#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { builtRun, fixtureCli, systemPromptOf } from '../lib/builtProduct.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail} · ` : ''}fix the Windows shell road in src/platform/shell/windowsShellRoad.ts and the records in src/platform/shell/shellRecord.ts (systemShellRecord, shellRecord, shellLineWords, shellRow)` : ''}`)
}
const section = (title: string): void => console.log(`\n${title}`)

console.log('============================================================')
console.log(' The Windows road starts no zsh, whatever the seam and whatever $SHELL names')
console.log('============================================================')

const ZSH = ['/bin/zsh', '/usr/bin/zsh', '/opt/homebrew/bin/zsh'].find(path => existsSync(path)) ?? null
if (ZSH === null) console.log('  (this machine has no zsh: the legs still run, with $SHELL naming a zsh that is not there)')

const PROBE = 'printf "%s|%s" "${BASH_VERSION:-none}" "${ZSH_VERSION:-none}"'
const PROBE_ID = 'toolu_road_probe'
type Row = { state: string; detail: string }
type Leg = { row: Row | null; line: string; tools: string[]; ran: string | null; answered: string }
type Part = { type?: string; tool_use_id?: string; content?: unknown }

const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => String((part as { text?: unknown }).text ?? '')).join('') : '')

async function leg(name: string, env: Record<string, string>): Promise<Leg> {
  const road = { SHELL: ZSH ?? '/bin/zsh', ...env }
  const [health, turn] = await Promise.all([
    builtRun(['health', '--json'], { env: road, timeoutMs: 90_000 }),
    fixtureCli([{ kind: 'tool_use', id: PROBE_ID, name: 'Bash', input: { command: PROBE } }, { kind: 'text', text: 'The probe ran.' }], ['run', '--sovereign', 'run the probe'], { env: road, timeoutMs: 90_000 }),
  ])
  let row: Row | null = null
  try {
    row = (JSON.parse(health.stdout) as { readiness: Array<Row & { id: string }> }).readiness.find(r => r.id === 'tool:shell') ?? null
  } catch {
    check(`${name}: health --json answers`, false, `exit ${health.status} · ${health.stderr.slice(-300)}`)
  }
  const requests = turn.api.messageRequests().filter(request => !request.path.includes('count_tokens'))
  const tools = ((requests[0]?.body as { tools?: Array<{ name?: string }> } | undefined)?.tools ?? []).map(tool => String(tool.name))
  const result = requests.flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Part[]) : []))).find(part => part.type === 'tool_result' && part.tool_use_id === PROBE_ID)
  const line = systemPromptOf(turn.api).split('\n').find(text => /^\s*(?:- )?Shell: /.test(text))?.trim() ?? ''
  return { row, line, tools, ran: result === undefined ? null : textOf(result.content).split('\n')[0]!, answered: turn.status === 0 && turn.stdout.includes('The probe ran.') ? '' : `exit ${turn.status} · ${turn.stderr.slice(-300)}` }
}

function holds(name: string, result: Leg): void {
  check(`${name}: the run answers`, result.answered === '', result.answered)
  check(`${name}: the health row names no zsh as the shell that runs`, result.row !== null && !/zsh[^/]* — /i.test(result.row.detail) && !result.row.detail.includes('bash or zsh'), JSON.stringify(result.row))
  check(`${name}: the prompt's shell line names no zsh`, result.line !== '' && !/zsh/i.test(result.line), result.line)
  if (result.tools.includes('Bash')) check(`${name}: a command through the road runs in no zsh`, result.ran !== null && result.ran.endsWith('|none'), JSON.stringify(result.ran))
}

const WINDOWS = process.platform === 'win32'
const ships = (result: Leg): boolean => result.row?.detail.includes('the bash Mercury ships; the Bash tool runs under it') === true && /^5\.[^|]*\|none$/.test(result.ran ?? '')
const installedServes = (result: Leg): boolean => /^bash 5\.\S* at .+ — found on this machine; the Bash tool runs under it/.test(result.row?.detail ?? '') && /^5\.[^|]*\|none$/.test(result.ran ?? '')
const locatedServes = (result: Leg): boolean => ships(result) || (WINDOWS && installedServes(result))
const LOCATED = WINDOWS ? 'the bash the locator finds on this machine serves, or the one Mercury ships where it finds none' : 'the bash Mercury ships serves'

const LEGS: Array<[string, Record<string, string>]> = [
  ['pack', { MERCURY_WINDOWS_SHELL_ROAD: 'pack' }],
  ['locate', { MERCURY_WINDOWS_SHELL_ROAD: 'locate' }],
  ['no-bash', { MERCURY_WINDOWS_SHELL_ROAD: 'no-bash' }],
  ['pinned-zsh', { MERCURY_WINDOWS_SHELL_ROAD: 'locate', MERCURY_GIT_BASH_PATH: ZSH ?? import.meta.path }],
  ['engine-pin', { MERCURY_WINDOWS_SHELL_ROAD: 'pack', MERCURY_SHELL_ENGINE: 'brush' }],
  ['system-pin', { MERCURY_WINDOWS_SHELL_ROAD: 'no-bash', MERCURY_SHELL_ENGINE: 'system' }],
]
const ran: Leg[] = []
if (WINDOWS) for (const [name, env] of LEGS) ran.push(await leg(name, env))
else ran.push(...(await Promise.all(LEGS.map(([name, env]) => leg(name, env)))))
const [pack, locate, noBash, pinned, enginePin, systemPin] = ran as [Leg, Leg, Leg, Leg, Leg, Leg]

section(`(1) every value of the seam, with $SHELL naming ${ZSH ?? '/bin/zsh'}`)
holds('seam pack', pack)
check('seam pack: the bash Mercury ships serves, and the command runs in its bash 5', ships(pack), JSON.stringify({ row: pack.row, ran: pack.ran }))
holds('seam locate', locate)
check(`seam locate: ${WINDOWS ? LOCATED : `with no bash installed where the locator looks, ${LOCATED}`}`, locatedServes(locate), JSON.stringify({ row: locate.row, ran: locate.ran }))
holds('seam no-bash', noBash)
check('seam no-bash: the bundled engine serves, or nothing does', noBash.row !== null && (noBash.row.detail.includes('the bundled shell engine') || !noBash.tools.includes('Bash')), JSON.stringify(noBash.row))

section('(2) a pin that names a zsh is not taken for a bash')
holds('seam locate, MERCURY_GIT_BASH_PATH naming a zsh', pinned)
check(`…it is passed over and named, and ${LOCATED}`, locatedServes(pinned) && pinned.row?.detail.includes('did not answer as a bash') === true, JSON.stringify({ row: pinned.row, ran: pinned.ran }))

section('(3) the engine pin and the system pin')
holds('seam pack, MERCURY_SHELL_ENGINE=brush', enginePin)
holds('seam no-bash, MERCURY_SHELL_ENGINE=system', systemPin)
check('seam no-bash with the engine turned off: no Bash tool is offered, the PowerShell tool is, and the health row says so and names the ways out', !systemPin.tools.includes('Bash') && systemPin.tools.includes('PowerShell') && systemPin.row?.state === 'unavailable' && systemPin.row.detail.includes('the Bash tool is absent from the roster'), JSON.stringify({ tools: systemPin.tools.filter(tool => /Bash|PowerShell/.test(tool)), row: systemPin.row }))

console.log(failures === 0 ? '\nprove-slow-windows-road-no-zsh: ALL LAWS HOLD' : `\nprove-slow-windows-road-no-zsh: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
