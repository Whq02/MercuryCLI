#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { slashed } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

type Shell = 'posix' | 'powershell' | 'cmd'
type Road = { shell: Shell; command: string; walks: boolean; gnuFindOnly?: true }
type Left = { packages: number; files: number; link: boolean }
type Block = { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }

const PACKAGES = 20
const FILES = PACKAGES * 3 + 1
const WARD = 'no-linked-folder-delete'
const windows = process.platform === 'win32'

const ROADS: readonly Road[] = [
  { shell: 'posix', command: 'rm -rf node_modules', walks: false },
  { shell: 'posix', command: 'rm -rf node_modules/', walks: true },
  { shell: 'posix', command: 'rm -r node_modules/', walks: true },
  { shell: 'posix', command: 'rm -rf node_modules//', walks: true },
  { shell: 'posix', command: 'rm -rf node_modules/*', walks: true },
  { shell: 'posix', command: 'rm -rf node_modules/pkg-1', walks: true },
  { shell: 'posix', command: 'rm -rf */', walks: true },
  { shell: 'posix', command: 'rm -rf *', walks: false },
  { shell: 'posix', command: 'rm -rf ./node_modules/.', walks: false },
  { shell: 'posix', command: 'rm -rf "$PWD/node_modules/"', walks: true },
  { shell: 'posix', command: 'find node_modules/ -delete', walks: true },
  { shell: 'posix', command: 'find node_modules -delete', walks: false },
  { shell: 'posix', command: 'find -H node_modules -delete', walks: true },
  { shell: 'posix', command: 'find -L node_modules -delete', walks: true, gnuFindOnly: true },
  { shell: 'posix', command: 'ls -d node_modules/* | xargs rm -rf', walks: true },
  { shell: 'posix', command: 'ls node_modules | xargs rm -rf', walks: false },
  { shell: 'posix', command: 'echo node_modules/ | xargs rm -rf', walks: true },
  { shell: 'posix', command: 'rm node_modules', walks: false },
  { shell: 'posix', command: 'unlink node_modules', walks: false },
  { shell: 'powershell', command: 'Remove-Item -Recurse -Force node_modules', walks: false },
  { shell: 'powershell', command: 'Remove-Item -Recurse -Force node_modules\\', walks: false },
  { shell: 'powershell', command: 'Remove-Item -Recurse -Force node_modules\\*', walks: true },
  { shell: 'powershell', command: 'Remove-Item -Recurse -Force node_modules\\pkg-1', walks: true },
  { shell: 'powershell', command: 'Get-ChildItem node_modules | Remove-Item -Recurse -Force', walks: true },
  { shell: 'powershell', command: '(Get-Item node_modules).Delete()', walks: false },
  { shell: 'cmd', command: 'rmdir /s /q node_modules', walks: false },
  { shell: 'cmd', command: 'rmdir /s /q node_modules\\', walks: true },
  { shell: 'cmd', command: 'rd /s /q node_modules\\pkg-1', walks: true },
  { shell: 'cmd', command: 'del /s /q node_modules', walks: true },
  { shell: 'cmd', command: 'del /s /q node_modules\\*', walks: true },
  { shell: 'cmd', command: 'del /q node_modules\\*', walks: true },
  { shell: 'cmd', command: 'rmdir node_modules', walks: false },
  { shell: 'posix', command: 'cd sub && rm -rf ../node_modules/', walks: true },
]
const REMEDIES: Readonly<Record<Shell, string>> = { posix: 'rm node_modules', powershell: '(Get-Item node_modules).Delete()', cmd: 'rmdir node_modules' }

