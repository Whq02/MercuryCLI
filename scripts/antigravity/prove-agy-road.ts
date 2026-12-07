#!/usr/bin/env bun
import { openRoad } from './standIn.ts'

const preloadDefault = process.env.MERCURY_AGY_PATH
const road = openRoad('agy-road')
const { t } = road

t.section('control: every proof starts with the agy seam at none, from the proof preload')
t.check('MERCURY_AGY_PATH is none when this proof starts', preloadDefault === 'none', `${String(preloadDefault)} — scripts/lib/proofHomePreload.ts sets it in its entryTakesProofHome block`)

t.section('control: the tripwire refuses a request that leaves loopback')
{
  let refused = false
  try {
    await fetch('https://antigravity.google/')
  } catch {
    refused = true
  }
  t.check('a fetch to a Google host from this proof is refused and logged', refused && road.trips.length === 1, JSON.stringify(road.trips))
  road.trips.length = 0
}

const { processRows } = await import('./process-rows.ts')
await processRows(road)
const { clientRows } = await import('./client-rows.ts')
await clientRows(road)
const { liftRows } = await import('./lift-rows.ts')
await liftRows(road)
const { trustRows } = await import('./trust-rows.ts')
await trustRows(road)
const { seatRows } = await import('./seat-rows.ts')
await seatRows(road)
const { sessionRows } = await import('./session-rows.ts')
await sessionRows(road)
const { bridgeRows } = await import('./bridge-rows.ts')
await bridgeRows(road)
const { loginsRowRows } = await import('./logins-row-rows.ts')
await loginsRowRows(road)

t.section('nothing left loopback, and Mercury opened nothing under ~/.gemini')
t.check('no request left loopback during the whole road', road.trips.length === 0, JSON.stringify(road.trips))
t.check('Mercury opened nothing under the scratch ~/.gemini', road.geminiTouched.length === 0, JSON.stringify(road.geminiTouched))

t.finish('prove-agy-road')
