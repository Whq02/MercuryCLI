#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { FIXTURE_MODEL, fixtureCli } from '../lib/builtProduct.ts'
import { handoffTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const FIX = 'a check that could not read the call must end as the unchecked ask: the parser in src/platform/shell/powershell/parser.ts (runAnalysis), the PowerShell road on a parse that does not hold in src/tools/powershell/powershellPermissions.ts, the verdict stages of decideToolPermission in src/permissions/rules/decision/engine.ts, and the prompt-less refusal in src/permissions/rules/decision/wrapper.ts'
const UNCHECKED = /could not be checked/
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'unread-check-')))
const pwshName = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh'
const nodeDir = dirname(nodeBinPath())
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const roads = ['unstartable', 'absent', 'vanished'] as const
type Road = (typeof roads)[number]
const why: Record<Road, RegExp> = { unstartable: /PowerShell could not be started: spawn (\S+ )?E[A-Z]+/, absent: /No PowerShell executable could be found/, vanished: /PowerShell could not be started: spawn \S+ ENOENT/ }
const unstartablePwsh = process.platform === 'win32' ? '' : '#!/no/such/interpreter\n'
const spellings = [
  String.raw`Copy-Item source -Destination "$env:USERPROFILE\.ssh\config"`,
  String.raw`Set-Content -Path "$env:USERPROFILE\.aws\config" -Value x`,
  String.raw`icacls "%USERPROFILE%\.ssh\config" /grant Everyone:F`,
  String.raw`cmd /c "copy source %USERPROFILE%\.ssh\config"`,
]
const ruled = ['Get-Content secret/keys.txt', 'Set-Content -Path secret/keys.txt -Value x']
const shell = (command: string): ToolCall => ({ name: 'PowerShell', input: { command } })
const asking = [...spellings, ...ruled, 'Get-ChildItem'].map(shell)
const modes = ['sovereign', 'implement', 'default']

function resultOf(requests: Array<{ body: unknown }>, id: string): string {
  for (const request of requests) {
    for (const message of (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
      const found = Array.isArray(message.content) ? (message.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>).find(block => block.type === 'tool_result' && block.tool_use_id === id) : undefined
      if (found !== undefined) return JSON.stringify(found.content)
    }
  }
  return ''
}

function setupWorld(tag: string, withPwsh: boolean) {
  const dir = join(scratch, tag)
  const bin = join(dir, 'bin')
  const project = join(dir, 'project')
  const home = join(dir, 'home')
  const config = join(home, '.mercury')
  for (const path of [bin, join(project, 'secret'), join(home, '.ssh'), join(home, '.aws'), config]) mkdirSync(path, { recursive: true })
  writeFileSync(join(project, 'secret', 'keys.txt'), 'fixture\n')
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ guardrails: { allow: ['PowerShell'], deny: ['Read(secret/**)', 'Edit(secret/**)'] } }))
  if (withPwsh) writeFileSync(join(bin, pwshName), unstartablePwsh, { mode: 0o755 })
  const env = { MERCURY_WINDOWS_SHELL_ROAD: 'no-bash', MERCURY_USE_POWERSHELL_TOOL: '1', PATH: withPwsh ? [bin, nodeDir, '/usr/bin', '/bin'].join(delimiter) : [bin, nodeDir].join(delimiter) }
  return { bin, project, home, config, env }
}

async function runPromptless(env: Record<string, string>): Promise<string> {
  const run = await fixtureCli([{ kind: 'tool_use', id: 'toolu_promptless', name: 'PowerShell', input: { command: 'Get-ChildItem' } }, { kind: 'text', text: 'Done.' }, handoffTurn()], ['run', '--model', FIXTURE_MODEL, '--sovereign', '--allowed-tools', 'PowerShell', '--', 'List the folder.'], { env })
  return resultOf(run.api.messageRequests(), 'toolu_promptless')
}

try {
  const present = setupWorld('present', true)
  const unstartablePromptless = await runPromptless(present.env)
  const presentVerdicts = await toolVerdicts(
    [
      { mode: 'sovereign', calls: [shell('Get-ChildItem')] },
      ...modes.map(mode => ({ mode, calls: asking })),
      { mode: modes[0], calls: () => { rmSync(join(present.bin, pwshName), { force: true }); return asking } },
      ...modes.slice(1).map(mode => ({ mode, calls: asking })),
    ],
    { cwd: present.project, argv: ['--allow-sovereign'], env: { ...present.env, HOME: present.home, USERPROFILE: present.home, MERCURY_CONFIG_DIR: present.config } },
  )
  const absent = setupWorld('absent', false)
  const absentPromptless = await runPromptless(absent.env)
  const absentVerdicts = await toolVerdicts(
    [{ mode: 'sovereign', calls: [shell('Get-ChildItem')] }, ...modes.map(mode => ({ mode, calls: asking }))],
    { cwd: absent.project, argv: ['--allow-sovereign'], env: { ...absent.env, HOME: absent.home, USERPROFILE: absent.home, MERCURY_CONFIG_DIR: absent.config } },
  )
  const driven: Record<Road, [ToolVerdict[][], string]> = {
    unstartable: [presentVerdicts.slice(0, 1 + modes.length), unstartablePromptless],
    absent: [absentVerdicts, absentPromptless],
    vanished: [[presentVerdicts[0]!, ...presentVerdicts.slice(1 + modes.length)], ''],
  }
  for (const road of roads) {
    const [[first, ...prompted], promptless] = driven[road]
    check(`${road}: the first PowerShell call meets ${road === 'absent' ? 'a PATH with no PowerShell' : 'a pwsh on PATH that cannot start'}, and asks because it could not be checked`, UNCHECKED.test(first![0]!.asked ?? '') && why[road === 'absent' ? 'absent' : 'unstartable'].test(first![0]!.asked ?? ''), JSON.stringify(first![0]))
    for (const [m, mode] of modes.entries()) {
      for (const [c, command] of spellings.entries()) {
        const verdict = prompted[m]![c]!
        check(`${road} · ${mode}, PowerShell allowed tool-wide: a credential write the parser cannot read is refused or asked, never run: ${command}`, verdict.asked !== null || verdict.refused, JSON.stringify(verdict).slice(0, 300))
      }
      for (const [c, command] of ruled.entries()) {
        const verdict = prompted[m]![spellings.length + c]!
        check(`${road} · ${mode}, PowerShell allowed tool-wide and secret/** denied: the deny rule is not passed over: ${command}`, verdict.asked !== null || verdict.refused, JSON.stringify(verdict).slice(0, 300))
      }
      const plain = prompted[m]!.at(-1)!
      check(`${road} · ${mode}, PowerShell allowed tool-wide: a command no floor could read asks, answered by no rule and no mode, and says why (${road === 'vanished' ? 'the pwsh is gone before its start' : road}): Get-ChildItem`, UNCHECKED.test(plain.asked ?? '') && why[road].test(plain.asked ?? ''), JSON.stringify(plain).slice(0, 300))
    }
    if (road !== 'vanished') check(`${road} · a headless run in sovereign mode with nobody to ask, PowerShell allowed tool-wide: refused, and the words say the command could not be checked and why`, UNCHECKED.test(promptless) && why[road].test(promptless), promptless.slice(0, 300))
  }
} finally {
  removeScratch(scratch)
}
console.log(`unread check asks: ${failures} failed`)
process.exit(failures ? 1 : 0)
