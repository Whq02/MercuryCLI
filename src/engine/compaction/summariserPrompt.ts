import type { FoldMetadata } from '../message-shapes/message.js'
import { otherToolsLine, type TurnReceiptCounts } from '../../screen/cockpit/turnReceipt.js'
import { shellDirectoryLeftByCd } from '../../platform/files/cwd.js'
import { historyPartDir } from '../../sessions/transcripts/historyParts.js'
import { plural } from '../../platform/text/strings.js'

const NO_TOOLS_PREAMBLE = `Reply with prose only — no tool calls of any kind. Do not invoke Read, Bash, Grep, Glob, Edit, Write, Crewmate, or any other tool: tool calls are refused, and with only one turn a refused call fails this summarisation. Everything needed is in the conversation below.`

export const NO_TOOLS_TRAILER = `Remember: prose only, no tool calls. Produce the summary now.`

type SummaryScope = 'whole' | 'prefix'

type SummarySection = { title: string; holds: string; scope?: SummaryScope }

const SUMMARY_SECTIONS: readonly SummarySection[] = [
  { title: 'Operator Intent', holds: `what the operator wants now: goal, scope, constraints, decisions made.` },
  { title: 'Technical Ground', holds: `stack, patterns and facts in play that the files do not state.` },
  { title: 'Files and Code Touched', holds: `path, what changed or was learned there, why it matters. No code: the file is on disk.` },
  { title: 'Corrections in Force', holds: `what is true now because of a correction: the fact or rule that stands, not the miss.` },
  { title: 'Problems Worked', holds: `solved: cause and fix. Unsolved: what is ruled out and what is left to try.` },
  { title: 'Open Work', holds: `every ask not yet done, the operator's and the lead's, with its scope words. An ask stays here until it is done.` },
  { title: 'Where Work Stands', holds: `what was in hand at the cut: file, symbol, step.`, scope: 'whole' },
  { title: 'Next Move (optional)', holds: `the next step in line with the operator's newest ask and the task in flight; nothing tangential, nothing already done.`, scope: 'whole' },
  { title: 'Delivered This Stretch', holds: `what was finished by the end of this prefix.`, scope: 'prefix' },
  { title: 'Context to Carry', holds: `decisions and state the later messages lean on.`, scope: 'prefix' },
  { title: 'Agents in flight', holds: `every agent still running or owed a result at the turnover — crewmates, background shells — with the name or id a message reaches it by (its CrewBoard address), what it was asked, and what is owed back (a result not yet retrieved, a notification pending). A running agent is never re-spawned; a pending result is collected, not re-derived. Write "none" when nothing runs.` },
]

export const SUMMARY_SECTION_TITLES: ReadonlyArray<string> = SUMMARY_SECTIONS.map(section => section.title)

const SUMMARY_MAX_WORDS = 1_200
const SUMMARY_MAX_BULLETS = 8
const SUMMARY_BULLET_WORDS = 20

const SUMMARY_RULES = `Rules for every section:
- Style: one-line bullets, caveman: nouns, verbs, numbers, paths. No articles, no filler, no pleasantries.
- Size: at most ${SUMMARY_MAX_BULLETS} bullets a section, about ${SUMMARY_BULLET_WORDS} words a bullet, about ${SUMMARY_MAX_WORDS.toLocaleString('en-US')} words in all. The summary rides in every request from here on and the transcript on disk keeps the rest. An open ask or an agent in flight is never cut for size.
- Newest stands: where two statements disagree, write the newest and drop the stale one, with no history of the change. An earlier summary at the head of the conversation is brought up to date, not quoted.
- Leave out whatever the instruction files (MERCURY.md, MERCURY.local.md, AGENTS.md), skills, the system prompt and hook rules say: they load again after the turnover.
- Keep exact: ids, paths, numbers, model names, quoted words, and every word that sets scope or negates ("not", "only", "all", "never", "first").
- The operator's words are what the operator typed. Monitor lines, background-task notices, hook output and board posts are machine traffic: never quoted as the operator's. A board post from the owner or the lead that asks for work or rules on it still stands: keep it as an ask or a rule in force, named by its sender.
- No blame, no apology, no list of misses.`

function sectionsFor(scope: SummaryScope): SummarySection[] {
  return SUMMARY_SECTIONS.filter(section => section.scope === undefined || section.scope === scope)
}

