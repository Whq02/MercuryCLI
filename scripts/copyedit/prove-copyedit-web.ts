#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closedLoopbackUrl, startScribbrFixture } from './webFixture.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRATCH_BROWSERS = join(proofHome, 'browsers')
mkdirSync(SCRATCH_BROWSERS, { recursive: true })
const inheritedCache = process.env.MERCURY_BROWSER_CACHE_DIR
if (inheritedCache && existsSync(join(inheritedCache, 'chrome'))) {
  symlinkSync(join(inheritedCache, 'chrome'), join(SCRATCH_BROWSERS, 'chrome'), 'junction')
  process.env.MERCURY_BROWSER_CACHE_DIR = SCRATCH_BROWSERS
}
process.env.MERCURY_BROWSER_NO_DISCOVERY = '1'
process.env.MERCURY_BROWSER = '1'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

function isOneSentence(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '' || !trimmed.endsWith('.') || trimmed.includes('\n')) return false
  if (/\bat\s+\S+\s+\(/.test(trimmed) || trimmed.includes('Error:')) return false
  return true
}

const { resolveBrowser } = await import('../../src/integrations/browser/browserResolver.ts')
const { liveBrowserSessionCensus } = await import('../../src/integrations/browser/browserSession.ts')
const { createScribbrEngine, scribbrFluencyRow } = await import('../../src/tools/copyedit/engines/web/index.ts')

const OWNER_PARAGRAPH =
  'Coding agents can edit your git repo, run shell commands, drive a browser, and read local files across your machine. That reach is what makes them useful to build with, and it is also why one prompt injection hidden in an unfamiliar repo or MCP tool schema can put your keys and customer data at risk.'

console.log('\n1. Row contract and lifecycle without starting a browser')
{
  check('row kind is web', scribbrFluencyRow.kind === 'web', String(scribbrFluencyRow.kind))
  check('row id is scribbr-fluency', scribbrFluencyRow.id === 'scribbr-fluency', scribbrFluencyRow.id)
  check('row label is non-empty', scribbrFluencyRow.label.trim().length > 0, scribbrFluencyRow.label)
  check(
    'row sentTo names scribbr.co.uk and QuillBot',
    scribbrFluencyRow.sentTo.includes('scribbr.co.uk') && scribbrFluencyRow.sentTo.includes('QuillBot'),
    scribbrFluencyRow.sentTo,
  )

  const beforeCensus = liveBrowserSessionCensus().length
  const unstarted = scribbrFluencyRow.open()
  check('open() starts no browser synchronously', liveBrowserSessionCensus().length === beforeCensus)
  await unstarted.close()
  await unstarted.close()
  check('close() is safe unstarted and twice', true)

  const aborted = new AbortController()
  aborted.abort(new Error('user-cancelled'))
  let caught: unknown = null
  try {
    await unstarted.rewrite({ text: 'Short draft.', signal: aborted.signal })
  } catch (err) {
    caught = err
  }
  check('pre-aborted signal rejects with abort reason', caught instanceof Error && caught.message === 'user-cancelled', String(caught))
  check('pre-aborted rewrite starts no browser', liveBrowserSessionCensus().length === beforeCensus)

  const savedFlag = process.env.MERCURY_BROWSER
  const savedPath = process.env.MERCURY_BROWSER_PATH
  const savedCache = process.env.MERCURY_BROWSER_CACHE_DIR
  try {
    process.env.MERCURY_BROWSER = '0'
    const disabledWords = scribbrFluencyRow.unavailable?.()
    check('unavailable() returns one sentence when MERCURY_BROWSER=0', typeof disabledWords === 'string' && isOneSentence(disabledWords), String(disabledWords))

    process.env.MERCURY_BROWSER = '1'
    delete process.env.MERCURY_BROWSER_PATH
    process.env.MERCURY_BROWSER_CACHE_DIR = join(proofHome, 'empty-browser-cache')
    const missingWords = scribbrFluencyRow.unavailable?.()
    check(
      'unavailable() returns one sentence naming /browser install when no browser exists',
      typeof missingWords === 'string' && isOneSentence(missingWords) && missingWords.includes('/browser install'),
      String(missingWords),
    )
  } finally {
    if (savedFlag === undefined) delete process.env.MERCURY_BROWSER
    else process.env.MERCURY_BROWSER = savedFlag
    if (savedPath === undefined) delete process.env.MERCURY_BROWSER_PATH
    else process.env.MERCURY_BROWSER_PATH = savedPath
    if (savedCache === undefined) delete process.env.MERCURY_BROWSER_CACHE_DIR
    else process.env.MERCURY_BROWSER_CACHE_DIR = savedCache
  }
}

