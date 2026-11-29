#!/usr/bin/env bun
import { mock } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor } from '../lib/settingsPopupHarness.ts'

const home = pinScratchHome('resume-prefix')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_REDUCED_MOTION = '1'
process.env.ANTHROPIC_API_KEY = 'proof-key'
delete process.env.MERCURY_HOME
delete process.env.ANTHROPIC_BASE_URL

const ROOT = resolve(import.meta.dir, '..', '..')
const at = (rel: string): string => join(ROOT, rel)

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const processState = await import('../../src/boot/process-state/processState.ts')

const project = join(home, 'project')
const siblingProject = join(home, 'sibling-project')
mkdirSync(project, { recursive: true })
mkdirSync(siblingProject, { recursive: true })
processState.setOriginalCwd(project)
processState.setProjectRoot(project)
processState.setCwdState(project)

const { getProjectDir } = await import('../../src/sessions/transcripts/paths.ts')
const { encodeTranscriptLine } = await import('../../src/sessions/transcripts/vnext.ts')
const { createBranchSession } = await import('../../src/sessions/branches/branchManifest.ts')
const { transcriptMessageIndex } = await import('../../src/sessions/transcripts/materialize.ts')

const shutdownCodes: number[] = []
const realShutdown = await import(at('src/platform/processes/gracefulShutdown.ts'))
mock.module(at('src/platform/processes/gracefulShutdown.ts'), () => ({
  ...realShutdown,
  gracefulShutdownSync: (code = 0) => {
    shutdownCodes.push(code)
  },
  isShuttingDown: () => false,
}))

const resumedInteractive: Array<{ sessionId: string; transcriptPath: string | undefined }> = []
const chooserOpens: Array<{ initialSearchQuery: string | undefined }> = []
const bootErrors: string[] = []

const realHop = await import(at('src/daemon/switchboard/hopIntoSession.ts'))
mock.module(at('src/daemon/switchboard/hopIntoSession.ts'), () => ({
  ...realHop,
  focusResumedSession: async (sessionId: string, transcriptPath: string | undefined) => {
    resumedInteractive.push({ sessionId, transcriptPath })
    return { ok: true as const, title: 'mock', admitted: Promise.resolve(true), refusal: Promise.resolve(null) }
  },
}))

const realDialogLaunchers = await import(at('src/boot/dialogLaunchers.tsx'))
mock.module(at('src/boot/dialogLaunchers.tsx'), () => ({
  ...realDialogLaunchers,
  launchResumeChooser: async (_root: unknown, _appProps: unknown, _wt: unknown, opts: { initialSearchQuery?: string }) => {
    chooserOpens.push({ initialSearchQuery: opts.initialSearchQuery })
  },
}))

const realSetupScreens = await import(at('src/boot/setupScreens.tsx'))
mock.module(at('src/boot/setupScreens.tsx'), () => ({
  ...realSetupScreens,
  getRenderContext: () => ({ renderOptions: {}, getFpsMetrics: () => ({}), stats: {} }),
  showSetupScreens: async () => false,
  exitWithError: async (_root: unknown, message: string) => {
    bootErrors.push(message)
  },
  renderAndRun: async () => {},
}))

const realChatLauncher = await import(at('src/boot/chatLauncher.tsx'))
mock.module(at('src/boot/chatLauncher.tsx'), () => ({
  ...realChatLauncher,
  launchChat: async () => {},
}))

const realLaunchGraph = await import(at('src/boot/launchGraph.ts'))
mock.module(at('src/boot/launchGraph.ts'), () => ({
  ...realLaunchGraph,
  registerBackgroundNode: () => {},
  armBackgroundDiscovery: () => {},
}))

const realOauth = await import(at('src/models/sign-in/lifecycle/oauthLifecycle.ts'))
mock.module(at('src/models/sign-in/lifecycle/oauthLifecycle.ts'), () => ({
  ...realOauth,
  validateForceLoginOrg: async () => ({ valid: true }),
}))

