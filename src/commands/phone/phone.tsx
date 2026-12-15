import { deliberateAnswerKey } from '../../permissions/cards/deliberateAnswerKey.js'
import * as React from 'react'
import { isProcessAlive } from '../../daemon/control/ownerWatch.js'
import type { PhoneDoorStateV1, PhoneReachLackV1 } from '../../daemon/control/protocol.js'
import { pairedPhonesIn, rememberedPhoneReach, type PairedPhone } from '../../daemon/phone-door/away/index.ts'
import { askTheDaemonOf, askTheDoorKeeper, type DoorAsk, type PortKeeper, stillOpenWords, whoKeepsThePort } from '../../daemon/phone-door/keeper.ts'
import { doorPortOf, listensAt, phoneSettings } from '../../daemon/phone-door/place.ts'
import { agreedOn, familyDoorFolder, familyWithoutThisHome, notOnTheListWords, OPENING_ELSEWHERE, readDoorRecord, underFamilyDoorLock, writeDoorRecord } from '../../daemon/phone-door/record.ts'
import { ensureOwnedDaemon } from '../../daemon/switchboard/ensureDaemon.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { currentProfileId } from '../../platform/profiles/profiles.js'
import { openBrowser } from '../../platform/host-os/browser.js'
import { Box, Text, useInput } from '../../screen/themedRenderer.js'
import { SessionMark } from '../../screen/widgets/assets.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import { useOpenEventGate } from '../../screen/widgets/useOpenEventGate.js'
import type { LocalJSXCommandCall } from '../catalogue/command.js'

const ANSWER_WITHIN_MS = 20_000
const CLOSED = 'The phone’s door is closed.'
const STAYS_UP = 'While the door is open and a phone is paired, Mercury’s daemon stays up after the last window closes.'
const THE_WORDS = '/phone on lets your phone reach Mercury and opens the set-up page · /phone off turns it off · /phone pair shows a new pairing code · /phone unpair removes a phone'
const NO_SUCH_WORD = `/phone alone says where things stand. ${THE_WORDS}.`
const NO_DAEMON = 'The phone’s door needs Mercury’s daemon, and it did not start: /health says why.'
const LEFT_OFF = 'Nothing was turned on: the phone’s door stays off.'
const AGAIN = 'then type /phone on again.'
const NOTHING_TURNED_ON = 'Nothing was turned on.'
const STANDS_UNREACHED = 'The phone’s door is on, but your phone cannot reach it right now.'
const ABOUT_TAILSCALE = 'Tailscale, the free app that links your phone and this computer privately,'
const GET_TAILSCALE = 'https://tailscale.com/download'
const MAGIC_DNS = 'https://login.tailscale.com/admin/dns'
const ASK_FIRST = Symbol('ask first')
const OLDER_DAEMON = 'Mercury’s daemon is still from the version before, which cannot let your phone reach Mercury: type /daemon restart to move it to this version, then /phone on again.'
const KEPT_BY_THE_VERSION_BEFORE = 'The phone’s door is open on this computer, kept by a Mercury daemon of the version before: it moves to this version when that daemon restarts.'
const BEFORE_THE_FAMILY = 'This profile’s Mercury daemon is from the version before: type /daemon restart to move it to this version, then /phone on again.'

const doorFolder = (): string => familyDoorFolder()
const asked = (what: DoorAsk) => askTheDoorKeeper(what, ANSWER_WITHIN_MS)

async function askTheDoor(what: DoorAsk, start = what.do !== 'close' && what.do !== 'state'): Promise<Awaited<ReturnType<typeof asked>>> {
  const reply = await asked(what)
  if (reply.ok || reply.code !== 'ENOCONN' || !start) return reply
  return (await ensureOwnedDaemon()) ? asked(what) : { ok: false, code: 'ENOCONN', error: NO_DAEMON }
}

const refusedSaying = (reply: { code: string; error: string }): string => (reply.code === 'EUNKNOWN' ? OLDER_DAEMON : reply.error)