let resolved = resolveBrowser()
if (resolved.state !== 'ok') {
  const { resolveExecutionProfile } = await import(join(ROOT, 'scripts/lib/executionProfile.ts'))
  if (resolveExecutionProfile(ROOT).kind === 'hosted-gate') {
    const { provisionManagedBrowserForTheGate } = await import(join(ROOT, 'scripts/lib/provisionManagedBrowser.ts'))
    const provisioned = await provisionManagedBrowserForTheGate((line: string) => console.log(line))
    if (provisioned.ok) resolved = resolveBrowser()
    if (resolved.state !== 'ok') {
      console.error(`  [FAIL] hosted gate has no drivable browser — ${resolved.note}`)
      process.exit(1)
    }
  } else {
    console.log(`__SUITE_SKIPPED browser: ${resolved.note}`)
    console.log('  – no drivable browser in this proof home — browser legs skipped (set MERCURY_BROWSER_CACHE_DIR or MERCURY_BROWSER_PATH to run)')
    if (failures > 0) process.exit(1)
    process.exit(0)
  }
}

console.log(`  driving: ${resolved.source} — ${resolved.executablePath}`)
const fixture = await startScribbrFixture(125)
const fresh = (): AbortSignal => new AbortController().signal

try {
  console.log('\n2. Fluency mode and warm reuse against the widget fixture')
  {
    check('unavailable() is undefined when a browser is resolved', scribbrFluencyRow.unavailable?.() === undefined)
    const engine = createScribbrEngine({ url: `${fixture.origin}/paraphrase`, loadTimeoutMs: 15_000, rewriteTimeoutMs: 15_000 })
    try {
      const first = await engine.rewrite({ text: OWNER_PARAGRAPH, signal: fresh() })
      check('first rewrite succeeds', first.ok === true, first.ok ? '' : first.sentence)
      check('fixture received exactly 1 request', fixture.hits.length === 1, `hits=${fixture.hits.length}`)
      check('fixture saw fluency mode chosen', fixture.hits[0]?.mode === 'fluency', String(fixture.hits[0]?.mode))
      check('fixture received exact owner paragraph', fixture.hits[0]?.text === OWNER_PARAGRAPH)
      check(
        'returned text matches fluency rewrite',
        first.ok && first.text === `FLUENT-1: ${OWNER_PARAGRAPH}`,
        first.ok ? first.text.slice(0, 120) : first.sentence,
      )

      const secondInput = 'Short copy helps readers finish the task quickly.'
      const second = await engine.rewrite({ text: secondInput, signal: fresh() })
      check('second rewrite on warm engine succeeds', second.ok === true, second.ok ? '' : second.sentence)
      check('second request kept fluency mode', fixture.hits[1]?.mode === 'fluency', String(fixture.hits[1]?.mode))
      check(
        'second returned text matches second rewrite without stale output',
        second.ok && second.text === `FLUENT-2: ${secondInput}`,
        second.ok ? second.text : second.sentence,
      )
    } finally {
      await engine.close()
    }
    check(
      'close() reaped the copyedit-web browser session',
      liveBrowserSessionCensus().every(row => row.lane !== 'copyedit-web'),
    )
  }

  console.log('\n3. Text over the 125-word limit splits at sentence ends and joins in order')
  {
    fixture.resetHits()
    const paraOneSentences = [
      'First paragraph opening sentence explains how clear interface labels reduce guesswork for new readers across every screen.',
      'Second sentence adds concrete guidance about keeping button text short so people recognize each action at a glance without rereading.',
      'Third sentence describes why error copy should state the next recovery step plainly instead of hiding the cause behind generic wording.',
      'Fourth sentence notes that consistent terminology across menus, panels, and help pages makes complex developer tools feel predictable and calm.',
      'Fifth sentence explains how examples drawn from everyday tasks help teams test their changes quickly before shipping updates to production.',
      'Sixth sentence closes the first paragraph with a reminder to review links, names, and numbers after any automated prose rewrite completes.',
    ]
    const paraTwoSentences = [
      'Second paragraph begins after a blank line and checks that paragraph breaks survive splitting and rejoining without collapsing into one block.',
      'Final sentence confirms that every chunk stays strictly under the one hundred twenty five word ceiling so the widget never drops trailing words.',
    ]
    const longDraft = `${paraOneSentences.join(' ')}\n\n${paraTwoSentences.join(' ')}`
    const totalWords = longDraft.trim().split(/\s+/).length
    check('multi-paragraph draft exceeds 125 words', totalWords > 125, `words=${totalWords}`)

    const engine = createScribbrEngine({ url: `${fixture.origin}/paraphrase`, loadTimeoutMs: 15_000, rewriteTimeoutMs: 15_000 })
    try {
      const reply = await engine.rewrite({ text: longDraft, signal: fresh() })
      check('over-limit rewrite succeeds', reply.ok === true, reply.ok ? '' : reply.sentence)
      check('draft was sent as multiple inputs', fixture.hits.length >= 2, `hits=${fixture.hits.length}`)
      check(
        'every input stayed within the 125-word limit and used fluency mode',
        fixture.hits.every(hit => hit.mode === 'fluency' && hit.words <= 125),
        JSON.stringify(fixture.hits.map(hit => ({ mode: hit.mode, words: hit.words }))),
      )
      const rejoinedOriginal = fixture.hits.map(hit => hit.text).join(' ')
      check(
        'first and last sentences arrived intact in order',
        fixture.hits[0]!.text.startsWith('First paragraph opening sentence') &&
          fixture.hits[fixture.hits.length - 1]!.text.endsWith('never drops trailing words.'),
        rejoinedOriginal.slice(-120),
      )
      if (reply.ok) {
        const expectedParts = fixture.hits.map((hit, idx) => `FLUENT-${idx + 1}: ${hit.text}`)
        check('paragraph break survived between paragraphs', reply.text.includes('\n\n'), JSON.stringify(reply.text.slice(0, 200)))
        const inOrder = expectedParts.every((part, idx) => {
          const pos = reply.text.indexOf(part)
          if (pos === -1) return false
          if (idx === 0) return true
          return pos > reply.text.indexOf(expectedParts[idx - 1]!)
        })
        check('all rewritten parts came back joined in exact order', inOrder, reply.text.slice(0, 300))
      }

      fixture.resetHits()
      const giantSentence = `${Array.from({ length: 140 }, (_, i) => `word${i + 1}`).join(' ')}.`
      const giantReply = await engine.rewrite({ text: giantSentence, signal: fresh() })
      check('single sentence over 125 words still splits under limit and succeeds', giantReply.ok === true && fixture.hits.length >= 2 && fixture.hits.every(hit => hit.words <= 125), giantReply.ok ? `hits=${fixture.hits.length}` : giantReply.sentence)
      check('giant sentence tail word140 is not truncated', giantReply.ok && giantReply.text.includes('word140.'))
    } finally {
      await engine.close()
    }
  }

  console.log('\n4. Changed-shape pages, refused requests, and no connection each give their plain sentence')
  {
    let shapeSentence = ''
    let refusedSentence = ''
    let offlineSentence = ''

    for (const [label, path] of [
      ['missing widget', '/changed-missing-widget'],
      ['missing Fluency button', '/changed-missing-fluency'],
      ['missing output box', '/changed-missing-output'],
    ] as const) {
      const engine = createScribbrEngine({ url: `${fixture.origin}${path}`, loadTimeoutMs: 1500, rewriteTimeoutMs: 1500 })
      try {
        const reply = await engine.rewrite({ text: 'Test changed shape.', signal: fresh() })
        check(`changed shape (${label}) returns ok:false`, reply.ok === false, reply.ok ? reply.text : reply.sentence)
        if (!reply.ok) {
          check(`changed shape (${label}) is one plain sentence`, isOneSentence(reply.sentence), reply.sentence)
          check(
            `changed shape (${label}) says page changed shape and names /copyedit`,
            /changed shape/i.test(reply.sentence) && reply.sentence.includes('/copyedit'),
            reply.sentence,
          )
          if (shapeSentence === '') shapeSentence = reply.sentence
        }
      } finally {
        await engine.close()
      }
    }

    for (const [label, path] of [
      ['HTTP 429 page', '/refused-http'],
      ['API 429 rate limit', '/refused-api'],
      ['account wall modal', '/refused-wall'],
    ] as const) {
      const engine = createScribbrEngine({ url: `${fixture.origin}${path}`, loadTimeoutMs: 5000, rewriteTimeoutMs: 5000 })
      try {
        const reply = await engine.rewrite({ text: 'Test refused request.', signal: fresh() })
        check(`refused (${label}) returns ok:false`, reply.ok === false, reply.ok ? reply.text : reply.sentence)
        if (!reply.ok) {
          check(`refused (${label}) is one plain sentence`, isOneSentence(reply.sentence), reply.sentence)
          check(
            `refused (${label}) says site refused or rate-limited and names /copyedit`,
            /(refused|rate-limited)/i.test(reply.sentence) && reply.sentence.includes('/copyedit'),
            reply.sentence,
          )
          if (refusedSentence === '') refusedSentence = reply.sentence
        }
      } finally {
        await engine.close()
      }
    }

    const closedUrl = await closedLoopbackUrl()
    const offlineEngine = createScribbrEngine({ url: closedUrl, loadTimeoutMs: 5000, rewriteTimeoutMs: 5000 })
    try {
      const reply = await offlineEngine.rewrite({ text: 'Test no connection.', signal: fresh() })
      check('no connection returns ok:false', reply.ok === false, reply.ok ? reply.text : reply.sentence)
      if (!reply.ok) {
        check('no connection is one plain sentence', isOneSentence(reply.sentence), reply.sentence)
        check(
          'no connection mentions connection and names /copyedit',
          /connection/i.test(reply.sentence) && reply.sentence.includes('/copyedit'),
          reply.sentence,
        )
        offlineSentence = reply.sentence
      }
    } finally {
      await offlineEngine.close()
    }

    check(
      'shape, refused, and offline sentences are all distinct',
      shapeSentence !== '' &&
        refusedSentence !== '' &&
        offlineSentence !== '' &&
        shapeSentence !== refusedSentence &&
        shapeSentence !== offlineSentence &&
        refusedSentence !== offlineSentence,
      JSON.stringify({ shapeSentence, refusedSentence, offlineSentence }),
    )
  }
} finally {
  await fixture.close()
}

console.log(`\n${checks} checks, ${failures} failures`)
if (failures > 0) process.exit(1)
