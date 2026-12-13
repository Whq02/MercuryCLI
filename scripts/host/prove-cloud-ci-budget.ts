#!/usr/bin/env bun
import { CiBudget } from '../../src/models/hosting/compute/ciBudget.ts'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ' — ' + JSON.stringify(detail)}`)
}
const refuses = (run: () => unknown): string => {
  try { run() } catch (error) { return String(error) }
  return ''
}
const vast = new CiBudget('vast', 1)
const modal = new CiBudget('modal', 1)
const offer = { vendor: 'vast', pricePerHour: 0.5, seconds: 3600, networkUsd: 0.5 } as const
const sandbox = { vendor: 'modal', pricePerHour: 0.72, seconds: 3600, networkUsd: 0 } as const
const first = vast.reserve(offer)
const second = refuses(() => vast.reserve(offer))
check('one start holds the entire rental and network limit; an overlapping start cannot count the same money', second.includes('needs $1.00') && second.includes('$1.00 reserved') && second.includes('$0.00 left'), second)
check('provider money is never pooled, even on a wrong-provider request that would fit', !!refuses(() => modal.reserve(offer)) && modal.status().includes('$1.00 left'), modal.status())
const one = modal.reserve(sandbox)
check('opening a Modal sandbox is independent of Vast.ai and a failed stop gives no credit', modal.status().includes('$0.72 reserved') && modal.status().includes('$0.28 left'), modal.status())
await one.stopped(600_000)
check('a confirmed short lifetime releases the unused compute, labelled estimated', modal.status().includes('$0.12 spent (estimated)') && modal.status().includes('$0.88 left'), modal.status())
await one.stopped(1)
modal.change(1.1)
check('a late duplicate stop never refunds twice; a new total carries old spend forward', modal.status().includes('$0.98 left'), modal.status())
let billed: number | undefined
await first.stopped(720_000, async () => billed)
check('no contract bill: only confirmed lifetime goes to estimated, priced network stays held', vast.status().includes('$0.10 spent (estimated)') && vast.status().includes('$0.50 reserved') && vast.status().includes('$0.40 left'), vast.status())
billed = 0.13
await Promise.all([vast.refresh(), vast.refresh()])
check('a later final bill replaces, not adds to, the estimate and clears the network reserve exactly once', vast.status().includes('$0.13 spent (billed)') && vast.status().includes('$0.87 left') && vast.status().includes('$0.00 reserved'), vast.status())
const free = vast.reserve({ ...offer, pricePerHour: 0.87, networkUsd: 0 })
await free.stopped(Number.NaN)
check('a missing lifetime keeps the full reserve even on free network', vast.status().includes('$0.87 reserved') && vast.status().includes('$0.00 left'), vast.status())
const pending = modal.reserve(sandbox)
pending.notStarted()
check('refusal before any request releases the reservation', modal.status().includes('$0.98 left'), modal.status())
const limited = modal.reserve({ ...sandbox, seconds: 1 })
await limited.stopped(12_000)
check('Modal estimates never pass the actual lifetime limit or lose sub-cent spend', modal.status().includes('$0.1202 spent (estimated)'), modal.status())
const fractional = new CiBudget('vast', 0.3)
fractional.reserve({ ...offer, pricePerHour: 0.1, networkUsd: 0.2 })
check('decimal dollar sums fit exactly, not one fraction more', fractional.status().includes('$0.00 left') && !!refuses(() => fractional.reserve({ ...offer, pricePerHour: 0.000001, networkUsd: 0 })), fractional.status())
const inFlight = new CiBudget('vast', 1)
const reading = Promise.withResolvers<number>()
const settlement = inFlight.reserve(offer).stopped(1, () => reading.promise)
const beforeAnswer = refuses(() => inFlight.reserve({ ...offer, networkUsd: 0.1 }))
reading.resolve(0.9)
await settlement
check('the first bill read cannot temporarily free money for another start', beforeAnswer.includes('$1.00 reserved') && inFlight.status().includes('$0.10 left'), { beforeAnswer, after: inFlight.status() })
const detached = new CiBudget('vast', 1)
const lost = detached.reserve(offer)
let stops = 0
lost.outstanding(async () => { stops++; await lost.stopped(5_000, async () => 0.1) }, () => false)
await detached.refresh()
const pendingStop = detached.status()
await detached.withdraw()
check('a detached runner stays reserved until a stop, and take-back ends it too', pendingStop.includes('$1.00 reserved') && stops === 1 && detached.status().includes('$0.10 spent (billed)'), { pendingStop, stops, after: detached.status() })
const over = new CiBudget('vast', 1)
await over.reserve(offer).stopped(10_000, async () => 1.1)
check('a bill higher than the reserve is counted whole and leaves nothing to start with', over.status().includes('$1.10 spent (billed)') && over.status().includes('$0.00 left') && !!refuses(() => over.reserve(offer)), over.status())
await modal.withdraw()
check('taking back a budget cancels a start in preparation and prevents its late reservation', modal.signal.aborted && !!refuses(() => modal.reserve(sandbox)) && !vast.signal.aborted, modal.status())
process.exit(failures === 0 ? 0 : 1)
