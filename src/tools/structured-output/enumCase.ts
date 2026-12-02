import { isRecord } from '../../platform/primitives/isRecord.js'

function memberOf(members: readonly unknown[], value: string): string {
  if (members.includes(value)) return value
  const folded = value.toLowerCase()
  const alike = members.filter((member): member is string => typeof member === 'string' && member.toLowerCase() === folded)
  return alike.length === 1 ? alike[0]! : value
}

export function conformEnumCase(schema: unknown, value: unknown): unknown {
  if (!isRecord(schema)) return value
  if (typeof value === 'string') {
    if (Array.isArray(schema.enum)) return memberOf(schema.enum, value)
    return typeof schema.const === 'string' ? memberOf([schema.const], value) : value
  }
  if (Array.isArray(value)) {
    const items = schema.items
    if (!isRecord(items)) return value
    const conformed = value.map(item => conformEnumCase(items, item))
    return conformed.some((item, at) => item !== value[at]) ? conformed : value
  }
  if (!isRecord(value) || !isRecord(schema.properties)) return value
  let conformed: Record<string, unknown> | undefined
  for (const [key, child] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(value, key)) continue
    const taken = conformEnumCase(child, value[key])
    if (taken === value[key]) continue
    conformed ??= { ...value }
    conformed[key] = taken
  }
  return conformed ?? value
}
