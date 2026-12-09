#!/usr/bin/env bun

import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('recall-cursor')

let failures = 0
const recallApplyHint = 'fix applyEntry (where it calls setCursorOffset) in src/screen/composer/useArrowKeyHistory.tsx'
const recallWalkHint = 'fix onHistoryUp in src/screen/composer/useArrowKeyHistory.tsx'
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
  if (!ok) failures++
}

console.log('── recall-cursor law (shipped artifact) ──')

{
  const run = await runArtifactArena({
    turns: [{ kind: 'text', text: 'REPLY-A done.' }],
    sends: [
      'after:Type a prompt:800:alpha one',
      'after:Type a prompt:1800:\\r',
      'after:REPLY-A done.:1500:\\x1b[A',
      'after:REPLY-A done.:2500:ZZ',
    ],
    seconds: 14,
    keep: true,
  })
  const [snap] = grabScreens(run, 120, 40, [-1])
  const rows = snap!.rows
  check('recall-then-type APPENDS (alpha oneZZ)', rows.some(r => r.includes('alpha oneZZ')), `${rows.filter(r => r.includes('❯') && (r.includes('alpha') || r.includes('ZZ'))).join(' ↵ ').slice(0, 160)} — ${recallApplyHint}`)
  check('no prepend artifact (ZZalpha one absent)', !rows.some(r => r.includes('ZZalpha one')), `the cursor sat at offset 0 after a one-row recall; ${recallApplyHint}`)
  run.cleanup()
}

{
  const run = await runArtifactArena({
    turns: [
      { kind: 'text', text: 'REPLY-B1 done.' },
      { kind: 'text', text: 'REPLY-B2 done.' },
    ],
    sends: [
      'after:Type a prompt:800:first entry',
      'after:Type a prompt:1800:\\r',
      'after:REPLY-B1 done.:1200:second entry',
      'after:REPLY-B1 done.:2200:\\r',
      'after:REPLY-B2 done.:1500:\\x1b[A',
      'after:REPLY-B2 done.:2300:\\x1b[A',
    ],
    seconds: 16,
    keep: true,
  })
  const [snap] = grabScreens(run, 120, 40, [-1])
  const rows = snap!.rows
  check(
    'the second Up WALKS to the older entry (composer shows it)',
    rows.some(r => r.startsWith('│❯ first entry')),
    `${rows.filter(r => r.startsWith('│❯')).join(' ↵ ').slice(0, 120)} — ${recallWalkHint}`,
  )
  run.cleanup()
}

{
  const wide = 'w'.repeat(130)
  const run = await runArtifactArena({
    turns: [{ kind: 'text', text: 'REPLY-C done.' }],
    sends: [
      `after:Type a prompt:800:${wide}`,
      'after:Type a prompt:2200:\\r',
      'after:REPLY-C done.:1500:\\x1b[A',
      'after:REPLY-C done.:2500:QQ',
    ],
    seconds: 14,
    keep: true,
  })
  const [snap] = grabScreens(run, 120, 40, [-1])
  const rows = snap!.rows
  check('a wrapped recall keeps cursor at start (QQwww…)', rows.some(r => r.includes('QQwww')), `a recalled entry wider than one row must put the cursor at offset 0; ${recallApplyHint}`)
  check('no append artifact on the wrapped recall (…wwwQQ absent)', !rows.some(r => r.includes('wwwQQ')), `the cursor went to the end of a wrapped recall; ${recallApplyHint}`)
  run.cleanup()
}

console.log(failures === 0 ? '✅ recall-cursor GREEN' : `❌ recall-cursor RED (${failures})`)
process.exit(failures === 0 ? 0 : 1)
