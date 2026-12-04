#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIST, MODEL, NODE, childEnv, makeTally, sleep } from '../daemon/dupline-world.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { seedScratchHome, startScriptedFixture, type ScriptedFixture, type ScriptedRequest, type WireBlock } from '../lib/scriptedTurn.ts'
import { vshotBudgetMs } from '../lib/captureDriver.ts'
import { POLL_INTERVAL_MS } from '../../src/engine/task-framework/taskRegistry.ts'

const tally = makeTally('prove-agent-message-notice')
if (!existsSync(DIST)) {
  console.log(`  [SKIP] ${DIST} absent — build first`)
  process.exit(0)
}
console.log(`build under proof: ${DIST}`)

const MAIN_ASK = 'message probe: run the world'
const AGENT_PROMPT = 'the sub-agent of the message probe'
const TO_MAIN = 'a message from the sub-agent to the main agent: the tide is out'
const TO_SUB = 'a message from the main agent to the sub-agent: count the boats too'
const MAIN_DONE = 'main done'
const MESSAGE_STATUS = '<status>message</status>'
const FROM_MAIN = 'The main agent sent a message'
const SUB_NAME = 'the probe sub-agent'
const PACKET = 'crew-board-event:'
const POSTED_TO_SEAT = 'your message was posted to it on the crew board'

type Frame = Record<string, unknown> & { atMs: number }
type Runner = { frames: Frame[]; prompt: (content: string, id: string) => void; stop: (graceMs: number) => Promise<void>; stderr: () => string }
type World = 'sub-to-main-midturn' | 'sub-to-main-idle' | 'main-to-sub-midturn' | 'main-to-sub-ended'

function boot(cwd: string, env: NodeJS.ProcessEnv): Runner {
  const frames: Frame[] = []
  let stderr = ''
  const host = hostRunner({
    node: NODE,
    dist: DIST,
    argv: ['--model', MODEL, '--mode', 'sovereign', '--sovereign'],
    cwd,
    env: env as Record<string, string | undefined>,
    home: env.MERCURY_CONFIG_DIR ?? cwd,
    onRow: frame => {
      frames.push({ ...frame, atMs: Date.now() })
    },
  })
  const proc = host.child
  proc.stderr!.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  void host.initialize().catch(() => undefined)
  return {
    frames,
    stderr: () => stderr,
    prompt: (content, id) => {
      void host.prompt(content, { id }).catch(() => undefined)
    },
    stop: async graceMs => {
      host.end()
      await Promise.race([host.exited, sleep(graceMs)])
      try {
        proc.kill('SIGKILL')
      } catch {
      }
    },
  }
}

const idOf = (text: string | undefined): string | null => /\b(a[0-9a-z]{8})\b/.exec(text ?? '')?.[1] ?? null
const boardFile = (dir: string): string | undefined => {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      const found = boardFile(path)
      if (found !== undefined) return found
    } else if (entry === 'board.sqlite') return path
  }
  return undefined
}
const postsOn = (dir: string, words: string): { author: string; mentions: string[] }[] => {
  const path = boardFile(dir)
  if (path === undefined) return []
  const db = new Database(path, { readonly: true })
  try {
    return (db.query('SELECT record FROM events ORDER BY seq').all() as { record: string }[]).map(row => JSON.parse(row.record) as { text?: string; authorName?: string; author: { agentId: string }; mentions: string[] }).filter(event => event.text?.includes(words)).map(event => ({ author: event.authorName ?? event.author.agentId, mentions: event.mentions }))
  } finally {
    db.close()
  }
}
const subtypeOf = (f: Frame): string => (f.type === 'task' || f.type === 'turn' ? `${String(f.type)}:${String(f.state ?? '')}` : String(f.type))
const timeline = (frames: Frame[], t0: number): string =>
  frames
    .filter(f => f.type === 'outcome' || f.type === 'turn' || f.type === 'task')
    .map(f => `${((f.atMs - t0) / 1000).toFixed(2)}s ${subtypeOf(f)}${f.type === 'task' ? `(${String((f as { task_id?: unknown }).task_id)} ${'status' in f ? String(f.status) : 'no status'})` : ''}`)
    .join(' · ')

async function untilQuiet(runner: Runner, wantResults: number, quietMs: number, budgetMs: number): Promise<void> {
  const until = Date.now() + budgetMs
  while (Date.now() < until) {
    const results = runner.frames.filter(f => f.type === 'outcome').length
    const last = runner.frames.at(-1)?.atMs ?? 0
    if (results >= wantResults && Date.now() - last > quietMs) return
    await sleep(100)
  }
}