function keptWords(keeper: PortKeeper, port: number): string | null {
  switch (keeper.by) {
    case 'the version before':
      return KEPT_BY_THE_VERSION_BEFORE
    case 'this version':
      return keeper.profile === currentProfileId() ? null : `The phone’s door is open on this computer, kept by profile ${keeper.profile}’s Mercury daemon: type /phone in a moment to see where it stands.`
    case 'a daemon of the family':
      return `The phone’s door is open on this computer, kept by profile ${keeper.profile}’s Mercury daemon, which did not answer: type /phone in a moment to see where it stands, and if it still does not answer, /daemon restart in a window of profile ${keeper.profile}.`
    case 'a program not named':
      return `Port ${port} on this computer is held by a program Mercury could not name, so the phone’s door could not open there: if it is not Mercury, end that program or set phone.port in your user settings, then type /phone on again.`
    case 'nobody':
    case 'another program':
      return null
  }
}

async function unansweredWords(): Promise<string | null> {
  const port = doorPortOf(readDoorRecord(doorFolder()))
  const keeper = await whoKeepsThePort(port)
  return keeper.by === 'a daemon of the family' ? keptWords(keeper, port) : null
}

async function keptElsewhereWords(): Promise<string | null> {
  const record = readDoorRecord(doorFolder())
  if (record?.on !== true || record.agreedAt === null || (record.host !== null && isProcessAlive(record.host.pid))) return null
  const port = doorPortOf(record)
  return keptWords(await whoKeepsThePort(port), port)
}

function closedWords(door: Extract<PhoneDoorStateV1, { state: 'closed' }>): string {
  const stopped = door.stopped ?? []
  const unanswered = door.unanswered ?? []
  const named = stopped.map(title => `“${title}”`).join(', ')
  const unknown = unanswered.map(title => `“${title}”`).join(', ')
  return [
    CLOSED,
    ...(stopped.length === 1 ? [`Stopped one chat that still had work running and no window open on its project: ${named}. What it had done is kept; open it to go on.`] : []),
    ...(stopped.length > 1 ? [`Stopped ${stopped.length} chats that still had work running and no window open on their projects: ${named}. What each had done is kept; open one to go on.`] : []),
    ...(unanswered.length === 1 ? [`Stopped one chat without knowing whether work was running in it, because its session did not answer in time: ${unknown}. What it had done is kept; open it to go on.`] : []),
    ...(unanswered.length > 1 ? [`Stopped ${unanswered.length} chats without knowing whether work was running in them, because their sessions did not answer in time: ${unknown}. What each had done is kept; open one to go on.`] : []),
    ...(door.heldElsewhere === undefined
      ? []
      : [`An earlier Mercury daemon of this home holds ${door.heldElsewhere === 1 ? 'one more chat' : `${door.heldElsewhere} more chats`} for the phone and lets ${door.heldElsewhere === 1 ? 'it' : 'them'} go within moments: one with work running is stopped, unless a window is open on its project.`]),
    ...(door.leftBehind ?? []),
  ].join('\n')
}

function lackWords(lack: PhoneReachLackV1, shown: boolean): string {
  switch (lack.lacks) {
    case 'consent':
      return shown
        ? `Tailscale asks you to allow this computer to share a private web address in your Tailscale network. The page is open in your browser: allow it there, ${AGAIN}`
        : `Tailscale asks you to allow this computer to share a private web address in your Tailscale network: open ${lack.link} to allow it, ${AGAIN}`
    case 'app':
      return `Your phone reaches Mercury through Tailscale, a free app that links your phone and this computer privately, and it is not on this computer. Get it at ${GET_TAILSCALE} for this computer and for your phone, sign in on both, ${AGAIN}`
    case 'running':
      return `${ABOUT_TAILSCALE} is not running on this computer. Open it and connect, ${AGAIN}`
    case 'sign-in':
      return `${ABOUT_TAILSCALE} is not signed in on this computer. Open it and sign in, ${AGAIN}`
    case 'approval':
      return `This computer is signed in to Tailscale and needs approval from a network administrator. Ask them to approve it, ${AGAIN}`
    case 'names':
      return `Tailscale is running, but it gives this computer no name your phone can reach. Turn on MagicDNS at ${MAGIC_DNS}, ${AGAIN}`
    case 'busy':
    case 'unpublished':
      return lack.why
  }
}

