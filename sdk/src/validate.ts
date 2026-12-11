import type { JsonSchema } from './rows.js'

export type Issue = { path: string; message: string }
export type AnyJsonSchema = object

type Reading = { unlisted: (value: unknown) => boolean; listOfOne: boolean }
const EXACT: Reading = { unlisted: () => false, listOfOne: false }
const RECEIVED: Reading = { unlisted: () => true, listOfOne: true }
const ASKED: Reading = { unlisted: () => true, listOfOne: false }
const NO_FIELDS: ReadonlySet<string> = new Set()

const typeWord = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)
export const clipped = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}…` : text)
export const quoted = (value: unknown): string => clipped(JSON.stringify(value) ?? String(value))
const found = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? `${typeof value} ${quoted(value)}` : typeWord(value))

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return false
  }
}

const readable = (schema: unknown): schema is JsonSchema => schema !== null && typeof schema === 'object' && !Array.isArray(schema)

export function same(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((item, index) => same(item, right[index]))
  if (!readable(left) || !readable(right)) return false
  const one = left as Record<string, unknown>
  const other = right as Record<string, unknown>
  const keys = Object.keys(one)
  return keys.length === Object.keys(other).length && keys.every(key => Object.hasOwn(other, key) && same(one[key], other[key]))
}

function partsOf(value: unknown, parts: unknown[] = []): unknown[] {
  parts.push(value)
  if (Array.isArray(value)) for (const item of value) partsOf(item, parts)
  else if (readable(value)) for (const item of Object.values(value)) partsOf(item, parts)
  return parts
}

function listedIn(option: JsonSchema, name: string): readonly unknown[] | undefined {
  const field = option.properties !== undefined && Object.hasOwn(option.properties, name) ? option.properties[name] : undefined
  return field === undefined ? undefined : field.const !== undefined ? [field.const] : field.enum
}

function tellingFields(union: readonly JsonSchema[]): string[] {
  return Object.keys(union[0]?.properties ?? {}).filter(name => {
    const lists = union.map(option => (readable(option) ? listedIn(option, name) : undefined))
    return lists.every(list => list !== undefined) && lists.some(list => !same(list, lists[0]))
  })
}

const HELD = new Set(['type', 'nullable', 'const', 'enum', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'required', 'title', 'description', 'default', 'examples', '$comment'])
const HELD_WITHIN = new Set(['items', 'prefixItems', 'anyOf', 'oneOf', 'additionalProperties', 'propertyNames'])

function readWhole(schema: unknown): boolean {
  if (typeof schema === 'boolean') return true
  if (!readable(schema)) return false
  return Object.entries(schema).every(([word, inner]: [string, unknown]) => HELD.has(word) || (word === 'properties' ? readable(inner) && Object.values(inner).every(readWhole) : HELD_WITHIN.has(word) && [inner].flat().every(readWhole)))
}

function checkUnion(union: readonly JsonSchema[], one: boolean, value: unknown, path: string, issues: Issue[], reading: Reading): void {
  if (union.length === 0) return
  const telling = tellingFields(union)
  const attempts = union.map(option => check(option, value, path, [], reading, new Set(telling)))
  if (attempts.some(attempt => attempt.length === 0)) {
    const matched = one && reading === EXACT ? union.filter((option, index) => attempts[index]!.length === 0 && readWhole(option)).length : 0
    if (matched > 1) issues.push({ path, message: `matches ${matched} of ${union.length} shapes where exactly one may match` })
    return
  }
  const record = readable(value) ? (value as Record<string, unknown>) : undefined
  const named = union.map(option => record !== undefined && telling.length > 0 && telling.every(name => listedIn(option, name)!.some(literal => same(literal, record[name]))))
  if (record !== undefined && telling.length > 0 && !named.includes(true) && reading.unlisted(value) && telling.every(name => union.some(option => listedIn(option, name)!.some(literal => typeof literal === typeof record[name])))) return
  const discriminator = record?.type
  const nearest = attempts.filter((_, index) => named[index] || !named.includes(true)).reduce((best, attempt) => (attempt.length < best.length ? attempt : best))
  issues.push({ path, message: `matches none of ${union.length} shapes${typeof discriminator === 'string' ? ` (type ${quoted(discriminator)})` : ''}: ${nearest.map(issue => `${issue.path || 'value'}: ${issue.message}`).join('; ')}` })
}

function check(schema: unknown, value: unknown, path: string, issues: Issue[], reading: Reading, told: ReadonlySet<string> = NO_FIELDS): Issue[] {
  if (schema === false) {
    issues.push({ path, message: 'no value is allowed here' })
    return issues
  }
  if (!readable(schema)) return issues
  if (schema.oneOf !== undefined) checkUnion(schema.oneOf, true, value, path, issues, reading)
  if (schema.anyOf !== undefined) checkUnion(schema.anyOf, false, value, path, issues, reading)
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(type => matchesType(type, value)) && !(value === null && (schema as { nullable?: unknown }).nullable === true)) {
      issues.push({ path, message: `expected ${types.join(' | ')}, found ${found(value)}` })
      return issues
    }
  }
  if (schema.const !== undefined && !same(value, schema.const) && !(reading.listOfOne && typeof schema.const !== 'number' && typeof schema.const === typeof value)) {
    issues.push({ path, message: `expected the constant ${JSON.stringify(schema.const)}, found ${quoted(value)}` })
    return issues
  }
  if (schema.enum !== undefined && !schema.enum.some(member => same(member, value)) && !(reading.unlisted(value) && schema.enum.every(member => typeof member === typeof value))) {
    issues.push({ path, message: `expected one of ${schema.enum.map(item => JSON.stringify(item)).join(', ')}, found ${quoted(value)}` })
    return issues
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) issues.push({ path, message: 'string too short' })
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) issues.push({ path, message: 'string too long' })
  }
  if (typeof value === 'number') {
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) issues.push({ path, message: 'number too small' })
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) issues.push({ path, message: 'number too large' })
    if (schema.minimum !== undefined && value < schema.minimum) issues.push({ path, message: `expected at least ${schema.minimum}, found ${value}` })
    if (schema.maximum !== undefined && value > schema.maximum) issues.push({ path, message: `expected at most ${schema.maximum}, found ${value}` })
  }
  const items: unknown = schema.items
  const prefix: unknown = (schema as { prefixItems?: unknown }).prefixItems ?? items
  if (Array.isArray(value) && (items !== undefined || prefix !== undefined)) {
    const first = Array.isArray(prefix) ? prefix : []
    const rest = Array.isArray(items) ? undefined : items
    value.forEach((item, index) => check(index < first.length ? first[index] : rest, item, `${path}[${index}]`, issues, reading))
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && (schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties !== undefined || schema.propertyNames !== undefined)) {
    const record = value as Record<string, unknown>
    const properties = schema.properties ?? {}
    const held = (key: string): unknown => (Object.hasOwn(record, key) ? record[key] : undefined)
    if (schema.propertyNames !== undefined) {
      for (const key of Object.keys(record)) check(schema.propertyNames, key, path ? `${path}.${key}` : key, issues, reading)
    }
    for (const key of schema.required ?? []) {
      if (held(key) === undefined) issues.push({ path: path ? `${path}.${key}` : key, message: 'required' })
    }
    for (const [key, inner] of Object.entries(properties)) {
      if (held(key) !== undefined) check(inner, held(key), path ? `${path}.${key}` : key, issues, told.has(key) ? EXACT : reading)
    }
    if (schema.additionalProperties !== undefined && (schema as { patternProperties?: unknown }).patternProperties === undefined) {
      for (const key of Object.keys(record)) {
        if (Object.hasOwn(properties, key)) continue
        const keyPath = path ? `${path}.${key}` : key
        if (schema.additionalProperties === false) issues.push({ path: keyPath, message: 'not a declared key' })
        else if (schema.additionalProperties !== true) check(schema.additionalProperties, record[key], keyPath, issues, reading)
      }
    }
  }
  return issues
}

export function validate(schema: AnyJsonSchema, value: unknown, path = '', issues: Issue[] = []): Issue[] {
  return check(schema, value, path, issues, EXACT)
}

export function validateReceived(schema: JsonSchema, value: unknown): Issue[] {
  return check(schema, value, '', [], RECEIVED)
}

export function validateAsked(schema: JsonSchema, value: unknown): Issue[] {
  return check(schema, value, '', [], ASKED)
}

export function validateAnswer(schema: JsonSchema, value: unknown, asked: unknown): Issue[] {
  const parts = partsOf(asked)
  return check(schema, value, '', [], { unlisted: candidate => parts.some(part => same(part, candidate)), listOfOne: false })
}
