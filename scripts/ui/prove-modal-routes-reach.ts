#!/usr/bin/env bun
// gate-watch: src/commands/accounts/** src/commands/advise/** src/commands/agents/** src/commands/appearance/appearance.tsx src/commands/appearance/index.ts src/commands/audit/** src/commands/bootmenu/** src/commands/browse/** src/commands/browser/** src/commands/caching/** src/commands/capabilities/** src/commands/catalogue/createBuiltinPromptCommand.ts src/commands/catalogue/effectiveCatalogue.ts src/commands/catalogue/enablement.ts src/commands/clear/** src/commands/compact/** src/commands/concourse/** src/commands/config/** src/commands/context/context.tsx src/commands/context/contextHeadless.ts src/commands/context/index.ts src/commands/copy/** src/commands/crew/** src/commands/crewmates/** src/commands/critter/critter.tsx src/commands/critter/index.ts src/commands/daemon/** src/commands/defaultprovider/** src/commands/diff/** src/commands/effort/** src/commands/exit/exit.tsx src/commands/exit/index.ts src/commands/export/export.tsx src/commands/export/index.ts src/commands/export/transcript.ts src/commands/extensions/** src/commands/feedback/feedback.tsx src/commands/feedback/healthSection.ts src/commands/feedback/index.ts src/commands/feedback/issueForms.ts src/commands/feedback/testerDoor.ts src/commands/general/** src/commands/health/** src/commands/help/** src/commands/hooks/** src/commands/host/** src/commands/imagesetup/** src/commands/jev/** src/commands/keybindings/** src/commands/keys/** src/commands/keysetup/index.ts src/commands/keysetup/keysetup.tsx src/commands/kill/** src/commands/llmhost/index.ts src/commands/llmhost/llmhost.tsx src/commands/llmhost/words.ts src/commands/localsetup/index.ts src/commands/localsetup/localsetup.tsx src/commands/localsetup/words.ts src/commands/logins/** src/commands/logout/** src/commands/lsp/** src/commands/mcp/McpPopup.tsx src/commands/mcp/addCommand.ts src/commands/mcp/index.ts src/commands/mcp/mcp.tsx src/commands/mcp/route.ts src/commands/memory/** src/commands/mission/** src/commands/model/index.ts src/commands/model/mercuryModel.tsx src/commands/model/model.tsx src/commands/model/modelPickerLandingGate.tsx src/commands/model/persistModelChoice.ts src/commands/model/picker/ChoicePicker.tsx src/commands/model/picker/DefaultPicker.tsx src/commands/model/picker/SessionPicker.tsx src/commands/model/picker/apply.ts src/commands/model/picker/headings.ts src/commands/model/picker/roads.ts src/commands/model/picker/rows.ts src/commands/model/picker/select.ts src/commands/mouse/** src/commands/orient/** src/commands/palette/** src/commands/permissions/** src/commands/rename/** src/commands/restart/** src/commands/review/** src/commands/rewind/** src/commands/run/** src/commands/runs/** src/commands/samples/** src/commands/saturn/** src/commands/seats/** src/commands/sessions/** src/commands/skills/** src/commands/submodels/index.ts src/commands/submodels/submodels.tsx src/commands/swarm/** src/commands/swarmchat/** src/commands/team/** src/commands/tensorfold/** src/commands/title/** src/commands/trace/index.ts src/commands/trace/trace.tsx src/commands/update-notes/index.ts src/commands/update-notes/update-notes.ts src/commands/usage/** src/commands/verify/** src/commands/vim/** src/commands/voice/** src/commands/whisper/** src/commands/workbench/** src/commands/zen/** src/commands/critter/CritterSelect.tsx src/screen/fullscreen-layout/FullscreenLayout.tsx src/screen/widgets/components.tsx src/screen/widgets/InteractiveRow.tsx src/screen/widgets/CursorRow.tsx src/screen/widgets/useCursorFollow.ts src/screen/widgets/NavigablePanes.tsx src/screen/select/Select.tsx src/screen/theme/ListItem.tsx
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import stripAnsi from 'strip-ansi'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const HOME = mkdtempSync(join(tmpdir(), 'modal-routes-reach-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_HEALTH_STATE_DIR = join(HOME, 'health-state')
delete process.env.MERCURY_HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_FULLSCREEN = '1'
process.env.MERCURY_HELM_HOME = '1'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_BOOT_PREFLIGHT = '0'
process.env.MERCURY_LIVE_GLYPHS = '0'
process.env.MERCURY_LIVE_CLOCK = '0'
process.env.MERCURY_REDUCED_MOTION = '1'
process.env.FORCE_COLOR = '3'
delete process.env.MERCURY_RECESS
process.env.MERCURY_CRITTER_IDLE = '0'
process.env.MERCURY_CRITTER_GAZE = '0'
process.env.MERCURY_CRITTER_SLEEP = '0'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.BROWSER = '/usr/bin/true'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
for (const base of ['ANTHROPIC_BASE_URL', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE', 'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_OPENROUTER_API_BASE', 'MERCURY_GEMINI_API_BASE', 'MERCURY_MOONSHOT_API_BASE', 'MERCURY_MOONSHOT_CODING_BASE', 'MERCURY_DEEPSEEK_API_BASE', 'MERCURY_HUGGINGFACE_HUB_BASE', 'MERCURY_HUGGINGFACE_API_BASE', 'MERCURY_ZAI_API_BASE']) process.env[base] = 'http://127.0.0.1:1'
for (const key of ['MERCURY_MODEL', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'HF_TOKEN', 'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'NODE_ENV']) delete process.env[key]

const React = await import('react')
const { default: ScreenInstance } = await import('../../src/screen/renderer/screenInstance.tsx')
const { Box, Text } = await import('../../src/screen/themedRenderer.ts')
const { App } = await import('../../src/boot/App.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
const { FullscreenLayout } = await import('../../src/screen/fullscreen-layout/FullscreenLayout.tsx')
const { default: Composer } = await import('../../src/screen/composer/Composer.tsx')
const { useCompactWorkControls } = await import('../../src/screen/tasks/CompactWorkSummary.tsx')
const { GlobalKeybindingHandlers } = await import('../../src/screen/chat/useGlobalKeybindings.tsx')
const { ScrollKeybindingHandler } = await import('../../src/screen/scroll-keys/ScrollKeybindingHandler.tsx')
const { resetChromeModeLatchForTests } = await import('../../src/screen/fullscreen-layout/useLayoutTier.ts')
const { initializeSurfaceRoute, ROOT_CHAT_ROUTE } = await import('../../src/screen/routes/surfaceRoute.ts')
const { enableConfigs, saveGlobalConfig, saveCurrentProjectConfig } = await import('../../src/platform/settings/config.ts')
enableConfigs()
saveCurrentProjectConfig(config => ({ ...config, hasCompletedProjectOnboarding: true }))
saveGlobalConfig(config => ({ ...config, prStatusFooterEnabled: false }))
const pending = await import('../../src/screen/composer/input-core/pending-input.ts')
const { default: instances } = await import('../../src/screen/renderer/instances.ts')
const { painted } = await import('../lib/settingsPopupHarness.ts')
const { getCommands } = await import('../../src/commands/catalogue/commands.ts')
const { getEngineModel } = await import('../../src/models/catalogue/engineModel.ts')
const settingsPopup = await import('../../src/screen/cockpit/settingsPopup.ts')
const commandPopup = await import('../../src/screen/cockpit/commandPopup.ts')
const modelPickerPopup = await import('../../src/screen/cockpit/modelPickerPopup.ts')
const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
const { setActiveMission } = await import('../../src/permissions/guards/mission.ts')
const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { MAC_48 } = await import('../copyedit/fixtures/world.ts')
const { __pinCopyeditForTest } = await import('../../src/tools/copyedit/session.ts')
__pinCopyeditForTest({ host: { machine: MAC_48 } })
const { workerTranscriptPath } = await import('../../src/screen/concourse-model/workerTranscript.ts')
const { encodeSeedTranscript } = await import('../lib/seedTranscript.ts')
const { mkdirSync: mkdirp } = await import('node:fs')
const { dirname } = await import('node:path')
const h = React.createElement

const DOWN = '\x1b[B'
const RIGHT = '\x1b[C'
const DOWNS = 12
const SIZES: Array<[number, number]> = [[64, 20], [80, 24], [100, 30], [177, 49]]
const RESIZE_STOPS: Array<[number, number]> = [[64, 20], [100, 30], [177, 49]]
const NOT_A_VIEW = new Set(['exit', 'logout', 'zen', 'keysetup', 'rename', 'title', 'crewmates', 'browse', 'goal', 'copy'])
const TEXT_ROUTES = ['goal', 'copy']
const MARK: Readonly<Record<string, string>> = {
  defaultprovider: 'Default provider', hooks: 'configured hook', permissions: 'Permissions:', export: 'Export conversation', schedule: 'Mercury — saturn',
  keys: 'input atlas', workbench: 'Mercury — prompts', console: 'Mercury — console', sessions: 'Mercury · resume', mcp: 'Mercury · mcp', goal: 'Goal',
  context: 'Mercury — context', feedback: 'Feedback — which kind', samples: 'SAMPLES · this session',
}
const markOf = (name: string): RegExp => {
  const word = MARK[name]
  if (word !== undefined) return new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`Mercury [—·] ${name}`)
}
const SEED_SESSION = '00000000-0000-4000-8000-00000000c0de'
const seedMessages = (): unknown[] => [
  { type: 'user', uuid: '00000000-0000-4000-8000-000000000001', timestamp: '2026-06-19T12:00:00.000Z', message: { role: 'user', content: 'show me the greeter twice' } },
  { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000002', timestamp: '2026-06-19T12:00:01.000Z', message: { id: 'msg_copy_1', type: 'message', role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'Two forms of the greeter.\n\n```ts\nexport const greet = (name: string): string => `Hello, ${name}`\n```\n\n```sh\necho hello\n```' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
]

const arg = (name: string): string | undefined => {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}
const frameDir = arg('--frames')
if (frameDir !== undefined) mkdirSync(frameDir, { recursive: true })
const onlyRoute = arg('--route')
let failures = 0
let checks = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`[${good ? 'PASS' : 'FAIL'}] ${label}${!good && detail ? ` — ${detail}` : ''}${good ? '' : ' — to fix: the view this label names (its command under src/commands/), or the shared frame and cursor code it paints with: src/screen/fullscreen-layout/FullscreenLayout.tsx, src/screen/widgets/useCursorFollow.ts, src/screen/widgets/NavigablePanes.tsx, src/screen/select/Select.tsx (/critter is src/commands/critter/CritterSelect.tsx)'}`)
}
const sleep = (ms: number): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, ms))
async function until(predicate: () => boolean, ms = 15000): Promise<boolean> {
  let expired = false
  const timer = setTimeout(() => { expired = true }, ms)
  while (!predicate() && !expired) await sleep(20)
  clearTimeout(timer)
  return predicate()
}
async function settled(lines: () => string[], ticks = 3): Promise<void> {
  let last = lines().join('\n')
  let stable = 0
  for (let index = 0; index < 60 && stable < ticks; index++) {
    await sleep(60)
    const now = lines().join('\n')
    stable = now === last ? stable + 1 : 0
    last = now
  }
}
class Output extends EventEmitter {
  isTTY = true
  columns = 80
  rows = 24
  write(): boolean { return true }
}
class Input extends EventEmitter {
  isTTY = true
  isRaw = false
  chunks: string[] = []
  setEncoding(): this { return this }
  setRawMode(value: boolean): this { this.isRaw = value; return this }
  ref(): this { return this }
  unref(): this { return this }
  read(): string | null { return this.chunks.shift() ?? null }
  get readableLength(): number { return this.chunks.reduce((sum, chunk) => sum + chunk.length, 0) }
  push(data: string): void { this.chunks.push(data); this.emit('readable') }
}
const hardLimit = setTimeout(() => { console.error('modal-routes-reach exceeded its 900 s deadline: a route never painted its mark or the walk stalled; rerun with --route <name> to find the view that hangs, and read its command under src/commands/'); process.exit(1) }, 900_000)
hardLimit.unref()

const resetPopups = (): void => {
  settingsPopup.closeSettingsPopup()
  modelPickerPopup.releaseModelPickerPopup()
  const claim = commandPopup.commandPopupClaim()
  if (claim !== null) commandPopup.releaseCommandPopup(claim.token)
}
const save = (name: string, lines: string[]): void => {
  if (frameDir === undefined) return
  writeFileSync(join(frameDir, `${name}.txt`), `${lines.join('\n')}\n`)
}

setIsInteractive(true)
process.env.MERCURY_SAMPLES = '1'
delete process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC
const commands = await getCommands(process.cwd())
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
const routes = commands.filter(command => command.type === 'local-jsx' && !NOT_A_VIEW.has(command.name) && (onlyRoute === undefined || command.name === onlyRoute))
console.log(`routes: ${routes.map(command => command.name).join(' ')}`)
const expectedRoutes = ['agents', 'appearance', 'caching', 'capabilities', 'context', 'critter', 'daemon', 'defaultprovider', 'diff', 'effort', 'export', 'extensions', 'feedback', 'health', 'help', 'hooks', 'keys', 'logins', 'mcp', 'memory', 'model', 'palette', 'permissions', 'run', 'runs', 'samples', 'schedule', 'sessions', 'skills', 'submodels', 'trace', 'workbench']
if (onlyRoute === undefined) check('every view route the compositor census knows is in the walk (the nine that never paint a view are named)', expectedRoutes.every(name => routes.some(command => command.name === name)), expectedRoutes.filter(name => !routes.some(command => command.name === name)).join(' '))

const sessionFile = workerTranscriptPath({ sessionId: SEED_SESSION, workspaceId: process.cwd() })
mkdirp(dirname(sessionFile), { recursive: true })
writeFileSync(sessionFile, encodeSeedTranscript(seedMessages().map(row => ({ isSidechain: false, entrypoint: 'cli', cwd: process.cwd(), sessionId: SEED_SESSION, version: '1.0.0', gitBranch: 'main', parentUuid: null, ...(row as Record<string, unknown>) })), SEED_SESSION))
function seedConnector(): void {
  const resting = noSessionConnector()
  const roster = { clients: [{ name: 'fixture-tools', type: 'connected' }, { name: 'fixture-search', type: 'failed', error: 'the connect deadline passed' }] }
  const samples = Array.from({ length: 14 }, (_, index) => ({ id: `sample-${index + 1}`, title: `sample ${index + 1} — the greeter's page`, version: index + 1, state: index % 3 === 0 ? 'approved' : index % 3 === 1 ? 'open' : 'changes-needed', updatedAt: '2026-06-19T12:00:00.000Z', glyph: '◇', url: `http://127.0.0.1:1/sample-${index + 1}` }))
  const work = { rows: [], mission: [], samples, reported: true }
  const seeded = new Proxy(resting, {
    get(target, prop, receiver) {
      if (prop === 'mcpRoster') return () => roster
      if (prop === 'workRoster') return () => work
      if (prop === 'subscribeWork') return () => () => {}
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  setFocusedSessionConnector(seeded as never)
}

type Scene = { lines: () => string[]; push: (data: string) => void; resize: (cols: number, rows: number) => Promise<void>; faults: () => string[]; close: () => Promise<void> }

async function openRoute(command: (typeof routes)[number], cols: number, rows: number): Promise<Scene | null> {
  initializeSurfaceRoute(ROOT_CHAT_ROUTE)
  resetChromeModeLatchForTests()
  pending.edit('')
  pending.setMode('prompt')
  if (command.name === 'mcp' || command.name === 'samples') seedConnector()
  else releaseFocusedSessionConnector()
  const state = getDefaultAppState()
  const context = {
    messages: command.name === 'feedback' ? seedMessages() : [], options: { engineModel: getEngineModel(), theme: 'dark', commands, tools: [], mcpClients: [], mcpResources: {}, debug: false, verbose: false, maxThinkingTokens: 0, agentDefinitions: { activeAgents: [], allAgents: [] }, isNonInteractiveSession: false },
    getAppState: () => state, setAppState: () => {}, setMessages: () => {}, onChangeAPIKey: () => {},
    abortController: new AbortController(), readFileState: new Map(), setToolJSX: () => {},
  }
  let element: React.ReactNode = null
  try {
    const loaded = typeof command.call === 'function' ? command.call : (await command.load()).call
    element = await loaded(() => {}, context as never, '')
  } catch (error) {
    check(`/${command.name} opens without throwing at ${cols}x${rows}`, false, String(error).slice(0, 200))
    resetPopups()
    return null
  }
  const popupOpen = settingsPopup.settingsPopupRequest() !== null
  if ((element === null || element === undefined) && !popupOpen) {
    resetPopups()
    return null
  }
  const stdout = new Output()
  stdout.columns = cols
  stdout.rows = rows
  const stdin = new Input()
  const ink = new ScreenInstance({ stdout: stdout as never, stdin: stdin as never, stderr: new Output() as never, exitOnCtrlC: false, patchConsole: false })
  instances.set(stdout as never, ink)
  const scrollRef = React.createRef<null>()
  const modalScrollRef = React.createRef<null>()
  const insertRef = { current: null } as React.MutableRefObject<unknown>
  const faults: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]): void => { faults.push(args.map(String).join(' ')) }
  function Transcript(): React.ReactNode { return h(Text, null, Array.from({ length: 3 }, (_, index) => `13:00:0${index + 1} [op] task ${index + 1}`).join('\n')) }
  function Harness(): React.ReactNode {
    const { controls, focus } = useCompactWorkControls()
    const [vimMode, setVimMode] = React.useState<'INSERT' | 'NORMAL'>('INSERT')
    const [searching, setSearching] = React.useState(false)
    const [help, setHelp] = React.useState(false)
    const [bashes, setBashes] = React.useState<string | boolean>(false)
    const [screen, setScreen] = React.useState('prompt')
    return h(KeybindingSetup, null,
      h(GlobalKeybindingHandlers, { screen, setScreen, showAllInTranscript: false, setShowAllInTranscript: () => {}, messageCount: 0, compactWork: controls } as never),
      h(ScrollKeybindingHandler, { scrollRef, isActive: true, modalScrollRef, modalUp: true } as never),
      h(FullscreenLayout, {
        scrollRef, modalScrollRef, modalActive: true,
        scrollable: h(Transcript),
        statusBand: h(Text, null, 'activity specimen'),
        statusBandActive: false,
        modal: element === null || element === undefined ? undefined : h(Box, { width: '100%', flexDirection: 'column' }, element),
        bottom: h(Composer, {
          compactWork: controls, compactFocus: focus,
          debug: false, toolPermissionContext: state.toolPermissionContext,
          setToolPermissionContext: () => {}, apiKeyStatus: 'valid', commands: [], agents: [],
          isLoading: false, verbose: false, submitCount: 0, onShowRewindPicker: () => {},
          mcpClients: [], vimMode, setVimMode, showBashesDialog: bashes, setShowBashesDialog: setBashes,
          onExit: () => {}, getToolUseContext: () => ({} as never),
          onSubmit: async () => {},
          isSearchingHistory: searching, setIsSearchingHistory: setSearching, helpOpen: help, setHelpOpen: setHelp,
          hasSuppressedDialogs: false, isLocalJSXCommandActive: true, insertTextRef: insertRef,
        } as never),
      } as never),
    )
  }
  ink.render(h(App, { initialState: state, getFpsMetrics: () => undefined } as never, h(Harness)))
  const lines = (): string[] => stripAnsi(ink.lastFrameText()).replace(/\n$/, '').split('\n')
  const mark = markOf(command.name)
  const painted = await until(() => routeOpenPainted(command.name, cols, mark, lines()))
  check(`/${command.name} paints its own mark at ${cols}x${rows} (${mark.source})`, painted, lines().slice(0, 8).map(line => line.replace(/\s+$/, '')).join(' | ').slice(0, 300))
  await settled(lines)
  return {
    lines,
    push: data => stdin.push(data),
    resize: async (nextCols, nextRows) => {
      stdout.columns = nextCols
      stdout.rows = nextRows
      stdout.emit('resize')
      await until(() => lines().length === nextRows && lines().some(line => mark.test(line)))
      await settled(lines)
    },
    faults: () => faults,
    close: async () => {
      console.error = originalError
      ink.unmount()
      await ink.waitUntilExit()
      instances.delete(stdout as never)
      resetPopups()
    },
  }
}

const width = (line: string): number => Array.from(line.replace(/\s+$/, '')).length
function region(lines: string[]): string[] {
  const separator = lines.findIndex(line => /^▔+\s*$/.test(line))
  if (separator >= 0) return lines.slice(separator + 1)
  const titleRow = lines.findIndex(line => /Mercury [·—] /.test(line))
  if (titleRow >= 0) {
    const left = lines[titleRow]!.lastIndexOf('│', lines[titleRow]!.search(/Mercury [·—] /))
    if (left >= 0) {
      let top = titleRow
      while (top > 0 && lines[top]![left] !== '╭') top--
      let bottom = titleRow
      while (bottom < lines.length - 1 && lines[bottom]![left] !== '╰') bottom++
      return lines.slice(top, bottom + 1).map(line => line.slice(left))
    }
  }
  return lines
}
const glyphMarker = (lines: string[]): boolean => region(lines).some(line => /(^|[│ ])[❯▸]\s*\S/.test(line) && !line.includes('Type a prompt') && !line.includes('[op]'))
const boxedMarker = (lines: string[]): boolean => {
  const rows = region(lines)
  return rows.some((line, index) => /^│\s*╭─+╮\s*│/.test(line) && /^│\s*│ \S/.test(rows[index + 1] ?? ''))
}
const MARKER_ALWAYS = new Set(['accounts', 'appearance', 'caching', 'capabilities', 'copyedit', 'critter', 'defaultprovider', 'effort', 'export', 'feedback', 'health', 'hooks', 'keys', 'logins', 'memory', 'model', 'palette', 'samples', 'sessions', 'submodels', 'tensorfold'])
const MARKER_AFTER_WALK = new Set(['permissions'])
const MARKER_WIDE_NAV = new Map([['extensions', 177], ['workbench', 204]])
const diffListsFiles = (lines: string[]): boolean => region(lines).some(line => /Mercury — diff · \d+ files? /.test(line))
const markerExpected = (name: string, cols: number, stage: 'open' | 'walked', frame: string[] = []): boolean =>
  MARKER_ALWAYS.has(name) || (MARKER_AFTER_WALK.has(name) && stage === 'walked') || cols >= (MARKER_WIDE_NAV.get(name) ?? Number.POSITIVE_INFINITY) || (name === 'diff' && diffListsFiles(frame))
const MARKER_TABLE_FIX = 'the table is MARKER_ALWAYS, MARKER_AFTER_WALK and MARKER_WIDE_NAV in scripts/ui/prove-modal-routes-reach.ts: put a route that opens with its cursor on a row in MARKER_ALWAYS, or mend the panel if it should paint none'
const markerPainted = (lines: string[], name = ''): boolean => glyphMarker(lines) || ((name === 'model' || name === 'tensorfold') && boxedMarker(lines))
const LOADING_LINE = /Loading conversations|loading…|examining the harness|◐ Checking…/
function routeOpenPainted(name: string, cols: number, mark: RegExp, frame: string[]): boolean {
  return frame.some(line => mark.test(line)) && !frame.some(line => LOADING_LINE.test(line)) && (!markerExpected(name, cols, 'open', frame) || markerPainted(frame, name))
}
if (onlyRoute === undefined || onlyRoute === 'health') {
  const checkingFrame = [
    '╭──────────────────────────────────────────╮',
    '│ ▖▟▆▙▗ Mercury · health                   │',
    '│ ◐ Checking… 3/14 · x                     │',
    '│ ▸ ✓ Mercury build      ok                │',
    '╰──────────────────────────────────────────╯',
  ]
  check(
    '/health open predicate treats a frame still holding ◐ Checking… 3/14 · x as not painted yet',
    !routeOpenPainted('health', 177, markOf('health'), checkingFrame),
  )
}
const fullFrameOpen = (lines: string[]): boolean => lines.some((line, index) => /^╭─+╮\s*$/.test(line) && /^│ .*Mercury — /.test(lines[index + 1] ?? ''))
const fullFrameClosed = (lines: string[]): boolean => lines.some(line => /^╰─+╯\s*$/.test(line))
const describe = (lines: string[]): string => region(lines).slice(0, 6).map(line => line.replace(/\s+$/, '')).join(' | ').slice(0, 300)

function critterRowWhole(frame: string[], name: string): boolean {
  const row = frame.findIndex(line => line.includes(`❯ ${name}`))
  if (row < 0) return false
  const artRows = frame.filter(line => /[▀▄]{9}/.test(line)).length
  return artRows >= 3
}
function familyWhole(frame: string[], head: string, nextHead: string, lineCount: number): boolean {
  const headRow = frame.findIndex(line => line.includes(`▸ ${head}`))
  if (headRow < 0) return false
  const column = frame[headRow]!.indexOf('▸')
  const nextRow = frame.findIndex((line, index) => index > headRow && line.slice(column).startsWith(`  ${nextHead}`))
  const lines = frame.slice(headRow + 1, nextRow > headRow ? nextRow : frame.length)
  const family = lines.filter(line => line.slice(column).startsWith('   '))
  const closing = nextRow > headRow || /^↑↓ family · pgup\/pgdn page · /.test((lines[family.length] ?? '').slice(column))
  return family.length === lineCount && closing
}

function frameLaws(label: string, scene: Scene, cols: number, rows: number): string[] {
  const lines = scene.lines()
  check(`${label}: the frame has the terminal's rows and no row wider than its columns`, lines.length === rows && lines.every(line => width(line) <= cols), `${lines.length} rows · widest ${Math.max(...lines.map(width))}`)
  if (fullFrameOpen(lines)) check(`${label}: the full-width frame closes inside the terminal (its bottom border is painted)`, fullFrameClosed(lines), describe(lines))
  return lines
}

if (onlyRoute === undefined) {
  setActiveMission('the proof walks every route')
  for (const name of TEXT_ROUTES) {
    const command = commands.find(candidate => candidate.name === name && candidate.type === 'local-jsx')
    const done: unknown[][] = []
    const loaded = command === undefined ? null : typeof command.call === 'function' ? command.call : (await command.load()).call
    const element = loaded === null ? undefined : await loaded((...args: unknown[]) => { done.push(args) }, { messages: [], options: { commands }, getAppState: () => getDefaultAppState(), setAppState: () => {} } as never, '')
    check(`/${name} is a text command in a view's clothes: its call paints nothing and answers through onDone (so it stays out of the walk)`, command !== undefined && (element === null || element === undefined) && done.length === 1, `element ${element === null ? 'null' : typeof element} · done ${JSON.stringify(done).slice(0, 120)}`)
  }
}

for (const command of routes) {
  const name = `/${command.name}`
  for (const [cols, rows] of SIZES) {
    const label = `${name} ${cols}x${rows}`
    const scene = await openRoute(command, cols, rows)
    if (scene === null) continue
    const opening = frameLaws(`${label} open`, scene, cols, rows)
    save(`${command.name}-${cols}x${rows}-open`, opening)
    check(`${label}: the selection marker on open reads as the table says (${markerExpected(command.name, cols, 'open', opening) ? 'painted' : 'none'})`, markerPainted(opening, command.name) === markerExpected(command.name, cols, 'open', opening), `${describe(opening)} — ${MARKER_TABLE_FIX}`)
    for (let index = 0; index < DOWNS; index++) { scene.push(DOWN); await painted(60) }
    await settled(scene.lines)
    const moved = frameLaws(`${label} after ↓ ×${DOWNS}`, scene, cols, rows)
    save(`${command.name}-${cols}x${rows}-down`, moved)
    const walkedMarker = markerExpected(command.name, cols, 'walked', moved) || (command.name === 'help' && cols >= 100)
    if (command.name === 'help' && cols >= 100) check(`${label}: ↓ entered the commands tab from the fitting general body`, moved.some(line => line.includes('Browse default commands')), describe(moved))
    if (walkedMarker) check(`${label}: after ↓ ×${DOWNS} the selected row is still painted (the panel followed it)`, markerPainted(moved, command.name), `${describe(moved)} — ${MARKER_TABLE_FIX}`)
    else check(`${label}: after ↓ ×${DOWNS} no selection marker appears (the table says none)`, !markerPainted(moved, command.name), `${describe(moved)} — ${MARKER_TABLE_FIX}`)
    check(`${label}: no render fault`, !scene.faults().some(line => /render fault|Rendered (?:more|fewer) hooks|Minified React error|RENDER ERROR/.test(line)), scene.faults().join(' | ').slice(0, 300))
    await scene.close()
  }
  const scene = await openRoute(command, 177, 49)
  if (scene === null) continue
  for (let index = 0; index < 3; index++) { scene.push(DOWN); await painted(60) }
  await settled(scene.lines)
  for (const [cols, rows] of RESIZE_STOPS) {
    await scene.resize(cols, rows)
    const frame = frameLaws(`${name} resize → ${cols}x${rows}`, scene, cols, rows)
    const hasMarker = markerExpected(command.name, cols, 'walked', frame)
    if (hasMarker) check(`${name} resize → ${cols}x${rows}: the selected row is still painted`, markerPainted(frame, command.name), describe(frame))
    scene.push(DOWN)
    await settled(scene.lines)
    if (hasMarker) check(`${name} resize → ${cols}x${rows}: ↓ keeps the selected row painted`, markerPainted(scene.lines(), command.name), describe(scene.lines()))
  }
  check(`${name} resize: no render fault`, !scene.faults().some(line => /render fault|Rendered (?:more|fewer) hooks|Minified React error|RENDER ERROR/.test(line)), scene.faults().join(' | ').slice(0, 300))
  await scene.close()
}

const critter = routes.find(command => command.name === 'critter')
if (critter !== undefined) {
  const scene = await openRoute(critter, 64, 20)
  if (scene !== null) {
    for (let index = 0; index < 2; index++) { scene.push(DOWN); await painted(120) }
    await settled(scene.lines)
    const frame = scene.lines()
    save('critter-64x20-down-2', frame)
    const nameRow = frame.findIndex(line => line.includes('[3] '))
    check('/critter 64x20: ↓ ×2 selects the third row whole into view (pointer and live preview painted)', nameRow >= 0 && critterRowWhole(frame, '[3] '), describe(frame))
    await scene.close()
  }
  const wide = await openRoute(critter, 177, 49)
  if (wide !== null) {
    for (let index = 0; index < 2; index++) { wide.push(RIGHT); await painted(120) }
    await settled(wide.lines)
    check('/critter 177x49: → ×2 selects the third card (the grid is one row there)', wide.lines().some(line => line.includes('[3] jellyfish')), describe(wide.lines()))
    for (const [cols, rows] of [[64, 20], [177, 49], [64, 20]] as Array<[number, number]>) {
      await wide.resize(cols, rows)
      const frame = wide.lines()
      save(`critter-resize-${cols}x${rows}-card-3`, frame)
      check(`/critter resize → ${cols}x${rows} with row 3 selected: the row and live preview stay whole`, critterRowWhole(frame, '[3] jellyfish'), describe(frame))
    }
    await wide.close()
  }
}

const caching = routes.find(command => command.name === 'caching')
if (caching !== undefined) {
  const scene = await openRoute(caching, 64, 20)
  if (scene !== null) {
    for (let index = 0; index < 4; index++) { scene.push(DOWN); await painted(120) }
    await settled(scene.lines)
    const frame = scene.lines()
    save('caching-64x20-down-4', frame)
    check('/caching 64x20: ↓ ×4 keeps the focused family painted (the panel followed it under the fold)', markerPainted(frame, 'caching'), describe(frame))
    await scene.close()
  }
  const wide = await openRoute(caching, 177, 49)
  if (wide !== null) {
    for (let index = 0; index < 2; index++) { wide.push(DOWN); await painted(120) }
    await settled(wide.lines)
    check('/caching 177x49: ↓ ×2 selects the Gemini family', wide.lines().some(line => /▸ Gemini/.test(line)), describe(wide.lines()))
    const wrapped = (cols: number): number => cols >= 100 ? 3 : 6
    for (const [cols, rows] of [[64, 20], [177, 49], [64, 20]] as Array<[number, number]>) {
      await wide.resize(cols, rows)
      const frame = wide.lines()
      save(`caching-resize-${cols}x${rows}-gemini`, frame)
      check(`/caching resize → ${cols}x${rows} with Gemini selected: the family's ${wrapped(cols)} lines are whole, the next family's head or the footer right after them`, familyWhole(frame, 'Gemini', 'DeepSeek', wrapped(cols)), describe(frame))
    }
    await wide.close()
  }
}

clearTimeout(hardLimit)
rmSync(HOME, { recursive: true, force: true })
console.log(`\nmodal-routes-reach: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
