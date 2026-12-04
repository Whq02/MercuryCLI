import React, { createContext, useContext, useMemo } from 'react'
import type { CrewmateFacts } from '../../engine/connector/crewFacts.js'
import { EMPTY_LOOKUPS, type MessageLookups } from '../../engine/messages/lookups.js'
import { useSessionCrew } from '../tasks/useCrewLedger.js'

type Scope = { lookups: MessageLookups; crew: ReadonlyMap<string, CrewmateFacts> }

const TranscriptScopeContext = createContext<Scope>({ lookups: EMPTY_LOOKUPS, crew: new Map() })

export function TranscriptScope({ lookups, children }: { lookups: MessageLookups; children: React.ReactNode }): React.ReactNode {
  const rows = useSessionCrew()
  const scope = useMemo(() => ({ lookups, crew: new Map(rows.map(row => [row.facts.id, row.facts])) }), [lookups, rows])
  return <TranscriptScopeContext.Provider value={scope}>{children}</TranscriptScopeContext.Provider>
}

export function useTranscriptScope(): Scope {
  return useContext(TranscriptScopeContext)
}
