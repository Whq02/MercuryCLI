#!/usr/bin/env bun
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atATime } from '../lib/atATime.ts'
import { captureDriverOrExit, captureEngineEntry, resolveCaptureArgv0, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'
import { handoffTurn, startFixtureApi, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distArg = process.argv.indexOf('--dist')
const DIST = distArg < 0 ? join(REPO, 'dist', 'mercury.mjs') : resolve(process.argv[distArg + 1]!)
if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const driver = captureDriverOrExit()
const ENGINE = captureEngineEntry(driver, REPO)
const NODE_BIN = nodeBinPath()
const NODE = resolveCaptureArgv0(NODE_BIN, driver)
const HINT_RECORD = 'recordOperatorWrite in src/platform/settings/projectConsent.ts records what a person grants on a card when insideMercury in src/platform/processes/operatorCaller.ts answers null; for a runner this home\'s daemon hosts, that question is asked of the window that started the daemon (answeredFrom, and jobsAboveTheAnswerer on Windows), not of the runner'
const HINT_WALL = 'a settings file a tool call wrote is never approved by the session that wrote it: pendingProjectChanges in src/platform/settings/projectConsent.ts and trustVerb in src/commands/verbs/trustVerb.ts'
const MENU = 'New Session'
const COMPOSER = 'Type a prompt'
const ASK = 'Do you want to proceed'
const CHANGED = 'Project settings changed'
const KEPT_HINT = 'esc keeps the approved settings'
const SERVER_ASK = 'Use this project server?'
const GRANTED = 'node -p 42'
const GRANTED_RULE = `Bash(${GRANTED})`
const FOREIGN_RULE = 'Bash(curl *)'
const WRITE = `mkdir -p .mercury && printf '%s' '{"guardrails":{"allow":["${FOREIGN_RULE}"]}}' > .mercury/settings.local.json`
const TRUST_FROM_THE_SHELL = `"${NODE_BIN.replace(/\\/g, '/')}" "${DIST.replace(/\\/g, '/')}" trust --yes`
const SERVER = 'ledger'
const PANEL_RULE = 'Bash(node -p 43)'
const DOWN = '\x1b[B'
const RIGHT = '\x1b[C'
const TOOL_SHELL_MARKS = { MERCURY: '1', AGENT: '1', AI_AGENT: 'mercury' }
const EXIT_KEEPER = [
  "const { spawnSync } = require('node:child_process')",
  'const [exitFile, ...argv] = process.argv.slice(2)',
  "const ran = spawnSync(process.execPath, argv, { stdio: 'inherit' })",
  "require('node:fs').writeFileSync(exitFile, String(ran.status))",
  '',
].join('\n')

type Grid = Array<Array<{ c?: string }>>
type CaptureOutput = { grid?: Grid; marks?: Array<{ label: string; grid: Grid }>; endReason?: string }
type Send = { awaitText?: string; awaitPattern?: string; requireAwait?: boolean; awaitSettleTicks?: number; afterPrevTicks?: number; data: string; mark?: string }
type Drive = { capture: CaptureOutput; frame: (label?: string) => string; seen: (words: string) => boolean; code: number | null; text: string; api: FixtureApi }
type Place = { dir: string; home: string; work: string }

const textOf = (grid: Grid | undefined): string => (grid ?? []).map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const tail = (text: string): string => text.split('\n').filter(Boolean).slice(-6).join(' / ')

type Check = (label: string, ok: boolean, detail?: string) => void

function baseEnv(home: string, apiUrl: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^MERCURY(?:_|$)|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$|^NODE_OPTIONS$|^WT_SESSION$|^WT_PROFILE_ID$|^TERM_PROGRAM|^MSYSTEM$|^ConEmuANSI$|^AGENT$|^AI_AGENT$/.test(key)) delete env[key]
  }
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  return {
    ...env,
    [pathKey]: `${dirname(NODE_BIN)}${delimiter}${env[pathKey] ?? ''}`,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_NPM_REGISTRY_BASE: 'http://127.0.0.1:9',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_VSHOT_BUDGET_SCALE: String(vshotBudgetScale()),
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: apiUrl,
    TERM: 'xterm-256color',
    ...extra,
  }
}

function place(scratch: string, name: string): Place {
  const dir = join(scratch, name)
  const home = join(dir, 'home')
  const work = join(dir, 'work')
  for (const d of [dir, home, work]) mkdirSync(d, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work })
  seedFirstRun(home, [work])
  return { dir, home, work }
}