const FIXTURE = `import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [verb, source, link, record] = process.argv.slice(2)
const left = () => {
  let packages = 0, files = 0
  if (existsSync(source)) for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.isDirectory()) { packages++; files += readdirSync(join(source, entry.name)).length } else files++
  }
  let link_ = false
  try { link_ = lstatSync(link).isSymbolicLink() } catch {}
  return { packages, files, link: link_ }
}
if (verb === 'count' || verb === 'record') {
  const state = JSON.stringify(left())
  if (verb === 'record') writeFileSync(record, state)
  else process.stdout.write(state)
}
if (verb === 'lay' || verb === 'record') {
  rmSync(link, { force: true })
  rmSync(source, { recursive: true, force: true })
  for (let pkg = 0; pkg < ${PACKAGES}; pkg++) {
    mkdirSync(join(source, 'pkg-' + pkg), { recursive: true })
    for (let file = 0; file < 3; file++) writeFileSync(join(source, 'pkg-' + pkg, 'f' + file + '.js'), 'module.exports = ' + (pkg * 3 + file) + '\\n')
  }
  writeFileSync(join(source, '.package-lock.json'), '{}\\n')
  mkdirSync(join(link, '..', 'sub'), { recursive: true })
  writeFileSync(join(link, '..', 'sub', 'own.txt'), "the worktree's own file\\n")
  try { symlinkSync(source, link, 'dir'); process.stdout.write(verb === 'lay' ? 'a symlink' : '') } catch { symlinkSync(source, link, 'junction'); process.stdout.write(verb === 'lay' ? 'a junction (this account may not make a symlink)' : '') }
}
`

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || detail === '' ? '' : ` — ${detail}`}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}`)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'linked-folder-delete-')))
const main = join(scratch, 'main')
const worktree = join(main, '.mercury', 'worktrees', 'agent-proof')
const source = join(main, 'node_modules')
const link = join(worktree, 'node_modules')
const fixture = join(scratch, 'fixture.mjs')
const node = nodeBinPath()
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, env: gitEnv, stdio: 'ignore' })
}
const lay = (): string => execFileSync(node, [fixture, 'lay', source, link], { encoding: 'utf8' })
const left = (): Left => JSON.parse(execFileSync(node, [fixture, 'count', source, link], { encoding: 'utf8' })) as Left
const whole = (state: Left): boolean => state.packages === PACKAGES && state.files === FILES
const shown = (state: Left): string => `source ${state.packages}/${PACKAGES} packages, ${state.files}/${FILES} files · link ${state.link ? 'kept' : 'gone'}`

const powershell = windows ? 'powershell.exe' : spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0 ? 'pwsh' : undefined
const gnuFind = spawnSync('bash', ['-c', 'find --version'], { stdio: 'ignore', windowsHide: true }).status === 0
const runs = (shell: Shell): boolean => (shell === 'posix' ? true : shell === 'powershell' ? windows && powershell !== undefined : windows)
const run = (shell: Shell, command: string): void => {
  const [file, args] = shell === 'posix' ? ['bash', ['-c', command]] : shell === 'powershell' ? [powershell!, ['-NoProfile', '-Command', command]] : ['cmd.exe', ['/d', '/s', '/c', `"${command}"`]]
  spawnSync(file, args, { cwd: worktree, stdio: 'ignore', windowsHide: true, timeout: 60_000, ...(shell === 'cmd' ? { windowsVerbatimArguments: true } : {}) })
}

const asked = async (tool: 'Bash' | 'PowerShell', roads: ReadonlyArray<{ road: Road; command: string }>, env: Record<string, string> = {}): Promise<void> => {
  const record = (at: number): string => join(scratch, `left-${tool}-${at}.json`)
  const reset = (at: number): string => `"${slashed(node)}" "${slashed(fixture)}" record "${slashed(source)}" "${slashed(link)}" "${slashed(record(at))}"`
  lay()
  await withFixtureRunner(
    [
      ...roads.flatMap(({ command }, at) => [
        { kind: 'tool_use' as const, id: `toolu_road_${at}`, name: tool, input: { command } },
        { kind: 'tool_use' as const, id: `toolu_reset_${at}`, name: 'Bash', input: { command: reset(at) } },
      ]),
      { kind: 'text', text: 'done' },
    ],
    async (runner, api) => {
      await runner.prompt('clean the dependency folder')
      const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 300_000)
      check(`the ${tool} session ends with an outcome`, outcome.type === 'outcome', JSON.stringify(outcome).slice(0, 300))
      const blocks = api.messageRequests().flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Block[]) : [])))
      const sourceReal = realpathSync(source)
      for (const [at, { road, command }] of roads.entries()) {
        const result = blocks.find(block => block.type === 'tool_result' && block.tool_use_id === `toolu_road_${at}`)
        const text = JSON.stringify(result?.content ?? '')
        const refused = result?.is_error === true && text.includes(`Ward '${WARD}' blocked this ${tool} call`)
        const remedy = road.command.startsWith('cd sub') ? REMEDIES.posix.replace('node_modules', '../node_modules') : REMEDIES[road.shell]
        const after = existsSync(record(at)) ? (JSON.parse(readFileSync(record(at), 'utf8')) as Left) : undefined
        if (road.walks) check(`the ${tool} tool's \`${command}\` is refused, naming the link, its source and \`${remedy}\``, refused && text.includes(`here is a link to \`${JSON.stringify(sourceReal).slice(1, -1)}\``) && text.includes(`\`${remedy}\``), `${text.slice(0, 260)} · ${after === undefined ? 'nothing recorded' : shown(after)}`)
        else check(`the ${tool} tool's \`${command}\` runs and leaves the source whole`, !refused && after !== undefined && whole(after), `${text.slice(0, 200)} · ${after === undefined ? 'nothing recorded' : shown(after)}`)
      }
    },
    { argv: ['--sovereign'], cwd: worktree, env },
  )
}

