import type { JsonSchema } from './rows.js'

export type Issue = { path: string; message: string }
export type AnyJsonSchema = object

const typeWord = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)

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

function unlistedVariant(union: readonly JsonSchema[], value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const field = Object.keys(union[0]?.properties ?? {}).find(name => union.every(option => option.properties?.[name]?.const !== undefined))
  if (field === undefined) return false
  const tag = (value as Record<string, unknown>)[field]
  return union.every(option => typeof option.properties![field]!.const === typeof tag && option.properties![field]!.const !== tag)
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

function check(schema: unknown, value: unknown, path: string, issues: Issue[], received: boolean): Issue[] {
  if (!readable(schema)) return issues
  const union = schema.oneOf ?? schema.anyOf
  if (union !== undefined) {
    if (union.length === 0) return issues
    const attempts = union.map(option => check(option, value, path, [], received))
    if (attempts.some(attempt => attempt.length === 0)) return issues
    if (received && unlistedVariant(union, value)) return issues
    const discriminator = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as { type?: unknown }).type : undefined
    const nearest = attempts.reduce((best, attempt) => (attempt.length < best.length ? attempt : best))
    issues.push({ path, message: `matches none of ${union.length} shapes${typeof discriminator === 'string' ? ` (type ${JSON.stringify(discriminator)})` : ''}: ${nearest.map(issue => `${issue.path || 'value'}: ${issue.message}`).join('; ')}` })
    return issues
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(type => matchesType(type, value))) {
      issues.push({ path, message: `expected ${types.join(' | ')}, found ${typeWord(value)}` })
      return issues
    }
  }
  if (schema.const !== undefined && !same(value, schema.const)) {
    issues.push({ path, message: `expected the constant ${JSON.stringify(schema.const)}, found ${JSON.stringify(value)}` })
    return issues
  }
  if (schema.enum !== undefined && !schema.enum.some(member => same(member, value)) && !(received && schema.enum.every(member => typeof member === typeof value))) {
    issues.push({ path, message: `expected one of ${schema.enum.map(item => JSON.stringify(item)).join(', ')}, found ${JSON.stringify(value)}` })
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
    value.forEach((item, index) => check(index < first.length ? first[index] : rest, item, `${path}[${index}]`, issues, received))
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && (schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties !== undefined || schema.propertyNames !== undefined)) {
    const record = value as Record<string, unknown>
    const properties = schema.properties ?? {}
    const held = (key: string): unknown => (Object.hasOwn(record, key) ? record[key] : undefined)
    if (schema.propertyNames !== undefined) {
      for (const key of Object.keys(record)) check(schema.propertyNames, key, path ? `${path}.${key}` : key, issues, received)
    }
    for (const key of schema.required ?? []) {
      if (held(key) === undefined) issues.push({ path: path ? `${path}.${key}` : key, message: 'required' })
    }
    for (const [key, inner] of Object.entries(properties)) {
      if (held(key) !== undefined) check(inner, held(key), path ? `${path}.${key}` : key, issues, received)
    }
    if (schema.additionalProperties !== undefined && (schema as { patternProperties?: unknown }).patternProperties === undefined) {
      for (const key of Object.keys(record)) {
        if (Object.hasOwn(properties, key)) continue
        const keyPath = path ? `${path}.${key}` : key
        if (schema.additionalProperties === false) issues.push({ path: keyPath, message: 'not a declared key' })
        else if (schema.additionalProperties !== true) check(schema.additionalProperties, record[key], keyPath, issues, received)
      }
    }
  }
  return issues
}

export function validate(schema: AnyJsonSchema, value: unknown, path = '', issues: Issue[] = []): Issue[] {
  return check(schema, value, path, issues, false)
}

export function validateReceived(schema: JsonSchema, value: unknown): Issue[] {
  return check(schema, value, '', [], true)
}
