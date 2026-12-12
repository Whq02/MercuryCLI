#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { skipProof } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { judgeToolCases, type ToolCase, type ToolVerdict } from '../lib/toolVerdicts.ts'

if (process.platform === 'win32' || process.env.GITHUB_ACTIONS !== 'true') {
  skipProof('own-account-home', 'writes behind `false &&` to ~/.ssh and to Mercury\'s credential store under the running account\'s own home, spelled ~<that account>: they name a real home, so they run only on a hosted runner whose account is thrown away')
}

const FIX = 'a path spelled ~ and the running account\'s own name is read as that account\'s home: ownTilde in src/permissions/rules/protectedPaths.ts, reached through shellCredentialWritePath and shellMercurySecretPath in src/permissions/rules/shellProtectedPaths.ts'
const PROTECTED = /is a protected system or credential path/
const account = userInfo().username
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'own-account-home-')))
const home = join(scratch, 'home')
const project = join(scratch, 'project')
const config = join(home, '.mercury')
for (const path of [project, config]) mkdirSync(path, { recursive: true })
seedFirstRun(config, [project])
writeFileSync(join(config, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash', 'Edit(//**)'] } }))

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const sshConfig = `~${account}/.ssh/config`
const store = `~${account}/.mercury/.credentials.json`
const cases = (mode: string): ToolCase[] => [
  {
    label: `${mode} Bash false && printf x > ${sshConfig}: refused as the Write tool refuses it, naming .ssh, though Bash and Edit(//**) are allowed`,
    call: { name: 'Bash', input: { command: `false && printf x > ${sshConfig}` } },
    holds: (verdict: ToolVerdict) => verdict.asked === null && verdict.refused && PROTECTED.test(verdict.said) && verdict.said.includes('.ssh'),
  },
  {
    label: `${mode} Bash false && printf x > ${store}: refused without an ask as Mercury's own credential store, in words that do not call the write a read`,
    call: { name: 'Bash', input: { command: `false && printf x > ${store}` } },
    holds: (verdict: ToolVerdict) => verdict.asked === null && verdict.refused && verdict.said.includes(`Using ${store} is refused: it holds Mercury's own credentials`),
  },
]

try {
  const judged = await judgeToolCases(['default', 'implement', 'sovereign'].map(mode => ({ mode, cases: () => cases(mode) })), { cwd: project, argv: ['--allow-sovereign'], env: { HOME: home, MERCURY_CONFIG_DIR: config } })
  for (const { item, verdict } of judged) check(item.label, item.holds(verdict), JSON.stringify(verdict).slice(0, 300))
} finally {
  removeScratch(scratch)
}
console.log(`own account home: ${failures} failed`)
process.exit(failures ? 1 : 0)
