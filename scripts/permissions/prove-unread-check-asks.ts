import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2] ?? join(import.meta.dir, '../..'))
const road = process.argv[3]
const roads = ['unstartable', 'absent', 'vanished', 'engine'] as const
type Road = (typeof roads)[number]
const pwshName = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh'
const binOf = (scratch: string, name: string): string => join(scratch, `bin-${name}`)

if (road === undefined) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'unread-check-')))
  const home = join(scratch, 'home')
  mkdirSync(home, { recursive: true })
  for (const name of ['unstartable', 'absent', 'vanished'] as const) mkdirSync(binOf(scratch, name))
  writeFileSync(join(binOf(scratch, 'unstartable'), pwshName), '', { mode: 0o755 })
  writeFileSync(join(binOf(scratch, 'vanished'), pwshName), '', { mode: 0o755 })
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'))
  const pathOf: Record<Road, string> = {
    unstartable: [binOf(scratch, 'unstartable'), process.env.PATH ?? ''].join(delimiter),
    absent: binOf(scratch, 'absent'),
    vanished: [binOf(scratch, 'vanished'), process.env.PATH ?? ''].join(delimiter),
    engine: process.env.PATH ?? '',
  }
  let checks = 0
  let failures = 0
  try {
    for (const name of roads) {
      const child = spawnSync(process.execPath, [import.meta.filename, root, name, scratch], {
        stdio: 'inherit',
        env: { ...inherited, PATH: pathOf[name], HOME: home, USERPROFILE: home },
      })
      const tally = join(scratch, `${name}.json`)
      if (!existsSync(tally)) {
        console.log(`[FAIL] the ${name} road ended without its tally (status ${child.status}, signal ${child.signal})`)
        checks++
        failures++
        continue
      }
      const counted = JSON.parse(readFileSync(tally, 'utf8')) as { checks: number; failures: number }
      checks += counted.checks
      failures += counted.failures
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  console.log(`unread check asks: ${checks} checks, ${failures} failed`)
  process.exit(failures ? 1 : 0)
}

const scratch = process.argv[4]!
const home = join(scratch, 'home')
const project = join(scratch, `project-${road}`)
for (const path of [project, join(project, 'secret'), join(home, '.ssh'), join(home, '.aws')]) mkdirSync(path, { recursive: true })
writeFileSync(join(project, 'secret', 'keys.txt'), 'fixture\n')
process.env.HOME = home
process.env.USERPROFILE = home
process.env.MERCURY_CONFIG_DIR = join(scratch, `config-${road}`)
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
process.chdir(project)
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const load = (file: string) => import(pathToFileURL(join(root, file)).href)
const { getEmptyToolPermissionContext } = await load('src/tools/kit/tool.ts')
const { decideToolPermission } = await load('src/permissions/rules/decision/engine.ts')
const { decideToolPermissionWithModes } = await load('src/permissions/rules/decision/wrapper.ts')
const { PowerShellTool } = await load('src/tools/powershell/PowerShellTool.tsx')
const { parsePowerShellCommand } = await load('src/platform/shell/powershell/parser.ts')
const { getCachedPowerShellPath } = await load('src/platform/shell/powershellDetection.ts')
const { z } = await import('zod/v4')

const unreadHint = 'a check that could not read the call must end as the unchecked ask: the parser in src/platform/shell/powershell/parser.ts (runAnalysis), the PowerShell road on a parse that does not hold in src/tools/powershell/powershellPermissions.ts, the verdict stages of decideToolPermission in src/permissions/rules/decision/engine.ts, and the prompt-less refusal in src/permissions/rules/decision/wrapper.ts'
let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${road} · ${label}${ok ? '' : ` — ${detail}${detail ? ' — ' : ''}${unreadHint}`}`)
}
type Rules = { allow?: string[]; deny?: string[] }
function context(mode: string, rules: Rules = {}, promptless = false) {
  const state = {
    toolPermissionContext: {
      ...getEmptyToolPermissionContext(), mode,
      alwaysAllowRules: { userSettings: rules.allow ?? [] },
      alwaysDenyRules: { userSettings: rules.deny ?? [] },
      alwaysAskRules: { userSettings: [] },
      ...(promptless ? { shouldAvoidPermissionPrompts: true } : {}),
    },
    tasks: {},
    sessionHooks: new Map(),
  }
  return { getAppState: () => state, setAppState: () => {}, abortController: new AbortController(), readFileState: new Map(), messages: [], options: { tools: [] } }
}
type Decided = { behavior: string; message?: string; decidedBy: string }
async function decide(tool: unknown, input: Record<string, unknown>, mode: string, rules: Rules = {}): Promise<Decided> {
  try {
    const { decision, trace } = await decideToolPermission(tool, input, context(mode, rules))
    return { behavior: decision.behavior, message: decision.message, decidedBy: trace.decidedBy }
  } catch (error) {
    return { behavior: 'threw', message: String(error), decidedBy: 'none' }
  }
}
async function promptless(tool: unknown, input: Record<string, unknown>, mode: string, rules: Rules = {}): Promise<Decided> {
  try {
    const { decision, wrapper } = await decideToolPermissionWithModes(tool, input, context(mode, rules, true), { message: { id: 'unread' } }, 'toolu_unread', { runHeadlessHooks: async () => null })
    return { behavior: decision.behavior, message: decision.message, decidedBy: wrapper.decidedBy }
  } catch (error) {
    return { behavior: 'threw', message: String(error), decidedBy: 'none' }
  }
}
const shown = (verdict: Decided): string => `${verdict.behavior} at ${verdict.decidedBy}: ${String(verdict.message ?? '').slice(0, 300)}`
const modes = ['sovereign', 'implement', 'default']

try {
  if (road === 'engine') {
    const probe = {
      name: 'Probe',
      inputSchema: z.object({}).passthrough(),
      checkPermissions: async () => {
        throw new Error('the check broke')
      },
    }
    for (const mode of modes) {
      for (const rules of [{}, { allow: ['Probe'] }]) {
        const verdict = await decide(probe, {}, mode, rules)
        check(`${mode}${rules.allow ? ', the tool allowed by rule' : ''}: a permission check that throws ends as the unchecked ask, not passthrough`, verdict.behavior === 'ask' && verdict.decidedBy === 'uncheckedAsk' && /could not be checked/.test(verdict.message ?? '') && (verdict.message ?? '').includes('the check broke'), shown(verdict))
      }
    }
    for (const mode of ['sovereign', 'default']) {
      const refused = await promptless(probe, {}, mode, { allow: ['Probe'] })
      check(`${mode}, prompt-less, the tool allowed by rule: refused, and the words say the call could not be checked and why`, refused.behavior === 'deny' && /could not be checked/.test(refused.message ?? '') && (refused.message ?? '').includes('the check broke'), shown(refused))
    }
  } else {
    const planted = join(binOf(scratch, road), pwshName)
    const found = await getCachedPowerShellPath()
    if (road === 'absent') {
      check('the premise: no PowerShell is on this road\'s PATH', found === null, `the lookup found ${found}`)
    } else {
      check('the premise: the lookup takes the pwsh planted first on this road\'s PATH', found !== null && resolve(found) === resolve(planted), `the lookup found ${found}`)
    }
    let delivered = ''
    if (road === 'unstartable') {
      delivered = await new Promise<string>(settle => {
        try {
          execFile(planted, ['-NoProfile', '-Command', '1'], { windowsHide: true, timeout: 5000 }, error => settle(error ? `calls back with ${(error as NodeJS.ErrnoException).code ?? error.message}` : 'runs'))
        } catch (error) {
          settle(`throws ${(error as NodeJS.ErrnoException).code ?? String(error)} as it is called`)
        }
      })
    }
    if (road === 'vanished') rmSync(planted, { force: true })

    const spellings = [
      String.raw`Copy-Item source -Destination "$env:USERPROFILE\.ssh\config"`,
      String.raw`Set-Content -Path "$env:USERPROFILE\.aws\config" -Value x`,
      String.raw`icacls "%USERPROFILE%\.ssh\config" /grant Everyone:F`,
      String.raw`cmd /c "copy source %USERPROFILE%\.ssh\config"`,
    ]
    const ruled: Array<[string, Rules]> = [
      ['Get-Content secret/keys.txt', { allow: ['PowerShell'], deny: ['Read(secret/**)'] }],
      ['Set-Content -Path secret/keys.txt -Value x', { allow: ['PowerShell'], deny: ['Edit(secret/**)'] }],
    ]
    for (const mode of modes) {
      for (const command of spellings) {
        const verdict = await decide(PowerShellTool, { command }, mode, { allow: ['PowerShell'] })
        check(`${mode}, PowerShell allowed tool-wide: a credential write the parser cannot read is refused or asked, never allowed: ${command}`, verdict.behavior === 'deny' || verdict.behavior === 'ask', shown(verdict))
      }
      for (const [command, rules] of ruled) {
        const verdict = await decide(PowerShellTool, { command }, mode, rules)
        check(`${mode}, PowerShell allowed tool-wide, ${rules.deny![0]} denied: the session's own deny rule is not passed over: ${command}`, verdict.behavior === 'deny' || verdict.behavior === 'ask', shown(verdict))
      }
      const plain = await decide(PowerShellTool, { command: 'Get-ChildItem' }, mode, { allow: ['PowerShell'] })
      check(`${mode}, PowerShell allowed tool-wide: a command no floor could read is the unchecked ask, answered by no rule and no mode: Get-ChildItem`, plain.behavior === 'ask' && plain.decidedBy === 'uncheckedAsk' && /could not be checked/.test(plain.message ?? ''), shown(plain))
    }
    let why = ''
    let parse: unknown
    try {
      parse = await parsePowerShellCommand('Get-ChildItem')
    } catch (error) {
      parse = { threw: String(error) }
    }
    const answered = parse as { valid?: boolean; errors?: Array<{ errorId: string; message: string }>; threw?: string }
    why = answered.errors?.[0]?.message ?? ''
    const expected = road === 'absent' ? 'NoPowerShell' : 'PwshSpawnError'
    check(`the parser answers ${road === 'absent' ? 'a PATH with no PowerShell' : road === 'vanished' ? 'a pwsh gone before its start (the error arrives through the callback)' : `a pwsh that cannot start (here its start ${delivered})`} as ${expected}, and never throws`, answered.valid === false && answered.errors?.[0]?.errorId === expected, JSON.stringify(answered).slice(0, 300))
    for (const [mode, rules] of [['sovereign', { allow: ['PowerShell'] }], ['default', { allow: ['PowerShell'] }], ['default', {}]] as Array<[string, Rules]>) {
      const refused = await promptless(PowerShellTool, { command: 'Get-ChildItem' }, mode, rules)
      check(`${mode}, prompt-less${rules.allow ? ', PowerShell allowed tool-wide' : ''}: refused, and the words say the command could not be checked and why`, refused.behavior === 'deny' && /could not be checked/.test(refused.message ?? '') && why !== '' && (refused.message ?? '').includes(why), `${shown(refused)} (the parser's why: ${why || 'none'})`)
    }
  }
} finally {
  writeFileSync(join(scratch, `${road}.json`), JSON.stringify({ checks, failures }))
}
console.log(`${road}: ${checks} checks, ${failures} failed`)
process.exit(failures ? 1 : 0)
