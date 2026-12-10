#!/usr/bin/env bun
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

const windows = process.platform === 'win32'
type Road = 'unstartable' | 'absent' | 'vanished'
const roads: Road[] = windows ? ['unstartable', 'vanished'] : ['unstartable', 'absent', 'vanished']
const NONE_STARTS = /No PowerShell executable could be found/
const why: Record<Road, RegExp> = { unstartable: NONE_STARTS, absent: NONE_STARTS, vanished: /PowerShell could not be started: spawn \S+ ENOENT/ }
const unstartablePwsh = windows ? '' : '#!/no/such/interpreter\n'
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

function setupWorld(tag: string, pwsh: 'unstartable' | 'starts' | null) {
  const dir = join(scratch, tag)
  const bin = join(dir, 'bin')
  const project = join(dir, 'project')
  const home = join(dir, 'home')
  const config = join(home, '.mercury')
  for (const path of [bin, join(project, 'secret'), join(home, '.ssh'), join(home, '.aws'), config]) mkdirSync(path, { recursive: true })
  writeFileSync(join(project, 'secret', 'keys.txt'), 'fixture\n')
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ guardrails: { allow: ['PowerShell'], deny: ['Read(secret/**)', 'Edit(secret/**)'] } }))
  if (pwsh === 'unstartable') writeFileSync(join(bin, pwshName), unstartablePwsh, { mode: 0o755 })
  if (pwsh === 'starts' && windows) copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), join(bin, pwshName))
  if (pwsh === 'starts' && !windows) writeFileSync(join(bin, pwshName), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const env = { MERCURY_WINDOWS_SHELL_ROAD: 'no-bash', MERCURY_USE_POWERSHELL_TOOL: '1', PATH: pwsh !== null ? [bin, nodeDir, '/usr/bin', '/bin'].join(delimiter) : [bin, nodeDir].join(delimiter) }
  return { bin, project, home, config, env }
}

async function runPromptless(env: Record<string, string>): Promise<string> {
  const run = await fixtureCli([{ kind: 'tool_use', id: 'toolu_promptless', name: 'PowerShell', input: { command: 'Get-ChildItem' } }, { kind: 'text', text: 'Done.' }, handoffTurn()], ['run', '--model', FIXTURE_MODEL, '--sovereign', '--allowed-tools', 'PowerShell', '--', 'List the folder.'], { env })
  return resultOf(run.api.messageRequests(), 'toolu_promptless')
}

const opened = (world: ReturnType<typeof setupWorld>) => ({ cwd: world.project, argv: ['--allow-sovereign'], env: { ...world.env, HOME: world.home, USERPROFILE: world.home, MERCURY_CONFIG_DIR: world.config } })
const firstCall = { mode: 'sovereign', calls: [shell('Get-ChildItem')] }

try {
  const unstartable = setupWorld('unstartable', 'unstartable')
  const vanishing = setupWorld('vanished', 'starts')
  const absent = windows ? null : setupWorld('absent', null)
  const everyMode = (world: ReturnType<typeof setupWorld>): Promise<ToolVerdict[][]> => toolVerdicts([firstCall, ...modes.map(mode => ({ mode, calls: asking }))], opened(world))
  const [unstartablePromptless, unstartableVerdicts, vanishedVerdicts, absentDriven] = await Promise.all([
    runPromptless(unstartable.env),
    everyMode(unstartable),
    toolVerdicts([firstCall, ...modes.map((mode, m) => ({ mode, calls: m === 0 ? () => { rmSync(join(vanishing.bin, pwshName), { force: true }); return asking } : asking }))], opened(vanishing)),
    absent === null ? null : Promise.all([everyMode(absent), runPromptless(absent.env)]),
  ])
  const driven: Partial<Record<Road, [ToolVerdict[][], string]>> = {
    unstartable: [unstartableVerdicts, unstartablePromptless],
    vanished: [vanishedVerdicts, ''],
    ...(absentDriven === null ? {} : { absent: absentDriven }),
  }
  const meets: Record<Road, string> = { unstartable: 'a pwsh on PATH that cannot start, and no other that starts', absent: 'a PATH with no PowerShell', vanished: 'a pwsh that starts but answers nothing a parser reads' }
  for (const road of roads) {
    const [[first, ...prompted], promptless] = driven[road]!
    const passedOver = windows && road === 'unstartable'
    if (passedOver) check('unstartable: a pwsh on PATH that cannot start is passed over, and the PowerShell that starts runs the first call', first![0]!.asked === null && !first![0]!.refused && JSON.stringify(first![0]).includes('Directory'), JSON.stringify(first![0]).slice(0, 300))
    else check(`${road}: the first PowerShell call meets ${meets[road]}, and asks because it could not be checked`, UNCHECKED.test(first![0]!.asked ?? '') && (road === 'vanished' || why[road].test(first![0]!.asked ?? '')), JSON.stringify(first![0]))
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
      if (passedOver) check(`unstartable · ${mode}, PowerShell allowed tool-wide: Get-ChildItem is checked by the PowerShell that starts and runs`, plain.asked === null && !plain.refused, JSON.stringify(plain).slice(0, 300))
      else check(`${road} · ${mode}, PowerShell allowed tool-wide: a command no floor could read asks, answered by no rule and no mode, and says why (${road === 'vanished' ? 'the pwsh is gone before its start' : road}): Get-ChildItem`, UNCHECKED.test(plain.asked ?? '') && why[road].test(plain.asked ?? ''), JSON.stringify(plain).slice(0, 300))
    }
    if (passedOver) check('unstartable · a headless run in sovereign mode, PowerShell allowed tool-wide: the PowerShell that starts runs Get-ChildItem', !UNCHECKED.test(promptless) && !promptless.includes('tool_use_error'), promptless.slice(0, 300))
    else if (road !== 'vanished') check(`${road} · a headless run in sovereign mode with nobody to ask, PowerShell allowed tool-wide: refused, and the words say the command could not be checked and why`, UNCHECKED.test(promptless) && why[road].test(promptless), promptless.slice(0, 300))
  }
} finally {
  removeScratch(scratch)
}
console.log(`unread check asks: ${failures} failed`)
process.exit(failures ? 1 : 0)
