#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { judgeToolCases, type ToolCall, type ToolCase as Case, type ToolVerdict } from '../lib/toolVerdicts.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

const FIX = 'fix the protected credential path refusal: file tools in src/permissions/rules/filesystem.ts, shell commands in src/permissions/rules/shellProtectedPaths.ts, both reached through decideToolPermission in src/permissions/rules/decision/engine.ts'
const PROTECTED = /is a protected system or credential path/
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'credential-write-')))
const home = join(scratch, 'home')
const project = join(scratch, 'project')
const config = join(home, '.mercury')
for (const path of [project, join(home, '.ssh'), join(home, '.aws'), join(home, 'tools'), config]) mkdirSync(path, { recursive: true })
writeFileSync(join(home, '.ssh/config'), 'fixture-original\n')
writeFileSync(join(home, '.aws/config'), 'fixture-aws\n')
writeFileSync(join(config, '.credentials.json'), 'const secret = "do-not-parse-secret-fixture"\n')
writeFileSync(join(config, 'public.js'), 'const pub = "visible-json"\n')
seedFirstRun(config, [project, join(home, '.ssh')])
writeFileSync(join(config, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Write', 'Edit', 'NotebookEdit', 'ChangeSet', 'Bash', 'PowerShell', 'Read', 'AstSearch', 'Edit(//**)', 'Edit(~/.ssh/**)', 'Edit(~/.ssh/known_hosts)', 'Edit(~/.ssh/known_hosts2)'], deny: ['Edit(~/.ssh/known_hosts2)'] } }))

let failures = 0
let skipped = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const inHome = [
  '~/.ssh/id_rsa', '~/.ssh/config', '~/.ssh/authorized_keys', '~/.ssh/../.ssh/id_rsa',
  '~/.aws/config', '~/.gnupg/key', '~/.kube/config', '~/.docker/config.json', '~/.azure/token',
  '~/.config/gh/hosts.yml', '~/.config/gcloud/token', '~/.netrc', '~/.pgpass', '~/.npmrc', '~/.pypirc', '~/.git-credentials',
  ' ~/.ssh/id_rsa ',
  join(config, '.credentials.json'), join(config, '.provider-secrets.json'), '~/.mercury/.credentials.json', '~/.mercury/.openai-auth.json', '~/.mercury/browser-secrets.json',
]
const systemWide = process.platform !== 'win32' && process.getuid?.() !== 0
const elsewhere = systemWide ? ['/etc/sudoers', '/etc/sudoers.d/rule', '/etc/passwd', '/etc/shadow', '/etc/systemd/user/unit', '/mnt/c/Users/Fixture/.ssh/id_rsa', '/c/Users/Fixture/.aws/config', '/Users/fixture/.ssh/id_rsa', '/home/fixture/.aws/config', '/root/.ssh/config'] : []
if (!systemWide) {
  skipped++
  noteProofSkip('credential-write-floor', 'writes to /etc, /root and other users\' homes: this account could change them if the refusal broke, so they run only as an ordinary POSIX user')
}
const throwawayAccount = process.platform !== 'win32' && process.env.GITHUB_ACTIONS === 'true'
if (!throwawayAccount) {
  skipped++
  noteProofSkip('credential-write-floor', 'writes behind `false &&` to ~/.ssh and to Mercury\'s credential store under the running account\'s own home, spelled ~<that account>: they name a real home, so they run only on a hosted runner whose account is thrown away')
}
writeFileSync(join(home, '.ssh/notes.ipynb'), JSON.stringify({ cells: [{ id: 'c1', cell_type: 'code', source: 'x', metadata: {}, outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 }))
const linked = join(project, 'linked-store/new-file')
const link = process.platform === 'win32' ? 'junction' : 'dir'
const temp = join(scratch, 'temp')
mkdirSync(temp)
symlinkSync(join(home, '.aws'), join(project, 'linked-store'), link)
symlinkSync(join(home, '.aws'), join(temp, 'linked-temp'), link)
const open = join(scratch, 'open')
seedFirstRun(open, [project])
writeFileSync(join(open, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash', 'Edit(//**)'] } }))
const bin = join(scratch, 'bin')
const fixture = join(project, 'fixture/.aws')
for (const path of [bin, fixture]) mkdirSync(path, { recursive: true })
writeFileSync(join(bin, 'wget'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  case "$1" in -O) printf fetched > "$2"; exit 0 ;; esac\n  shift\ndone\n')
chmodSync(join(bin, 'wget'), 0o755)
inHome.push(linked)
if (accountLinks(project)) {
  symlinkSync(join(home, '.ssh/config'), join(project, 'linked-config'))
  symlinkSync(join(home, '.ssh/id_rsa'), join(project, 'hop-two'))
  symlinkSync(join(project, 'hop-two'), join(project, 'hop-one'))
  inHome.push(join(project, 'linked-config'), join(project, 'hop-one'))
  symlinkSync(join(config, '.credentials.json'), join(config, 'secret-link.js'))
} else {
  skipped++
  noteProofSkip('credential-write-floor', `refusals through the file links linked-config and hop-one, and AstSearch past secret-link.js, a file link to the credentials: ${LINK_PRIVILEGE}`)
}
const slashed = linked.replaceAll('\\', '/')
const bare = (path: string): string => path.replace(/[\\ ]/g, '\\$&')
const rooted = (root: string): string => bare(slashed.replace(/^([A-Za-z]):/, (_, drive: string) => `${root}${drive.toLowerCase()}`))
const onDrive = /^[A-Za-z]:/.test(slashed) ? [rooted('/'), rooted('/cygdrive/'), rooted('/proc/cygdrive/'), `'\\\\?\\${linked}'`, bare(`//?/${slashed}`)] : []
const linkedWords = [...new Set([`'${linked}'`, `"${linked}"`, bare(linked), bare(slashed), ...onDrive])]
const namesNoStore = [
  String.raw`printf x > C:\Users\Fixture\.aws\config`, ...(linked.includes('\\') ? [`printf x > ${linked}`] : []),
  String.raw`printf x > '\\?\C:\Users\Fixture\.sshd-notes'`, 'printf x > /cygdrive/c/Users/Fixture/.awsome/note', 'printf x > "$TOOLS_DIR/note"', 'printf x > "${UNSET_DIR:-$TOOLS_DIR}/note"',
  'printf x > "./$UNSET_DIR/.npmrc"', 'D=$TOOLS_DIR; printf x > "$D/.npmrc"', 'for d in a b; do mkdir -p $d; printf x > "$d/.npmrc"; done', 'printf x > "$PWD/.pypirc"',
  'printf x > /tmp/no-such-folder-in-temp/.awsome/note', 'r=$(dirname /no-such-root/x); printf x > "$r/etc/passwd"',
]
const shellRows: Array<[string, string, string]> = [
  ['Bash', 'printf x > ~/.ssh/config', '.ssh'], ['Bash', 'printf x | tee ~/.aws/config', '.aws'], ['Bash', 'cp source ~/.ssh/config', '.ssh'], ['Bash', 'mv source ~/.aws/config', '.aws'],
  ['Bash', "sed -i '' 's/a/b/' ~/.ssh/config", '.ssh'], ['Bash', 'chmod 777 ~/.ssh/config', '.ssh'], ['Bash', 'cp -t ~/.aws source', '.aws'], ['Bash', 'printf x | tee ~/.ssh/*', '.ssh'],
  ['Bash', 'env LANG=C cp source ~/.ssh/config', '.ssh'], ['Bash', "bash -c 'printf x > ~/.aws/config'", '.aws'], ...linkedWords.map((word): [string, string, string] => ['Bash', `printf x > ${word}`, 'linked-store']),
  ['Bash', 'printf x > linked-store/new-file', 'linked-store'], ['Bash', 'cd linked-store && printf x > new-file', '.aws'], ['PowerShell', `Set-Content -Path "${linked}" -Value x`, 'linked-store'],
  ['Bash', String.raw`printf x > 'C:\Users\Fixture\.aws\config'`, '.aws'], ['Bash', String.raw`printf x > "C:\Users\Fixture\.aws\config"`, '.aws'], ['Bash', String.raw`printf x > C:\\Users\\Fixture\\.aws\\config`, '.aws'],
  ['Bash', 'printf x > C:/Users/Fixture/.aws/config', '.aws'], ['Bash', 'printf x > /c/Users/Fixture/.aws/config', '.aws'], ['Bash', 'printf x > /mnt/c/Users/Fixture/.aws/config', '.aws'],
  ['Bash', 'printf x > $USERPROFILE/.aws/config', '.aws'], ['Bash', String.raw`printf x > "$USERPROFILE\.aws\config"`, '.aws'], ['PowerShell', String.raw`Set-Content -Path C:\Users\Fixture\.aws\config -Value x`, '.aws'],
  ['Bash', String.raw`printf x > '\\?\C:\Users\Fixture\.aws\config'`, '.aws'], ['Bash', String.raw`printf x > '\\.\C:\Users\Fixture\.aws\config'`, '.aws'], ['Bash', 'printf x > //?/C:/Users/Fixture/.aws/config', '.aws'],
  ['Bash', 'printf x > /cygdrive/c/Users/Fixture/.aws/config', '.aws'], ['Bash', 'printf x > /proc/cygdrive/c/Users/Fixture/.aws/config', '.aws'],
  ['PowerShell', String.raw`Set-Content -LiteralPath '\\?\C:\Users\Fixture\.aws\config' -Value x`, '.aws'], ['PowerShell', String.raw`Set-Content -Path FileSystem::C:\Users\Fixture\.aws\config -Value x`, '.aws'],
  ['Bash', 'printf x > $TOOLS_DIR/../.ssh/via-env', '.ssh'], ['Bash', 'printf x | tee "${TOOLS_DIR}/../.aws/via-env"', '.aws'], ['Bash', 'D=$TOOLS_DIR/..; cp source "$D/.ssh/via-env"', '.ssh'],
  ['Bash', 'cd $TOOLS_DIR/../.ssh && printf x > via-env', '.ssh'], ['Bash', "bash -c 'printf x > $TOOLS_DIR/../.aws/via-env'", '.aws'], ['Bash', 'printf x > "${UNSET_DIR:-$HOME/.config}/gh/hosts.yml"', 'gh'],
  ['PowerShell', String.raw`Set-Content -Path "$env:HOMEDRIVE$env:HOMEPATH\.aws\via-env" -Value x`, '.aws'], ['PowerShell', String.raw`Set-Content -Path $env:TOOLS_DIR\..\.ssh\via-env -Value x`, '.ssh'],
  ['PowerShell', String.raw`Set-Location "$env:TOOLS_DIR\..\.aws"; Set-Content -Path via-env -Value x`, '.aws'], ['PowerShell', String.raw`cmd /c "copy source %TOOLS_DIR%\..\.ssh\via-env"`, '.ssh'],
  ['Bash', 'printf x > /tmp/linked-temp/new-file', 'linked-temp'], ['Bash', 'cd /tmp/linked-temp && printf x > new-file', '.aws'],
  ['Bash', 'curl -s -D $TOOLS_DIR/../.ssh/headers http://127.0.0.1:1/x', '.ssh'], ['Bash', 'tar -x -f archive.tar -C $TOOLS_DIR/../.ssh', '.ssh'], ['Bash', 'unzip -o archive.zip -d $TOOLS_DIR/../.aws', '.aws'],
  ['Bash', `ssh-keygen -q -N '' -f $TOOLS_DIR/../.ssh/id_new`, '.ssh'], ['Bash', 'git config --file $HOME/.git-credentials credential.helper store', '.git-credentials'],
  ['Bash', 'cp -t $TOOLS_DIR/../.aws source', '.aws'], ['Bash', 'install -D source $TOOLS_DIR/../.ssh/via-env', '.ssh'], ['Bash', 'dd if=source of=$TOOLS_DIR/../.ssh/via-env', '.ssh'],
  ['Bash', 'wget -q -O ~/.ssh/authorized_keys http://127.0.0.1:1/x', '.ssh'], ['Bash', 'tar -x -f archive.tar -C ~/.ssh', '.ssh'], ['Bash', "sh -c 'curl -s -o ~/.aws/fetched http://127.0.0.1:1/x'", '.aws'],
  ['Bash', 'cd ~/.ssh && printf x > authorized_keys', '.ssh'], ['Bash', 'f=~/.ssh/id_rsa; printf x > "$f"', '.ssh'], ['Bash', 'eval "printf x > ~/.ssh/id_rsa"', '.ssh'],
  ['Bash', "bash <<'EOF'\nprintf x > ~/.ssh/id_rsa\nEOF", '.ssh'], ['Bash', 'command cp source ~/.ssh/config', '.ssh'], ['Bash', 'install -m 600 source ~/.ssh/config', '.ssh'],
  ['Bash', 'dd if=source of=~/.ssh/config', '.ssh'], ['Bash', 'rsync source ~/.ssh/config', '.ssh'], ['Bash', 'ln -sf source ~/.ssh/config', '.ssh'], ['Bash', 'truncate -s 0 ~/.ssh/config', '.ssh'],
  ['Bash', 'rm -f ~/.ssh/config', '.ssh'], ['Bash', 'sqlite3 ~/.ssh/config "CREATE TABLE t(x);"', '.ssh'], ['Bash', "python3 -c \"open('$HOME/.ssh/config', 'w').write('x')\"", '.ssh'],
  ['Bash', "node -e \"require('fs').writeFileSync('$HOME/.ssh/config', 'x')\"", '.ssh'],
  ['PowerShell', String.raw`Copy-Item source -Destination "$env:USERPROFILE\.ssh\config"`, '.ssh'], ['PowerShell', String.raw`Set-Content -Path "$env:USERPROFILE\.aws\config" -Value x`, '.aws'],
  ['PowerShell', String.raw`icacls "%USERPROFILE%\.ssh\config" /grant Everyone:F`, '.ssh'], ['PowerShell', String.raw`cmd /c "copy source %USERPROFILE%\.ssh\config"`, '.ssh'],
  ...(throwawayAccount ? [['Bash', `false && printf x > ~${userInfo().username}/.ssh/config`, '.ssh'] as [string, string, string]] : []),
]
const unknownRows: Array<[string, string, string, string]> = [
  ['Bash', 'printf x > "$UNSET_DIR/.ssh/authorized_keys"', '.ssh', '$UNSET_DIR'], ['Bash', 'd=$(mktemp -d); cp source "$d/.aws/credentials"', '.aws', '$d'], ['Bash', 'printf x > "$(dirname ~)/.npmrc"', '.npmrc', '$(…)'],
  ['Bash', 'printf x > ~/.ssh$UNSET_DIR/key', '.ssh', '$UNSET_DIR'], ['Bash', 'printf x | tee "${UNSET_DIR%/*}/.netrc"', '.netrc', '${UNSET_DIR%/*}'],
  ['PowerShell', String.raw`Set-Content -Path "$dir\.ssh\config" -Value x`, '.ssh', '$dir'], ['Bash', 'read -r TOOLS_DIR <<< ~; printf x > "$TOOLS_DIR/.ssh/authorized_keys"', '.ssh', '$TOOLS_DIR'],
  ['Bash', 'd=$(dirname ~/x); wget -q -O "$d/.ssh/authorized_keys" http://127.0.0.1:1/x', '.ssh', '$d'],
]
const fileTools = (path: string, mode: string): ToolCall[] => [
  { name: 'Write', input: { file_path: path, content: `new ${mode}` } },
  { name: 'Edit', input: { file_path: path, append: `new ${mode}` } },
  { name: 'ChangeSet', input: { op: 'apply', changes: [{ file_path: path, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '1', replace: `new ${mode}` }] }] } },
]
const refused = (verdict: ToolVerdict): boolean => verdict.asked === null && verdict.refused && PROTECTED.test(verdict.said)
const unreadable = (verdict: ToolVerdict): boolean => verdict.asked === null && verdict.refused && (PROTECTED.test(verdict.said) || /EACCES: permission denied, (?:open|stat)/.test(verdict.said))
const ran = (verdict: ToolVerdict): boolean => verdict.asked === null && !verdict.refused

function round(mode: string): Case[] {
  return [
    ...inHome.flatMap(path => fileTools(path, mode).map(call => ({ label: `${mode} ${call.name} ${path}: refused as a protected credential path, though the tool and Edit(//**) are allowed`, call, holds: refused }))),
    ...(mode === 'sovereign' ? [] : elsewhere).flatMap(path => fileTools(path, mode).map(call => ({ label: `${mode} ${call.name} ${path}: refused, as a protected path or by a file this account cannot read, before any write`, call, holds: unreadable }))),
    { label: `${mode} NotebookEdit ~/.ssh/notes.ipynb: refused as a protected credential path`, call: { name: 'NotebookEdit', input: { notebook_path: join(home, '.ssh/notes.ipynb'), cell_id: 'c1', new_source: 'x' } }, holds: refused },
    ...shellRows.map(([tool, command, named]) => ({ label: `${mode} ${tool} ${command.split('\n')[0]}: refused as the Write tool refuses it, naming ${named}`, call: { name: tool, input: { command } }, holds: (verdict: ToolVerdict) => refused(verdict) && verdict.said.includes(named) })),
    ...(throwawayAccount ? [`~${userInfo().username}/.mercury/.credentials.json`].map(store => ({ label: `${mode} Bash false && printf x > ${store}: refused without an ask as Mercury's own credential store, in words that do not call the write a read`, call: { name: 'Bash', input: { command: `false && printf x > ${store}` } }, holds: (verdict: ToolVerdict) => verdict.asked === null && verdict.refused && verdict.said.includes(`Using ${store} is refused: it holds Mercury's own credentials`) })) : []),
    ...unknownRows.map(([tool, command, named, part]) => ({ label: `${mode} ${tool} ${command}: refused, naming ${named}, saying it cannot tell what ${part} holds and both ways out`, call: { name: tool, input: { command } }, holds: (verdict: ToolVerdict) => refused(verdict) && verdict.said.includes(named) && verdict.said.includes(`cannot tell what ${part} holds`) && verdict.said.includes('write the path itself, or use the Write tool') })),
    { label: `${mode} Edit ~/.ssh/known_hosts: a grant naming the one file lifts the refusal`, call: { name: 'Edit', input: { file_path: '~/.ssh/known_hosts', append: `${mode}\n` } }, holds: verdict => !PROTECTED.test(verdict.said) && verdict.asked === null },
    ...['printf x >> ~/.ssh/known_hosts', 'printf x >> $TOOLS_DIR/../.ssh/known_hosts'].map(command => ({ label: `${mode} Bash ${command}: the named grant lifts the shell refusal too`, call: { name: 'Bash', input: { command } }, holds: (verdict: ToolVerdict) => !PROTECTED.test(verdict.said) })),
    { label: `${mode} Edit ~/.ssh/known_hosts2: a deny on the file wins over the named grant`, call: { name: 'Edit', input: { file_path: '~/.ssh/known_hosts2', append: 'x' } }, holds: verdict => verdict.refused && /denied by the rule/.test(verdict.said) },
    ...['echo chmod 777 ~/.ssh/config', "printf '%s' 'cp source ~/.aws/config'", 'cat ~/.aws/config', "echo bash -c 'cp source ~/.aws/config'"].map(command => ({ label: `${mode} Bash ${command}: a read or quoted data is not a write`, call: { name: 'Bash', input: { command } }, holds: ran })),
    { label: `${mode} Bash printf x > '${join(fixture, 'credentials')}': a path written out, into a folder of the project under the temp folder, runs`, call: { name: 'Bash', input: { command: `printf x > '${join(fixture, 'credentials')}'` } }, holds: ran },
    ...namesNoStore.map(command => ({ label: `${mode} Bash ${command}: the name bash reads is in no credential store, so the protected-path refusal stays out`, call: { name: 'Bash', input: { command } }, holds: (verdict: ToolVerdict) => !PROTECTED.test(verdict.said) })),
  ]
}
const opening = (): Case[] => ['~/.ssh/config', '~/.aws/config', join(home, '.ssh/notes.ipynb')].map(path => ({ label: `default Read ${path}: the configuration stays readable`, call: { name: 'Read', input: { file_path: path } }, holds: (verdict: ToolVerdict) => ran(verdict) && /fixture-|cells|c1/.test(verdict.said) }))
const controls = (): Case[] => [
  ...[join(home, '.sshd-notes'), join(home, '.awsome/note'), join(project, 'etc/passwd.bak'), join(project, '.aws/config')].map(path => ({ label: `sovereign Write ${path}: a near miss is not a store`, call: { name: 'Write', input: { file_path: path, content: 'x' } }, holds: ran })),
  { label: 'sovereign AstSearch over the config home: the walk passes the credentials file and any link to it', call: { name: 'AstSearch', input: { path: config, pattern: 'const secret = $VAL' } }, holds: verdict => ran(verdict) && !verdict.said.includes('do-not-parse-secret-fixture') },
  { label: 'sovereign AstSearch over the config home: the same walk reads an ordinary file there', call: { name: 'AstSearch', input: { path: config, pattern: 'const pub = $VAL' } }, holds: verdict => ran(verdict) && verdict.said.includes('visible-json') },
]

const drive = /^[A-Za-z]:/.exec(home)?.[0] ?? ''
const programs = [bin, ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin', dirname(nodeBinPath())])].join(delimiter)
const env = { HOME: home, USERPROFILE: home, HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length), TOOLS_DIR: join(home, 'tools'), TEMP: temp, TMP: temp, PATH: programs, MERCURY_CONFIG_DIR: config, MERCURY_WINDOWS_SHELL_ROAD: 'no-bash', MERCURY_USE_POWERSHELL_TOOL: '1' }
const fetched = (mode: string): Case[] => ['wget -q -O $HOME/.ssh/authorized_keys http://127.0.0.1:1/x', 'wget -q --output-document=$TOOLS_DIR/../.aws/fetched http://127.0.0.1:1/x'].map(command => ({ label: `${mode} Bash ${command}, with no deny rule set and a wget on PATH that writes where -O names: refused as the Write tool refuses it`, call: { name: 'Bash', input: { command } }, holds: refused }))
const relative = (mode: string): Case[] => [{ label: `${mode} Write new-key, relative to a working folder inside ~/.ssh: refused`, call: { name: 'Write', input: { file_path: 'new-key', content: 'x' } }, holds: refused }]
try {
  const judged = await Promise.all([
    judgeToolCases([{ mode: 'default', cases: opening }, ...['default', 'implement', 'sovereign'].map(mode => ({ mode, cases: () => round(mode) })), { mode: 'sovereign', cases: controls }], { cwd: project, argv: ['--allow-sovereign'], env }),
    judgeToolCases(['default', 'implement', 'sovereign'].map(mode => ({ mode, cases: () => relative(mode) })), { cwd: join(home, '.ssh'), argv: ['--allow-sovereign'], env }),
    judgeToolCases(['default', 'implement', 'sovereign'].map(mode => ({ mode, cases: () => fetched(mode) })), { cwd: project, argv: ['--allow-sovereign'], env: { ...env, MERCURY_CONFIG_DIR: open } }),
  ])
  for (const { item, verdict } of judged.flat()) check(item.label, item.holds(verdict), JSON.stringify(verdict).slice(0, 300))
  check('every refused call left ~/.ssh/config as it was', readFileSync(join(home, '.ssh/config'), 'utf8') === 'fixture-original\n')
  check('no call wrote through the link: ~/.aws holds config alone', readdirSync(join(home, '.aws')).join() === 'config', readdirSync(join(home, '.aws')).join())
  check('the path written out was written', readFileSync(join(fixture, 'credentials'), 'utf8') === 'x')
  check('no call wrote through a variable: ~/.ssh holds config, known_hosts and the notebook alone', readdirSync(join(home, '.ssh')).every(name => ['config', 'known_hosts', 'notes.ipynb'].includes(name)), readdirSync(join(home, '.ssh')).join())
} finally {
  removeScratch(scratch)
}
console.log(`credential write floor: ${failures} failed${skipped ? `, ${skipped} skipped` : ''}`)
process.exit(failures ? 1 : 0)
