
import React from 'react'
import { Text } from '../themedRenderer.js'
import { workingWhereNoWindowStays } from '../../daemon/concourse-workers/windowHold.js'
import { getProcessStartInstantCachedOrRefresh } from '../../daemon/control/ownerWatch.js'
import { EXIT_CHORD_WINDOW_MS } from '../keys/useDoublePress.js'
import { plural } from '../../platform/text/strings.js'

export const EXIT_CHORD_HINT = 'press ctrl+c twice to close Mercury'

const COUNT_HOLDS_MS = 2000
let counted: { atMs: number; working: number } | undefined
let interrupted: { atMs: number; sessionId: string } | undefined

export function thisPressInterrupted(sessionId: string): void {
  interrupted = { atMs: Date.now(), sessionId }
  counted = undefined
}

function workingThisCloseStops(): number {
  const nowMs = Date.now()
  if (counted === undefined || nowMs - counted.atMs > COUNT_HOLDS_MS) {
    const justInterrupted = interrupted !== undefined && nowMs - interrupted.atMs <= EXIT_CHORD_WINDOW_MS ? interrupted.sessionId : undefined
    counted = { atMs: nowMs, working: workingWhereNoWindowStays(process.pid, { startOf: getProcessStartInstantCachedOrRefresh, ...(justInterrupted === undefined ? {} : { interrupted: justInterrupted }) }) }
  }
  return counted.working
}

export function exitChordNoticeText(keyName: string | null): string {
  const working = workingThisCloseStops()
  const stops = working === 0 ? '' : ` and stop ${working} working ${plural(working, 'session')}`
  return `press ${keyName === 'Ctrl-D' ? 'ctrl+d' : 'ctrl+c'} again to close Mercury${stops}`
}

export function ExitChordNotice({ keyName }: { keyName: string | null }): React.ReactNode {
  return <Text dimColor>{exitChordNoticeText(keyName)}</Text>
}
