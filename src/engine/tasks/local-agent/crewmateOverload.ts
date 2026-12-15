import { pauseCountdownWords } from './crewmatePause.js'

const OVERLOAD_PROBE_FIRST_MS = 30_000
const OVERLOAD_PROBE_EARLY_MS = 60_000
const OVERLOAD_PROBE_EARLY_WINDOW_MS = 10 * 60_000
const OVERLOAD_PROBE_LATE_MS = 5 * 60_000
const OVERLOAD_PROBE_WINDOW_MS = 60 * 60_000
const OVERLOAD_PROBE_REQUEST_MS = 30_000

export interface OverloadEpisode {
  readonly openedAtMs: number
  readonly untilMs: number
  deaths: number
  probes: number
}

export function openOverloadEpisode(nowMs: number): OverloadEpisode {
  return { openedAtMs: nowMs, untilMs: nowMs + OVERLOAD_PROBE_WINDOW_MS, deaths: 0, probes: 0 }
}

export function noteOverloadDeath(episode: OverloadEpisode): { first: boolean; deaths: number } {
  episode.deaths += 1
  return { first: episode.deaths === 1, deaths: episode.deaths }
}

export function overloadDeathNotifies(episode: OverloadEpisode): boolean {
  return episode.deaths === 1
}

export function nextOverloadProbeDelayMs(episode: OverloadEpisode, nowMs: number, afterDeath: boolean): number | null {
  const left = episode.untilMs - nowMs
  if (left <= 0) return null
  const elapsed = nowMs - episode.openedAtMs
  const cadence = afterDeath ? OVERLOAD_PROBE_FIRST_MS : elapsed < OVERLOAD_PROBE_EARLY_WINDOW_MS ? OVERLOAD_PROBE_EARLY_MS : OVERLOAD_PROBE_LATE_MS
  return Math.min(left, cadence)
}

export function overloadProbeRequestMs(): number {
  return OVERLOAD_PROBE_REQUEST_MS
}

const OVERLOADED_MARKER = '"type":"overloaded_error"'

export function isOverloadAnswerText(text: string): boolean {
  return text.includes(OVERLOADED_MARKER) || /^API Error: 529\b/.test(text) || /API overload errors \(529\)/.test(text) || /\(HTTP 529, overloaded\)/.test(text)
}

function overloadProbeWindowWords(): string {
  return pauseCountdownWords(OVERLOAD_PROBE_WINDOW_MS)
}

function overloadStatusWords(status: number | null): string {
  return status === null ? '' : ` (HTTP ${status})`
}

export function overloadPauseWords(who: string, status: number | null = 529): string {
  return `${who} is overloaded${overloadStatusWords(status)} — Mercury probes it for up to ${overloadProbeWindowWords()} and resumes the crewmate when it answers`
}

export function overloadNoticeWords(description: string, who: string, status: number | null = 529): string {
  return `Crewmate "${description}" paused — ${who} is overloaded${overloadStatusWords(status)}; its work so far is kept and rides below; Mercury probes the provider for up to ${overloadProbeWindowWords()} and resumes the crewmate by itself when it answers — a message resumes it sooner; the crew view stops it`
}

export const CREWMATE_OVERLOAD_RESUME_NOTE =
  'The provider is answering again and you were resumed by yourself after it was overloaded and paused you. Continue from where your transcript ends — the work before the pause stands; do not redo it.'
