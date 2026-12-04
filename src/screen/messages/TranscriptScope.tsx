import React, { createContext, useContext, useMemo } from 'react'
import type { CrewmateFacts } from '../../engine/connector/crewFacts.js'
import type { MessageLookups } from '../../engine/messages/lookups.js'
import { useSessionCrew } from '../tasks/useCrewLedger.js'

type Scope = { seatStarts: ReadonlySet<string>; launching: ReadonlySet<string>; crew: ReadonlyMap<string, CrewmateFacts> }

const TranscriptScopeContext = createContext<Scope>({ seatStarts: new Set(), launching: new Set(), crew: new Map() })

const idsOf = (joined: string): Set<string> => new Set(joined === '' ? [] : joined.split('\n'))

export function TranscriptScope({ lookups, children }: { lookups: MessageLookups; children: React.ReactNode }): React.ReactNode {
  const rows = useSessionCrew()
  const starts = [...lookups.seatStarts].join('\n')
  const launching = rows.flatMap(({ facts }) => (facts.toolUseId !== null && lookups.toolUseByToolUseID.has(facts.toolUseId) && !lookups.resolvedToolUseIDs.has(facts.toolUseId) ? [facts.id] : [])).join('\n')
  const scope = useMemo(() => ({ seatStarts: idsOf(starts), launching: idsOf(launching), crew: new Map(rows.map(row => [row.facts.id, row.facts])) }), [starts, launching, rows])
  return <TranscriptScopeContext.Provider value={scope}>{children}</TranscriptScopeContext.Provider>
}

export function useTranscriptScope(): Scope {
  return useContext(TranscriptScopeContext)
}
