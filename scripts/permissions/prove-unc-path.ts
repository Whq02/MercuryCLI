import { getPlatform } from '../../src/platform/environment/platform.js'
import { getFsImplementation, setFsImplementation } from '../../src/platform/files/fsOperations.js'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { ReadTool } = await import('../../src/tools/read/ReadTool.js')
const { WriteTool } = await import('../../src/tools/write/WriteTool.js')
const { EditTool } = await import('../../src/tools/edit/EditTool.js')
const { GlobTool } = await import('../../src/tools/glob/GlobTool.js')
const { GrepTool } = await import('../../src/tools/grep/GrepTool.js')
const { ChangeSetTool } = await import('../../src/tools/change-set/ChangeSetTool.js')
const { TransactionTool } = await import('../../src/tools/transaction/TransactionTool.js')
const { runWithCwdOverride } = await import('../../src/platform/files/cwd.js')
const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
const { tmpdir } = await import('node:os')
const { join } = await import('node:path')
const { checkReadPermissionForTool, checkWritePermissionForTool } = await import('../../src/permissions/rules/filesystem.js')
const { bashToolHasPermission } = await import('../../src/tools/shell/bashPermissions.js')
const { powershellToolHasPermission } = await import('../../src/tools/powershell/powershellPermissions.js')
const fs = getFsImplementation()
let touches = 0
setFsImplementation(new Proxy(fs, { get(target, key) {
  const value = Reflect.get(target, key)
  if (typeof value !== 'function') return value
  return (...args: unknown[]) => { if (args.some(a => typeof a === 'string' && /127\.0\.0\.1|localhost|\[::1\]/.test(a))) { touches++; throw new Error('remote filesystem probe') }; return value.apply(target, args) }
} }))
const context = { getAppState: () => ({ toolPermissionContext: { mode: 'default', alwaysAllowRules: {}, alwaysDenyRules: {}, alwaysAskRules: {} } }), options: {}, abortController: new AbortController() } as never
let failed = 0
function check(name: string, ok: boolean) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — the share and device-path risk check is uncPathRisk in src/permissions/rules/uncPath.ts and windowsPathNeedsPermission in src/permissions/rules/windowsPath.ts; the tools reach it through their checkPermissions, src/permissions/rules/filesystem.ts, bashPermissions.ts and powershellPermissions.ts'}`); if (!ok) failed++ }
const remote = String.raw`/\127.0.0.1/share/file.txt`
getPlatform.cache.set(undefined, 'windows')
const roads = [
  ['Read', ReadTool, { file_path: remote }],
  ['Write', WriteTool, { file_path: remote, content: 'new' }],
  ['Edit', EditTool, { file_path: remote, old_string: 'old', new_string: 'new' }],
  ['Glob path', GlobTool, { path: remote, pattern: '*' }],
  ['Glob pattern', GlobTool, { pattern: remote + '/*' }],
  ['Grep path', GrepTool, { path: remote, pattern: 'text' }],
  ['ChangeSet preview', ChangeSetTool, { op: 'preview', changes: [{ file_path: remote, old_string: 'old', new_string: 'new' }] }],
  ['ChangeSet apply', ChangeSetTool, { op: 'apply', changes: [{ file_path: remote, old_string: 'old', new_string: 'new' }] }],
  ['ChangeSet move', ChangeSetTool, { op: 'preview', patch: `file local.txt fa:0123456789ab\nmove-to ${remote}` }],
] as const
for (const [name, tool, input] of roads) {
  const before = touches
  const verdict = await tool.checkPermissions(input as never, context)
  check(`${name} asks with the shared credential-risk sentence before probing`, verdict.behavior === 'ask' && verdict.message.includes('SMB/WebDAV') && touches === before)
}
for (const [name, tool, input] of roads.slice(0, 6)) {
  const local = String.raw`\\?\C:\project\file.txt`
  const value = 'file_path' in input ? { ...input, file_path: local } : { ...input, path: local }
  const valid = await tool.validateInput!(value as never, context)
  check(`${name} device namespace defers I/O to permission`, valid.result)
}
const tx = await runWithCwdOverride(remote, () => TransactionTool.checkPermissions({ op: 'status' }, context))
check('Transaction root asks before probing', tx.behavior === 'ask' && tx.message.includes('SMB/WebDAV'))
const project = mkdtempSync(join(tmpdir(), 'unc-record-'))
try {
  writeFileSync(join(project, 'pyproject.toml'), '[project]\nname = "unc-proof"\n')
  const { openTransaction } = await import('../../src/integrations/ide/ideTransaction.js')
  const { projectHomeStore } = await import('../../src/platform/storage/projectHomeStores.js')
  const record = await openTransaction({ from: project, owner: 'unc-proof' as never, intent: 'record path check' })
  const dir = projectHomeStore(record.projectRoot, 'ide-transactions')
  record.projectRoot = remote
  writeFileSync(join(dir, record.id + '.json'), JSON.stringify(record))
  const before = touches
  const verdict = await runWithCwdOverride(project, () => TransactionTool.checkPermissions({ op: 'finish', verdict: 'completed' }, context))
  check('Transaction persisted path asks before probing', verdict.behavior === 'ask' && verdict.message.includes('SMB/WebDAV') && touches === before)
} finally { rmSync(project, { recursive: true, force: true }) }
if (!process.argv.includes('--file-roads')) {
  for (const mode of ['default', 'implement'] as const) {
    const ctx = { mode, alwaysAllowRules: {}, alwaysDenyRules: {}, alwaysAskRules: {}, isBypassPermissionsModeAvailable: false }
    const shim = { name: 'Read', getPath: () => '//localhost/share/file' }
    const result = runWithCwdOverride('//localhost/share', () => checkReadPermissionForTool(shim, {}, ctx))
    check(`${mode} share workspace has no implicit exemption`, result.behavior === 'ask' && result.message.includes('SMB/WebDAV'))
    for (const blanket of ['Read(**)', 'Read(//**)', 'Read(//*/share/**)']) check(`${mode} ${blanket} does not name the host, so it still asks`, checkReadPermissionForTool(shim, {}, { ...ctx, alwaysAllowRules: { session: [blanket] } }).behavior === 'ask')
    for (const [operation, decide] of [['Read', checkReadPermissionForTool], ['Edit', checkWritePermissionForTool]] as const) {
      const granted = { ...ctx, alwaysAllowRules: { session: [`${operation}(//localhost/share/**)`] } }
      check(`${mode} explicit ${operation} share grant works`, decide(shim, {}, granted as never).behavior === 'allow')
      const denied = { ...granted, alwaysDenyRules: { session: [`${operation}(//localhost/share/**)`] } }
      check(`${mode} ${operation} deny beats the grant`, decide(shim, {}, denied as never).behavior === 'deny')
    }
  }
  check('Glob keeps an authorized wildcard out of its directory root', !GlobTool.getPath!({ pattern: '//localhost/share/*.txt' }).includes('*'))
  const shellContext = { mode: 'default', alwaysAllowRules: {}, alwaysDenyRules: {}, alwaysAskRules: {} } as never
  const command = `cat '${remote}'`
  const bash = await bashToolHasPermission({ command }, shellContext)
  check('Bash uses the shared warning', bash.behavior === 'ask' && bash.message.includes('SMB/WebDAV'))
  const psCommand = `Get-Content '${remote}'`
  const ps = await powershellToolHasPermission({ command: psCommand }, context)
  check('PowerShell uses the shared warning', ps.behavior === 'ask' && ps.message.includes('SMB/WebDAV'))
  const { uncPathRisk } = await import('../../src/permissions/rules/uncPath.js')
  const forms = [
    ['backslash', String.raw`\\localhost\share`],
    ['slash', '//localhost/share'],
    ['mixed left', String.raw`\/localhost/share`],
    ['mixed right', remote],
    ['mixed repeated', String.raw`/\\localhost/share`],
    ['mixed trailing', String.raw`\\/localhost/share`],
    ['WebDAV', String.raw`\\localhost@SSL@443\DavWWWRoot\file`],
    ['port SSL', 'localhost@443@SSL'],
    ['bare SSL', '@SSL@443'],
    ['bare root marker', 'DavWWWRoot'],
    ['marker case', 'davwwwroot'],
    ['IPv4', '//127.0.0.1/share'],
    ['IPv6', '//[::1]/share'],
    ['extended UNC', String.raw`\\?\uNc\localhost\share`],
    ['NT UNC', String.raw`\??\UNC\localhost\share`],
    ['device UNC', String.raw`\\.\UNC\localhost\share`],
    ['MUP', String.raw`\\?\GLOBALROOT\Device\Mup\localhost\share`],
    ['file URL', 'file://localhost/share'],
    ['SMB URL', 'smb://localhost/share'],
    ['file encoded', 'file:%2f%2flocalhost/share'],
    ['quoted command', `cat '${remote}'`],
    ['concatenated host', String.raw`cat '\'\'localhost\share'`],
    ['flag value', '--path=//localhost/share'],
    ['host alone', '//localhost'],
  ] as const
  for (const [form, input] of forms) check(`Windows ${form}`, uncPathRisk(input).risky)
  const gitBashFlags = ['taskkill //PID 1234 //F', 'reg query HKCU //v Foo', 'sc query //all', 'schtasks //Query //TN x', 'ipconfig //all']
  for (const command of gitBashFlags) check(`a Git Bash flag spelling is no share on the command road: ${command}`, !uncPathRisk(command, { command: true }).risky)
  const reachingCommands = ['ls //localhost/c$/', 'net view //10.0.0.5', 'net view //fileserver.corp', String.raw`type \\server\share\x.txt`, 'dir //[::1]/share', 'cat //localhost/share/file']
  for (const command of reachingCommands) check(`a command reaching a share or a named machine still asks: ${command}`, uncPathRisk(command, { command: true }).risky)
  check('a path input keeps the host-alone floor off the command road', uncPathRisk('//localhost').risky)
  const flagged = await bashToolHasPermission({ command: 'taskkill //PID 1234 //F' }, shellContext)
  check('Bash on Windows does not raise the share floor for a Git Bash flag spelling', !flagged.message.includes('SMB/WebDAV'))
  for (const input of ['C:\\project\\file.txt', '/usr/local/file', './file', 'https://localhost/page', String.raw`\\?\C:\project\file`, String.raw`\\.\C:\project\file`, String.raw`"C:\\Users\\someone\\x"`, String.raw`cp "C:\\Users\\someone\\x" D:\\y`]) check(`local or web ${input}`, !uncPathRisk(input).risky)
  for (const command of [String.raw`cp "C:\\Users\\someone\\x" "D:\\y"`, String.raw`type C:\\Users\\someone\\notes.txt`]) check(`an escaped drive path is no share on the command road: ${command}`, !uncPathRisk(command, { command: true }).risky)
  check('an escaped share root still asks', uncPathRisk(String.raw`type \\\\server\\share\\x.txt`, { command: true }).risky)
  const heredoc = (body: string): string => `python - <<'EOF'\n${body}\nEOF`
  const noHosts = [
    ['a negated word class', String.raw`python -c "import re; print(re.sub(r'[^\\W_]+', '', 'a b'))"`],
    ['digits round an escaped dot', String.raw`python -c "import re; print(re.compile(r'\\d+\\.\\d+'))"`],
    ['optional spaces', String.raw`python -c "import re; print(re.split(r'\\s*,\\s*', 'a , b'))"`],
    ['an escaped dot', String.raw`python -c "import re; print(re.sub(r'\\.', '', 'a.b'))"`],
    ['a counted digit', String.raw`python -c "import re; print(re.compile(r'\\d{3}\\.\\d'))"`],
    ['a newline joined', String.raw`python -c 'print("\\n".join(["a", "b"]))'`],
    ['a heredoc of word patterns', heredoc(String.raw`WORD_RE = re.compile(r"[^\\W_]+(?:'[^\\W_]+)*|'+", re.UNICODE)` + '\n' + String.raw`WORD_RE = re.compile(r"[\\w']+", re.UNICODE)`)],
  ] as const
  for (const [name, command] of noHosts) check(`a run that cannot be a host is no share on the command road: ${name}`, !uncPathRisk(command, { command: true }).risky)
  const hostSpellings = [
    ['a share in a heredoc', heredoc(String.raw`print(open(r'\\server\share\f').read())`)],
    ['an escaped share in a heredoc', heredoc(String.raw`print(open('\\\\server\\share\\f').read())`)],
    ['a named machine alone in a call', heredoc(String.raw`print(os.listdir(r'\\files.corp'))`)],
    ['a named machine alone in a list', heredoc(String.raw`hosts = [r'\\files.corp', 1]`)],
    ['an admin share on an address', String.raw`dir \\10.0.0.5\c$`],
    ['a host with ssl', String.raw`dir \\server@SSL\share`],
    ['a host with a port', String.raw`dir \\server@8080\share`],
    ['a literal IPv6 host', String.raw`dir \\fe80--1.ipv6-literal.net\share`],
    ['a host with an underscore', String.raw`type \\file_server\share\f`],
    ['a host inside a substitution', 'echo $(ls //files.corp)'],
    ['a host from a variable', 'H=files.corp; cat //$H/share/x'],
    ['a host from a braced variable', 'cat //${H}/share/x'],
    ['a host before the next command', 'net view //files.corp;echo done'],
    ['a URL with a user and a port', 'curl smb://sam@files.corp:445/share/f'],
    ['a pattern that reads as host and share', String.raw`python -c "import re; print(re.compile(r'\\s\w'))"`],
  ] as const
  for (const [name, command] of hostSpellings) check(`what can be a host still asks on the command road: ${name}`, uncPathRisk(command, { command: true }).risky)
  const patterns = await bashToolHasPermission({ command: noHosts[6][1] }, shellContext)
  check('Bash on Windows gives a heredoc of word patterns no share reason', !patterns.message.includes('SMB/WebDAV'))
  for (const [name, command] of noHosts) {
    const verdict = await powershellToolHasPermission({ command }, context)
    check(`PowerShell on Windows gives no share reason for ${name}`, verdict.behavior === 'allow' || !verdict.message.includes('SMB/WebDAV'))
  }
  const psHostSpellings = [
    ['a bare host', String.raw`dir \\server`],
    ['a bare host before a semicolon', String.raw`dir \\server;echo done`],
    ['a share path', String.raw`Get-Content \\server\share\f.txt`],
    ['a host with an underscore', String.raw`type \\file_server\share\f`],
    ['an admin share on an address', String.raw`dir \\10.0.0.5\c$`],
    ['a host with ssl', String.raw`Copy-Item a.txt \\server@SSL\share`],
    ['a quoted dotted host', String.raw`Get-ChildItem "\\files.corp"`],
  ] as const
  for (const [name, command] of psHostSpellings) {
    const verdict = await powershellToolHasPermission({ command }, context)
    check(`PowerShell on Windows still asks for ${name}`, verdict.behavior === 'ask' && verdict.message.includes('SMB/WebDAV'))
  }
  const psSemi = await powershellToolHasPermission({ command: String.raw`dir \\server;echo done` }, context)
  check('PowerShell UNC reason names only the host before a semicolon, not server;echo', psSemi.behavior === 'ask' && psSemi.message.includes('the remote host server over SMB/WebDAV') && !psSemi.message.includes('server;echo over'))
  const bashSemi = await bashToolHasPermission({ command: 'net view //files.corp;echo done' }, shellContext)
  check('Bash UNC reason names only the host before a semicolon, not files.corp;echo', bashSemi.behavior === 'ask' && bashSemi.message.includes('the remote host files.corp over SMB/WebDAV') && !bashSemi.message.includes('files.corp;echo over'))
  const psMulti = [
    String.raw`Get-ChildItem \\fileserver\team`,
    ...Array.from({ length: 19 }, (_, i) => `Write-Output "step ${i + 1}"`),
  ].join('\n')
  const psMultiVerdict = await powershellToolHasPermission({ command: psMulti }, context)
  check('PowerShell 20-line command UNC reason quotes the line holding the share, not the last line', psMultiVerdict.behavior === 'ask' && psMultiVerdict.message.startsWith(String.raw`Get-ChildItem \\fileserver\team may reach the remote host fileserver over SMB/WebDAV`) && !psMultiVerdict.message.includes('step 19'))
  const bashMulti = [
    'echo start',
    String.raw`type \\files.corp\share\notes.txt`,
    ...Array.from({ length: 18 }, (_, i) => `echo "step ${i + 1}"`),
  ].join('\n')
  const bashMultiVerdict = await bashToolHasPermission({ command: bashMulti }, shellContext)
  check('Bash 20-line command UNC reason quotes the line holding the share, not the last line', bashMultiVerdict.behavior === 'ask' && bashMultiVerdict.message.startsWith(String.raw`type \\files.corp\share\notes.txt may reach the remote host files.corp over SMB/WebDAV`) && !bashMultiVerdict.message.includes('step 18'))
  for (const input of ['file://C:/src/project/notes.txt', 'file:///C:/src/project/notes.txt', String.raw`file://C:\src\project\notes.txt`, String.raw`file://C:\\src\\project\\notes.txt`, 'file://C|/src/project/notes.txt', 'file:///C|/src/project/notes.txt', 'file://C%3A/src/project/notes.txt', 'file://C%7C/src/project/notes.txt']) check(`local drive file URL is no remote host: ${input}`, !uncPathRisk(input).risky)
  for (const command of ['curl file://C:/src/project/notes.txt', 'curl file:///C:/src/project/notes.txt', 'curl file://C|/src/project/notes.txt']) check(`local drive file URL on command road is no remote host: ${command}`, !uncPathRisk(command, { command: true }).risky)
  for (const input of ['file://evil/share/notes.txt', 'smb://C:/share/notes.txt', 'file://C:80/share/notes.txt', 'file://C:/src/DavWWWRoot/notes.txt']) check(`remote or WebDAV URL still asks: ${input}`, uncPathRisk(input).risky)
  for (const command of ['curl file://C:/src/project/notes.txt //evil/share/x', 'curl file://C:/src/project/notes.txt;type //evil/share/x']) check(`local file URL beside a share still asks: ${command}`, uncPathRisk(command, { command: true }).risky)
  const bashLocalFile = await bashToolHasPermission({ command: 'curl file://C:/src/project/notes.txt' }, shellContext)
  check('Bash default mode does not blame a remote host for file://C:/', bashLocalFile.behavior === 'passthrough' && !bashLocalFile.message.includes('SMB/WebDAV'))
  const psLocalFile = await powershellToolHasPermission({ command: 'curl file://C:/src/project/notes.txt' }, context)
  check('PowerShell default mode does not blame a remote host for file://C:/', psLocalFile.behavior !== 'allow' && !psLocalFile.message.includes('SMB/WebDAV'))
  const bashSecretFile = await bashToolHasPermission({ command: 'curl file://C:/Users/operator/.mercury/.credentials.json' }, shellContext)
  check('Bash still refuses a credentials store file://C:/ read', bashSecretFile.behavior === 'deny' && !bashSecretFile.message.includes('SMB/WebDAV'))
  const { windowsPathNeedsPermission } = await import('../../src/permissions/rules/windowsPath.js')
  const inherited = [
    ['host then separator', String.raw`\\server\share`],
    ['host at the end', String.raw`\\server`],
    ['host then whitespace', String.raw`type \\server\share\file.txt`],
    ['host with a port', String.raw`\\server@443\share`],
    ['host with ssl', String.raw`\\server@SSL\share`],
    ['slash host', '//server/share'],
    ['slash host with ssl', '//server@ssl/share'],
    ['slash then backslashes', String.raw`/\\server`],
    ['backslashes then slash', String.raw`\\\/server`],
    ['ssl then port', '@SSL@443'],
    ['port then ssl', '@443@SSL'],
    ['root marker', 'DavWWWRoot'],
    ['IPv4 host', String.raw`\\127.0.0.1\share`],
    ['IPv6 host', String.raw`\\[::1]\share`],
    ['host starting with ;', String.raw`\\;server\share`],
    ['host in parentheses', String.raw`\\(server)\share`],
    ['host in angle brackets', String.raw`\\<server>\share`],
    ['host starting with |', String.raw`\\|server\share`],
    ['device namespace drive', String.raw`\\?\C:\project\file`],
    ['device namespace pipe', String.raw`\\.\pipe\x`],
    ['device namespace slashes', '//?/x/y'],
    ['bare device prefix', String.raw`\\.`],
    ['bare long-path prefix', String.raw`\\?`],
    ['NT object prefix', String.raw`\\??\share`],
  ] as const
  for (const [form, input] of inherited) check(`old check refused ${form}, still refused`, windowsPathNeedsPermission(input))
  const { spawnSync } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const moduleUrl = (path: string): string => JSON.stringify(pathToFileURL(join(import.meta.dir, path)).href)
  const timed = spawnSync(process.execPath, ['-e', `globalThis.MACRO = { VERSION: '1.0.0' }; const { getPlatform } = await import(${moduleUrl('../../src/platform/environment/platform.ts')}); getPlatform.cache.set(undefined, 'windows'); const { uncPathRisk } = await import(${moduleUrl('../../src/permissions/rules/uncPath.ts')}); const started = performance.now(); const risk = uncPathRisk('C:/work/' + 'a'.repeat(1_000_000) + '.txt'); console.log(JSON.stringify({ risky: risk.risky, ms: Math.round(performance.now() - started) }))`], { encoding: 'utf8', timeout: 20_000 })
  const reading = /\{"risky".*\}/.exec(timed.stdout ?? '')?.[0]
  console.log(`  a megabyte path, read in a child with 20 s to answer: ${reading ?? `no answer (${timed.signal ?? `exit ${timed.status}`}) ${(timed.stderr ?? '').trim().split('\n').pop() ?? ''}`}`)
  check('a megabyte path that names no share is read in time, not held by the marker search', reading !== undefined && JSON.parse(reading).risky === false)
  for (const platform of ['macos', 'linux', 'wsl'] as const) { getPlatform.cache.set(undefined, platform); for (const [form, input] of forms) check(`${platform} does not apply ${form}`, !uncPathRisk(input).risky) }
}
setFsImplementation(fs)
getPlatform.cache.delete(undefined)
console.log(`unc-path: ${failed ? 'FAIL' : 'PASS'} (${failed} failures)`)
process.exit(failed ? 1 : 0)