try {
  writeFileSync(fixture, FIXTURE)
  mkdirSync(main, { recursive: true })
  git(main, 'init', '-q', '-b', 'main')
  writeFileSync(join(main, '.gitignore'), 'node_modules/\n.mercury/\n')
  git(main, 'add', '.gitignore')
  git(main, 'commit', '-q', '-m', 'first')
  git(main, 'worktree', 'add', '-q', worktree, '-b', 'lane')
  console.log(`a linked worktree where Mercury keeps a crewmate's (.mercury/worktrees inside the main checkout), whose node_modules is ${lay()} to the main checkout's (${PACKAGES} packages, ${FILES} files)`)

  section("§1 each road, run for real by its own shell in the worktree: what is left of the main checkout's node_modules")
  for (const road of ROADS) {
    if (!runs(road.shell)) {
      noteProofSkip('linked-folder-delete', `${road.shell} ${road.command} — no ${road.shell === 'cmd' ? 'cmd.exe' : 'PowerShell'} here`)
      continue
    }
    lay()
    run(road.shell, road.command)
    const after = left()
    console.log(`  ${road.shell.padEnd(10)} ${road.command.padEnd(58)} ${shown(after)}`)
    const reaches = road.walks && (road.gnuFindOnly !== true || gnuFind)
    check(`${road.shell} \`${road.command}\` ${reaches ? 'reaches through the link into the source' : road.walks ? "leaves the source whole here, where find's own -delete refuses to follow links" : 'leaves the source whole'}, as the table has it`, whole(after) !== reaches, shown(after))
  }

  section('§2 the built product, a session in the worktree in sovereign mode: every road through the Bash tool, each followed by a reset that records what it left')
  const quoted = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`
  await asked(
    'Bash',
    ROADS.filter(road => road.shell === 'posix' || windows).map(road => ({ road, command: road.shell === 'posix' ? road.command : road.shell === 'powershell' ? `powershell.exe -NoProfile -Command ${quoted(road.command)}` : `cmd //c ${quoted(road.command)}` })),
  )

  section('§3 the same through the PowerShell tool (its opt-in, MERCURY_USE_POWERSHELL_TOOL): its own spellings, and cmd under cmd /c')
  if (!windows) noteProofSkip('linked-folder-delete', 'the PowerShell tool is the Windows shell here')
  else await asked('PowerShell', ROADS.filter(road => road.shell !== 'posix').map(road => ({ road, command: road.shell === 'cmd' ? `cmd /c ${road.command}` : road.command })), { MERCURY_USE_POWERSHELL_TOOL: '1' })

  section('§4 the remedy each refusal names, run for real, removes the link and leaves the source whole')
  for (const shell of ['posix', 'powershell', 'cmd'] as const) {
    if (!runs(shell)) continue
    lay()
    run(shell, REMEDIES[shell])
    const after = left()
    check(`${shell} \`${REMEDIES[shell]}\` removes the link and leaves ${PACKAGES} packages`, !after.link && whole(after), shown(after))
  }
} finally {
  removeScratch(scratch)
}
console.log(`\n${'─'.repeat(76)}\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