type Seen = { n: number; who: 'main' | 'sub'; step: number; atMs: number; ask: string; results: string[]; allTexts: string[] }

async function world(name: World): Promise<void> {
  const shape: Record<World, string> = {
    'sub-to-main-midturn': 'the sub-agent sends to "main" while the main agent holds a 6 s command',
    'sub-to-main-idle': 'the sub-agent sends to "main" while the main agent waits between turns',
    'main-to-sub-midturn': 'the main agent sends to the sub-agent while the sub-agent holds a 5 s command',
    'main-to-sub-ended': 'the main agent sends to a sub-agent whose run has ended',
  }
  tally.section(`${name}: ${shape[name]}`)
  const runHome = realpathSync(mkdtempSync(join(tmpdir(), 'agent-message-')))
  const cwd = join(runHome, 'work')
  let agentId: string | null = null
  const t0 = Date.now()
  const fixture: ScriptedFixture = await startScriptedFixture((req: ScriptedRequest): WireBlock[] => {
    const last = req.results[req.results.length - 1]
    if (req.opening.trim() === AGENT_PROMPT) {
      if (req.ask.trim() !== AGENT_PROMPT && req.ask.trim() !== '') return [{ type: 'text', text: 'agent done again' }]
      switch (name) {
        case 'sub-to-main-midturn':
          if (req.step === 0) return [{ type: 'tool_use', name: 'CrewBoard', input: { op: 'post', kind: 'result', text: TO_MAIN, mentions: ['main'] } }]
          return [{ type: 'text', text: 'agent done' }]
        case 'sub-to-main-idle':
          if (req.step === 0) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 2', description: 'the sub-agent waits for the main turn to end' } }]
          if (req.step === 1) return [{ type: 'tool_use', name: 'CrewBoard', input: { op: 'post', kind: 'result', text: TO_MAIN, mentions: ['main'] } }]
          if (req.step === 2) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 3', description: 'the sub-agent works on after its message' } }]
          return [{ type: 'text', text: 'agent done' }]
        case 'main-to-sub-midturn':
          if (req.step === 0) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 5', description: 'the sub-agent holds its turn' } }]
          return [{ type: 'text', text: 'agent done' }]
        case 'main-to-sub-ended':
          return [{ type: 'text', text: 'agent done' }]
      }
    }
    if (req.ask.includes('<task-notification>')) return [{ type: 'text', text: 'noted' }]
    if (req.ask.trim() !== MAIN_ASK) return [{ type: 'text', text: 'ok' }]
    if (req.step === 0) return [{ type: 'tool_use', name: 'Crewmate', input: { description: SUB_NAME, prompt: AGENT_PROMPT, run_in_background: true } }]
    if (req.step === 1) agentId = idOf(last?.text)
    switch (name) {
      case 'sub-to-main-midturn':
        if (req.step === 1) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 6', description: 'the main agent holds its turn' } }]
        return [{ type: 'text', text: MAIN_DONE }]
      case 'sub-to-main-idle':
        return [{ type: 'text', text: MAIN_DONE }]
      case 'main-to-sub-midturn':
        if (req.step === 1) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 2', description: 'let the sub-agent start its command' } }]
        if (req.step === 2) return [{ type: 'tool_use', name: 'ResumeCrewmate', input: { to: agentId ?? 'nobody', message: TO_SUB, summary: 'the boats' } }]
        if (req.step === 3) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 6', description: 'the main agent holds its turn' } }]
        return [{ type: 'text', text: MAIN_DONE }]
      case 'main-to-sub-ended':
        if (req.step === 1) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 3', description: 'let the sub-agent finish' } }]
        if (req.step === 2) return [{ type: 'tool_use', name: 'ResumeCrewmate', input: { to: agentId ?? 'nobody', message: TO_SUB, summary: 'the boats' } }]
        if (req.step === 3) return [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 6', description: 'the main agent holds its turn' } }]
        return [{ type: 'text', text: MAIN_DONE }]
    }
  })
  seedScratchHome(runHome, cwd)
  const port = Number(new URL(fixture.base).port)
  const runner = boot(cwd, childEnv(runHome, port))
  runner.prompt(MAIN_ASK, randomUUID())
  await untilQuiet(runner, 1, 6_000, vshotBudgetMs(70_000))
  await runner.stop(5_000)
  await fixture.close()
  const posts = postsOn(runHome, name.startsWith('sub-to-main') ? TO_MAIN : TO_SUB)

  const seen: Seen[] = fixture.requests.map(r => ({ n: r.n, who: r.opening.trim() === AGENT_PROMPT ? 'sub' : 'main', step: r.step, atMs: r.atMs, ask: r.ask, results: r.results.map(x => x.text), allTexts: r.allTexts }))
  const messageText = name.startsWith('sub-to-main') ? TO_MAIN : TO_SUB
  const receiver = name.startsWith('sub-to-main') ? 'main' : 'sub'
  const sends = seen.flatMap(r => r.results.filter(x => x.startsWith('{"ok":') || x.includes(POSTED_TO_SEAT) || x.includes('resumed in the background') || x.includes('No such tool available') || x.includes('Cannot resume')))
  const carrying = seen.filter(r => r.who === receiver && r.allTexts.some(t => t.includes(messageText)))
  const carriedTexts = (r: Seen): string[] => r.allTexts.filter(t => t.includes(messageText))
  const first = carrying[0]
  const messageFrames = runner.frames.filter(f => f.type === 'task' && f.state === 'progress' && String((f as { task_id?: unknown }).task_id) === agentId && typeof f.summary === 'string' && !('status' in f))
  const completionFrames = runner.frames.filter(f => f.type === 'task' && f.state === 'ended' && String((f as { task_id?: unknown }).task_id) === agentId)
  const turnsStarted = runner.frames.filter(f => f.type === 'turn' && f.state === 'started').length
  const results = runner.frames.filter(f => f.type === 'outcome').length
  const sentAt = ((): number => {
    const sender = receiver === 'main' ? 'sub' : 'main'
    const after = seen.find(r => r.who === sender && r.results.some(x => x.startsWith('{"ok":true') || x.includes(POSTED_TO_SEAT) || x.includes('resumed in the background with your message')))
    return after?.atMs ?? Number.NaN
  })()
  console.log(`  timeline: ${timeline(runner.frames, t0)}`)
  console.log(`  requests: ${seen.map(r => `${r.n}:${r.who}${r.step}@${((r.atMs - t0) / 1000).toFixed(2)}s`).join(' ')} · agent ${agentId}`)
  console.log(`  send result: ${JSON.stringify(sends[0]?.slice(0, 220) ?? null)}`)
  if (first !== undefined) console.log(`  carried by request ${first.n} (${first.who} step ${first.step}, ${Math.round(first.atMs - sentAt)} ms after the send's receipt): ${JSON.stringify(carriedTexts(first)[0]?.slice(0, 200))}`)

  const onBoard = name !== 'main-to-sub-ended'
  const delivered = sends.some(x => x.startsWith('{"ok":true') || x.includes(POSTED_TO_SEAT) || x.includes('resumed in the background with your message'))
  tally.check(`${name} L1 the sender's receipt accepts the message for the live boundary or the next turn`, delivered && !sends.some(x => x.includes('No such tool')), JSON.stringify(sends.map(x => x.slice(0, 120))))
  if (onBoard) tally.check(`${name} L2 the receiver read the post in a board packet that names its author`, first !== undefined && carriedTexts(first).some(t => t.includes(PACKET) && t.includes(receiver === 'main' ? `[${SUB_NAME}]` : '[main]')), first === undefined ? 'no request of the receiver carries the words' : JSON.stringify(carriedTexts(first)[0]?.slice(0, 300)))
  else tally.check(`${name} L2 the receiver read the message as a task notification whose status is message, naming the sender`, first !== undefined && carriedTexts(first).some(t => t.includes(MESSAGE_STATUS) && t.includes(FROM_MAIN)), first === undefined ? 'no request of the receiver carries the words' : JSON.stringify(carriedTexts(first)[0]?.slice(0, 300)))
  switch (name) {
    case 'sub-to-main-midturn':
      tally.check(`${name} L3 the main agent read it inside its running turn, at the boundary after the held command — the request of the launch turn right after the command's result`, first !== undefined && first.ask.trim() === MAIN_ASK && first.step === 2 && carriedTexts(first).some(t => t.includes(PACKET)), `carrying ask ${JSON.stringify(first?.ask.slice(0, 40))} step ${first?.step}`)
      tally.check(`${name} L4 one turn: the message rode the live turn, no turn of its own`, turnsStarted === 1 && results === 1, `turn_started ${turnsStarted} · results ${results}`)
      break
    case 'sub-to-main-idle': {
      const foldStart = runner.frames.filter(f => f.type === 'turn' && f.state === 'started')[1]?.atMs ?? Number.NaN
      tally.check(`${name} L3 the idle main agent started a turn for the message, and that turn carried the message alone — the completion came in a turn of its own (three turn edges: the launch, the message, the completion; the results collapse while the agent runs)`, first !== undefined && carriedTexts(first).some(t => t.includes(PACKET)) && !first.allTexts.some(t => t.includes('<status>completed</status>')) && turnsStarted === 3 && results >= 1, `carrying ask ${JSON.stringify(first?.ask.slice(0, 60))} · turns started ${turnsStarted} · outcomes ${results}`)
      tally.check(`${name} L4 the message's turn began within the settle window of the send, not at the sub-agent's end`, Number.isFinite(foldStart) && Number.isFinite(sentAt) && foldStart - sentAt < POLL_INTERVAL_MS + 2_000, `turn − send ${Math.round(foldStart - sentAt)} ms · window ${POLL_INTERVAL_MS} ms`)
      break
    }
    case 'main-to-sub-midturn':
      tally.check(`${name} L3 the sub-agent read it inside its running turn, at the boundary after its held command, and its run was not restarted`, first !== undefined && first.step === 1 && seen.filter(r => r.who === 'sub' && r.step === 0).length === 1, `carrying step ${first?.step} · sub runs ${seen.filter(r => r.who === 'sub' && r.step === 0).length}`)
      tally.check(`${name} L4 the packet opens with the board's rule and holds the lead's ask as written`, first !== undefined && carriedTexts(first).some(t => t.includes('Posts marked authorRole "owner" are the operator') && t.includes(`[main] [ask]: ${TO_SUB}`)), JSON.stringify(first === undefined ? null : carriedTexts(first)[0]?.slice(0, 200)))
      break
    case 'main-to-sub-ended':
      tally.check(`${name} L3 the ended sub-agent was resumed with the message as its next user text, in the notice's shape`, first !== undefined && first.step === 0 && first.ask.includes(MESSAGE_STATUS) && first.ask.includes(TO_SUB) && sends.some(x => x.includes('resumed in the background with your message')), `carrying step ${first?.step} ask ${JSON.stringify(first?.ask.slice(0, 80))}`)
      break
  }
  const messageFrameAt = messageFrames[0]?.atMs ?? Number.NaN
  const closingAt = runner.frames.find(f => f.type === 'text' && f.parent_call_id === undefined && JSON.stringify(f).includes(MAIN_DONE))?.atMs ?? Number.NaN
  const beforeClose = name === 'sub-to-main-midturn' || name === 'main-to-sub-midturn' ? Number.isFinite(closingAt) && messageFrameAt < closingAt : true
  const spoken = String((messageFrames[0] as { summary?: unknown } | undefined)?.summary ?? '')
  tally.check(`${name} L5 the runner spoke exactly one task row for the message: the agent's id, no status word, the sender in its summary${name.endsWith('midturn') ? ', on the wire before the turn\'s closing words' : ''}`, messageFrames.length === 1 && (receiver === 'main' ? /^Crewmate ".+" sent a message$/.test(spoken) : spoken === FROM_MAIN) && beforeClose, `message frames ${messageFrames.length}: ${JSON.stringify(messageFrames.map(f => [f.task_id, f.status ?? 'no status', String(f.summary).slice(0, 50)]))} · completion frames ${completionFrames.length} (speakBoardMessageFrames in src/engine/tasks/local-agent/crewmateTask.tsx speaks it where getSwarmAttachments in src/engine/attachments/queuedCommands.ts hands the packet over)`)
  if (onBoard) tally.check(`${name} L6 the post is on the board once: the sender's own, naming the receiver`, posts.length === 1 && posts[0]!.author === (receiver === 'main' ? SUB_NAME : 'main') && posts[0]!.mentions.includes(receiver === 'main' ? 'main' : String(agentId)), JSON.stringify(posts))
  if (tally.failed() === 0) rmSync(runHome, { recursive: true, force: true })
  else console.log(`  world kept: ${runHome}\n  stderr tail: ${runner.stderr().slice(-500)}`)
}

const only = process.argv.includes('--world') ? process.argv[process.argv.indexOf('--world') + 1] : undefined
for (const name of ['sub-to-main-midturn', 'sub-to-main-idle', 'main-to-sub-midturn', 'main-to-sub-ended'] as World[]) {
  if (only !== undefined && only !== name) continue
  await world(name)
}
tally.finish()
