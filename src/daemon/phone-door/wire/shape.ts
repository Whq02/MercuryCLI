declare const brand: unique symbol

export type Id<Name extends string> = string & { readonly [brand]: Name }

export type Fault = { at: string; expected: string; found: string }

export type Read<T> = { ok: true; value: T } | { ok: false; fault: Fault }

export type Shape<T> = (value: unknown, at: string) => Read<T>

export type Infer<S> = S extends Shape<infer T> ? T : never

type Fields = Record<string, Shape<unknown>>

export type Maybe<T> = Shape<T | undefined> & { readonly maybe: true }

type Simplify<T> = { [K in keyof T]: T[K] } & {}

type MaybeKeys<F extends Fields> = {
  [K in keyof F]: F[K] extends { readonly maybe: true } ? K : never
}[keyof F]

type Present<F extends Fields> = {
  readonly [K in Exclude<keyof F, MaybeKeys<F>>]: Infer<F[K]>
} & {
  readonly [K in MaybeKeys<F>]?: Exclude<Infer<F[K]>, undefined>
}

type Shaped<F extends Fields> = Simplify<Present<F>>

type Variant<K extends string, Tag, F extends Fields> = Simplify<
  { readonly [P in K]: Tag } & Present<F>
>

function found(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'nothing'
  if (Array.isArray(value)) return 'a list'
  if (typeof value === 'string') {
    return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)
  }
  if (typeof value === 'object') return 'an object'
  return String(value)
}

function fault(at: string, expected: string, value: unknown): Read<never> {
  return { ok: false, fault: { at, expected, found: found(value) } }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const text: Shape<string> = (value, at) =>
  typeof value === 'string' ? { ok: true, value } : fault(at, 'text', value)

export const flag: Shape<boolean> = (value, at) =>
  typeof value === 'boolean' ? { ok: true, value } : fault(at, 'true or false', value)

export const count: Shape<number> = (value, at) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? { ok: true, value }
    : fault(at, 'a whole number from zero up', value)

export const amount: Shape<number> = (value, at) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? { ok: true, value }
    : fault(at, 'a number from zero up', value)

const ISO_TIME =
  /^([+-]\d{6}|\d{4})(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?(T(([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?|24:00(:00(\.0+)?)?)(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)?)?$/

export function isInstant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ISO_TIME.test(value) &&
    !value.startsWith('-000000') &&
    !Number.isNaN(Date.parse(value))
  )
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

export const instant: Shape<string> = (value, at) =>
  isInstant(value) ? { ok: true, value } : fault(at, 'a time in ISO form', value)

export function id<T extends string>(): Shape<T> {
  return (value, at) =>
    typeof value === 'string' && value.length > 0
      ? { ok: true, value: value as T }
      : fault(at, 'a non-empty id', value)
}

export function foreign<T>(
  expected: string,
  holds: (value: Record<string, unknown>) => boolean,
): Shape<T> {
  return (value, at) =>
    isObject(value) && holds(value) ? { ok: true, value: value as T } : fault(at, expected, value)
}

export function oneOf<const T extends readonly string[]>(members: T): Shape<T[number]> {
  return (value, at) =>
    typeof value === 'string' && (members as readonly string[]).includes(value)
      ? { ok: true, value: value as T[number] }
      : fault(at, `one of ${members.join(', ')}`, value)
}

export function listOf<T>(item: Shape<T>): Shape<readonly T[]> {
  return (value, at) => {
    if (!Array.isArray(value)) return fault(at, 'a list', value)
    const out: T[] = []
    for (const [index, entry] of value.entries()) {
      const read = item(entry, `${at}[${index}]`)
      if (!read.ok) return read
      out.push(read.value)
    }
    return { ok: true, value: out }
  }
}

export function orNull<T>(shape: Shape<T>): Shape<T | null> {
  return (value, at) => (value === null ? { ok: true, value: null } : shape(value, at))
}

export function maybe<T>(shape: Shape<T>): Maybe<T> {
  const read: Shape<T | undefined> = (value, at) =>
    value === undefined ? { ok: true, value: undefined } : shape(value, at)
  return Object.assign(read, { maybe: true as const })
}

export function record<F extends Fields>(fields: F): Shape<Shaped<F>> {
  return (value, at) => {
    if (!isObject(value)) return fault(at, 'an object', value)
    const out: Record<string, unknown> = {}
    for (const [key, shape] of Object.entries(fields)) {
      const read = shape(value[key], `${at}.${key}`)
      if (!read.ok) return read
      if (read.value !== undefined) out[key] = read.value
    }
    return { ok: true, value: out as Shaped<F> }
  }
}

export function variants<K extends string, V extends Record<string, Fields>>(
  key: K,
  cases: V,
): Shape<{ [Tag in keyof V]: Variant<K, Tag, V[Tag]> }[keyof V]> {
  const shapes = new Map(Object.entries(cases).map(([tag, fields]) => [tag, record(fields)]))
  const tags = [...shapes.keys()].join(', ')
  return (value, at) => {
    if (!isObject(value)) return fault(at, 'an object', value)
    const tag = value[key]
    const shape = typeof tag === 'string' ? shapes.get(tag) : undefined
    if (shape === undefined) return fault(`${at}.${key}`, `one of ${tags}`, tag)
    const read = shape(value, at)
    if (!read.ok) return read
    return {
      ok: true,
      value: { ...read.value, [key]: tag } as {
        [Tag in keyof V]: Variant<K, Tag, V[Tag]>
      }[keyof V],
    }
  }
}

export function readJson<T>(shape: Shape<T>, data: string, at: string): Read<T> {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return { ok: false, fault: { at, expected: 'JSON', found: 'text that does not parse' } }
  }
  return shape(value, at)
}

export function faultText(fault: Fault): string {
  return `${fault.at}: expected ${fault.expected}, found ${fault.found}`
}
