export class RecentCache<Value> {
  private young = new Map<string, Value>()
  private old = new Map<string, Value>()
  private youngWeight = 0

  constructor(
    private readonly maxEntries: number,
    private readonly maxWeight: number = Number.POSITIVE_INFINITY,
    private readonly weigh: (key: string, value: Value) => number = key => key.length,
  ) {}

  get(key: string): Value | undefined {
    const held = this.young.get(key)
    if (held !== undefined) return held
    const aged = this.old.get(key)
    if (aged !== undefined) this.set(key, aged)
    return aged
  }

  set(key: string, value: Value): void {
    const weight = this.weigh(key, value)
    if (this.young.size > 0 && (this.young.size >= this.maxEntries || this.youngWeight + weight > this.maxWeight)) {
      this.old = this.young
      this.young = new Map()
      this.youngWeight = 0
    }
    this.young.set(key, value)
    this.youngWeight += weight
  }

  clear(): void {
    this.young = new Map()
    this.old = new Map()
    this.youngWeight = 0
  }

  get size(): number {
    return this.young.size + this.old.size
  }
}
