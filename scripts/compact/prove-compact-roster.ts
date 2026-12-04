#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

delete process.env.NODE_ENV
delete process.env.CI
for (const ambient of ['MERCURY_MODEL', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_SCRIPTED_STREAM', 'MERCURY_HOME', 'GOOGLE_API_KEY']) {
  delete process.env[ambient]
}
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'compact-roster-pure-'))

const FIXTURE_PORT = Number(process.env.COMPACT_ROSTER_PURE_PORT ?? 0)

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const j = (v: unknown): string => JSON.stringify(v) ?? ''
const rosterHint = ' | fix getAgentRosterAttachment in src/engine/attachments/agentRoster.ts'
const queueHint = ' | fix queuedNoticeTaskIds in src/engine/attachments/agentRoster.ts'
const projectHint = ' | fix normalizeAttachmentForAPI in src/engine/messages/attachmentText.ts'
const promptHint = ' | fix getCompactPrompt and getPartialCompactPrompt in src/engine/compaction/summariserPrompt.ts'
const foldHint = ' | fix compactConversation in src/engine/compaction/foldConversation.ts'

const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — compact roster proofs exceeded 120s')
  process.exit(1)
}, 120_000)
guard.unref?.()

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { getAgentRosterAttachment, queuedNoticeTaskIds } = await import('../../src/engine/attachments/agentRoster.ts')
const { createTaskStateBase } = await import('../../src/engine/tasks/taskBase.ts')
const { getTaskOutputPath } = await import('../../src/engine/task-framework/diskOutput.ts')
const { seatWaitWords } = await import('../../src/crew/capacity/seatWords.ts')
const { normalizeAttachmentForAPI } = await import('../../src/engine/messages/attachmentText.ts')
const { NULL_RENDERING_ATTACHMENT_TYPES, isNullRenderingAttachment } = await import('../../src/screen/messages/nullRenderingAttachments.ts')
const { getFoldPrompt, getPartialFoldPrompt } = await import('../../src/engine/compaction/summariserPrompt.ts')
const { createAttachmentMessage } = await import('../../src/engine/attachments/turnAttachments.ts')

type AnyTask = Record<string, unknown>
const now = Date.now()
const base = (id: string, type: string, description: string, over: AnyTask = {}): AnyTask => ({
  ...createTaskStateBase({ task_id: id, task_type: type as never, description }),
  status: 'running',
  startTime: now - 10_000,
  ...over,
})

const SEAT_SENTENCE = seatWaitWords({ width: 2, holders: ['the chat', 'plain-survey'], narrowing: null })
const OWN_ID = 'aownfold1'
const store: Record<string, AnyTask> = {
  aplain001: base('aplain001', 'local_agent', 'plain-survey', {
    agentId: 'aplain001', prompt: 'read the notes', agentType: 'mercury-crew', isBackgrounded: true,
    progress: { toolUseCount: 3, tokenCount: 0, recentActivities: [], lastActivity: { toolName: 'Read', activityDescription: 'Read notes.txt' } },
  }),
  awaitseat: base('awaitseat', 'local_agent', 'seat-survey', {
    status: 'pending', agentId: 'awaitseat', prompt: 'x', agentType: 'mercury-crew', isBackgrounded: true, wait: SEAT_SENTENCE,
  }),
  ascout001: base('ascout001', 'local_agent', 'scout the tree', {
    agentId: 'ascout001', prompt: 'x', agentType: 'Explore', isBackgrounded: true,
  }),
  adonequeued: base('adonequeued', 'local_agent', 'done-survey', {
    status: 'completed', agentId: 'adonequeued', prompt: 'x', agentType: 'mercury-crew', isBackgrounded: true, notified: true, endTime: now - 2000,
  }),
  adonesent: base('adonesent', 'local_agent', 'delivered-survey', {
    status: 'completed', agentId: 'adonesent', prompt: 'x', agentType: 'mercury-crew', isBackgrounded: true, notified: true, endTime: now - 60_000,
  }),
  afailed01: base('afailed01', 'local_agent', 'failed-survey', {
    status: 'failed', agentId: 'afailed01', prompt: 'x', agentType: 'mercury-crew', isBackgrounded: true, notified: true, error: 'the seat declined', endTime: now - 3000,
  }),
  [OWN_ID]: base(OWN_ID, 'local_agent', 'the compacting agent itself', {
    agentId: OWN_ID, prompt: 'x', agentType: 'mercury-crew', isBackgrounded: true,
  }),
  smain0001: base('smain0001', 'local_agent', 'the session itself', {
    agentId: 'smain0001', prompt: 'x', agentType: 'main-session', isBackgrounded: true,
  }),
  bshell001: base('bshell001', 'local_bash', 'roster-shell sleeps', {
    command: 'sleep 20', completionStatusSentInAttachment: false, shellCommand: null, lastReportedTotalLines: 0, isBackgrounded: true,
  }),
  mmon0001: base('mmon0001', 'monitor_mcp', 'watch the build server'),
}
const registry = new Map<string, string>([['scout', 'ascout001']])
const queue = [
  { mode: 'prompt', value: 'hello <task-id>notatask</task-id>' },
  { mode: 'task-notification', value: `<task-notification>\n<task-id>adonequeued</task-id>\n<status>completed</status>\n</task-notification>` },
  { mode: 'task-notification', value: [{ type: 'text', text: 'a block-array notice never carries a tag' }] },
]

