
import React from 'react'
import { Text } from '../themedRenderer.js'
import { workingWhereNoWindowStays } from '../../daemon/concourse-workers/windowHold.js'
import { plural } from '../../platform/text/strings.js'

export const EXIT_CHORD_HINT = 'press ctrl+c twice to close Mercury'

const COUNT_HOLDS_MS = 2000
let counted: { atMs: number; working: number } | undefined

function workingThisCloseStops(): number {
  const nowMs = Date.now()
  if (counted === undefined || nowMs - counted.atMs > COUNT_HOLDS_MS) counted = { atMs: nowMs, working: workingWhereNoWindowStays(process.pid) }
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