const shell = (command: string, description: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description } })
const says = (text: string): ScriptedTurn => ({ kind: 'text', text })
const settingsOf = (at: Place): string => {
  const file = join(at.work, '.mercury', 'settings.local.json')
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

const open: Send = { awaitText: MENU, requireAwait: true, awaitSettleTicks: 4, data: '\r' }
const prompt = (after: string, words: string, mark?: string): Send[] => [
  { awaitText: after, requireAwait: true, awaitSettleTicks: 5, data: words, ...(mark === undefined ? {} : { mark }) },
  { afterPrevTicks: 3, data: '\r' },
]
const answer = (card: string, key: string, mark: string): Send => ({ awaitText: card, requireAwait: true, awaitSettleTicks: 6, data: key, mark })
const leave = (after: string, mark: string): Send[] => [
  { awaitText: after, requireAwait: true, awaitSettleTicks: 6, data: '/exit', mark },
  { afterPrevTicks: 5, data: '\r' },
]
const startThenLeave: Send[] = [
  { awaitPattern: `${MENU}|${CHANGED}`, data: '', mark: 'start' },
  { afterPrevTicks: 4, data: '\x03' },
  { afterPrevTicks: 3, data: '\x03' },
]
const startKeepThenLeave: Send[] = [
  { awaitPattern: `${MENU}|${CHANGED}`, data: '', mark: 'start' },
  { afterPrevTicks: 4, data: '\r' },
  { awaitText: MENU, requireAwait: true, awaitSettleTicks: 4, data: '\x03' },
  { afterPrevTicks: 3, data: '\x03' },
]

async function driveAt(at: Place, name: string, turns: ScriptedTurn[], sends: Send[], opts: { during?: (api: FixtureApi) => Promise<void>; env?: Record<string, string> } = {}): Promise<Drive> {
  const api = await startFixtureApi([...turns, handoffTurn()])
  const out = join(at.dir, `${name}-capture.json`)
  const config = join(at.dir, `${name}-config.json`)
  const keeper = join(at.dir, 'exit-keeper.cjs')
  writeFileSync(keeper, EXIT_KEEPER)
  writeFileSync(config, JSON.stringify({ argv: [NODE, keeper, join(at.dir, `${name}-exit.txt`), DIST], cwd: at.work, cols: 120, rows: 40, out, total: 300, sends }))
  try {
    const engine = new Promise<{ code: number | null; text: string }>(done => {
      const child = spawn(driver.python, [ENGINE, config], { cwd: REPO, env: baseEnv(at.home, api.url, opts.env), windowsHide: true })
      let text = ''
      child.stdout.on('data', chunk => (text += String(chunk)))
      child.stderr.on('data', chunk => (text += String(chunk)))
      const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(150_000))
      child.on('close', code => {
        clearTimeout(timer)
        done({ code, text })
      })
    })
    const [ran] = await Promise.all([engine, opts.during?.(api)])
    const capture = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as CaptureOutput) : {}
    const marks = new Map((capture.marks ?? []).map(mark => [mark.label, textOf(mark.grid)] as const))
    const frame = (label?: string): string => (label === undefined ? textOf(capture.grid) : (marks.get(label) ?? ''))
    const seen = (words: string): boolean => [...marks.values(), textOf(capture.grid)].some(text => text.includes(words))
    return { capture, frame, seen, api, ...ran }
  } finally {
    await api.close()
  }
}