const realQuitParks = await import(at('src/daemon/switchboard/quitParksAll.ts'))
mock.module(at('src/daemon/switchboard/quitParksAll.ts'), () => ({
  ...realQuitParks,
  armQuitParksAll: () => {},
}))

const realWorktreePaths = await import(at('src/platform/git/worktree/worktreePaths.ts'))
mock.module(at('src/platform/git/worktree/worktreePaths.ts'), () => ({
  ...realWorktreePaths,
  getWorktreePaths: async () => [project],
}))

const realWorktreePortable = await import(at('src/platform/git/worktree/worktreePathsPortable.ts'))
mock.module(at('src/platform/git/worktree/worktreePathsPortable.ts'), () => ({
  ...realWorktreePortable,
  getWorktreePathsPortable: async () => [project],
}))

const realThemed = await import(at('src/screen/themedRenderer.ts'))
mock.module(at('src/screen/themedRenderer.ts'), () => ({
  ...realThemed,
  createRoot: async () => ({ render: () => {}, unmount: () => {} }),
}))

const React = await import('react')
const { Box } = await import('../../src/screen/themedRenderer.ts')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
const { SessionBrowser } = await import('../../src/screen/session-chooser/SessionBrowser.tsx')
const { loadInitialMessages } = await import('../../src/daemon/runner/resume.ts')
const { interactiveLaunch } = await import('../../src/boot/main/interactiveLaunch.ts')
const { call: sessionsCall } = await import('../../src/commands/sessions/sessions.tsx')
const { listProjectSessions } = await import('../../src/sessions/transcripts/sessionListings.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')

let checks = 0
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (title: string): void => {
  console.log(`\n${title}`)
}
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

const store = getProjectDir(project)
const siblingStore = getProjectDir(siblingProject)
mkdirSync(store, { recursive: true })
mkdirSync(siblingStore, { recursive: true })