section('§1 the builder — every kind rides ONE attachment, in the product\'s words')
const seam = await import('../../src/crew/board/seam.js')
seam.latchSwarmCrewmate('aplain001', 'plain-survey')
for (const word of ['one', 'two']) seam.swarmStore()!.post(seam.swarmPrincipal('main')!, { clientOpId: `roster-${word}`, kind: 'ask', text: word, mentions: ['aplain001'] })
const queuedIds = queuedNoticeTaskIds(queue as never)
const out = getAgentRosterAttachment({ tasks: store as never, crewmateNameRegistry: registry, excludeAgentId: OWN_ID, queuedNoticeIds: queuedIds })
check('one attachment for the whole store', out.length === 1 && out[0]!.type === 'agent_roster', j(out.map(a => a.type)) + rosterHint)
const rows = out[0]?.rows ?? []
const byId = new Map(rows.map(r => [r.taskId, r]))
console.log(`  rows: ${rows.map(r => `${r.taskType}:${r.name}:${r.status}`).join(' | ')}`)
check('every kind rides: six agents, the shell, the monitor (8 rows)', rows.length === 8, String(rows.length) + rosterHint)
check("the compacting agent's own row never rides", !byId.has(OWN_ID), 'rows: ' + [...byId.keys()].join(',') + rosterHint + ' (excludeAgentId)')
check("the session's own main thread never rides (the projector's law)", !byId.has('smain0001'), 'rows: ' + [...byId.keys()].join(',') + rosterHint + ' (main-session rows are skipped)')
check('running rows come first', rows.findIndex(r => !['running', 'waiting', 'pending'].includes(r.status)) > rows.filter(r => ['running', 'waiting', 'pending'].includes(r.status)).length - 1, rows.map(r => r.status).join(',') + rosterHint + ' (sort running rows first)')