function codeWords(setUp: string): string {
  const now = Date.now()
  const opening = new URLSearchParams(new URL(setUp).hash.slice(1))
  const code = opening.get('pair') ?? ''
  const expires = Date.parse(opening.get('expires') ?? '')
  if (code === '' || Number.isNaN(expires)) return ''
  const minutes = Math.max(1, Math.round((expires - now) / 60_000))
  return `Pairing code: ${code.match(/.{1,4}/g)!.join(' ')} — it works once, for the next ${minutes === 1 ? 'minute' : `${minutes} minutes`}.`
}

async function setUpWords(setUp: string, opened: string): Promise<string> {
  const shown = await openBrowser(setUp)
  return [shown ? opened : `Open this link in a browser on this computer to pair a phone: ${setUp}`, codeWords(setUp)].filter(line => line !== '').join('\n')
}

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const phonesWords = (phones: readonly PairedPhone[]): string =>
  phones.length === 0 ? 'No phone is paired.' : `Paired: ${phones.map(phone => `${phone.name} (${phone.earlierBrowser ? 'earlier browser, ' : ''}since ${when(phone.pairedAt)})`).join('\n')}.`

const unremovedWords = (folder: string): string[] => {
  const pending = rememberedPhoneReach(folder)
  return pending ? [`Mercury could not confirm whether Tailscale removed ${pending}. Type /phone off again to remove it.`] : []
}

async function standing(): Promise<string> {
  const folder = doorFolder()
  const on = agreedOn(folder)
  const port = doorPortOf(readDoorRecord(folder))
  const keeper = await whoKeepsThePort(port)
  const stillOpen = on || keeper.by === 'this version' || keeper.by === 'another program' ? null : stillOpenWords(keeper, port)
  if (stillOpen !== null) return [stillOpen, ...unremovedWords(folder), phonesWords(pairedPhonesIn(folder)), `${THE_WORDS}.`].join('\n')
  const unanswered = on && keeper.by === 'a daemon of the family' ? keptWords(keeper, port) : null
  if (unanswered !== null) return [unanswered, phonesWords(pairedPhonesIn(folder)), `${THE_WORDS}.`].join('\n')
  const reply = await asked({ do: 'state', look: true })
  const older = reply.ok ? reply.door.oneSwitch !== true : reply.code === 'EUNKNOWN'
  const beforeTheFamily = reply.ok && !older && reply.door.family !== true
  const door = reply.ok && !older ? reply.door : undefined
  const where: string[] = []
  if (door?.state === 'open' && door.reach !== undefined) {
    where.push(`The phone’s door is on: Tailscale publishes ${door.reach}.`)
  } else if (door?.state === 'open' && door.unreachable !== undefined) {
    where.push(STANDS_UNREACHED, lackWords(door.unreachable, false))
  } else if (reply.ok && reply.door.state === 'open') {
    where.push('The phone’s door is open on this computer but has no Tailscale address, so no phone can reach it: type /phone on.')
  } else if (on && door?.state === 'closed') {
    const port = doorPortOf(readDoorRecord(folder))
    const keeper = await whoKeepsThePort(port)
    const remedy = keeper.by === 'nobody' ? 'wait a moment, then type /phone on if it has not opened.' : `port ${port} is in use. Wait a moment; if it stays in use, free the port or change phone.port in your user settings, then type /phone on.`
    where.push(keptWords(keeper, port) ?? `The phone’s door is on, but Mercury’s daemon could not open it: ${keeper.by === 'nobody' && door.unopenedWhy ? door.unopenedWhy : remedy}`)
  } else if (on && !reply.ok && !older) {
    where.push('The phone’s door is on, but Mercury’s daemon is not running, so no phone can reach it now; it opens again when the daemon starts.')
  } else {
    where.push('The phone’s door is off: no phone can reach Mercury.')
    if (!on && !older) where.push(...unremovedWords(folder))
  }
  return [...where, phonesWords(pairedPhonesIn(folder)), older ? OLDER_DAEMON : beforeTheFamily ? BEFORE_THE_FAMILY : `${THE_WORDS}.`].join('\n')
}

