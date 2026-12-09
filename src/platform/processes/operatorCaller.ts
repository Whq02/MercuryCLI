import { recordedSessionStarts } from '../../sessions/transcripts/concurrentSessions.js'
import { execFileNoThrow } from './execFileNoThrow.js'
import { getAncestorPidsAsync } from './processLiveness.js'

const ANCESTOR_DEPTH = 64
const READ_TIMEOUT_MS = 3000
const START_CLOCK_SLACK_MS = 2000

type Forebear = { pid: number; startedAt: number | null }

export function toolShellStamped(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MERCURY === '1' || env.AGENT === '1' || env.AI_AGENT === 'mercury' || env.MERCURY_HOOK_EVENT !== undefined
}

function secondsOf(elapsed: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(elapsed)
  if (match === null) return null
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)
}

async function forebears(): Promise<Forebear[] | null> {
  if (process.platform === 'win32') return (await getAncestorPidsAsync(process.pid, ANCESTOR_DEPTH)).map(pid => ({ pid, startedAt: null }))
  const listed = await execFileNoThrow('ps', ['-A', '-o', 'pid=,ppid=,etime='], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
  if (listed.code !== 0) return null
  const now = Date.now()
  const table = new Map<number, { ppid: number; startedAt: number | null }>()
  for (const line of listed.stdout.split('\n')) {
    const [pid, ppid, elapsed] = line.trim().split(/\s+/)
    const seconds = secondsOf(elapsed ?? '')
    table.set(Number(pid), { ppid: Number(ppid), startedAt: seconds === null ? null : now - seconds * 1000 })
  }
  const chain: Forebear[] = []
  for (let pid = table.get(process.pid)?.ppid; pid !== undefined && pid > 1 && chain.length < ANCESTOR_DEPTH && !chain.some(seen => seen.pid === pid); pid = table.get(pid)?.ppid) {
    chain.push({ pid, startedAt: table.get(pid)?.startedAt ?? null })
  }
  return chain
}

async function insideMercury(): Promise<string | null> {
  if (toolShellStamped()) return 'it runs in a Mercury tool shell or hook'
  const chain = await forebears()
  if (chain === null) return 'the processes that started it could not be read, so it cannot be told apart from a Mercury session'
  const sessions = recordedSessionStarts()
  const session = chain.find(({ pid, startedAt }) => {
    const recorded = sessions.get(pid)
    return recorded !== undefined && (startedAt === null || startedAt <= recorded + START_CLOCK_SLACK_MS)
  })
  if (session !== undefined) return `it runs under Mercury session ${session.pid}`
  const { helperPidsOfHome } = await import('../../daemon/control/status.js')
  const helpers = new Set(await helperPidsOfHome())
  const helper = chain.find(({ pid }) => helpers.has(pid))
  return helper === undefined ? null : `it runs under Mercury's background service ${helper.pid}`
}

let verdict: Promise<string | null> | undefined
let settled: { inside: string | null } | undefined

export function callerInsideMercury(): Promise<string | null> {
  verdict ??= insideMercury().then(inside => {
    settled = { inside }
    return inside
  })
  return verdict
}

export function settledCallerInsideMercury(): { inside: string | null } | undefined {
  return settled
}
