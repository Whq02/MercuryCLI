#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = join(import.meta.dir, '..', '..')
const ON_WINDOWS = process.platform === 'win32'
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'login-fn-')))
const SAID = 'the login function ran'
const DEFINES = `fixture_login_fn() { printf '${SAID}\\n'; }\n`
const fromSrc = (...parts: string[]): string => JSON.stringify(join(ROOT, 'src', ...parts))

const standIn = join(SCRATCH, 'through-the-tool.ts')
writeFileSync(
  standIn,
  [
    `if (process.platform !== 'win32') Object.defineProperty(process, 'platform', { value: 'win32' })`,
    `;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }`,
    `const { spawnSync } = await import('node:child_process')`,
    `const { existsSync, readdirSync, readFileSync, writeFileSync } = await import('node:fs')`,
    `const { join } = await import('node:path')`,
    `const { createBashShellProvider } = await import(${fromSrc('platform', 'shell', 'bashProvider.ts')})`,
    `const { systemShellAt, systemShellRecord } = await import(${fromSrc('platform', 'shell', 'shellRecord.ts')})`,
    `const record = process.argv[2] === 'the-road' ? await systemShellRecord() : systemShellAt(process.argv[2] as string)`,
    `const provider = await createBashShellProvider(record)`,
    `const kept = join(process.env.MERCURY_CONFIG_DIR as string, 'shell-snapshots')`,
    `const snapshots = existsSync(kept) ? readdirSync(kept).filter(name => name.endsWith('.sh')).map(name => readFileSync(join(kept, name), 'utf8')) : []`,
    `const frame = await provider.buildExecCommand('fixture_login_fn', { id: 'login-fn' })`,
    `const handed = frame.handOver?.({ ...process.env })`,
    `if (handed?.file !== undefined) writeFileSync(handed.file.path, handed.file.text)`,
    `const ran = handed === undefined ? null : spawnSync(record.path, handed.args, { encoding: 'utf8', timeout: 60_000, ...(handed.startIn === undefined ? {} : { cwd: handed.startIn }) })`,
    `console.log('RAN ' + JSON.stringify({ origin: record.origin, shell: record.path, login: handed?.args.includes('-l') ?? null, snapshots: snapshots.length, collects: snapshots.some(text => text.includes('# Functions')), status: ran?.status ?? null, stdout: ran?.stdout ?? '', stderr: (ran?.stderr ?? '').slice(-300) }))`,
    `process.exit(0)`,
  ].join('\n'),
)

type Ran = { origin: string; shell: string; login: boolean | null; snapshots: number; collects: boolean; status: number | null; stdout: string; stderr: string }
function throughTheTool(name: string, files: string[]): { ran: Ran | null; detail: string } {
  const home = join(SCRATCH, name)
  mkdirSync(home)
  for (const file of files) writeFileSync(join(home, file), DEFINES)
  const child = spawnSync(process.execPath, ['run', standIn, ON_WINDOWS ? 'the-road' : '/bin/bash'], {
    cwd: home,
    encoding: 'utf8',
    timeout: 180_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: ON_WINDOWS ? join(home, '.mercury') : '.mercury', MERCURY_CREDENTIAL_STORE: 'file' },
  })
  const line = (child.stdout ?? '').split('\n').find(l => l.startsWith('RAN '))
  return { ran: line === undefined ? null : (JSON.parse(line.slice(4)) as Ran), detail: `the child ended ${String(child.status)}: ${String(child.stderr ?? '').trim().slice(-400)}` }
}

let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — the snapshot a bash of Windows runs under is written by createAndSaveSnapshot in src/platform/shell/bash/shellSnapshot.ts: it must carry the functions its login run defined whether or not a ~/.bashrc stands`}`)
}
const carried = (ran: Ran | null): boolean => ran !== null && ran.status === 0 && ran.stdout.includes(SAID)
const told = (ran: Ran | null, detail: string): string => (ran === null ? detail : `exit ${ran.status}: ${JSON.stringify(ran.stdout)} ${ran.stderr.trim()}`)

console.log('============================================================')
console.log(` a function of the login files reaches the bash the Bash tool runs on Windows${ON_WINDOWS ? '' : ' (a child that stands in for win32 builds the snapshot and the frame; this machine\'s /bin/bash runs them)'}`)
console.log('============================================================')
try {
  const control = throughTheTool('with-bashrc', ['.bashrc'])
  if (control.ran !== null && control.ran.origin === 'engine') {
    console.log('  [SKIP — LOUD] no bash serves on this machine (the bundled engine answers), and the engine reads no login file')
  } else {
    check('the control: a function of ~/.bashrc is carried, and the command starts without the login files (the snapshot stands in for them)', carried(control.ran) && control.ran?.login === false, told(control.ran, control.detail))
    for (const file of ['.bash_profile', '.profile']) {
      const alone = throughTheTool(`only-${file.slice(1)}`, [file])
      check(`a function defined only in ~/${file}, with no ~/.bashrc, is known to that shell`, carried(alone.ran), told(alone.ran, alone.detail))
    }
    const bare = throughTheTool('no-login-file', [])
    check('a home with none of those files is as it was: its snapshot stands and collects nothing from the login run (what the system\'s own login files define stays out, as before)', bare.ran !== null && bare.ran.snapshots === 1 && bare.ran.login === false && !bare.ran.collects, bare.ran === null ? bare.detail : JSON.stringify({ snapshots: bare.ran.snapshots, login: bare.ran.login, collects: bare.ran.collects }))
  }
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-windows-login-functions-reach-the-tool: ALL HOLD' : `\nprove-windows-login-functions-reach-the-tool: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
