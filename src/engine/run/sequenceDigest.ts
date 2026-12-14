import { createHash, type Hash } from 'node:crypto'

export const OUTSIDE_SEQUENCE: unique symbol = Symbol('outside-sequence')

export type SequenceRead = { digest: string; weight: number }

type Link = { part: unknown; after: string; digest: string; weight: number; state: Hash }

const EMPTY_DIGEST = createHash('sha256').digest('hex')
const LINKS_PER_ROW = 2

function linkAfter(links: Link[] | undefined, part: unknown, after: string): Link | undefined {
  if (links === undefined) return undefined
  for (const link of links) {
    if (link.part === part && link.after === after) return link
  }
  return undefined
}

export function sequenceDigest<Row extends object>(
  partOf: (row: Row) => unknown,
  feed: (hash: Hash, row: Row, part: unknown) => number,
): (rows: readonly Row[]) => SequenceRead {
  const linksOf = new WeakMap<Row, Link[]>()
  return rows => {
    let last: Link | undefined
    for (const row of rows) {
      const part = partOf(row)
      if (part === OUTSIDE_SEQUENCE) continue
      const after = last === undefined ? EMPTY_DIGEST : last.digest
      const links = linksOf.get(row)
      const known = linkAfter(links, part, after)
      if (known !== undefined) {
        last = known
        continue
      }
      const state = last === undefined ? createHash('sha256') : last.state.copy()
      const weight = (last === undefined ? 0 : last.weight) + feed(state, row, part)
      const link: Link = { part, after, digest: state.copy().digest('hex'), weight, state }
      if (links === undefined) linksOf.set(row, [link])
      else {
        if (links.length === LINKS_PER_ROW) links.shift()
        links.push(link)
      }
      last = link
    }
    return last === undefined ? { digest: EMPTY_DIGEST, weight: 0 } : { digest: last.digest, weight: last.weight }
  }
}