async function turnedOn(agreed: boolean): Promise<string | typeof ASK_FIRST> {
  if (!agreed && readDoorRecord(doorFolder())?.agreedAt == null) return ASK_FIRST
  const unanswered = await unansweredWords()
  if (unanswered !== null) return unanswered
  const known = await askTheDoor({ do: 'state' }, true)
  if (!known.ok) return refusedSaying(known)
  if (known.door.oneSwitch !== true) return OLDER_DAEMON
  if (known.door.family !== true) return known.door.state === 'open' ? KEPT_BY_THE_VERSION_BEFORE : BEFORE_THE_FAMILY
  const settings = phoneSettings()
  const reply = await askTheDoor({ do: 'open', agreed, ...(settings.app === undefined ? {} : { app: settings.app }), ...(settings.port === undefined ? {} : { port: settings.port }) })
  if (!reply.ok) return (await keptElsewhereWords()) ?? refusedSaying(reply)
  const lack = reply.door.unreachable
  const said = lack === undefined ? '' : lackWords(lack, lack.lacks === 'consent' && (await openBrowser(lack.link)))
  if (reply.door.state === 'closed') return lack === undefined ? closedWords(reply.door) : [said, NOTHING_TURNED_ON, ...(reply.door.leftBehind ?? [])].join('\n')
  const door = reply.door
  const appTaken = door.appTakenAt === null ? [] : [`It serves the phone app as it was at ${new Date(door.appTakenAt).toLocaleTimeString()}; type /phone on again after you rebuild the app.`]
  if (lack !== undefined) return [STANDS_UNREACHED, said, ...appTaken].join('\n')
  return [
    `Your phone can reach Mercury now at ${door.reach}, a private address that only devices signed in to your Tailscale can open.`,
    ...(typeof reply.result === 'string' ? [reply.result] : []),
    ...(door.setUp === undefined ? [] : [await setUpWords(door.setUp, 'The set-up page is open in your browser: follow it on your phone to pair it.')]),
    ...appTaken,
    STAYS_UP,
  ].join('\n')
}

async function offBesideItsKeeper(folder: string, keeper: PortKeeper, port: number): Promise<string> {
  let turned: Awaited<ReturnType<typeof turnedOffInTheRecord>>
  try {
    turned = await turnedOffInTheRecord(folder)
  } catch (error) {
    return `The phone’s door could not be turned off: ${errorMessage(error)}. Type /phone off again.`
  }
  return turned === null ? OPENING_ELSEWHERE : (stillOpenWords(keeper, port) ?? CLOSED)
}

async function turnedOff(): Promise<string> {
  const folder = doorFolder()
  const port = doorPortOf(readDoorRecord(folder))
  const keeper = await whoKeepsThePort(port)
  if (keeper.by === 'a daemon of the family') return offBesideItsKeeper(folder, keeper, port)
  const elsewhere = 'daemonDir' in keeper && keeper.profile !== currentProfileId() ? keeper : null
  const [there, reply] = await Promise.all([
    elsewhere === null ? null : askTheDaemonOf(elsewhere.daemonDir, { do: 'close' }, ANSWER_WITHIN_MS).then(asked => (asked.ok ? asked.door : (false as const))),
    askTheDoor({ do: 'close' }),
  ])
  if (there === false && (await listensAt(port))) return offBesideItsKeeper(folder, keeper, port)
  if (keeper.by === 'this version' && there) return there.state === 'closed' ? closedWords(there) : CLOSED
  if (reply.ok) return reply.door.state === 'closed' ? closedWords(reply.door) : CLOSED
  return reply.code === 'ENOCONN' || reply.code === 'ETIMEOUT' ? offWithoutTheDaemon(reply.error) : refusedSaying(reply)
}

