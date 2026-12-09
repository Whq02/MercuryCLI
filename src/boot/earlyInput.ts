import { lastGrapheme } from '../platform/text/textSegments.js'
import { passedOver } from '../platform/errors/passedOver.js'
import type { SplashLeft } from '../platform/substrate/directSplash.js'
import type { SplashTruecolorAnswer } from '../platform/substrate/splashHandover.js'
import { startImmediate, startTimeout, stopTimeout } from '../platform/async/timers.js'
import { TRUECOLOR_QUERY, takeTruecolorAnswer, truecolorAskable, truecolorEcho } from '../screen/renderer/colorize.js'
import { holdTerminalUntil } from '../screen/renderer/launcherAltHold.js'
import { interpretResponse } from '../screen/renderer/input/interpreter.js'
import { isSessionRunArgv } from './sessionArgs.js'

let capturing = false
let capturedBuffer = ''
let heldIncomplete = ''
let readableHandler: (() => void) | null = null

const DEPTH_ANSWER_MS = 100

function stringReplyEnd(rest: string): number {
  const bel = rest.indexOf('\x07')
  const st = rest.indexOf('\x1b\\', 2)
  if (st === -1) return bel + 1
  return bel !== -1 && bel < st ? bel + 1 : st + 2
}

function readEarlyChunk(chunk: string, onReply?: (reply: string) => void): string {
  for (let at = 0; at < chunk.length; at++) {
    const code = chunk.charCodeAt(at)
    if (code === 0x03) {
      stopCapturingEarlyInput()
      process.exit(130)
    }
    if (code === 0x04) {
      stopCapturingEarlyInput()
      return ''
    }
    if (code === 0x08 || code === 0x7f) {
      capturedBuffer = capturedBuffer.slice(0, -(lastGrapheme(capturedBuffer).length || 1))
      continue
    }
    if (code === 0x1b) {
      const rest = chunk.slice(at)
      if (/^\x1bP[01]\$(?:r[^\x07\x1b]*\x1b?)?$/.test(rest)) return rest
      if (onReply !== undefined && /^\x1b(?:P[01]?)?$/.test(rest)) return rest
      if (/^\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*|O)?$/.test(rest)) return rest
      const introducer = chunk[at + 1]
      const replyEnd = introducer === 'P' ? stringReplyEnd(rest) : 0
      if (replyEnd > 0) {
        onReply?.(rest.slice(0, replyEnd))
        at += replyEnd - 1
        continue
      }
      at++
      if (introducer !== '[' && introducer !== 'O') continue
      at++
      while (at < chunk.length && (chunk.charCodeAt(at) < 0x40 || chunk.charCodeAt(at) > 0x7e)) at++
      continue
    }
    if (code === 0x0d) {
      capturedBuffer += '\n'
      continue
    }
    if (code < 0x20 && code !== 0x09 && code !== 0x0a) continue
    capturedBuffer += chunk[at]
  }
  return ''
}

function openDepthAnswer(): { onReply: () => ((reply: string) => void) | undefined; settle: () => Promise<void> } {
  const askedAt = performance.now()
  let open = true
  let wake: (() => void) | null = null
  const close = (): void => {
    open = false
    wake?.()
  }
  const take = (reply: string): void => {
    const response = interpretResponse(reply)
    if (response?.type !== 'decrqss') return
    takeTruecolorAnswer(truecolorEcho(response.setting))
    close()
  }
  return {
    onReply: () => (open ? take : undefined),
    settle: () =>
      new Promise<void>(resolve => {
        wake = resolve
        startImmediate(() =>
          startImmediate(() => {
            if (!open) return resolve()
            const left = DEPTH_ANSWER_MS - (performance.now() - askedAt)
            if (left <= 0) return close()
            const timer = startTimeout(close, left)
            wake = () => {
              stopTimeout(timer)
              resolve()
            }
          }),
        )
      }),
  }
}

export function startCapturingEarlyInput(askDepth = false, splashAnswered?: SplashTruecolorAnswer, typedAtTheSplash = ''): () => Promise<void> {
  const settled = (): Promise<void> => Promise.resolve()
  if (askDepth && typeof splashAnswered === 'boolean') takeTruecolorAnswer(splashAnswered)
  if (!process.stdin.isTTY || capturing || isSessionRunArgv()) return settled
  capturing = true
  capturedBuffer = ''
  heldIncomplete = ''
  try {
    process.stdin.setEncoding('utf8')
    process.stdin.setRawMode?.(true)
    if (process.stdout.isTTY) process.stdout.write('\x1b[0m')
    heldIncomplete = readEarlyChunk(typedAtTheSplash)
    if (!capturing) return settled
    process.stdin.ref()
    const depth = askDepth && (splashAnswered === undefined || splashAnswered === 'pending') && process.stdout.isTTY && truecolorAskable() ? openDepthAnswer() : null
    const drain = (): void => {
      let chunk: string | Buffer | null = process.stdin.read()
      while (chunk !== null) {
        const prefix = heldIncomplete
        heldIncomplete = ''
        heldIncomplete = readEarlyChunk(prefix + (typeof chunk === 'string' ? chunk : chunk.toString('utf8')), depth?.onReply())
        chunk = process.stdin.read()
      }
    }
    readableHandler = drain
    process.stdin.on('readable', drain)
    if (depth === null) return settled
    if (splashAnswered !== 'pending') process.stdout.write(TRUECOLOR_QUERY)
    return depth.settle
  } catch (error) {
    passedOver(error)
    capturing = false
    return settled
  }
}

export function takeTerminalAfter(splashLeft: Promise<SplashLeft>): void {
  holdTerminalUntil(splashLeft.then(({ typed, truecolor }) => startCapturingEarlyInput(true, truecolor, typed)()))
}

export function stopCapturingEarlyInput(): void {
  if (!capturing) return
  capturing = false
  const held = heldIncomplete
  heldIncomplete = ''
  if (readableHandler !== null) {
    process.stdin.removeListener('readable', readableHandler)
    readableHandler = null
  }
  if (held !== '') {
    try {
      process.stdin.unshift(held)
    } catch (error) {
      passedOver(error)
    }
  }
}

export function consumeEarlyInput(): string {
  stopCapturingEarlyInput()
  const text = capturedBuffer.trim()
  capturedBuffer = ''
  return text
}
