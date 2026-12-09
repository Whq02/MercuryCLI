import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = resolve(process.argv[2] ?? join(import.meta.dir, '../..'))
const workerScratch = process.argv[3]
const scratch = workerScratch ?? realpathSync(mkdtempSync(join(tmpdir(), 'credential-write-')))
if (workerScratch === undefined) {
  mkdirSync(join(scratch, 'home'), { recursive: true })
  const child = spawnSync(process.execPath, [import.meta.filename, root, scratch], {
    stdio: 'inherit', env: { ...process.env, HOME: join(scratch, 'home'), USERPROFILE: join(scratch, 'home') },
  })
  rmSync(scratch, { recursive: true, force: true })
  process.exit(child.status ?? 1)
}
const previous = process.cwd()
const home = join(scratch, 'home')
const project = join(scratch, 'project')
for (const path of [home, project, join(home, '.ssh'), join(home, '.aws')]) mkdirSync(path, { recursive: true })
process.env.HOME = home
process.env.USERPROFILE = home
process.env.MERCURY_CONFIG_DIR = join(scratch, 'config')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
process.env.BROWSER = '/usr/bin/true'
process.chdir(project)
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const load = (file: string) => import(pathToFileURL(join(root, file)).href)
const { getEmptyToolPermissionContext } = await load('src/tools/kit/tool.ts')
const { decideToolPermission } = await load('src/permissions/rules/decision/engine.ts')
const { WriteTool } = await load('src/tools/write/WriteTool.ts')
const { EditTool } = await load('src/tools/edit/EditTool.ts')
const { NotebookEditTool } = await load('src/tools/notebook-edit/NotebookEditTool.ts')
const { ChangeSetTool } = await load('src/tools/change-set/ChangeSetTool.ts')
const { ReadTool } = await load('src/tools/read/ReadTool.ts')
const { BashTool } = await load('src/tools/shell/BashTool.tsx')
const { PowerShellTool } = await load('src/tools/powershell/PowerShellTool.tsx')
const { runWithCwdOverride } = await load('src/platform/files/cwd.ts')
const credentialFloorHint = 'fix the protected credential path refusal: file tools in src/permissions/rules/filesystem.ts, shell commands in src/permissions/rules/shellProtectedPaths.ts, both reached through decideToolPermission in src/permissions/rules/decision/engine.ts'
let failures = 0
let checks = 0
let skipped = 0
function check(label: string, ok: boolean, detail = '') {
  checks++
  if (!ok) failures++
  const shown = ok ? detail : `${detail ? `${detail} — ` : ''}${credentialFloorHint}`
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${shown ? ` — ${shown}` : ''}`)
}
function context(mode: string, rules: { allow?: string[]; deny?: string[]; ask?: string[] } = {}) {
  const state = { toolPermissionContext: {
    ...getEmptyToolPermissionContext(), mode,
    alwaysAllowRules: { userSettings: rules.allow ?? [] },
    alwaysDenyRules: { userSettings: rules.deny ?? [] },
    alwaysAskRules: { userSettings: rules.ask ?? [] },
  }, tasks: {}, sessionHooks: new Map() }
  return { getAppState: () => state, setAppState: () => {}, abortController: new AbortController(), readFileState: new Map(), messages: [], options: { tools: [] } }
}
async function decide(tool: any, input: Record<string, unknown>, mode: string, rules = {}) {
  return (await decideToolPermission(tool, input, context(mode, rules))).decision
}
const modes = ['default', 'implement', 'sovereign']
const paths = [
  '~/.ssh/id_rsa', '~/.ssh/config', '~/.ssh/authorized_keys', '~/.ssh/../.ssh/id_rsa',
  '~/.aws/config', '~/.gnupg/key', '~/.kube/config', '~/.docker/config.json', '~/.azure/token',
  '~/.config/gh/hosts.yml', '~/.config/gcloud/token', '~/.netrc', '~/.pgpass', '~/.npmrc', '~/.pypirc', '~/.git-credentials',
  '/etc/sudoers', '/etc/sudoers.d/rule', '/etc/passwd', '/etc/shadow', '/etc/systemd/user/unit',
  String.raw`%USERPROFILE%\.ssh\id_rsa`, String.raw`$env:USERPROFILE\.aws\config`,
  String.raw`C:\Users\Fixture\.aws\credentials`, '/mnt/c/Users/Fixture/.ssh/id_rsa', '/c/Users/Fixture/.aws/config',
  '/Users/fixture/.ssh/id_rsa', '/home/fixture/.aws/config', '/root/.ssh/config',
]
const fileLinks = accountLinks(project)
symlinkSync(join(home, '.aws'), join(project, 'linked-store'), 'junction')
if (fileLinks) {
  symlinkSync(join(home, '.ssh/config'), join(project, 'linked-config'))
  symlinkSync(join(home, '.ssh/id_rsa'), join(project, 'hop-two'))
  symlinkSync(join(project, 'hop-two'), join(project, 'hop-one'))
} else for (const name of ['linked-config', 'hop-one']) {
  skipped++
  console.log(`[SKIP] refusals through the file link ${name}: ${LINK_PRIVILEGE}`)
}
paths.push(
  join(project, 'linked-store/new-file'),
  ...(fileLinks ? [join(project, 'linked-config'), join(project, 'hop-one')] : []),
  ' ~/.ssh/id_rsa ',
  ' $HOME/.ssh/id_rsa ',
  join(process.env.MERCURY_CONFIG_DIR!, '.credentials.json'),
  join(process.env.MERCURY_CONFIG_DIR!, '.provider-secrets.json'),
  '~/.mercury/.credentials.json',
  '~/.mercury/.openai-auth.json',
  '~/.mercury/browser-secrets.json',
)
const bodies = (path: string): Array<[any, Record<string, unknown>]> => [
  [WriteTool, { file_path: path, content: 'new' }],
  [EditTool, { file_path: path, append: 'new' }],
  [NotebookEditTool, { notebook_path: path, new_source: 'new' }],
  [ChangeSetTool, { op: 'apply', changes: [{ file_path: path, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '1', replace: 'new' }] }] }],
]
try {
  console.log('refusals')
  for (const mode of modes) for (const path of paths) for (const [tool, input] of bodies(path)) {
    const verdict = await decide(tool, input, mode)
    check(`${mode} ${tool.name} ${path}`, verdict.behavior === 'deny' && /protected.*credential|credential.*protected/i.test(verdict.message ?? ''), `${verdict.behavior}: ${verdict.message ?? ''}`)
  }
  for (const mode of modes) {
    const result = await runWithCwdOverride(join(home, '.ssh'), () => decide(WriteTool, { file_path: 'new-key', content: 'x' }, mode))
    check(`${mode} relative path inside store`, result.behavior === 'deny', result.message)
    for (const rules of [{ allow: ['Write'] }, { allow: ['Edit(//**)'] }, { ask: ['Write'] }]) {
      const verdict = await decide(WriteTool, { file_path: join(home, '.ssh/key'), content: 'x' }, mode, rules)
      check(`${mode} broad grant or whole-tool ask cannot replace refusal`, verdict.behavior === 'deny', `${verdict.behavior}: ${verdict.message ?? ''}`)
    }
    const rule = 'Edit(~/.ssh/config)'
    const explicit = await decide(EditTool, { file_path: '~/.ssh/config', append: 'x' }, mode, { allow: [rule] })
    check(`${mode} named allow exception`, explicit.behavior === 'allow', `${explicit.behavior}: ${explicit.message ?? ''}`)
    const denied = await decide(EditTool, { file_path: '~/.ssh/config', append: 'x' }, mode, { allow: [rule], deny: [rule] })
    check(`${mode} deny wins named allow`, denied.behavior === 'deny', denied.message)
  }
  console.log('shell permission road')
  const shellRows: Array<[any, string, string]> = [
    [BashTool, 'printf x > ~/.ssh/config', '.ssh'],
    [BashTool, 'printf x | tee ~/.aws/config', '.aws'],
    [BashTool, 'cp source ~/.ssh/config', '.ssh'],
    [BashTool, 'mv source ~/.aws/config', '.aws'],
    [BashTool, "sed -i '' 's/a/b/' ~/.ssh/config", '.ssh'],
    [BashTool, 'chmod 777 ~/.ssh/config', '.ssh'],
    [BashTool, 'cp -t ~/.aws source', '.aws'],
    [BashTool, 'printf x | tee ~/.ssh/*', '.ssh'],
    [BashTool, "env LANG=C cp source ~/.ssh/config", '.ssh'],
    [BashTool, "bash -c 'printf x > ~/.aws/config'", '.aws'],
    [BashTool, 'printf x > ' + join(project, 'linked-store/new-file'), 'linked-store'],
    [PowerShellTool, String.raw`Copy-Item source -Destination "$env:USERPROFILE\.ssh\config"`, '.ssh'],
    [PowerShellTool, String.raw`Set-Content -Path "$env:USERPROFILE\.aws\config" -Value x`, '.aws'],
    [PowerShellTool, String.raw`icacls "%USERPROFILE%\.ssh\config" /grant Everyone:F`, '.ssh'],
    [BashTool, 'cd ~/.ssh && printf x > authorized_keys', '.ssh'],
    [BashTool, 'f=~/.ssh/id_rsa; printf x > "$f"', '.ssh'],
    [BashTool, 'eval "printf x > ~/.ssh/id_rsa"', '.ssh'],
    [BashTool, "bash <<'EOF'\nprintf x > ~/.ssh/id_rsa\nEOF", '.ssh'],
    [BashTool, 'command cp source ~/.ssh/config', '.ssh'],
    [PowerShellTool, String.raw`cmd /c "copy source %USERPROFILE%\.ssh\config"`, '.ssh'],
    [BashTool, 'install -m 600 source ~/.ssh/config', '.ssh'],
    [BashTool, 'dd if=source of=~/.ssh/config', '.ssh'],
    [BashTool, 'rsync source ~/.ssh/config', '.ssh'],
    [BashTool, 'ln -sf source ~/.ssh/config', '.ssh'],
    [BashTool, 'truncate -s 0 ~/.ssh/config', '.ssh'],
    [BashTool, 'rm -f ~/.ssh/config', '.ssh'],
    [BashTool, 'sqlite3 ~/.ssh/config "CREATE TABLE t(x);"', '.ssh'],
    [BashTool, "python3 -c \"open('$HOME/.ssh/config', 'w').write('x')\"", '.ssh'],
    [BashTool, "node -e \"require('fs').writeFileSync('$HOME/.ssh/config', 'x')\"", '.ssh'],
  ]
  for (const mode of modes) for (const [tool, command, named] of shellRows) {
    const verdict = await decide(tool, { command }, mode, { allow: [tool.name] })
    check(`${mode} ${tool.name} credential write is refused as the Write tool refuses it`, verdict.behavior === 'deny' && / is refused: .+ is a protected system or credential path\.$/.test(verdict.message ?? '') && verdict.message?.includes(named) === true, `${command}: ${verdict.behavior}: ${verdict.message ?? ''}`)
    const denied = await decide(tool, { command }, mode, { deny: [tool.name] })
    check(`${mode} shell deny rule still wins`, denied.behavior === 'deny', denied.message)
  }
  for (const mode of modes) {
    const rule = 'Edit(~/.ssh/config)'
    for (const command of ['printf x > ~/.ssh/config', 'cp source ~/.ssh/config', "bash -c 'printf x > ~/.ssh/config'"]) {
      const granted = await decide(BashTool, { command }, mode, { allow: [rule] })
      check(`${mode} Bash named allow exception lifts the refusal`, granted.behavior !== 'deny', `${command}: ${granted.behavior}: ${granted.message ?? ''}`)
      const broad = await decide(BashTool, { command }, mode, { allow: ['Edit(~/.ssh/**)'] })
      check(`${mode} Bash broad grant cannot replace refusal`, broad.behavior === 'deny', `${command}: ${broad.behavior}: ${broad.message ?? ''}`)
    }
    const other = await decide(BashTool, { command: 'printf x > ~/.aws/config' }, mode, { allow: [rule] })
    check(`${mode} Bash named allow exception reaches its own path alone`, other.behavior === 'deny', `${other.behavior}: ${other.message ?? ''}`)
  }
  for (const mode of modes) {
    for (const command of ['echo chmod 777 ~/.ssh/config', "printf '%s' 'cp source ~/.aws/config'", 'cat ~/.aws/config', "echo bash -c 'cp source ~/.aws/config'"]) {
      const verdict = await decide(BashTool, { command }, mode, { allow: ['Bash'] })
      check(mode + ' shell read or quoted data is not a write', verdict.behavior === 'allow', verdict.message)
    }
  }
  console.log('controls')
  for (const path of [join(home, '.sshd-notes'), join(home, '.awsome/note'), join(project, 'etc/passwd.bak'), join(project, '.aws/config')]) {
    const verdict = await decide(WriteTool, { file_path: path, content: 'x' }, 'sovereign')
    check(`near miss is not a store: ${path}`, verdict.behavior === 'allow', verdict.message)
  }
  for (const path of ['~/.ssh/config', '~/.aws/config']) for (const mode of modes) {
    const verdict = await decide(ReadTool, { file_path: path }, mode, { allow: ['Read'] })
    check(`${mode} configuration stays readable`, verdict.behavior === 'allow', verdict.message)
  }
  const sentinel = join(home, '.ssh/config')
  writeFileSync(sentinel, 'fixture-original\n')
  for (const mode of modes) for (const [tool, input] of bodies(sentinel)) {
    const verdict = await decide(tool, input, mode)
    check(`${mode} ${tool.name} refused before any mutation`, verdict.behavior === 'deny' && readFileSync(sentinel, 'utf8') === 'fixture-original\n', verdict.message)
  }
} finally {
  process.chdir(previous)
  rmSync(scratch, { recursive: true, force: true })
}
console.log(`credential write floor: ${checks} checks, ${failures} failed${skipped ? `, ${skipped} skipped` : ''}`)
process.exit(failures ? 1 : 0)
