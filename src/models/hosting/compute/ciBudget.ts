import { passedOver } from '../../../platform/errors/passedOver.js'

export type CiProvider = 'modal' | 'vast'
export const ciProviderName = (provider: CiProvider): string => provider === 'modal' ? 'Modal' : 'Vast.ai'

const scale = 100_000_000
const units = (usd: number): number => {
  const scaled = usd * scale
  const amount = Math.ceil(scaled - scaled * Number.EPSILON)
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('The CI cost is not a valid dollar amount.')
  return amount
}
const dollars = (amount: number): string => '$' + (amount / scale).toFixed(8).replace(/(\.\d\d\d*?)0+$/, '$1')
const total = (usd: number): number => {
  const amount = units(usd)
  if (amount <= 0 || amount / scale !== usd) throw new Error('Give a positive USD amount with at most eight decimal places.')
  return amount
}

export type CiQuote = { vendor: CiProvider; pricePerHour: number; seconds: number; networkUsd: number }
type ReadBill = () => Promise<number | undefined>
type Pending = { reserved: number; estimated: number; refresh?: () => Promise<void>; stop?: () => Promise<void> }
export interface CiReservation {
  notStarted(): void
  stopped(elapsedMs: number, bill?: ReadBill, hourly?: number): Promise<void>
  outstanding(stop: () => Promise<void>, released: () => boolean): void
}

export class CiBudget {
  private readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private readonly pending = new Set<Pending>()
  private limit: number
  private billed = 0
  private estimated = 0

  constructor(readonly vendor: CiProvider, usd: number) { this.limit = total(usd) }

  get name(): string { return ciProviderName(this.vendor) }
  get amount(): number { return this.limit / scale }
  get amountText(): string { return dollars(this.limit) }
  change(usd: number): void { this.limit = total(usd) }

  private balance() {
    let reserved = 0, estimated = this.estimated
    for (const row of this.pending) { reserved += row.reserved; estimated += row.estimated }
    const spent = this.billed + estimated
    return { spent, estimated, reserved, left: Math.max(0, this.limit - spent - reserved) }
  }

  get left(): string { return dollars(this.balance().left) }
  status(): string {
    const { spent, estimated, reserved, left } = this.balance()
    const basis = !spent ? '' : !estimated ? ' (billed)' : !this.billed ? ' (estimated)' : ` (${dollars(this.billed)} billed, ${dollars(estimated)} estimated)`
    return `${this.name} · ${this.amountText} total · ${dollars(spent)} spent${basis} · ${dollars(reserved)} reserved · ${dollars(left)} left`
  }

  reserve(quote: CiQuote): CiReservation {
    this.signal.throwIfAborted()
    if (quote.vendor !== this.vendor) throw new Error(`This budget is only for ${this.name}. Nothing was rented.`)
    const network = units(quote.networkUsd)
    const cost = units(quote.pricePerHour * quote.seconds / 3600) + network
    if (cost > this.balance().left) throw new Error(`${this.status()}. This start needs ${dollars(cost)}${network ? ` including ${dollars(network)} for network` : ''}. Nothing was rented.`)
    const row: Pending = { reserved: cost, estimated: 0 }
    this.pending.add(row)
    let ended = false
    return {
      notStarted: () => { if (!ended) this.pending.delete(row) },
      outstanding: (stop, released) => {
        if (ended || !this.pending.has(row)) return
        row.stop = stop
        row.refresh = async () => { if (released()) await stop() }
        if (this.signal.aborted) void stop().catch(passedOver)
      },
      stopped: async (elapsedMs, bill, hourly = quote.pricePerHour) => {
        if (ended || !this.pending.has(row)) return
        ended = true
        delete row.stop
        delete row.refresh
        if (bill) {
          const read = async (): Promise<void> => {
            const amount = await bill()
            if (amount === undefined || !this.pending.has(row)) return
            this.billed += units(amount)
            this.pending.delete(row)
          }
          await read().catch(passedOver)
          if (!this.pending.has(row)) return
          row.refresh = read
        }
        const seconds = Math.ceil(elapsedMs / 1000)
        if (!Number.isFinite(seconds) || seconds < 1) return
        const lifetime = this.vendor === 'modal' ? Math.min(quote.seconds, seconds) : seconds
        row.estimated = units(hourly * lifetime / 3600)
        row.reserved = network
        if (!bill && !network) { this.estimated += row.estimated; this.pending.delete(row) }
      },
    }
  }

  async refresh(): Promise<void> {
    await Promise.all([...this.pending].map(row => row.refresh?.().catch(passedOver)))
  }

  async withdraw(): Promise<void> {
    this.controller.abort(new Error('The operator took the CI budget back.'))
    await Promise.all([...this.pending].map(row => row.stop?.().catch(passedOver)))
  }
}
