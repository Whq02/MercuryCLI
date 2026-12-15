import type { SearchQuery } from './transcriptSearch.js'

export const JUMP_HEADROOM_ROWS = 3

export type JumpHandle = {
  jumpToIndex: (index: number) => void
  setSearchQuery: (query: string) => void
  nextMatch: () => void
  prevMatch: () => void
  setAnchor: () => void
  disarmSearch: () => void
}

export type SearchEngineState = {
  query: SearchQuery | null
  counts: number[]
  prefix: number[]
  total: number
  messagePointer: number
  ordinal: number
  anchor: number | null
}

export function newEngineState(): SearchEngineState {
  return {
    query: null,
    counts: [],
    prefix: [],
    total: 0,
    messagePointer: -1,
    ordinal: 0,
    anchor: null,
  }
}

export function countOccurrences(haystack: string, needle: string): number {
  if (needle === '') return 0
  let count = 0
  let at = haystack.indexOf(needle)
  while (at !== -1) {
    count += 1
    at = haystack.indexOf(needle, at + needle.length)
  }
  return count
}