async function paired(): Promise<string> {
  if (!agreedOn(doorFolder())) return 'The phone’s door is off: type /phone on first.'
  const unanswered = await unansweredWords()
  if (unanswered !== null) return unanswered
  const reply = await askTheDoor({ do: 'pair' })
  if (!reply.ok) return (await keptElsewhereWords()) ?? refusedSaying(reply)
  if (reply.door.state !== 'open' || reply.door.setUp === undefined) return 'The phone’s door is off: type /phone on first.'
  const reached = new URLSearchParams(new URL(reply.door.setUp).hash.slice(1)).get('address') !== null
  return [
    reached ? 'A new pairing code is ready, and the one before no longer works.' : 'A new pairing code is ready, and the one before no longer works, but your phone cannot reach Mercury right now: type /phone on to see what is missing.',
    await setUpWords(reply.door.setUp, 'The set-up page is open in your browser: follow it on your phone.'),
  ].join('\n')
}

const computerNames = (value: unknown): string[] => (Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [])

async function unpaired(device: string): Promise<string> {
  const phones = pairedPhonesIn(doorFolder())
  if (device === '') return phones.length === 0 ? 'No phone is paired.' : `${phonesWords(phones)}\nType /phone unpair and a phone’s name to remove it, as in /phone unpair ${phones[0]!.name}.`
  const selected = phones.find(phone => phone.name === device)
  if (!selected) return `No phone named “${device}” is paired. ${phonesWords(phones)}`
  const unanswered = await unansweredWords()
  if (unanswered !== null) return unanswered
  const reply = await askTheDoor({ do: 'unpair', device: selected.device })
  if (!reply.ok) return refusedSaying(reply)
  const result = reply.result as { removed?: unknown; told?: unknown; missed?: unknown } | undefined
  if (result?.removed !== true) return `No phone named “${device}” is paired. ${phonesWords(pairedPhonesIn(doorFolder()))}`
  const told = computerNames(result.told)
  const missed = computerNames(result.missed)
  return [
    reply.door.state === 'open'
      ? `Unpaired ${device}: it can no longer reach Mercury, and a connection it had open is closed now.`
      : `Unpaired ${device}: it can no longer reach Mercury.`,
    ...(told.length === 0 ? [] : [`Also unpaired on ${told.join(', ')}.`]),
    ...(missed.length === 0 ? [] : [`Not reached: ${missed.join(', ')}. A computer that was not reached drops the phone when the phone next connects to it while one that unpaired it is on. Type /phone unpair there to be sure.`]),
  ].join('\n')
}

function reachLeftFor(folder: string): string {
  try {
    const address = rememberedPhoneReach(folder)
    return address === null ? '' : `\nIts Tailscale address ${address} will be checked when Mercury’s daemon next starts.`
  } catch (error) {
    return `\nWhether the door still has a Tailscale address could not be read (${errorMessage(error)}): it will be checked when Mercury’s daemon next starts.`
  }
}

const turnedOffInTheRecord = (folder: string) =>
  underFamilyDoorLock(folder, held => {
    const record = readDoorRecord(folder)
    if (record?.on === true) writeDoorRecord(held, { on: 'off-requested' })
    return { kept: record?.host !== null && record?.host !== undefined && isProcessAlive(record.host.pid), port: doorPortOf(record) }
  })

