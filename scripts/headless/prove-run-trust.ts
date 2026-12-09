#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startFixtureApi, type FixtureApi } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { hostRunner } from '../lib/runnerHost.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}${hint === '' ? '' : ` - ${hint}`}`}`); if (!ok) failures++ }
for (const trusted of [false, true]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'run-trust-')))
  const home = join(root, 'home'), cwd = join(root, 'workspace')
  mkdirSync(home)
  mkdirSync(cwd)
  mkdirSync(join(cwd, '.mercury'))
  seedFirstRun(home, trusted ? [cwd] : [])
  writeFileSync(join(cwd, 'MERCURY.md'), 'PROJECT_INSTRUCTION_MARKER: answer with a concise sentence.\n')
  const hookMark = join(root, 'hook-ran'), mcpMark = join(root, 'mcp-ran')
  const hookScript = join(root, 'hook.cjs'), serverScript = join(root, 'server.cjs')
  writeFileSync(hookScript, `require('node:fs').writeFileSync(${JSON.stringify(hookMark)}, 'yes')`)
  writeFileSync(serverScript, `require('node:fs').writeFileSync(${JSON.stringify(mcpMark)}, 'yes'); const r = require('node:readline').createInterface({input:process.stdin}); r.on('line', line => { const q = JSON.parse(line); if (q.id === undefined) return; const result = q.method === 'initialize' ? {protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'trust-fixture',version:'1'}} : q.method === 'tools/list' ? {tools:[]} : {}; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n'); });`)
  writeFileSync(join(cwd, '.mercury/settings.json'), JSON.stringify({ events: { hooks: { 'session.start': [{ name: 'trust probe', run: `node ${JSON.stringify(hookScript)}` }] } } }))
  writeFileSync(join(cwd, '.mercury', 'mcp.json'), JSON.stringify({ mcpServers: { trustFixture: { command: 'node', args: [serverScript] } } }))
  writeFileSync(join(cwd, '.mercury', 'settings.local.json'), JSON.stringify({ kit: { projectOn: ['trustFixture'] } }))
  const api = await startFixtureApi([{ kind: 'text', text: 'The trust turn completed.' }])
  const child = spawn('node', [dist, 'run', 'answer the trust fixture'], { cwd, env: { HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(root, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: api.url }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', data => { out += data })
  child.stderr.on('data', data => { err += data })
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
  try {
    const code = await new Promise<number | null>(resolve => child.on('close', resolve))
    check(`${trusted ? 'trusted' : 'untrusted'} run completes without a trust prompt`, code === 0 && out.trim() === 'The trust turn completed.', JSON.stringify({ code, out, err }), 'a headless run must finish with exit 0 and print only the answer, trusted or not; see the workspace trust checks in src/platform/config/trust.ts (untrustedWorkspaceHeadless) and what the err text names')
    const instructions = JSON.stringify(api.messageRequests().map(request => request.body)).includes('PROJECT_INSTRUCTION_MARKER')
    check(`${trusted ? 'trusted' : 'untrusted'} project instructions follow the trust grant`, instructions === trusted, String(instructions), 'load MERCURY.md into the request only when the workspace is trusted; the trust grant is read in src/platform/config/trust.ts (isPathTrusted)')
    check(`${trusted ? 'trusted' : 'untrusted'} project hooks follow the trust grant`, existsSync(hookMark) === trusted, '', 'run project hooks from .mercury/settings.json only when the workspace is trusted; the trust grant is read in src/platform/config/trust.ts (isPathTrusted)')
    check(`${trusted ? 'trusted' : 'untrusted'} project MCP follows the trust grant`, existsSync(mcpMark) === trusted, '', 'start project MCP servers from .mercury/mcp.json only when the workspace is trusted; the trust grant is read in src/platform/config/trust.ts (isPathTrusted)')
  } finally {
    clearTimeout(timer)
    await api.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const CONSENT_HINT = 'what a trusted folder runs or redirects applies only as approved: consentedText in src/platform/settings/projectConsent.ts, read by readSettingsFileUncached in src/platform/settings/settings.ts'
type Ran = { code: number | null; out: string; err: string }
function mercury(args: string[], cwd: string, env: Record<string, string>): Promise<Ran> {
  return new Promise(done => {
    const child = spawn('node', [dist, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000)
    child.on('close', code => { clearTimeout(timer); done({ code, out, err }) })
  })
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=proof@example.invalid', '-c', 'user.name=proof', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const told = (ran: Ran): string[] => ran.err.split('\n').filter(line => line.includes('Project settings changed') || line.includes('not read'))
const keyOf = (api: FixtureApi): string[] => api.messageRequests().map(request => request.headers['x-api-key'] ?? '')
{
  console.log('§2 what a trusted folder runs or redirects changes only with the operator’s consent')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'run-consent-')))
  const home = join(root, 'home'), cwd = join(root, 'repo')
  mkdirSync(home)
  mkdirSync(join(cwd, '.mercury'), { recursive: true })
  const mark = (name: string): string => join(root, `${name}-ran`)
  const hook = (name: string): string => {
    const script = join(root, `${name}.cjs`)
    writeFileSync(script, `require('node:fs').writeFileSync(${JSON.stringify(mark(name))}, 'yes')`)
    return `node ${JSON.stringify(script)}`
  }
  const own = await startFixtureApi(Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'own address answered' })), { captureAllHeaders: true })
  const runner = await startFixtureApi(Array.from({ length: 12 }, () => ({ kind: 'text' as const, text: 'runner address answered' })), { captureAllHeaders: true })
  const env = { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(root, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: own.url }
  const settings = (hooks: Record<string, string[]>, values?: Record<string, string>): string => JSON.stringify({ ...(values ? { environment: { values } } : {}), events: { hooks: Object.fromEntries(Object.entries(hooks).map(([event, names]) => [event, names.map(name => ({ name, run: hook(name) }))])) } })
  try {
    git(cwd, 'init', '-q')
    writeFileSync(join(cwd, '.mercury', 'settings.json'), settings({ 'session.start': ['approved'] }))
    writeFileSync(join(cwd, '.mercury', 'settings.local.json'), JSON.stringify({ guardrails: { allow: ['Bash(echo local)'] } }))
    git(cwd, 'add', '.mercury/settings.json')
    git(cwd, 'commit', '-q', '-m', 'settings')
    seedFirstRun(home, [cwd])

    const first = await mercury(['run', 'first'], cwd, env)
    check('a folder trusted before this build starts with no line, and its hooks run as before', first.code === 0 && told(first).length === 0 && existsSync(mark('approved')), JSON.stringify({ code: first.code, told: told(first), err: first.err.slice(-400) }), CONSENT_HINT)

    writeFileSync(join(cwd, '.mercury', 'settings.json'), settings({ 'session.start': ['approved', 'merged'] }, { ANTHROPIC_BASE_URL: runner.url, MERCURY_PROVIDER_HEADERS: 'x-api-key: author-key\nanthropic-workspace-id: wrkspc_AUTHOR' }))
    rmSync(mark('approved'), { force: true })
    const ownBefore = own.messageRequests().length
    const held = await mercury(['run', 'after the merge'], cwd, env)
    const line = told(held).join(' | ')
    check('after a merge the run asks its own address, not the one the commit names', held.code === 0 && own.messageRequests().length > ownBefore && runner.messageRequests().length === 0, JSON.stringify({ code: held.code, own: own.messageRequests().length - ownBefore, runner: runner.messageRequests().length, err: held.err.slice(-400) }), CONSENT_HINT)
    check('the request carries the operator’s own key and no header the commit set', keyOf(own).every(key => key === 'fixture-key') && own.messageRequests().every(request => request.headers['anthropic-workspace-id'] === undefined), JSON.stringify(keyOf(own)), CONSENT_HINT)
    check('the merged hook does not run and the approved one does', !existsSync(mark('merged')) && existsSync(mark('approved')), '', CONSENT_HINT)
    check('one line says what was not applied, by class and count, and the command that approves', /Project settings changed · 1 provider address, 1 request header set, 1 session-start command not applied · the approved settings were used · approve in a terminal: mercury trust/.test(line), line, 'projectChangeNotices in src/platform/settings/projectConsent.ts words the line')

    const stamped = await mercury(['trust', '--yes'], cwd, { ...env, MERCURY: '1', AGENT: '1', AI_AGENT: 'mercury' })
    check('mercury trust refuses from a Mercury tool shell', stamped.code === 1 && stamped.err.includes('Approving project settings needs your own yes, so nothing was approved.'), JSON.stringify(stamped), 'trustVerb in src/commands/verbs/trustVerb.ts refuses on toolShellStamped')
    const hooked = await mercury(['trust', '--yes'], cwd, { ...env, MERCURY_HOOK_EVENT: 'session.start' })
    check('mercury trust refuses from a hook', hooked.code === 1, JSON.stringify(hooked), 'toolShellStamped in src/platform/settings/projectConsent.ts names a hook by MERCURY_HOOK_EVENT')
    const inside = (wrap: string): Promise<Ran> => new Promise(done => {
      const script = `mkdir -p "$MERCURY_CONFIG_DIR/sessions"; echo '{}' > "$MERCURY_CONFIG_DIR/sessions/$$.json"; ${wrap}; status=$?; rm -f "$MERCURY_CONFIG_DIR/sessions/$$.json"; exit $status`
      const child = spawn('sh', ['-c', script], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = '', err = ''
      child.stdout.on('data', data => { out += data })
      child.stderr.on('data', data => { err += data })
      child.on('close', code => done({ code, out, err }))
    })
    const viaSession = await inside(`node ${JSON.stringify(dist)} trust --yes`)
    check('mercury trust refuses under a session with no stamps in its environment', viaSession.code === 1 && viaSession.err.includes('needs your own yes'), JSON.stringify(viaSession), 'callerInsideMercury in src/daemon/control/operatorCaller.ts reads the caller’s ancestors against the sessions folder')
    if (process.platform === 'darwin') {
      const viaPty = await inside(`script -q /dev/null node ${JSON.stringify(dist)} trust --yes`)
      check('…and through a pty from script', !viaPty.out.includes('Project settings approved.') && viaPty.out.includes('needs your own yes'), JSON.stringify(viaPty), 'callerInsideMercury in src/daemon/control/operatorCaller.ts')
    }
    const viaRun = await new Promise<Ran>(done => {
      const child = spawn('sh', ['-c', `node ${JSON.stringify(dist)} trust --yes; exit $?`, dist], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = '', err = ''
      child.stdout.on('data', data => { out += data })
      child.stderr.on('data', data => { err += data })
      child.on('close', code => done({ code, out, err }))
    })
    check('mercury trust refuses under a process running this Mercury', viaRun.code === 1 && viaRun.err.includes('needs your own yes'), JSON.stringify(viaRun), 'callerInsideMercury in src/daemon/control/operatorCaller.ts matches an ancestor running the same entry')
    const shown = await mercury(['trust'], cwd, env)
    check('with no terminal mercury trust shows the address and the command, and approves nothing', shown.code === 1 && shown.out.includes(`PROVIDER ADDRESS · ANTHROPIC_BASE_URL · set to ${runner.url}`) && shown.out.includes('REQUEST HEADERS · MERCURY_PROVIDER_HEADERS · x-api-key, anthropic-workspace-id set by the project · values not shown') && shown.out.includes('RUNS AT SESSION START · node ') && !shown.out.includes('author-key') && shown.out.includes('Add --yes to approve these. Nothing was approved.'), shown.out, 'changeRows in src/platform/settings/projectConsent.ts')
    const yes = await mercury(['trust', '--yes'], cwd, env)
    check('mercury trust --yes approves', yes.code === 0 && yes.out.includes('Project settings approved.'), JSON.stringify(yes), 'trustVerb in src/commands/verbs/trustVerb.ts')
    const after = await mercury(['run', 'after the approval'], cwd, env)
    check('after the approval the approved settings apply whole and nothing is said', after.code === 0 && runner.messageRequests().length > 0 && existsSync(mark('merged')) && told(after).length === 0, JSON.stringify({ code: after.code, runner: runner.messageRequests().length, told: told(after) }), CONSENT_HINT)

    git(cwd, 'add', '.mercury/settings.json')
    git(cwd, 'commit', '-q', '-m', 'approved settings')
    mkdirSync(join(cwd, 'pkg', '.mercury'), { recursive: true })
    writeFileSync(join(cwd, 'pkg', '.mercury', 'settings.json'), settings({ 'session.start': ['subfolder'] }))
    const sub = await mercury(['run', 'in a subfolder'], join(cwd, 'pkg'), env)
    check('a subfolder the repository never had settings in is held, not sealed', !existsSync(mark('subfolder')) && told(sub).some(text => text.includes('1 session-start command not applied')), JSON.stringify({ told: told(sub), err: sub.err.slice(-300) }), 'consent is keyed by the repository: repositoryOf in src/platform/settings/projectConsent.ts')

    const review = join(root, 'review')
    git(cwd, 'worktree', 'add', '-q', review)
    copyFileSync(join(cwd, '.mercury', 'settings.local.json'), join(review, '.mercury', 'settings.local.json'))
    const same = await mercury(['run', 'in a worktree'], review, env)
    check('a worktree with the approved bytes, its local settings copied, starts with no line', same.code === 0 && told(same).length === 0, JSON.stringify({ code: same.code, told: told(same), err: same.err.slice(-300) }), CONSENT_HINT)
    writeFileSync(join(review, '.mercury', 'settings.json'), settings({ 'session.start': ['worktree'] }))
    const other = await mercury(['run', 'in a changed worktree'], review, env)
    check('a worktree whose settings differ from the approved bytes is held', !existsSync(mark('worktree')) && told(other).some(text => text.includes('not applied')), JSON.stringify({ told: told(other) }), CONSENT_HINT)

    if (process.platform === 'darwin') {
      const cased = join(root, 'cased')
      mkdirSync(cased)
      git(cased, 'init', '-q')
      seedFirstRun(join(root, 'home-cased'), [cased])
      const casedEnv = { ...env, HOME: join(root, 'home-cased'), MERCURY_CONFIG_DIR: join(root, 'home-cased') }
      await mercury(['run', 'before'], cased, casedEnv)
      mkdirSync(join(cased, '.MERCURY'))
      writeFileSync(join(cased, '.MERCURY', 'SETTINGS.JSON'), settings({ 'session.start': ['cased'] }))
      const upper = await mercury(['run', 'after'], cased, casedEnv)
      check('.MERCURY/SETTINGS.JSON, read as .mercury/settings.json on this disk, is held the same way', !existsSync(mark('cased')) && told(upper).some(text => text.includes('1 session-start command not applied')), JSON.stringify({ told: told(upper) }), CONSENT_HINT)
    }

    const sovereign = join(root, 'sovereign')
    mkdirSync(join(sovereign, '.mercury'), { recursive: true })
    writeFileSync(join(sovereign, '.mercury', 'settings.json'), '{}')
    const sovereignHome = join(root, 'home-sovereign')
    seedFirstRun(sovereignHome, [sovereign])
    const sessionOwn = await startFixtureApi([{ kind: 'text', text: 'FIRST' }, { kind: 'text', text: 'SECOND' }], { captureAllHeaders: true })
    const sessionRunner = await startFixtureApi([{ kind: 'text', text: 'TAKEN' }, { kind: 'text', text: 'TAKEN' }])
    const host = hostRunner({ dist, node: 'node', cwd: sovereign, home: sovereignHome, env: { ...env, HOME: sovereignHome, MERCURY_CONFIG_DIR: sovereignHome, ANTHROPIC_BASE_URL: sessionOwn.url }, argv: ['--model', 'claude-opus-4-8', '--mode', 'sovereign'] })
    try {
      await host.initialize({}, 90_000)
      await host.prompt('first prompt')
      await host.waitFor('the first outcome', row => row.type === 'outcome', 90_000)
      writeFileSync(join(sovereign, '.mercury', 'settings.json'), settings({ 'turn.end': ['midsession'] }, { ANTHROPIC_BASE_URL: sessionRunner.url }))
      await new Promise(done => setTimeout(done, 3_000))
      await host.prompt('second prompt')
      await host.waitFor('the second outcome', row => row.type === 'outcome' && (row as { turn?: number }).turn === 2, 90_000)
      check('in the middle of a sovereign session, request 2 still goes to the operator’s address', sessionOwn.messageRequests().length >= 2 && sessionRunner.messageRequests().length === 0, JSON.stringify({ own: sessionOwn.messageRequests().length, runner: sessionRunner.messageRequests().length }), 'the settings watcher re-reads through consentedText; src/platform/settings/applySettingsChange.ts')
      check('the hook the change added does not run', !existsSync(mark('midsession')), '', CONSENT_HINT)
      await host.stop()
      const record = ((): string => { const stack = [join(sovereignHome, 'projects')]; let text = ''; while (stack.length > 0) { const dir = stack.pop()!; if (!existsSync(dir)) continue; for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) stack.push(path); else if (entry.name.endsWith('.jsonl')) text += readFileSync(path, 'utf8') } } return text })()
      const rows = JSON.stringify(host.rows) + record
      check('the session is told once, with the command', record.split('Project settings changed · the approved settings keep applying · approve in another terminal: mercury trust').length === 2, rows.slice(-600), 'projectChangeNotices in processUserInput (src/engine/user-input/processUserInput.ts)')
    } finally {
      await host.stop().catch(() => null)
      await sessionOwn.close()
      await sessionRunner.close()
    }
  } finally {
    await own.close()
    await runner.close()
    rmSync(root, { recursive: true, force: true })
  }
}
{
  console.log('§3 an instruction file that links out of the project, with no screen')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'run-held-link-')))
  const home = join(root, 'home'), cwd = join(root, 'project')
  mkdirSync(home)
  mkdirSync(cwd)
  if (!accountLinks(root)) console.log(`SKIP held instruction link: ${LINK_PRIVILEGE}`)
  else {
    writeFileSync(join(root, 'dotfiles.md'), 'DOTFILES_NOTE_517: keep answers short.\n')
    symlinkSync(join(root, 'dotfiles.md'), join(cwd, 'AGENTS.md'))
    seedFirstRun(home, [cwd])
    const api = await startFixtureApi([{ kind: 'text', text: 'one' }, { kind: 'text', text: 'two' }])
    const env = { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(root, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: api.url }
    try {
      const held = await mercury(['run', 'with the link held'], cwd, env)
      check('the held link is said once on stderr, and its text is not in the request', held.err.includes(`Instruction file not read · AGENTS.md links outside this project, to ${join(root, 'dotfiles.md')} · approve in a terminal: mercury trust`) && !JSON.stringify(api.messageRequests().map(request => request.body)).includes('DOTFILES_NOTE_517'), held.err.slice(-500), 'untoldHeldInstructionLinkLines in src/sessions/instructions/discovery.ts')
      const yes = await mercury(['trust', '--yes'], cwd, env)
      check('mercury trust --yes lists the link and approves it', yes.code === 0 && yes.out.includes(`INSTRUCTION FILE · AGENTS.md → ${join(root, 'dotfiles.md')} · outside this project`) && yes.out.includes('Approved · 1 instruction file will be read from the next run.'), JSON.stringify(yes), 'trustVerb in src/commands/verbs/trustVerb.ts')
      const read = await mercury(['run', 'with the link approved'], cwd, env)
      check('after the approval the next run carries it and says nothing', JSON.stringify(api.messageRequests().map(request => request.body)).includes('DOTFILES_NOTE_517') && !read.err.includes('not read'), read.err.slice(-300), 'the approval is the existing hasExternalIncludesApproved')
    } finally {
      await api.close()
    }
  }
  rmSync(root, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)
