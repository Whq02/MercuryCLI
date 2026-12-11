#!/usr/bin/env bun
import type { DaemonSignInViewV1, SignInFamilyViewV1 } from '../../src/daemon/control/protocol.ts'
import { compareSignInViews } from '../../src/daemon/session-seat/signInView.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const CAUSE = "two views that agree on every key's state agree; when each side last tried a refused key is not part of its state: compareSignInViews in src/daemon/session-seat/signInView.ts, which daemon-sign-ins in src/platform/health/sections/crew/daemon.ts turns into a fault"
const DAEMON_TRIED = Date.parse('2026-12-11T08:26:49Z')
const CLIENT_TRIED = Date.parse('2026-12-11T08:43:27Z')

function view(moonshot: Partial<SignInFamilyViewV1>): DaemonSignInViewV1 {
  return {
    home: '/home/person/.mercury',
    store: 'plaintext',
    defaultFamily: 'anthropic',
    readAt: CLIENT_TRIED,
    refreshed: true,
    families: [
      { family: 'anthropic', credentialed: true, label: 'Anthropic API key', usable: true, row: 'Opus 5.5', why: 'the newest row this sign-in can use', signedInAt: null },
      { family: 'moonshot', credentialed: true, label: 'Moonshot API key', usable: false, why: 'no usable row', signedInAt: null, ...moonshot },
    ],
  }
}

const said = (gaps: ReturnType<typeof compareSignInViews>): string => JSON.stringify(gaps.map(gap => `${gap.family}: client ${gap.client} vs daemon ${gap.daemon}`))

console.log('\n§ The client and the daemon each tried the same refused key, at different moments')
const tried = compareSignInViews(view({ refused: { status: 401, at: CLIENT_TRIED } }), view({ refused: { status: 401, at: DAEMON_TRIED } }))
check('a key refused (HTTP 401) on both sides, tried at 08:43:27Z by the client and 08:26:49Z by the daemon: the views agree', tried.length === 0, `${CAUSE}. The comparison said ${said(tried)}`)

console.log('\n§ Views that disagree on a key\'s state still differ')
const oneSide = compareSignInViews(view({ refused: { status: 401, at: CLIENT_TRIED } }), view({}))
check('the key is refused on the client\'s side only: the views differ on moonshot', oneSide.length === 1 && oneSide[0]?.family === 'moonshot', `the comparison said ${said(oneSide)}`)
const status = compareSignInViews(view({ refused: { status: 401, at: CLIENT_TRIED } }), view({ refused: { status: 403, at: DAEMON_TRIED } }))
check('the key is refused with HTTP 401 on one side and HTTP 403 on the other: the views differ on moonshot', status.length === 1 && status[0]?.family === 'moonshot', `the comparison said ${said(status)}`)

console.log(`\n${failures === 0 ? '✅ sign-in-views-agree-on-key-state PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
