import { writeSync } from 'node:fs'
import type { Writable } from 'stream'
import { getClearTerminalSequence } from './capabilities.js'
import type { Diff } from '../frame.js'
import { cursorMove, cursorTo, eraseLines } from '../../../platform/terminal/csi.js'
import { BSU, ESU, HIDE_CURSOR, SHOW_CURSOR } from '../../../platform/terminal/dec.js'
import { link } from '../termio/osc.js'
import { noteTerminalWriteHeld } from '../terminalOut.js'
import { sleepSync } from '../../../platform/async/timers.js'


type TerminalStream = Writable & { isTTY?: boolean; fd?: number }

export type Terminal = { stdout: TerminalStream; stderr: TerminalStream }

const SPIN_LIMIT = 400
const SPIN_QUANTUM_MS = 2.5

export type FrameDelivery = {
  readonly seq: number
  readonly bytes: number
  readonly writtenAt: number
  drainedAt: number | null
}

let deliverySeq = 0
let lastDelivery: FrameDelivery | null = null

export function lastFrameDelivery(): FrameDelivery | null {
  return lastDelivery
}

export function writeAllSync(
  fd: number,
  data: Buffer,
): boolean {
  const startedAt = performance.now()
  try {
    return writeWhole(fd, data)
  } finally {
    noteTerminalWriteHeld(performance.now() - startedAt)
  }
}

function writeWhole(fd: number, data: Buffer): boolean {
  let offset = 0
  let spins = 0
  while (offset < data.length) {
    try {
      offset += writeSync(fd, data, offset)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EAGAIN' || code === 'EWOULDBLOCK') {
        if (++spins > SPIN_LIMIT) return false
        sleepSync(SPIN_QUANTUM_MS)
        continue
      }
      if (code === 'EPIPE' || code === 'EIO') return true
      throw e
    }
  }
  return true
}

export function streamTakesWrites(
  stream: { destroyed?: boolean; writable?: boolean; writableEnded?: boolean },
): boolean {
  return stream.destroyed !== true && stream.writableEnded !== true && stream.writable !== false
}

function patchBytes(patch: Diff[number]): string {
  switch (patch.type) {
    case 'stdout':
      return patch.content
    case 'styleStr':
      return patch.str
    case 'hyperlink':
      return link(patch.uri)
    case 'cursorMove':
      return cursorMove(patch.x, patch.y)
    case 'cursorTo':
      return cursorTo(patch.col)
    case 'clear':
      return eraseLines(patch.count)
    case 'clearTerminal':
      return getClearTerminalSequence()
    case 'cursorHide':
      return HIDE_CURSOR
    case 'cursorShow':
      return SHOW_CURSOR
    case 'carriageReturn':
      return '\r'
  }
}

export function writeDiffToTerminal(
  terminal: Terminal,
  diff: Diff,
  skipSyncMarkers = false,
): boolean {
  const body = diff.map(patchBytes).join('')
  if (body === '') return true
  const text = skipSyncMarkers ? body : BSU + body + ESU
  const bytes = Buffer.from(text, 'utf8')
  const delivery: FrameDelivery = { seq: ++deliverySeq, bytes: bytes.length, writtenAt: performance.now(), drainedAt: null }
  lastDelivery = delivery
  const { stdout } = terminal
  if (stdout.isTTY === true && stdout.fd !== undefined) {
    const delivered = writeAllSync(stdout.fd, bytes)
    delivery.drainedAt = performance.now()
    return delivered
  }
  stdout.write(text, () => {
    delivery.drainedAt = performance.now()
  })
  return true
}
