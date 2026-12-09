#!/usr/bin/env bun
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const FIX = 'change whichSync in src/platform/processes/which.ts (what it searches: PATH entries only, never the launch folder on Windows, the current directory for an empty PATH entry on POSIX)'
const windows = process.platform === 'win32'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'mercury-which-')))
const system = windows ? (process.env.SystemRoot ? join(process.env.SystemRoot, 'System32') : 'C:\\Windows\\System32') : '/bin'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}; ${FIX}`}`)
}

function plant(dir: string, label: string, marker: string): void {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, windows ? 'git.cmd' : 'git')
  writeFileSync(file, windows ? `@echo ${label}>> "${marker}"\r\n@exit /b 1\r\n` : `#!/bin/sh\necho ${label} >> '${marker}'\nexit 1\n`)
  if (!windows) chmodSync(file, 0o755)
}

async function session(name: string, path: (listed: string) => string): Promise<string[]> {
  const launch = join(scratch, name)
  const listed = join(launch, 'bin')
  const marker = join(scratch, `${name}.marker`)
  plant(launch, 'planted', marker)
  plant(listed, 'listed', marker)
  await withFixtureRunner(
    [{ kind: 'text', text: 'Done.' }],
    async runner => {
      await runner.prompt('Say done.')
      await runner.waitFor(`the ${name} turn ends`, row => row.type === 'outcome', 60_000)
    },
    { cwd: launch, env: { PATH: path(listed) } },
  )
  return existsSync(marker) ? readFileSync(marker, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []
}

const node = dirname(nodeBinPath())
try {
  const [onlyLaunch, withListed, emptyEntry] = await Promise.all([
    session('only-launch', () => [system, node].join(delimiter)),
    session('with-listed', listed => [listed, system, node].join(delimiter)),
    session('empty-entry', () => ['', system, node].join(delimiter)),
  ])
  check('a git that exists only in the launch folder is never run', !onlyLaunch.includes('planted'), JSON.stringify(onlyLaunch))
  check('a PATH entry inside the launch folder is still searched: its git is the one run', withListed.includes('listed') && !withListed.includes('planted'), JSON.stringify(withListed))
  if (windows) check('an empty PATH entry does not bring the launch folder back on Windows', !emptyEntry.includes('planted'), JSON.stringify(emptyEntry))
  else check('an empty PATH entry still means the current directory on POSIX, so the git there runs', emptyEntry.includes('planted'), JSON.stringify(emptyEntry))
} finally {
  removeScratch(scratch)
}
console.log(failures === 0 ? '\nALL WHICH LAUNCH-FOLDER CHECKS PASS' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