async function offWithoutTheDaemon(why: string): Promise<string> {
  const folder = doorFolder()
  let turned: Awaited<ReturnType<typeof turnedOffInTheRecord>>
  try {
    turned = await turnedOffInTheRecord(folder)
  } catch (error) {
    return `Mercury’s daemon did not answer (${why}), and the door could not be turned off in its record (${errorMessage(error)}): it may open again when the daemon next starts. Type /phone off again.`
  }
  if (turned === null) return OPENING_ELSEWHERE
  const { kept, port } = turned.done
  if (kept) {
    const reply = await askTheDoor({ do: 'close' })
    if (reply.ok) return reply.door.state === 'closed' ? closedWords(reply.door) : CLOSED
    return `The phone’s door is turned off in its record, and the Mercury daemon that keeps it did not answer (${reply.error}): that daemon closes the door when it reads the record. /health says why.`
  }
  const reach = reachLeftFor(folder)
  if (!(await listensAt(port))) return `${CLOSED}${reach}`
  return `The phone’s door is turned off and stays closed when Mercury’s daemon next starts, but that daemon did not answer (${why}) and something still listens on port ${port}: /health says why.${reach}`
}

async function phoneAnswer(rawArg: string, agreed = false): Promise<string | typeof ASK_FIRST> {
  const [word = '', ...rest] = rawArg.trim().split(/\s+/)
  const members = familyWithoutThisHome()
  switch (word.toLowerCase()) {
    case '':
      return members === null ? standing() : notOnTheListWords(members)
    case 'on':
      return members === null ? turnedOn(agreed) : notOnTheListWords(members)
    case 'off':
      return turnedOff()
    case 'pair':
      return members === null ? paired() : notOnTheListWords(members)
    case 'unpair':
      return unpaired(rest.join(' '))
    default:
      return NO_SUCH_WORD
  }
}

function TurnOnFirst({ onAnswer }: { onAnswer: (yes: boolean) => void }): React.ReactNode {
  const t = useMercuryTokens()
  const pastBuffer = useOpenEventGate()
  const [turning, setTurning] = React.useState(false)
  useInput((input, key) => {
    if (turning) return
    if (!key.escape && !deliberateAnswerKey(key)) return
    if (key.escape || input === 'n' || input === 'N') {
      onAnswer(false)
      return
    }
    if (!pastBuffer()) return
    if (key.return || input === 'y' || input === 'Y') {
      setTurning(true)
      onAnswer(true)
    }
  })
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={t.warning} paddingX={1} marginTop={1}>
      <Text>
        <SessionMark />{' '}
        <Text bold color={t.textPrimary}>
          Let your phone reach Mercury?
        </Text>
      </Text>
      <Text color={t.textSecondary}>
        This turns on a private https address for this computer in your Tailscale network and points it at Mercury, so a phone you pair can reach your sessions from anywhere. Only devices signed in to your Tailscale can open it.
      </Text>
      <Text color={t.textMuted}>The address’s name, this computer’s name in Tailscale ending in .ts.net, will be listed in public certificate records, as the name of every https address is.</Text>
      {turning ? (
        <Text color={t.textMuted}>Turning it on…</Text>
      ) : (
        <Text>
          <Text color={t.success}>[y]</Text> <Text color={t.textSecondary}>turn on</Text>
          <Text color={t.textMuted}> · ↵ turn on</Text>
          {'   '}
          <Text color={t.failure}>[n]</Text> <Text color={t.textSecondary}>leave it off</Text>
          <Text color={t.textMuted}> · esc leave it off</Text>
        </Text>
      )}
    </Box>
  )
}

async function afterTheCard(rawArg: string, yes: boolean): Promise<string> {
  const answered = yes ? await phoneAnswer(rawArg, true) : LEFT_OFF
  return answered === ASK_FIRST ? LEFT_OFF : answered
}

export const call: LocalJSXCommandCall = async (onDone, _context, rawArg) => {
  const show = (text: string) => onDone(undefined, { display: 'receipt', text })
  const said = await phoneAnswer(rawArg)
  if (said === ASK_FIRST) return <TurnOnFirst onAnswer={yes => void afterTheCard(rawArg, yes).then(show)} />
  show(said)
  return null
}