const plain = byId.get('aplain001')
check('the running sub-agent: kind local_agent, the crew word running, its id as the address, asked = its description', plain?.taskType === 'local_agent' && plain.status === 'running' && plain.address === 'aplain001' && plain.description === 'plain-survey', j(plain) + rosterHint)
check('…owed: the notification law and the two board posts that name it and wait unread', plain?.owed === 'its completion reaches you as a task notification — never re-spawn it; 2 messages queued for its next tool round', (plain?.owed ?? 'null') + rosterHint + ' (the owed sentence; pendingFor counts swarmWaiting in src/crew/board/seam.ts)')
const waiting = byId.get('awaitseat')
check('a sub-agent queued for a seat reads waiting (the crew word) with the seat sentence', waiting?.status === 'waiting' && waiting.wait === SEAT_SENTENCE, j(waiting) + rosterHint)
const scout = byId.get('ascout001')
check('a named launch answers to its name', scout?.address === 'scout' && scout.name === 'scout the tree')
const doneQueued = byId.get('adonequeued')
check('a landed agent whose notice sits in the queue reads landed and owed: the queued notice', doneQueued?.status === 'landed' && (doneQueued.owed ?? '').includes('already queued') && (doneQueued.owed ?? '').includes('never re-derive'), j(doneQueued) + rosterHint + ' (queuedNoticeIds)')
const doneSent = byId.get('adonesent')
check('a landed agent whose notice was delivered owes nothing (its output path stands)', doneSent?.status === 'landed' && doneSent.owed === null && doneSent.outputFilePath === getTaskOutputPath('adonesent'))
const failed = byId.get('afailed01')
check('a failed agent reads failed with its error', failed?.status === 'failed' && failed.error === 'the seat declined')
const shell = byId.get('bshell001')
check('the background shell: kind local_bash, the command as its name, the description as what it was asked, no message address', shell?.taskType === 'local_bash' && shell.name === 'sleep 20' && shell.description === 'roster-shell sleeps' && shell.address === null && shell.status === 'running', j(shell) + rosterHint)
const monitor = byId.get('mmon0001')
check('the monitor rides as monitor_mcp, running', monitor?.taskType === 'monitor_mcp' && monitor.status === 'running')
check('an empty store yields no attachment', getAgentRosterAttachment({ tasks: {} }).length === 0)
check('a store holding only the compacting agent yields no attachment', getAgentRosterAttachment({ tasks: { [OWN_ID]: store[OWN_ID] } as never, excludeAgentId: OWN_ID }).length === 0)

section('§2 the queued-notice census reads the notification road\'s own tag')
check('the task ids named by queued task notifications, and only those', j([...queuedIds]) === j(['adonequeued']), j([...queuedIds]) + queueHint)
check('an empty queue names nothing', queuedNoticeTaskIds([]).size === 0)

section('§3 the model-facing text and the null rendering')
const projected = normalizeAttachmentForAPI(out[0] as never)
check('the roster projects to ONE meta user row', projected.length === 1 && (projected[0] as { isMeta?: boolean }).isMeta === true, String(projected.length) + projectHint)
const text = typeof projected[0]?.message.content === 'string' ? projected[0].message.content : j(projected[0]?.message.content)
console.log(text.split('\n').map(l => `  │ ${l.slice(0, 160)}`).join('\n'))
check('…inside a system reminder, headed Agents in flight', text.startsWith('<system-reminder>') && text.includes('Agents in flight at the context turnover'), text.slice(0, 200) + projectHint)
check('…one line per row (8 lines)', text.split('\n').filter(l => l.startsWith('- ')).length === 8, text.slice(0, 600) + projectHint)
const storedRun = normalizeAttachmentForAPI({ type: 'agent_roster', rows: [{ taskType: 'local_workflow', taskId: 'local_workflow_run1', name: 'roster-survey', status: 'running', description: 'two agents survey the stations', address: null, wait: null, owed: null, error: null, phase: 'Survey', agents: [{ label: 'wf-one', state: 'Read(notes.txt)' }, { label: 'wf-two', state: SEAT_SENTENCE }] }] } as never)
const storedRunText = typeof storedRun[0]?.message.content === 'string' ? storedRun[0].message.content : j(storedRun[0]?.message.content)
check('a roster row of a run, stored by a session folded before the Workflow tool left, still reads as it was stored', storedRunText.includes('local_workflow "roster-survey" [local_workflow_run1]: running · phase: Survey · crewmates: wf-one — Read(notes.txt), wf-two — ' + SEAT_SENTENCE), storedRunText.slice(0, 400) + projectHint + ' (the local_workflow row)')
check('…the sub-agent line names its CrewBoard address and the output path', text.includes('reach it: a CrewBoard post that names "aplain001"') && text.includes(`output: ${getTaskOutputPath('aplain001')}`), text.slice(0, 600) + projectHint)
check('…the waiting row carries the seat sentence beside the word waiting', text.includes(`[awaitseat]: waiting · ${SEAT_SENTENCE}`), text.slice(0, 600) + projectHint)
check('…the shell line names TaskStop as its door', text.includes('local_bash "sleep 20" [bshell001]: running · asked: roster-shell sleeps') && text.includes('reach it: TaskStop by its id'), text.slice(0, 600) + projectHint)
check('…the two laws close the roster', text.includes('A running agent is never re-spawned') && text.includes('never re-derived'), text.slice(0, 600) + projectHint)
check('an empty roster projects nothing', normalizeAttachmentForAPI({ type: 'agent_roster', rows: [] } as never).length === 0)
check('the roster is registered null-rendering (transcript-only, never painted)', (NULL_RENDERING_ATTACHMENT_TYPES as readonly string[]).includes('agent_roster') && isNullRenderingAttachment(createAttachmentMessage(out[0] as never) as never), 'agent_roster must be listed in NULL_RENDERING_ATTACHMENT_TYPES in src/screen/messages/nullRenderingAttachments.ts')