function sectionBrief(scope: SummaryScope): string {
  const sections = sectionsFor(scope)
  const asked = sections.map((section, index) => `${index + 1}. ${section.title}: ${section.holds}`)
  const shape = sections.map((section, index) => `${index + 1}. ${section.title}:\n   [...]`)
  return `Your summary holds these ${sections.length} numbered sections:\n${asked.join('\n')}\n\n${SUMMARY_RULES}\n\nOutput format:\n<summary>\n${shape.join('\n')}\n</summary>`
}

export function summarySkeleton(): string {
  return sectionsFor('whole').map((section, index) => `${index + 1}. ${section.title}:`).join('\n')
}

const EXTRA_INSTRUCTIONS_NOTE = `Follow any summarisation instructions present in context (such as MERCURY.md rules or operator notes).`

const FULL_BRIEF = `Write the running record of this conversation: what the next stretch needs to carry the work on, and nothing it can read again.

${sectionBrief('whole')}

${EXTRA_INSTRUCTIONS_NOTE}`

const CAPSULE_STEERING = `A machine-generated continuation record accompanies your summary and already carries factual inventories (objective, deliverable states, changed files, failed attempts, verification state, next action), so repeating them is wasted effort. Spend your budget on what only you know: binding operator constraints/decisions, why discarded approaches were ruled out, non-obvious context for the active approach, and file/symbol pointers to re-read. Keep verbatim fragments only where they carry weight and cannot be recovered from the repository.`

function withCustomInstructions(body: string, customInstructions: string | undefined): string {
  const instructions = customInstructions?.trim()
  if (instructions === undefined || instructions === '') return body
  return `${body}\n\n## Additional instructions\n${instructions}`
}

export function getFoldPrompt(
  customInstructions?: string,
  opts?: { runCapsulePresent?: boolean },
): string {
  const parts = [NO_TOOLS_PREAMBLE, FULL_BRIEF]
  if (opts?.runCapsulePresent === true) parts.push(CAPSULE_STEERING)
  return `${withCustomInstructions(parts.join('\n\n'), customInstructions)}\n\n${NO_TOOLS_TRAILER}`
}

const FROM_TEMPLATE = `Summarise ONLY the recent portion of this conversation — the messages after the retained earlier context. The earlier messages are being kept intact and need no summary.

${sectionBrief('whole')}

${EXTRA_INSTRUCTIONS_NOTE}`

const UP_TO_TEMPLATE = `Summarise this prefix of the conversation: your summary will sit at the start of a continuing session ahead of newer unseen messages, so keep everything needed to continue seamlessly alongside them.

${sectionBrief('prefix')}

${EXTRA_INSTRUCTIONS_NOTE}`

export function getPartialFoldPrompt(
  customInstructions?: string,
  direction: 'from' | 'up_to' = 'from',
): string {
  const parts = [
    NO_TOOLS_PREAMBLE,
    direction === 'from' ? FROM_TEMPLATE : UP_TO_TEMPLATE,
  ]
  return `${withCustomInstructions(parts.join('\n\n'), customInstructions)}\n\n${NO_TOOLS_TRAILER}`
}

export const NEWEST_MESSAGE_HAS_THE_FLOOR =
  `The operator's newest message follows below, after the preserved messages: it was sent after everything above and it has the floor. Answer it first and in full; carry the task in flight on only afterwards, and only if that message does not change it. No acknowledgement of the summary, no recap of what was happening.`

const TURNOVER_INTRO = `The context window turned over; this session carries on from an earlier stretch of the same conversation. The summary below holds the earlier portion.`

const SUMMARY_STYLE_NOTE = `The summary is terse by design. That style is the summary's alone: write to the operator in normal prose.`

const PRESERVED_TURNS = `The most recent messages of the conversation are preserved verbatim after this summary.`

const DIRECT_RESUMPTION = `Pick the work up exactly where it stopped, with no questions back to the operator. Resume directly — no acknowledgement of the summary, no recap of what was happening, no "I'll continue" preface. Carry the last task on as if the break never happened.`

function cleanedSummary(summary: string): string {
  const withoutAnalysis = summary.replace(/<analysis>[\s\S]*?<\/analysis>/, '')
  const block = /<summary>([\s\S]*?)<\/summary>/.exec(withoutAnalysis)
  const framed = block === null ? withoutAnalysis : withoutAnalysis.replace(block[0], () => `Summary:\n${block[1]!.trim()}`)
  return framed.replace(/\n{3,}/g, '\n\n').trim()
}

