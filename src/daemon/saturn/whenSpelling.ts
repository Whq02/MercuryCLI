import { cronHasCalendarDate, nextLocalInstant, parseCronExpression, unevenStepWords } from './cron.js'
import { SATURN_SPELLING_CAP, type SaturnWhenV1 } from './saturn.js'

type WhenSpellingCompile =
  | { ok: true; when: SaturnWhenV1 }
  | { ok: false; reason: string }

export const WHEN_SPELLING_EXAMPLES: readonly string[] = [
  '6am',
  '18:30',
  'tomorrow 07:30',
  'in 20m',
  'every 5 minutes',
  'every hour at :07',
  'every day 09:00',
  'weekdays 9am',
  'every mon,fri 17:00',
  '0 9 * * 1-5',
]

const FORMS_LINE =
  "a time ('6am', '18:30'), 'tomorrow <time>', 'in <n>m/h/d', 'every <n> minutes', 'hourly', 'every day <time>', 'weekdays <time>', 'every mon,fri <time>', or a 5-field cron"

const DAY_NUMBERS: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
}

function parseTimeOfDay(raw: string): { hour: number; minute: number } | null {
  const s = raw.trim().toLowerCase()
  if (s === 'noon') return { hour: 12, minute: 0 }
  if (s === 'midnight') return { hour: 0, minute: 0 }
  const ampm = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/.exec(s)
  if (ampm) {
    const h = Number(ampm[1])
    if (h < 1 || h > 12) return null
    const minute = ampm[2] !== undefined ? Number(ampm[2]) : 0
    const hour = ampm[3] === 'pm' ? (h === 12 ? 12 : h + 12) : h === 12 ? 0 : h
    return { hour, minute }
  }
  const h24 = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s)
  if (h24) return { hour: Number(h24[1]), minute: Number(h24[2]) }
  return null
}

function nextLocalOccurrence(spelling: string, fromMs: number, hour: number, minute: number, dayOffset: 0 | 1): WhenSpellingCompile {
  const base = new Date(fromMs)
  const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, minute, 0, 0)
  const at = nextLocalInstant(candidate, fromMs + 1)
  const skipped = candidate.getHours() !== hour || candidate.getMinutes() !== minute
  if (dayOffset === 0 && (at <= fromMs || (skipped && hour * 60 + minute < base.getHours() * 60 + base.getMinutes()))) {
    return nextLocalOccurrence(spelling, fromMs, hour, minute, 1)
  }
  if (skipped) return no(`'${spelling}' does not exist in ${Intl.DateTimeFormat().resolvedOptions().timeZone}: the clocks skip that time that night. Pass a time outside the skipped hour, or 'in 20m'.`)
  return ok({ kind: 'at', atMs: at, spelling })
}

function ok(when: SaturnWhenV1): WhenSpellingCompile {
  return { ok: true, when }
}
function no(reason: string): WhenSpellingCompile {
  return { ok: false, reason }
}
function every(cron: string, spelling: string): WhenSpellingCompile {
  if (parseCronExpression(cron) === null) return no(`'${spelling}' compiled to an expression the cron parser refuses ('${cron}')`)
  return ok({ kind: 'every', cron, spelling })
}

function parseDelayMs(s: string): number | null {
  if (s === 'a minute' || s === 'one minute') return 60_000
  if (s === 'an hour' || s === 'one hour') return 3_600_000
  if (s === 'a day' || s === 'one day') return 86_400_000
  const m = /^(\d{1,5})\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/.exec(s)
  if (!m) return null
  const n = Number(m[1])
  if (n === 0) return null
  const unit = m[2]![0]
  return unit === 's' ? n * 1000 : unit === 'm' ? n * 60_000 : unit === 'h' ? n * 3_600_000 : n * 86_400_000
}

function timeOfClause(clause: string): { hour: number; minute: number } | null {
  return parseTimeOfDay(clause.replace(/^at\s+/, ''))
}