section('§4 the summary template carries the tenth section')
const NINE = [
  '1. Operator Intent: every explicit request, in detail.',
  '2. Technical Ground: technologies, patterns and frameworks in play.',
  '3. Files and Code Touched: files examined, modified or created — with particular attention to the most recent messages, full code snippets where applicable, and a note on why each file matters.',
  '4. Errors and Corrections: every error hit, how it was fixed, and any operator feedback about it.',
  '5. Problems Worked: problems solved and any ongoing troubleshooting.',
  '6. Operator Messages: every message the operator sent that is not a tool result.',
  '7. Open Work: work the operator explicitly asked for that is not yet done.',
  '8. Where Work Stands: precisely what was being worked on most recently, with file names and code snippets.',
  "9. Next Move (optional): the next step directly in line with the operator's most recent explicit request and the task in flight. Do not start tangential or already-completed work without confirming first. Include verbatim quotes from the most recent conversation showing exactly what task was in hand and where it stopped.",
]
const full = getFoldPrompt()
check('the full prompt asks for ten numbered sections', full.includes('these ten numbered sections'), 'the full prompt lacks the ten-section line' + promptHint)
check('…the nine sections before the tenth are byte-identical', NINE.every(line => full.includes(line)), 'missing: ' + NINE.filter(line => !full.includes(line)).map(line => line.slice(0, 30)).join(' / ') + promptHint)
check('…the tenth is Agents in flight: the address, what it was asked, what is owed', /10\. Agents in flight: every agent still running or owed a result at the turnover/.test(full) && full.includes('its CrewBoard address') && full.includes('what is owed back'), 'the tenth section text is absent or changed' + promptHint)
check('…with the two laws', full.includes('A running agent is never re-spawned; a pending result is collected, not re-derived.'), 'the two laws line is absent' + promptHint)
check('…and the output example shows it', full.includes('10. Agents in flight:\n   [...]'), 'the output example lacks the tenth section' + promptHint)
const fromPrompt = getPartialFoldPrompt(undefined, 'from')
const upToPrompt = getPartialFoldPrompt(undefined, 'up_to')
check('the partial prompts carry the tenth section too (from, up_to)', /10\. Agents in flight/.test(fromPrompt) && /10\. Agents in flight/.test(upToPrompt) && upToPrompt.includes('these ten numbered sections'), 'the partial prompts lack the tenth section' + promptHint)
check('the from-prompt keeps its recent-messages scope', fromPrompt.includes('Summarise ONLY the recent portion'))


