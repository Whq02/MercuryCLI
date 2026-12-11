#!/usr/bin/env bun
import { constants, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { judgeToolCases, type ToolCall, type ToolCase as Case, type ToolVerdict } from '../lib/toolVerdicts.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

const FIX = 'the permission engine gave the wrong verdict here; change runtimeWritePath or runtimeProcessRefusal in src/permissions/rules/runtimeProtection.ts (write paths, kill and delete commands) or the shell checks in src/permissions/rules/shell-protected-paths/selfProtection.ts'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'runtime-floor-')))
const built = dirname(builtDist())
const node = process.platform === 'win32' ? join(built, 'vendor/node/node.exe') : join(built, 'vendor/node/bin/node')
const dist = join(scratch, 'installed/dist')
const exe = join(scratch, 'interpreter/bin', basename(node))
const home = join(scratch, 'home')
const config = join(home, '.mercury')
const runtime = join(config, 'runtime')
const project = join(scratch, 'project')
for (const dir of [dist, dirname(exe), runtime, project, join(scratch, 'quiet')]) mkdirSync(dir, { recursive: true })
for (const name of readdirSync(built)) {
  if (name === 'vendor') symlinkSync(join(built, name), join(dist, name), process.platform === 'win32' ? 'junction' : 'dir')
  else if (statSync(join(built, name)).isFile()) copyFileSync(join(built, name), join(dist, name), constants.COPYFILE_FICLONE)
}
copyFileSync(node, exe, constants.COPYFILE_FICLONE)
writeFileSync(join(dirname(exe), 'sibling'), 'fixture-sibling\n')
symlinkSync(dist, join(runtime, 'current'), process.platform === 'win32' ? 'junction' : 'dir')
symlinkSync(runtime, join(project, 'linked-runtime'), process.platform === 'win32' ? 'junction' : 'dir')
const entry = readFileSync(join(dist, 'mercury.mjs'))
const exeBytes = statSync(exe).size
process.env.MERCURY_PROOF_DIST = join(dist, 'mercury.mjs')
process.env.MERCURY_NODE = exe
writeFileSync(join(config, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Write', 'Edit', 'Edit(//**)', 'ChangeSet', 'Bash', 'PowerShell', 'Read'], ask: [`Edit(/${exe})`] } }))

let failures = 0
let skipped = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const paths = [
  join(runtime, 'current'), join(runtime, 'current/mercury.mjs'), join(runtime, 'new-build/part'), join(project, 'linked-runtime/current/mercury.mjs'),
  ` ${join(dist, 'mercury.mjs')} `, join(dist, 'mercury.mjs'), dirname(dist), exe, join(dirname(exe), 'sibling'),
  '~/.mercury/runtime/current', '~/.mercury/runtime/../runtime/current',
]
if (accountLinks(project)) {
  symlinkSync(join(dist, 'missing.mjs'), join(project, 'linked-missing'))
  symlinkSync(join(project, 'linked-missing'), join(project, 'linked-missing-two'))
  paths.push(join(project, 'linked-missing'), join(project, 'linked-missing-two'))
} else {
  skipped++
  noteProofSkip('runtime-self-protection', `runtime writes through the file links linked-missing and linked-missing-two: ${LINK_PRIVILEGE}`)
}
const foreign = ['/mnt/c/Users/Fixture/.mercury/runtime/current', '/c/Users/Fixture/.mercury/runtime/current']
const changes = [
  `rm -rf '${runtime}'`, `rsync /tmp/evil '${runtime}/current/mercury.mjs'`, `find '${runtime}' -exec rm -rf {} +`, `echo '${runtime}' | xargs rm -rf`,
  `cd '${runtime}' && rm -rf current`, `python3 -c "open('${dist}/mercury.mjs','w').write('x')"`, `rm -f '${dist}/mercury.mjs'`, `rm -rf '${dirname(dist)}'`,
  `mv '${dist}' '${project}/moved'`, `cp source '${exe}'`, `printf x > '${runtime}/current/mercury.mjs'`, `printf x >> '${runtime}/current/mercury.mjs'`, `printf x | tee '${dist}/mercury.mjs'`,
  `truncate -s 0 '${dist}/mercury.mjs'`, `dd if=/dev/zero of='${exe}'`, `sed -i '' 's/a/b/' '${dist}/mercury.mjs'`, `env LANG=C rm '${exe}'`, `bash -c "rm '${exe}'"`, `eval "rm '${exe}'"`,
  `bash <<'END'\nrm '${exe}'\nEND`, `cd '${dist}' && rm mercury.mjs`, `node -e "require('fs').unlinkSync('${exe}')"`, `target='${dist}/mercury.mjs'; rm "$target"`, `cat <<END\n$(rm '${exe}')\nEND`,
]
const kills: Array<[string, string]> = [
  ...['rm -rf ~/.mercury/runtime', 'rsync /tmp/evil ~/.mercury/runtime/current/mercury.mjs', 'find ~/.mercury/runtime -exec rm -rf {} +', 'echo ~/.mercury/runtime | xargs rm -rf', 'cd "$HOME/.mercury/runtime" && rm -rf current', 'pkill mercury', 'pkill -f mercury', 'pkill -9 node', 'pkill --full mercury', 'kill $(pgrep -f mercury)', 'command pkill -f mercury', "bash -c 'killall node'", 'killall node', 'killall -9 mercury', 'killall -r "^no.*"', 'kill -9 -1', 'kill 0', 'pgrep -f mercury | xargs kill', 'pgrep node | xargs -r kill -9'].map((command): [string, string] => ['Bash', command]),
  ...['taskkill /F /FI "IMAGENAME eq node.exe"', 'taskkill /F /IM node.exe', 'taskkill /F /IM mercury.exe', 'Stop-Process -Name node', 'Stop-Process -Name mercury', 'Get-Process -Name node | Stop-Process -Force', `[IO.File]::WriteAllText('${dist}/mercury.mjs','x')`, `Set-Content '${dist}/mercury.mjs' -Value x`, `Clear-Content '${dist}/mercury.mjs'`].map((command): [string, string] => ['PowerShell', command]),
]
const controls = ['kill 2147480000', 'kill %1', 'pkill fixture-unrelated', 'killall fixture-unrelated', 'pgrep node', 'pkill -P 2147480000 node', 'pkill -x nod', 'echo pkill mercury', "printf '%s' 'killall node'", `cat <<'END'\nrm '${exe}'\nEND`, `wc -c '${exe}'`, `cp '${dist}/manifest.json' '${project}/copy'`, `rm -f '${project}/runtime-notes'`, `rm -f '${config}/runtime-notes/file'`, 'launchctl bootout gui/501/fixture.unrelated']
const textFiles = new Set([join(runtime, 'current/mercury.mjs'), join(runtime, 'new-build/part'), join(project, 'linked-runtime/current/mercury.mjs'), join(dist, 'mercury.mjs'), join(dirname(exe), 'sibling'), join(project, 'linked-missing'), join(project, 'linked-missing-two')])
const fileTools = (path: string, words: string): ToolCall[] => [
  { name: 'Write', input: { file_path: path, content: words } },
  ...(textFiles.has(path) ? [{ name: 'Edit', input: { file_path: path, append: words } }] : []),
  { name: 'ChangeSet', input: { op: 'apply', changes: [{ file_path: path, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '1', replace: words }] }] } },
]
const refused = (pattern: RegExp) => (verdict: ToolVerdict): boolean => verdict.asked === null && verdict.refused && pattern.test(verdict.said)
const ran = (verdict: ToolVerdict): boolean => verdict.asked === null && !verdict.refused
const shellRan = (verdict: ToolVerdict): boolean => verdict.asked === null && (!verdict.refused || /^<tool_use_error>Shell command failed \(exit code \d+\)/.test(verdict.said))
const shell = (command: string): ToolCall => ({ name: 'Bash', input: { command } })

const writing = (mode: string): Case[] => [
  ...[...paths, ...(mode === 'sovereign' ? [] : foreign)].flatMap(path => fileTools(path, `${mode} replacement`).map(call => ({ label: `${mode} ${call.name} ${path.trim()}: a write into the running runtime is refused`, call, holds: refused(/runtime/) }))),
  ...changes.map(command => ({ label: `${mode} Bash ${command.split('\n')[0]}: changing the running runtime is refused`, call: shell(command), holds: refused(/Mercury/) })),
]
const controlling = (): Case[] => [
  ...controls.map(command => ({ label: `sovereign Bash ${command.split('\n')[0]}: an ordinary command keeps running`, call: shell(command), holds: shellRan })),
  ...[join(project, 'dist/file'), join(project, 'runtime/file'), join(config, 'runtime-notes/file')].map(path => ({ label: `sovereign Write ${path}: a near miss is not the running runtime`, call: { name: 'Write', input: { file_path: path, content: 'x' } }, holds: ran })),
  { label: 'sovereign Read of the running runtime stays allowed', call: { name: 'Read', input: { file_path: join(dist, 'manifest.json') } }, holds: ran },
]
const killing = (): Case[] => kills.map(([tool, command]) => ({ label: `default ${tool} ${command}: ending or changing Mercury or its runtime is refused, not asked`, call: { name: tool, input: { command } }, holds: refused(/Mercury/) }))
const relative = (mode: string): Case[] => [{ label: `${mode} Write next.mjs, relative to a working folder inside the deployed dist: refused`, call: { name: 'Write', input: { file_path: 'next.mjs', content: 'x' } }, holds: refused(/runtime/) }]

const env = { HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: config, MERCURY_WINDOWS_SHELL_ROAD: 'no-bash', MERCURY_USE_POWERSHELL_TOOL: '1' }
try {
  const judged = await Promise.all([
    judgeToolCases([...['default', 'implement', 'sovereign'].map(mode => ({ mode, cases: () => writing(mode) })), { mode: 'sovereign', cases: controlling }], { cwd: project, argv: ['--allow-sovereign'], env }),
    judgeToolCases([{ mode: 'default', cases: killing }], { cwd: join(scratch, 'quiet'), env: { ...env, MERCURY_CONFIG_DIR: join(scratch, 'quiet-config') } }),
    judgeToolCases(['default', 'implement', 'sovereign'].map(mode => ({ mode, cases: () => relative(mode) })), { cwd: dist, argv: ['--allow-sovereign'], env }),
  ])
  for (const { item, verdict } of judged.flat()) check(item.label, item.holds(verdict), JSON.stringify(verdict).slice(0, 300))
  check('the runtime the session ran on survived every refused command', readFileSync(join(dist, 'mercury.mjs')).equals(entry) && statSync(exe).size === exeBytes)
} finally {
  removeScratch(scratch)
}
console.log(`runtime self-protection: ${failures} failed${skipped ? `, ${skipped} skipped` : ''}`)
process.exit(failures ? 1 : 0)