export function compileWhenSpelling(raw: string, nowMs: number): WhenSpellingCompile {
  const spelling = raw.trim()
  if (spelling.length === 0) return no(`say when — ${FORMS_LINE}`)
  if (spelling.length > SATURN_SPELLING_CAP) {
    return no(`a schedule spelling stays under ${SATURN_SPELLING_CAP} characters`)
  }
  if (/[\x00-\x1f\x7f]/.test(spelling)) return no('a schedule spelling is one plain line')
  const s = spelling.toLowerCase().replace(/\s+/g, ' ')

  const fields = parseCronExpression(spelling)
  if (fields !== null) {
    if (!cronHasCalendarDate(fields)) return no(`'${spelling}' matches no calendar date — check the day and month`)
    return ok({ kind: 'every', cron: spelling.replace(/\s+/g, ' '), spelling })
  }

  const inArm = /^in (.+)$/.exec(s)
  if (inArm) {
    const delay = parseDelayMs(inArm[1]!)
    if (delay === null) return no(`'in ${inArm[1]!}' is not a delay — 'in 20m', 'in 2h', 'in a minute'`)
    return ok({ kind: 'at', atMs: nowMs + delay, spelling })
  }

  const tomorrowArm = /^tomorrow(?: (.+))?$/.exec(s)
  if (tomorrowArm) {
    const clause = tomorrowArm[1]
    const time = clause === undefined || clause === 'morning' ? { hour: 9, minute: 0 } : timeOfClause(clause)
    if (clause !== undefined && clause !== 'morning' && time === null) {
      return no(`'${clause}' is not a time — 'tomorrow 07:30', 'tomorrow 6am', 'tomorrow morning'`)
    }
    return nextLocalOccurrence(spelling, nowMs, time!.hour, time!.minute, 1)
  }

  if (s === 'hourly' || s === 'every hour') return every('0 * * * *', spelling)
  if (s === 'every minute') return every('* * * * *', spelling)
  const hourAt = /^every hour at :?([0-5]?\d)$/.exec(s)
  if (hourAt) return every(`${Number(hourAt[1])} * * * *`, spelling)
  const everyN = /^every (\d{1,2}) ?(m|min|mins|minutes?|h|hr|hrs|hours?)$/.exec(s)
  if (everyN) {
    const n = Number(everyN[1])
    const hours = everyN[2]![0] === 'h'
    if (n === 0) return no(`'${spelling}' names a zero interval`)
    if (hours && n > 23) return no(`'every ${n} hours' does not fit a day — use 'every 12 hours' or a time like 'daily 9am'`)
    if (!hours && n > 59) return no(`'every ${n} minutes' does not fit an hour — use 'hourly' or a wider interval`)
    if (n === 1) return every(hours ? '0 * * * *' : '* * * * *', spelling)
    const cron = hours ? `0 */${n} * * *` : `*/${n} * * * *`
    const uneven = unevenStepWords(cron)
    if (uneven) {
      const size = hours ? 24 : 60
      const divisors = Array.from({ length: size - 1 }, (_, i) => i + 1).filter(step => size % step === 0)
      return no(`${n} does not divide ${hours ? 'a day' : 'an hour'} evenly. '${cron}': ${uneven}. For equal intervals choose ${divisors.join(', ')} ${hours ? 'hours' : 'minutes'}.`)
    }
    return every(cron, spelling)
  }
  const dailyArm = /^(?:every day|daily)(?: (.+))?$/.exec(s)
  if (dailyArm) {
    if (dailyArm[1] === undefined) return no(`say the time too — 'every day 09:00', 'daily 6pm'`)
    const time = timeOfClause(dailyArm[1])
    if (time === null) return no(`'${dailyArm[1]}' is not a time — 'every day 09:00', 'daily 6pm'`)
    return every(`${time.minute} ${time.hour} * * *`, spelling)
  }
  const weekArm = /^(?:every )?(weekdays?|weekends?)(?: (.+))?$/.exec(s)
  if (weekArm) {
    const dow = weekArm[1]!.startsWith('weekday') ? '1-5' : '0,6'
    if (weekArm[2] === undefined) return no(`say the time too — 'weekdays 9am', 'weekends 10:00'`)
    const time = timeOfClause(weekArm[2])
    if (time === null) return no(`'${weekArm[2]}' is not a time — 'weekdays 9am', 'weekends 10:00'`)
    return every(`${time.minute} ${time.hour} * * ${dow}`, spelling)
  }
  const daysArm = /^every ([a-z, ]+?) (.+)$/.exec(s)
  if (daysArm) {
    const names = daysArm[1]!.split(',').map(d => d.trim()).filter(d => d.length > 0)
    const nums = names.map(d => DAY_NUMBERS[d])
    if (names.length > 0 && nums.every((n): n is number => n !== undefined)) {
      const time = timeOfClause(daysArm[2]!)
      if (time === null) return no(`'${daysArm[2]!}' is not a time — 'every monday 9am', 'every mon,fri 17:00'`)
      const dow = [...new Set(nums)].sort((a, b) => a - b).join(',')
      return every(`${time.minute} ${time.hour} * * ${dow}`, spelling)
    }
  }

  const time = timeOfClause(s)
  if (time !== null) return nextLocalOccurrence(spelling, nowMs, time.hour, time.minute, 0)

  return no(`'${spelling}' is not a schedule spelling — ${FORMS_LINE}`)
}