section('§6 the direct lane — a real fold on an engine family carries the roster')
{
  const { startCrossfamilyFixture } = await import('../lib/crossfamilyConcourseFixture.ts')
  const fixture = await startCrossfamilyFixture({ port: FIXTURE_PORT })
  Object.assign(process.env, fixture.env)
  const { foldConversation } = await import('../../src/engine/compaction/foldConversation.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const { FileStateCache, READ_FILE_STATE_CACHE_SIZE } = await import('../../src/platform/files/fileStateCache.ts')
  const appState = {
    toolPermissionContext: { ...getEmptyToolPermissionContext(), mode: 'default' as const },
    sessionHooks: new Map(),
    tasks: { aplain001: store.aplain001, bshell001: store.bshell001 },
    crewmateNameRegistry: new Map(),
    mcp: { clients: [], tools: [], commands: [], resources: {} },
  }
  const ctx = {
    abortController: new AbortController(),
    getAppState: () => appState,
    setAppState: () => {},
    messages: [],
    agentType: undefined,
    agentId: undefined,
    readFileState: new FileStateCache(READ_FILE_STATE_CACHE_SIZE, 25 * 1024 * 1024),
    options: {
      tools: [],
      mcpClients: [],
      engineModel: 'gpt-5.5',
      maxThinkingTokens: 0,
      thinkingConfig: { type: 'disabled' as const },
      isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [] },
    },
  }
  const messages = [
    createUserMessage({ content: 'launch the survey' }),
    { type: 'assistant', uuid: '00000000-0000-4000-a000-00000000d0de', requestId: 'req_r1', message: { id: 'msg_r1', type: 'message', role: 'assistant', model: 'fixture', content: [{ type: 'text', text: 'launched the survey and the shell' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } } },
    createUserMessage({ content: 'now wait for them' }),
  ]
  let result: Record<string, unknown> | undefined
  let error: Error | undefined
  try {
    result = (await foldConversation(messages as never, ctx as never, { systemPrompt: asSystemPrompt(['You are a fixture-driven session posture.']) } as never, true)) as never
  } catch (err) {
    error = err as Error
  }
  await fixture.close()
  const hits = fixture.captured.filter(h => h.path.endsWith('/responses'))
  check('the fold rode the OpenAI wire (the direct lane by admission)', hits.length >= 1 && fixture.captured.every(h => h.lane === 'openai-seat'), fixture.captured.map(h => `${h.lane} ${h.path}`).join(' | ') + foldHint + ' (the engine family must take the direct OpenAI lane)')
  check('compactConversation resolved', result !== undefined && error === undefined, (error?.stack ?? '').slice(0, 400) + foldHint)
  const attachments = ((result?.attachments ?? []) as Array<{ attachment: { type: string; rows?: Array<{ name: string }> } }>)
  const rosters = attachments.filter(a => a.attachment.type === 'agent_roster')
  check("the result's attachments carry ONE roster", rosters.length === 1, j(attachments.map(a => a.attachment.type)) + foldHint + ' (the roster attachment must ride the fold result)')
  check('…naming the sub-agent and the shell', j(rosters[0]?.attachment.rows?.map(r => r.name).sort()) === j(['plain-survey', 'sleep 20'].sort()), j(rosters[0]?.attachment.rows?.map(r => r.name)) + foldHint + ' and getAgentRosterAttachment in src/engine/attachments/agentRoster.ts')
  check('…and no task_status row beside it (one announcer)', !attachments.some(a => a.attachment.type === 'task_status'), j(attachments.map(a => a.attachment.type)) + foldHint + ' (the roster is the one announcer)')
}

console.log('\n============================================================')
seam.swarmStore(false)?.close()
if (failures === 0) {
  console.log(` ✅ COMPACT ROSTER GREEN (${checks} checks)`)
  process.exit(0)
}
console.log(` ❌ ${failures} COMPACT ROSTER FAILURE(S) (${checks} checks)`)
process.exit(1)
