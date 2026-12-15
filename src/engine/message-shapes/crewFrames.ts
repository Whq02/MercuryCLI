import { CHANNEL_TAG, CREWMATE_MESSAGE_TAG, MESSAGE_TAG, OUTPUT_FILE_TAG, STATUS_TAG, STRUCTURED_TAG, SUMMARY_TAG, TASK_ID_TAG, TASK_NOTIFICATION_TAG, TOOL_USE_ID_TAG } from './messageTags.js'

export const CREW_FRAMES = {
  heads: { event: 'crew-board-event:', owner: '[owner]' },
  tags: {
    board: 'crew-board', reminder: 'system-reminder', envelope: 'envelope', result: 'result',
    task: TASK_NOTIFICATION_TAG, id: TASK_ID_TAG, tool: TOOL_USE_ID_TAG, file: OUTPUT_FILE_TAG, status: STATUS_TAG, summary: SUMMARY_TAG, structured: STRUCTURED_TAG,
    message: MESSAGE_TAG, crewmate: CREWMATE_MESSAGE_TAG, channel: CHANNEL_TAG,
    usage: 'usage', tokens: 'total_tokens', tools: 'tool_uses', duration: 'duration_ms', lastCalls: 'last_tool_calls',
    worktree: 'worktree', path: 'worktreePath', branch: 'worktreeBranch', head: 'worktreeHead', state: 'worktreeState',
  },
  records: ['changed_symbols', 'test_results', 'diagnostics', 'lease_handoff', 'merge_verdict', 'cited_source'],
} as const

const GAP = '[\\s\\u200b-\\u200d\\u2060\\ufeff]+'
const RECORD_HEAD = new RegExp(`\\[(${CREW_FRAMES.records.join('|')})${GAP}observed\\b`, 'gi')
const LEGEND_WORDS = new RegExp(`\\brecords${GAP}mercury${GAP}observed\\b`, 'gi')
const INVISIBLE = '[\\p{Cf}\\p{Default_Ignorable_Code_Point}]'
const spelled = (name: string): string => [...name].map(char => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(`${INVISIBLE}*`)
const HEAD = new RegExp(`(?<!\\(prose\\) )(?:${Object.values(CREW_FRAMES.heads).map(spelled).join('|')})`, 'giu')
const TAG = new RegExp(`<(${INVISIBLE}*)(/?)(${INVISIBLE}*)(${Object.values(CREW_FRAMES.tags).map(spelled).join('|')})(?=[\\s/>]|${INVISIBLE}|$)`, 'giu')

export function withoutRecordHeads(prose: string): string {
  return prose.replace(RECORD_HEAD, '[$1 (prose) observed').replace(LEGEND_WORDS, 'records (prose) Mercury observed')
}

export function proseForCaller(prose: string): string {
  return withoutRecordHeads(prose).replace(HEAD, '(prose) $&').replace(TAG, '<$1$2$3(prose) $4')
}

export function crewFrameJson(value: unknown): string {
  return JSON.stringify(value).replace(HEAD, head => `\\u${head.charCodeAt(0).toString(16).padStart(4, '0')}${head.slice(1)}`).replace(TAG, (_, before: string, slash: string, after: string, tag: string) => slash ? `<${before}\\/${after}${tag}` : `\\u003c${before}${after}${tag}`)
}

export function crewElement(tag: (typeof CREW_FRAMES.tags)[keyof typeof CREW_FRAMES.tags], body: string | number): string {
  return `<${tag}>${body}</${tag}>`
}
