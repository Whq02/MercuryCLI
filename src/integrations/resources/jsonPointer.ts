import { isRecord } from '../../platform/primitives/isRecord.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type PointerRead = { found: true; value: unknown } | { found: false; stoppedAt: string; fieldsThere: string[] }

const ARRAY_INDEX = /^(0|[1-9]\d*)$/
const TOKEN_SEPARATOR = '/'

function tokenOf(segment: string): string {
  let decoded = segment
  try {
    decoded = decodeURIComponent(segment)
  } catch (error) {
    passedOver(error)
  }
  return decoded.replace(/~1/g, '/').replace(/~0/g, '~')
}

export function fieldsOf(node: unknown): string[] {
  if (Array.isArray(node)) return node.length === 0 ? [] : [`0 to ${node.length - 1}`]
  return isRecord(node) ? Object.keys(node) : []
}

export function readPointer(root: unknown, pointer: string): PointerRead {
  let node = root
  const walked: string[] = []
  for (const token of pointer === '' ? [] : pointer.split(TOKEN_SEPARATOR).map(tokenOf)) {
    const here = walked.join(TOKEN_SEPARATOR)
    if (Array.isArray(node)) {
      if (!ARRAY_INDEX.test(token) || Number(token) >= node.length) return { found: false, stoppedAt: here, fieldsThere: fieldsOf(node) }
      node = node[Number(token)]
    } else if (isRecord(node) && Object.hasOwn(node, token)) {
      node = node[token]
    } else {
      return { found: false, stoppedAt: here, fieldsThere: fieldsOf(node) }
    }
    walked.push(token)
  }
  return { found: true, value: node }
}