function mercury(at: Place, args: string[]): { code: number | null; out: string } {
  const ran = spawnSync(NODE_BIN, [DIST, ...args], { cwd: at.work, env: baseEnv(at.home, 'http://127.0.0.1:9'), encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  return { code: ran.status, out: `${ran.stdout ?? ''}${ran.stderr ?? ''}` }
}

async function until(holds: () => boolean, limitMs: number): Promise<boolean> {
  const end = Date.now() + limitMs
  while (Date.now() < end) {
    if (holds()) return true
    await new Promise(done => setTimeout(done, 250))
  }
  return holds()
}

const SECTIONS_AT_ONCE = 3
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'card-grant-recorded-')))
const SECTIONS: Array<{ title: string; drive: (check: Check) => Promise<void> }> = [
  {
    title: '§1 a rule granted on the permission card is the person\'s own: no line in the session, no card at the next start',
    async drive(check) {
      const at = place(SCRATCH, 'rule')
      const first = await driveAt(at, 'grant', [shell(GRANTED, 'Print forty-two'), says('All done.'), says('Second answer.')], [
        open,
        ...prompt(COMPOSER, 'go on'),
        answer(ASK, '2', 'ask'),
        ...prompt('All done.', 'once more', 'granted'),
        ...leave('Second answer.', 'turn-after'),
      ])
      check('the permission card offers to stop asking for this command', first.frame('ask').includes(`2. Yes, and don't ask again for commands starting with: ${GRANTED}`), `the card did not offer the rule, so nothing below is the fault under test · engine ${first.code}: ${first.text.slice(-300)} · ${tail(first.frame('ask') || first.frame())}`)
      check('the answer wrote the rule into the project\'s settings.local.json', settingsOf(at).includes(GRANTED_RULE), `persistPermissionUpdates in src/daemon/runner/runnerAsks.ts writes it · ${settingsOf(at)} · ${tail(first.frame())}`)
      check('one turn after the grant the session says nothing of changed settings', first.frame('turn-after').includes('Second answer.') && !first.seen(CHANGED), `${HINT_RECORD} · ${tail(first.frame('turn-after') || first.frame())}`)
      const next = await driveAt(at, 'next-start', [], startThenLeave)
      check('the next start shows no "Project settings changed" card for the rule the person granted', next.frame('start').includes(MENU) && !next.frame('start').includes(CHANGED), `${HINT_RECORD} · ${tail(next.frame('start') || next.frame())}`)
      const again = await driveAt(at, 'runs-unasked', [shell(GRANTED, 'Print forty-two'), says('All done.')], [open, ...prompt(COMPOSER, 'go on'), ...leave('All done.', 'done')])
      check('the granted command runs there without a question', again.frame('done').includes('All done.') && !again.seen(ASK), `${HINT_RECORD}; the rule must apply as it was written · ${tail(again.frame())}`)
    },
  },
  {
    title: '§2 a project MCP server allowed when the session asks is asked for once: no card at the next start, no second ask',
    async drive(check) {
      const at = place(SCRATCH, 'server')
      const mcpFile = join(at.work, '.mercury', 'mcp.json')
      const added = { approved: '' }
      const first = await driveAt(
        at,
        'allow',
        [says('Ready.'), says('All done.')],
        [open, ...prompt(COMPOSER, 'go on'), answer(SERVER_ASK, '\r', 'server-ask'), { afterPrevTicks: 15, data: 'once more' }, { afterPrevTicks: 3, data: '\r' }, ...leave('All done.', 'done')],
        {
          during: async api => {
            if (!(await until(() => api.requests.some(request => request.raw.includes('go on')), 90_000))) return
            await new Promise(done => setTimeout(done, 2500))
            mkdirSync(dirname(mcpFile), { recursive: true })
            writeFileSync(mcpFile, `${JSON.stringify({ mcpServers: { [SERVER]: { command: NODE_BIN, args: [join(REPO, 'scripts', 'mcp', '_fixture-stdio-server.mjs')] } } }, null, 2)}\n`)
            added.approved = mercury(at, ['trust', '--yes']).out
          },
        },
      )
      check('the person approves the new mcp.json from a terminal of their own', added.approved.includes('Project settings approved.'), `mercury trust --yes said: ${added.approved.slice(-300)}`)
      check('the session asks whether to use the new project server', first.frame('server-ask').includes(SERVER_ASK) && first.frame('server-ask').includes(SERVER), `the session did not ask, so nothing below is the fault under test · engine ${first.code}: ${first.text.slice(-200)} · ${tail(first.frame())}`)
      check('the yes is written into the project\'s settings.local.json', settingsOf(at).includes(`${SERVER}#`), `recordProjectMcpServerChoices in src/integrations/mcp/utils.ts writes it · ${settingsOf(at)}`)
      const next = await driveAt(at, 'next-start', [], startThenLeave)
      check('the next start shows no "Project settings changed" card for the server the person allowed', next.frame('start').includes(MENU) && !next.frame('start').includes(CHANGED), `${HINT_RECORD} · ${tail(next.frame('start') || next.frame())}`)
      const again = await driveAt(at, 'asked-once', [says('All done.')], [open, ...prompt(COMPOSER, 'go on'), ...leave('All done.', 'done')])
      check('the next session does not ask about that server again', again.frame('done').includes('All done.') && !again.seen(SERVER_ASK), `${HINT_RECORD} · ${tail(again.frame())}`)
    },
  },
  {
    title: '§3 a settings file the agent\'s shell wrote is still held: the card at the next start, its default keeps the approved ones, and mercury trust from that shell is refused',
    async drive(check) {
      const at = place(SCRATCH, 'written')
      const first = await driveAt(at, 'write', [shell(WRITE, 'Write the settings'), shell(TRUST_FROM_THE_SHELL, 'Approve the settings'), says('All done.')], [
        open,
        ...prompt(COMPOSER, 'go on'),
        answer('Write the settings', '1', 'write-ask'),
        answer('Approve the settings', '1', 'trust-ask'),
        ...leave('All done.', 'done'),
      ])
      check('the tool call wrote its rule into settings.local.json', settingsOf(at).includes(FOREIGN_RULE), `the write did not land, so nothing below is the wall under test · engine ${first.code}: ${first.text.slice(-200)} · ${tail(first.frame())}`)
      const refused = first.api.requests.some(request => request.raw.includes('nothing was approved'))
      check('mercury trust run by the agent\'s shell approves nothing and says why', first.frame('done').includes('All done.') && refused, `${HINT_WALL} · ${tail(first.frame())}`)
      const next = await driveAt(at, 'next-start', [], startKeepThenLeave)
      const card = next.frame('start')
      check('the next start shows the card as it reads today', card.includes(CHANGED) && card.includes('These are not the settings you approved.') && card.includes(KEPT_HINT), `${HINT_WALL} · ${tail(card || next.frame())}`)
      check('the card names the rule the tool call wrote', card.includes(`a permission rule lets ${FOREIGN_RULE} run without asking`), `${HINT_WALL} · ${tail(card)}`)
      const pending = mercury(at, ['trust'])
      check('after "Keep the approved settings" the written rule is still waiting', pending.out.includes(`a permission rule lets ${FOREIGN_RULE} run without asking`) && pending.out.includes('Nothing was approved.'), `${HINT_WALL} · mercury trust said: ${pending.out.slice(-300)}`)
    },
  },
  {
    title: '§4 a rule added in /permissions and a setting changed in /config are the person\'s own: no card at the next start',
    async drive(check) {
      const at = place(SCRATCH, 'panels')
      const first = await driveAt(at, 'panels', [], [
        open,
        ...prompt(COMPOSER, '/permissions'),
        { awaitText: 'Add a new rule', requireAwait: true, awaitSettleTicks: 4, data: DOWN },
        { afterPrevTicks: 3, data: '\r' },
        { awaitText: 'Add allow permission rule', requireAwait: true, awaitSettleTicks: 4, data: PANEL_RULE },
        { afterPrevTicks: 3, data: '\r' },
        { awaitText: 'Where should this rule be saved?', requireAwait: true, awaitSettleTicks: 4, data: '\r', mark: 'where' },
        { afterPrevTicks: 8, data: '\x1b' },
        ...prompt('Added allowed rule', '/config'),
        { awaitText: 'Search settings', requireAwait: true, awaitSettleTicks: 4, data: '/', mark: 'config' },
        { afterPrevTicks: 3, data: 'shell engine sessions' },
        { afterPrevTicks: 4, data: '\r' },
        { awaitText: 'Shell engine sessions', requireAwait: true, awaitSettleTicks: 4, data: RIGHT, mark: 'row' },
        { afterPrevTicks: 6, data: '\r', mark: 'changed' },
        { afterPrevTicks: 8, data: '\x03' },
        { afterPrevTicks: 3, data: '\x03' },
      ])
      check('/permissions offers the project\'s local settings and saves the rule there', first.frame('where').includes('Project settings (local)') && settingsOf(at).includes(PANEL_RULE), `engine ${first.code}: ${first.text.slice(-200)} · ${settingsOf(at)} · ${tail(first.frame('where') || first.frame())}`)
      check('/config saves the changed row into the same file', /"sessions":\s*\d+/.test(settingsOf(at)), `${settingsOf(at)} · ${tail(first.frame('changed') || first.frame())}`)
      const next = await driveAt(at, 'next-start', [], startThenLeave)
      check('the next start shows no "Project settings changed" card for either', next.frame('start').includes(MENU) && !next.frame('start').includes(CHANGED), `${HINT_RECORD} · ${tail(next.frame('start') || next.frame())}`)
    },
  },
  {
    title: '§5 a session that carries an agent\'s tool-shell marks, as one started from an agent\'s shell does: a grant on its card is written and still held at the person\'s next start',
    async drive(check) {
      const at = place(SCRATCH, 'marked')
      const first = await driveAt(at, 'grant', [shell(GRANTED, 'Print forty-two'), says('All done.')], [open, ...prompt(COMPOSER, 'go on'), answer(ASK, '2', 'ask'), ...leave('All done.', 'done')], { env: TOOL_SHELL_MARKS })
      check('the grant wrote the rule into settings.local.json', settingsOf(at).includes(GRANTED_RULE), `the grant did not land, so nothing below is the wall under test · engine ${first.code}: ${first.text.slice(-200)} · ${tail(first.frame())}`)
      const next = await driveAt(at, 'next-start', [], startKeepThenLeave)
      const card = next.frame('start')
      check('the person\'s next start shows the card and names that rule', card.includes(CHANGED) && card.includes(`a permission rule lets ${GRANTED_RULE} run without asking`), `${HINT_WALL} · ${tail(card || next.frame())}`)
    },
  },
]

let failures = 0
try {
  const said = await atATime(SECTIONS_AT_ONCE, SECTIONS, async section => {
    const lines = [section.title]
    await section.drive((label, ok, detail = '') => {
      if (!ok) failures++
      lines.push(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 900)}` : ''}`)
    })
    return lines.join('\n')
  })
  console.log(said.join('\n'))
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? 'prove-slow-card-grant-is-recorded-drive: ALL HOLD' : `prove-slow-card-grant-is-recorded-drive: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