function writeSession(
  dir: string,
  sid: string,
  cwd: string,
  turns: Array<{ userUuid: string; assistantUuid: string; prompt: string; reply: string; at: string }>,
  customTitle?: string,
): string {
  const file = join(dir, `${sid}.jsonl`)
  const rows: Array<Record<string, unknown>> = []
  let parentUuid: string | null = null
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]!
    rows.push({
      type: 'user',
      uuid: t.userUuid,
      parentUuid,
      isSidechain: false,
      sessionId: sid,
      cwd,
      version: '1.1.2',
      gitBranch: 'main',
      timestamp: t.at,
      message: { role: 'user', content: t.prompt },
    })
    rows.push({
      type: 'assistant',
      uuid: t.assistantUuid,
      parentUuid: t.userUuid,
      isSidechain: false,
      sessionId: sid,
      cwd,
      version: '1.1.2',
      gitBranch: 'main',
      timestamp: t.at,
      message: {
        id: `msg_${sid}_${i}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        stop_sequence: null,
        content: [{ type: 'text', text: t.reply }],
      },
    })
    parentUuid = t.assistantUuid
  }
  if (customTitle !== undefined) {
    rows.push({ type: 'custom-title', sessionId: sid, customTitle })
  }
  writeFileSync(file, rows.map(row => encodeTranscriptLine(file, row).line).join(''))
  return file
}

try {
  const parentId = 'a1111111-0000-4000-8000-000000000001'
  const parentTurn1User = '00000000-0000-4000-8000-000000000101'
  const parentTurn1Asst = '00000000-0000-4000-8000-000000000102'
  const parentTurn2User = '00000000-0000-4000-8000-000000000103'
  const parentTurn2Asst = '00000000-0000-4000-8000-000000000104'
  const parentFile = writeSession(
    store,
    parentId,
    project,
    [
      { userUuid: parentTurn1User, assistantUuid: parentTurn1Asst, prompt: 'PARENT_TURN_ONE', reply: 'REPLY_TURN_ONE', at: '2026-11-29T10:00:01.000Z' },
      { userUuid: parentTurn2User, assistantUuid: parentTurn2Asst, prompt: 'PARENT_TURN_TWO', reply: 'REPLY_TURN_TWO', at: '2026-11-29T10:00:02.000Z' },
    ],
    'PARENT_SESSION_TITLE',
  )
  const parentBytesBefore = sha(parentFile)

  const forkIdx = transcriptMessageIndex(parentFile, parentTurn2User)
  const branchCreated = createBranchSession({
    sourceTranscriptPath: parentFile,
    forkOrdinal: forkIdx,
    boundaryKind: 'rewind',
    cwd: project,
    providerOrigin: 'claude-sonnet-4-6',
  })
  if (!branchCreated.ok) throw new Error(`branch creation failed: ${branchCreated.reason}`)
  const branchId = branchCreated.manifest.branchSessionId
  const branchFile = branchCreated.branchTranscriptPath
  const branchPrefix = branchId.slice(0, 8)

  const uniqueId = 'deadbeef-1111-4000-8000-000000000001'
  const uniqueFile = writeSession(
    store,
    uniqueId,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000201', assistantUuid: '00000000-0000-4000-8000-000000000202', prompt: 'UNIQUE_PROMPT', reply: 'UNIQUE_REPLY', at: '2026-11-29T10:01:00.000Z' }],
    'UNIQUE_TITLE_ROW',
  )

  const ambigA = 'cafebabe-1111-4000-8000-000000000001'
  const ambigB = 'cafebabe-2222-4000-8000-000000000002'
  writeSession(
    store,
    ambigA,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000301', assistantUuid: '00000000-0000-4000-8000-000000000302', prompt: 'AMBIG_ALPHA_PROMPT', reply: 'AMBIG_ALPHA_REPLY', at: '2026-11-29T10:02:00.000Z' }],
    'AMBIG_ALPHA_TITLE',
  )
  writeSession(
    store,
    ambigB,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000401', assistantUuid: '00000000-0000-4000-8000-000000000402', prompt: 'AMBIG_BRAVO_PROMPT', reply: 'AMBIG_BRAVO_REPLY', at: '2026-11-29T10:03:00.000Z' }],
    'AMBIG_BRAVO_TITLE',
  )

  const hexTitledId = '99999999-0000-4000-8000-000000000001'
  writeSession(
    store,
    hexTitledId,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000501', assistantUuid: '00000000-0000-4000-8000-000000000502', prompt: 'HEX_TITLED_PROMPT', reply: 'HEX_TITLED_REPLY', at: '2026-11-29T10:04:00.000Z' }],
    '1234abcd',
  )

  const ambigTitledA = 'beefcafe-1111-4000-8000-000000000001'
  const ambigTitledB = 'beefcafe-2222-4000-8000-000000000002'
  const ambigTitledOwner = '88888888-0000-4000-8000-000000000001'
  writeSession(
    store,
    ambigTitledA,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000701', assistantUuid: '00000000-0000-4000-8000-000000000702', prompt: 'BEEF_A_PROMPT', reply: 'BEEF_A_REPLY', at: '2026-11-29T10:04:10.000Z' }],
    'BEEF_A_TITLE',
  )
  writeSession(
    store,
    ambigTitledB,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000801', assistantUuid: '00000000-0000-4000-8000-000000000802', prompt: 'BEEF_B_PROMPT', reply: 'BEEF_B_REPLY', at: '2026-11-29T10:04:20.000Z' }],
    'BEEF_B_TITLE',
  )
  writeSession(
    store,
    ambigTitledOwner,
    project,
    [{ userUuid: '00000000-0000-4000-8000-000000000901', assistantUuid: '00000000-0000-4000-8000-000000000902', prompt: 'BEEF_TITLED_PROMPT', reply: 'BEEF_TITLED_REPLY', at: '2026-11-29T10:04:30.000Z' }],
    'beefcafe',
  )

  const otherFolderId = 'feedface-1111-4000-8000-000000000001'
  writeSession(
    siblingStore,
    otherFolderId,
    siblingProject,
    [{ userUuid: '00000000-0000-4000-8000-000000000601', assistantUuid: '00000000-0000-4000-8000-000000000602', prompt: 'OTHER_FOLDER_PROMPT', reply: 'OTHER_FOLDER_REPLY', at: '2026-11-29T10:05:00.000Z' }],
    'OTHER_FOLDER_TITLE',
  )

  async function runInteractiveBoot(resume: string) {
    resumedInteractive.length = 0
    chooserOpens.length = 0
    bootErrors.length = 0
    processState.setIsInteractive(true)
    processState.switchSession(processState.getSessionId(), null)
    await interactiveLaunch({
      opts: { resume },
      commands: [],
      prompt: undefined,
      permissionMode: 'default',
      toolPermissionContext: getDefaultAppState().toolPermissionContext,
      allowDangerousSkip: false,
      dynamicMcpConfig: undefined,
      thinkingConfig: { type: 'disabled' },
      resolvedInitialModel: 'claude-sonnet-4-6',
      userSpecifiedModel: undefined,
      mainThreadAgentDefinition: undefined,
      activeAgents: [],
      allAgents: [],
      sessionTitle: undefined,
    })
    return {
      resumed: [...resumedInteractive],
      chooser: [...chooserOpens],
      errors: [...bootErrors],
    }
  }

  async function runHeadlessLoad(resume: string) {
    shutdownCodes.length = 0
    processState.switchSession(processState.getSessionId(), null)
    const loaded = await loadInitialMessages(() => {}, {
      continue: undefined,
      resume,
      resumeSessionAt: undefined,
      forkSession: undefined,
      outputFormat: 'text',
    })
    return { loaded, exitCodes: [...shutdownCodes] }
  }

  section('§1 interactive boot (--resume <word>)')
  {
    const branchRes = await runInteractiveBoot(branchPrefix)
    check(
      'unique 8-char prefix of a branch resumes that branch itself (not parent, not chooser)',
      branchRes.resumed.length === 1 &&
        branchRes.resumed[0]!.sessionId === branchId &&
        basename(branchRes.resumed[0]!.transcriptPath ?? '') === `${branchId}.jsonl` &&
        branchRes.chooser.length === 0 &&
        branchRes.errors.length === 0,
      JSON.stringify(branchRes),
    )

    const upperRes = await runInteractiveBoot('DEADBEEF')
    check(
      'unique 8-char prefix in UPPER CASE resumes the matching session',
      upperRes.resumed.length === 1 && upperRes.resumed[0]!.sessionId === uniqueId && upperRes.chooser.length === 0,
      JSON.stringify(upperRes),
    )

    const dashRes = await runInteractiveBoot('deadbeef-11')
    check(
      'unique 11-char prefix with dash resumes the matching session',
      dashRes.resumed.length === 1 && dashRes.resumed[0]!.sessionId === uniqueId && dashRes.chooser.length === 0,
      JSON.stringify(dashRes),
    )

    const ambigRes = await runInteractiveBoot('cafebabe')
    check(
      'ambiguous 8-char prefix opens the chooser with the word as its search',
      ambigRes.resumed.length === 0 && ambigRes.chooser.length === 1 && ambigRes.chooser[0]!.initialSearchQuery === 'cafebabe',
      JSON.stringify(ambigRes),
    )

    const ambigTitleRes = await runInteractiveBoot('beefcafe')
    check(
      'word that begins two ids and is one session title resumes the titled session as today',
      ambigTitleRes.resumed.length === 1 && ambigTitleRes.resumed[0]!.sessionId === ambigTitledOwner && ambigTitleRes.chooser.length === 0,
      JSON.stringify(ambigTitleRes),
    )

    const noneRes = await runInteractiveBoot('00001111')
    check(
      'non-matching 8-char prefix opens the chooser with the word as its search',
      noneRes.resumed.length === 0 && noneRes.chooser.length === 1 && noneRes.chooser[0]!.initialSearchQuery === '00001111',
      JSON.stringify(noneRes),
    )

    const otherFolderRes = await runInteractiveBoot('feedface')
    check(
      'prefix of a session in another folder does NOT resume from here; opens chooser',
      otherFolderRes.resumed.length === 0 && otherFolderRes.chooser.length === 1 && otherFolderRes.chooser[0]!.initialSearchQuery === 'feedface',
      JSON.stringify(otherFolderRes),
    )

    const shortRes = await runInteractiveBoot('deadbee')
    check(
      '7-char prefix does NOT resolve by id; opens chooser',
      shortRes.resumed.length === 0 && shortRes.chooser.length === 1 && shortRes.chooser[0]!.initialSearchQuery === 'deadbee',
      JSON.stringify(shortRes),
    )

    const midSubstrRes = await runInteractiveBoot('1111-4000')
    check(
      'non-prefix 9-char substring does NOT resolve by id; opens chooser',
      midSubstrRes.resumed.length === 0 && midSubstrRes.chooser.length === 1 && midSubstrRes.chooser[0]!.initialSearchQuery === '1111-4000',
      JSON.stringify(midSubstrRes),
    )

    const fullRes = await runInteractiveBoot(uniqueId)
    check(
      'full UUID resumes as today',
      fullRes.resumed.length === 1 && fullRes.resumed[0]!.sessionId === uniqueId && fullRes.chooser.length === 0,
      JSON.stringify(fullRes),
    )

    const hexTitleRes = await runInteractiveBoot('1234abcd')
    check(
      'hex-looking custom title with no matching id prefix still resumes the titled session',
      hexTitleRes.resumed.length === 1 && hexTitleRes.resumed[0]!.sessionId === hexTitledId && hexTitleRes.chooser.length === 0,
      JSON.stringify(hexTitleRes),
    )
  }

  section('§2 headless runner (mercury run --resume <word> via loadInitialMessages)')
  {
    const branchHeadless = await runHeadlessLoad(branchPrefix)
    const msgText = JSON.stringify(branchHeadless.loaded.messages)
    check(
      'unique 8-char prefix of a branch resumes the branch itself (not parent), with only turn 1 and parent file untouched',
      branchHeadless.exitCodes.length === 0 &&
        branchHeadless.loaded.resumedSessionId === branchId &&
        msgText.includes('PARENT_TURN_ONE') &&
        msgText.includes('REPLY_TURN_ONE') &&
        !msgText.includes('REPLY_TURN_TWO') &&
        sha(parentFile) === parentBytesBefore,
      JSON.stringify({ resumed: branchHeadless.loaded.resumedSessionId, expected: branchId, exitCodes: branchHeadless.exitCodes }),
    )

    const upperHeadless = await runHeadlessLoad('DEADBEEF')
    check(
      'unique 8-char prefix in UPPER CASE loads the session headless',
      upperHeadless.exitCodes.length === 0 && upperHeadless.loaded.resumedSessionId === uniqueId,
      JSON.stringify({ resumed: upperHeadless.loaded.resumedSessionId, exitCodes: upperHeadless.exitCodes }),
    )

    const fullHeadless = await runHeadlessLoad(uniqueId)
    check(
      'full UUID loads headless as today',
      fullHeadless.exitCodes.length === 0 && fullHeadless.loaded.resumedSessionId === uniqueId,
      JSON.stringify({ resumed: fullHeadless.loaded.resumedSessionId, exitCodes: fullHeadless.exitCodes }),
    )

    const jsonlHeadless = await runHeadlessLoad(uniqueFile)
    check(
      '.jsonl file path loads headless as today',
      jsonlHeadless.exitCodes.length === 0 && jsonlHeadless.loaded.resumedSessionId === uniqueId,
      JSON.stringify({ resumed: jsonlHeadless.loaded.resumedSessionId, exitCodes: jsonlHeadless.exitCodes }),
    )

    const ambigHeadless = await runHeadlessLoad('cafebabe')
    check(
      'ambiguous 8-char prefix is refused headless with exit 2',
      ambigHeadless.exitCodes[0] === 2 && ambigHeadless.loaded.messages.length === 0,
      JSON.stringify({ exitCodes: ambigHeadless.exitCodes, count: ambigHeadless.loaded.messages.length }),
    )

    const noneHeadless = await runHeadlessLoad('00001111')
    check(
      'non-matching 8-char prefix is refused headless with exit 2',
      noneHeadless.exitCodes[0] === 2 && noneHeadless.loaded.messages.length === 0,
      JSON.stringify({ exitCodes: noneHeadless.exitCodes }),
    )

    const shortHeadless = await runHeadlessLoad('deadbee')
    check(
      '7-char prefix is refused headless with exit 2',
      shortHeadless.exitCodes[0] === 2 && shortHeadless.loaded.messages.length === 0,
      JSON.stringify({ exitCodes: shortHeadless.exitCodes }),
    )

    const otherFolderHeadless = await runHeadlessLoad('feedface')
    check(
      'prefix from another project folder is refused headless with exit 2',
      otherFolderHeadless.exitCodes[0] === 2 && otherFolderHeadless.loaded.messages.length === 0,
      JSON.stringify({ exitCodes: otherFolderHeadless.exitCodes }),
    )
  }

  section('§3 chooser search (SessionBrowser with initialSearchQuery)')
  {
    const logs = await listProjectSessions()
    const h = React.createElement
    const noop = (): void => {}
    async function renderChooser(initialSearchQuery: string): Promise<string> {
      const browser = h(SessionBrowser as never, {
        logs,
        onSelect: noop,
        onCancel: noop,
        maxHeight: 24,
        initialSearchQuery,
      })
      const screen = await mountOffscreen(
        h(AppStateProvider as never, {}, h(ThemeProvider as never, {}, h(KeybindingSetup as never, {}, h(Box as never, { width: 80, height: 24, flexDirection: 'column' }, browser)))),
        80,
        24,
      )
      try {
        await waitFor(() => screen.screen().includes(initialSearchQuery), 3_000)
        await settle(150)
        return screen.screen()
      } finally {
        screen.unmount()
      }
    }

    const ambigFrame = await renderChooser('cafebabe')
    check(
      'ambiguous 8-char prefix lists BOTH matching sessions in the chooser',
      ambigFrame.includes('AMBIG_ALPHA_TITLE') &&
        ambigFrame.includes('AMBIG_BRAVO_TITLE') &&
        !ambigFrame.includes('UNIQUE_TITLE_ROW') &&
        !ambigFrame.includes('no sessions match'),
      ambigFrame.slice(0, 400),
    )

    const ambigUpperFrame = await renderChooser('CAFEBABE')
    check(
      'ambiguous 8-char prefix in UPPER CASE lists BOTH matching sessions in the chooser',
      ambigUpperFrame.includes('AMBIG_ALPHA_TITLE') &&
        ambigUpperFrame.includes('AMBIG_BRAVO_TITLE') &&
        !ambigUpperFrame.includes('no sessions match'),
      ambigUpperFrame.slice(0, 400),
    )

    const shortFrame = await renderChooser('deadbee')
    check(
      '7-char prefix does NOT match by session id in the chooser',
      shortFrame.includes('no sessions match') && !shortFrame.includes('UNIQUE_TITLE_ROW'),
      shortFrame.slice(0, 400),
    )

    const substrFrame = await renderChooser('1111-4000')
    check(
      'non-prefix substring does NOT match by session id in the chooser',
      substrFrame.includes('no sessions match') && !substrFrame.includes('UNIQUE_TITLE_ROW'),
      substrFrame.slice(0, 400),
    )

    const noneFrame = await renderChooser('00001111')
    check(
      'non-matching 8-char prefix shows no sessions match as today',
      noneFrame.includes('no sessions match'),
      noneFrame.slice(0, 400),
    )

    const hexTitleFrame = await renderChooser('1234abcd')
    check(
      'hex-looking title search still lists the titled session',
      hexTitleFrame.includes('1234abcd') && !hexTitleFrame.includes('no sessions match') && !hexTitleFrame.includes('UNIQUE_TITLE_ROW'),
      hexTitleFrame.slice(0, 400),
    )
  }

  section('§4 in-chat /sessions <word> (and alias /resume <word>)')
  {
    const h = React.createElement
    async function runSlashSessions(arg: string) {
      const resumed: string[] = []
      const done: Array<string | undefined> = []
      const node = await sessionsCall(
        message => {
          done.push(message)
        },
        {
          resume: async (sessionId: string) => {
            resumed.push(sessionId)
          },
        } as never,
        arg,
      )
      const mounted = await mountOffscreen(
        h(AppStateProvider as never, {}, h(ThemeProvider as never, {}, node)),
        80,
        24,
      )
      try {
        await waitFor(() => done.length > 0, 3_000)
        await settle(80)
        return { resumed, done, screen: mounted.screen() }
      } finally {
        mounted.unmount()
      }
    }

    const slashBranch = await runSlashSessions(branchPrefix)
    check(
      '/sessions <8-char branch prefix> resumes the branch itself',
      slashBranch.resumed.length === 1 && slashBranch.resumed[0] === branchId && slashBranch.done.length === 1,
      JSON.stringify({ resumed: slashBranch.resumed, expected: branchId, done: slashBranch.done, screen: slashBranch.screen.slice(0, 200) }),
    )

    const slashAmbig = await runSlashSessions('cafebabe')
    check(
      '/sessions <ambiguous 8-char prefix> falls through to title search and settles as today',
      slashAmbig.resumed.length === 0 && slashAmbig.done.length === 1 && slashAmbig.screen.includes('No session found matching "cafebabe"'),
      JSON.stringify({ resumed: slashAmbig.resumed, done: slashAmbig.done, screen: slashAmbig.screen.slice(0, 200) }),
    )

    const slashAmbigTitled = await runSlashSessions('beefcafe')
    check(
      '/sessions <word beginning two ids that matches one title> falls through to title search and resumes the titled session',
      slashAmbigTitled.resumed.length === 1 && slashAmbigTitled.resumed[0] === ambigTitledOwner && slashAmbigTitled.done.length === 1,
      JSON.stringify({ resumed: slashAmbigTitled.resumed, expected: ambigTitledOwner, done: slashAmbigTitled.done, screen: slashAmbigTitled.screen.slice(0, 200) }),
    )

    const slashShort = await runSlashSessions('deadbee')
    check(
      '/sessions <7-char prefix> does not resume by id and settles cleanly',
      slashShort.resumed.length === 0 && slashShort.done.length === 1 && slashShort.screen.includes('No session found matching "deadbee"'),
      JSON.stringify({ resumed: slashShort.resumed, done: slashShort.done, screen: slashShort.screen.slice(0, 200) }),
    )
  }

  section('§5 headless empty-prompt guard accepts a prefix once loadSession resolved it')
  {
    const { refuseEmptyPrompt } = await import('../../src/daemon/runner/boot/refuseEmptyPrompt.ts')
    const { BOOT_ENDS, createRunnerState } = await import('../../src/daemon/runner/runnerPorts.ts')
    const live = createRunnerState()
    live.resumeOf = branchId
    shutdownCodes.length = 0
    const outcome = refuseEmptyPrompt.run({
      inputPrompt: '',
      live,
      options: { resume: branchPrefix, outputFormat: 'text' },
    } as never)
    check(
      'refuseEmptyPrompt allows empty prompt when --resume <8-char prefix> resolved live.resumeOf',
      outcome !== BOOT_ENDS && shutdownCodes.length === 0,
      JSON.stringify({ ended: outcome === BOOT_ENDS, shutdownCodes }),
    )
  }

  check('branch file still exists untouched after proof reads', existsSync(branchFile))
} finally {
  await releaseScratchHome(home)
}

console.log(failures === 0 ? `\nRESUME PREFIX GREEN (${checks} checks)` : `\nRESUME PREFIX RED (${failures} of ${checks} failed)`)
process.exit(failures === 0 ? 0 : 1)