export function getFoldUserSummaryMessage(
  summary: string,
  suppressFollowUpQuestions?: boolean,
  transcriptPath?: string,
  recentMessagesPreserved?: boolean,
  newestMessageFollows?: boolean,
): string {
  const parts = [TURNOVER_INTRO, cleanedSummary(summary), SUMMARY_STYLE_NOTE]
  if (transcriptPath !== undefined && transcriptPath !== '') {
    parts.push(`When a precise artifact from before the turnover matters — an exact snippet, an error text, something you wrote — the complete transcript is on disk: the parts before each turnover in ${historyPartDir(transcriptPath)}, the live part at ${transcriptPath}`)
  }
  const shellNote = shellDirectoryLeftByCd()
  if (shellNote !== null) parts.push(shellNote)
  if (recentMessagesPreserved === true) parts.push(PRESERVED_TURNS)
  if (newestMessageFollows === true) parts.push(NEWEST_MESSAGE_HAS_THE_FLOOR)
  else if (suppressFollowUpQuestions === true) parts.push(DIRECT_RESUMPTION)
  return parts.join('\n\n')
}

const FOLDED_WORK_MAX_FILES = 24
const FOLDED_WORK_MAX_TOOLS = 12
const FOLDED_WORK_MAX_RECEIPTS = 8

function receiptWords(c: TurnReceiptCounts): string {
  const parts: string[] = []
  const delta = `${c.adds > 0 ? ` +${c.adds}` : ''}${c.dels > 0 ? ` −${c.dels}` : ''}`
  if (c.scratchpadEdits > 0) parts.push(`${c.scratchpadEdits} scratchpad ${plural(c.scratchpadEdits, 'edit')}${c.fileEdits === 0 ? delta : ''}`)
  if (c.fileEdits > 0) parts.push(`${c.fileEdits} file ${plural(c.fileEdits, 'edit')}${delta}`)
  if (c.reads > 0) parts.push(`${c.reads} ${plural(c.reads, 'read')}`)
  if (c.searches > 0) parts.push(`${c.searches} ${plural(c.searches, 'search', 'searches')}`)
  if (c.fetches > 0) parts.push(`${c.fetches} ${plural(c.fetches, 'fetch', 'fetches')}`)
  if (c.commands > 0) parts.push(`${c.commands} shell ${plural(c.commands, 'command')}`)
  if (c.browser > 0) parts.push(`${c.browser} browser ${plural(c.browser, 'action')}`)
  if (c.agents > 0) parts.push(`${c.agents} ${plural(c.agents, 'crewmate')}`)
  const others = otherToolsLine(c)
  if (others !== null) parts.push(others)
  return parts.join(' · ')
}

export function renderFoldedWork(work: FoldMetadata['work'] | undefined): string | null {
  if (work === undefined) return null
  const { recap, receipts } = work
  const tools = [...recap.toolCounts].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  if (recap.turns === 0 && tools.length === 0 && recap.files.length === 0 && receipts.length === 0) return null
  const lines: string[] = ['## Folded work (deterministic — from the fold\'s receipts, not summarized)']
  const toolWords = tools.length === 0 ? 'none' : tools.slice(0, FOLDED_WORK_MAX_TOOLS).map(([name, n]) => `${name}×${n}`).join(', ') + (tools.length > FOLDED_WORK_MAX_TOOLS ? ` …+${tools.length - FOLDED_WORK_MAX_TOOLS} more` : '')
  lines.push(`Operator turns folded: ${recap.turns} · tool calls: ${toolWords} · failed tool calls: ${recap.toolFailures}`)
  for (const receipt of receipts.slice(0, FOLDED_WORK_MAX_RECEIPTS)) {
    const words = receiptWords(receipt.counts)
    if (words !== '') lines.push(`Folded part of a turn that continues below: ${words}`)
  }
  if (recap.files.length > 0) {
    const shown = recap.files.slice(0, FOLDED_WORK_MAX_FILES)
    lines.push(`Files the folded tools touched (re-READ on demand — contents not carried): ${shown.join(', ')}${recap.files.length > shown.length ? ` …+${recap.files.length - shown.length} more` : ''}`)
  }
  return lines.join('\n')
}
