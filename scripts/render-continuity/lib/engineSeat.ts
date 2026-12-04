import { mock } from 'bun:test'
import { writeFileSync } from 'node:fs'
import type { Diff } from '../../../src/screen/renderer/frame.ts'
import type { DeliverySyscalls, Terminal } from '../../../src/screen/renderer/terminal-session/frameDelivery.ts'
import { installStage } from '../../ink-runtime/inkRecordingStage.ts'
import { PLANTS, readCorpus, takesFor } from './engineCorpus.ts'
import type { SeatAnswer } from './frameCodec.ts'
import type { Deck } from './frameDeck.ts'

const RECORD_AGAIN = 'bun scripts/render-continuity/prove-engine-equivalence.ts --record'

export async function runSeat(profile: string, mode: 'record' | 'check', corpusDir: string, out: string): Promise<void> {
  installStage(null)
  const { enableConfigs } = await import('../../../src/platform/settings/config.js')
  enableConfigs()
  const delivery = await import('../../../src/screen/renderer/terminal-session/frameDelivery.js')
  const deliver = delivery.writeDiffToTerminal
  let deck: Deck | null = null
  mock.module('../../../src/screen/renderer/terminal-session/frameDelivery.js', () => ({
    ...delivery,
    writeDiffToTerminal: (terminal: Terminal, diff: Diff, skipSyncMarkers?: boolean, syscalls?: DeliverySyscalls): boolean => {
      deck?.delivering(diff, skipSyncMarkers === true)
      try {
        return deliver(terminal, diff, skipSyncMarkers, syscalls)
      } finally {
        deck?.delivered()
      }
    },
  }))
  const { Deck, loadEngine, replayInput } = await import('./frameDeck.ts')
  const { loadScenery, SCENES } = await import('./frameScenes.ts')
  const the = await loadEngine(deliver)
  const scenery = await loadScenery(the)
  const golden = mode === 'check' ? takesFor(readCorpus(corpusDir), profile) : {}
  const answer: SeatAnswer = { profile, takes: {}, rows: {}, plants: [], faults: [] }
  for (const scene of SCENES) {
    const live = new Deck(the, scene.name, mode === 'record')
    deck = live
    live.mount(...scene.size)
    await scene.play(live, scenery)
    const take = await live.finish()
    deck = null
    answer.faults.push(...live.faults)
    if (mode === 'record') {
      answer.takes[scene.name] = take
      const again = replayInput(the, take).steps
      const at = again.findIndex((step, i) => step.bytes !== take.steps[i]!.bytes)
      if (at >= 0) answer.faults.push(`${scene.name}: the recorded engine input does not rebuild step ${at} byte for byte; frameCodec.ts (FrameEncoder, FrameDecoder) or frameDeck.ts (replayInput) drops something the engine reads`)
      continue
    }
    const kept = golden[scene.name]
    if (kept === undefined) {
      answer.faults.push(`${scene.name}: the corpus holds no take for ${profile}; record it with ${RECORD_AGAIN}`)
      continue
    }
    answer.rows[scene.name] = { engine: replayInput(the, kept).steps, live: take.steps }
    for (const plant of PLANTS.filter(candidate => candidate.scene === scene.name)) {
      const planted = replayInput(the, kept, plant.what)
      if (planted.at === undefined) answer.faults.push(`${scene.name}: no letter cell in its last drawn frame takes the planted ${plant.what}; move the plant in engineCorpus.ts (PLANTS) to a scene that draws one`)
      else answer.plants.push({ scene: scene.name, what: plant.what, ...planted.at, steps: planted.steps })
    }
  }
  writeFileSync(out, JSON.stringify(answer))
}
