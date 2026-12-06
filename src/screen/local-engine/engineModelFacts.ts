import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { useClaim, useLoad, usePublish } from '../effects/effects.js'
import { enginePickerFactsOf, readEngineFacts, type EngineFacts } from '../../commands/model/engine/facts.js'
import { engineRoadActs, engineRoadNotice, engineRoadVersion, subscribeEngineRoad } from '../../commands/model/engine/road.js'
import type { LocalEngine } from '../../models/local-engine/engine.js'
import { localServerProbingOff } from '../../models/local-server/localServerTruth.js'
import { getCachedLocalDiscovery } from '../../models/roads/local/localDiscovery.js'
import type { EnginePickerFacts } from './engineRows.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'

export type ModelEngine = {
  picker: EnginePickerFacts | undefined
  ownPorts: readonly number[]
  read: (again?: boolean) => Promise<EngineFacts>
}

let factsSnapshot: EngineFacts | undefined

export function useModelEngineFacts(onNotice: (words: string) => void): ModelEngine | undefined {
  const off = localServerProbingOff()
  const version = useSyncExternalStore(subscribeEngineRoad, engineRoadVersion, engineRoadVersion)
  const discovery = getCachedLocalDiscovery()
  const [facts, setFacts] = useState<EngineFacts | undefined>(factsSnapshot)
  const engine = useRef<LocalEngine | undefined>(undefined)
  const reading = useRef<Promise<EngineFacts> | undefined>(undefined)
  const alive = useRef(true)
  const noticeRef = useRef(onNotice)
  noticeRef.current = onNotice
  const read = useCallback((again = false): Promise<EngineFacts> => {
    if (again) engine.current = undefined
    const next = readEngineFacts({ ...(engine.current !== undefined ? { engine: engine.current } : {}) }, engineRoadActs()).then(read => {
      engine.current = read.engine
      factsSnapshot = read
      if (alive.current) setFacts(read)
      return read
    })
    reading.current = next
    return next
  }, [])
  useClaim(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useLoad(() => {
    if (!off) void read().catch(passedOverAs(undefined))
  }, [off, read, version, discovery])
  const notice = useRef(engineRoadNotice())
  usePublish(() => {
    const next = engineRoadNotice()
    if (next === notice.current) return
    notice.current = next
    if (next !== undefined) noticeRef.current(next)
  }, [version])
  if (off) return undefined
  return {
    picker: facts === undefined ? undefined : enginePickerFactsOf(facts),
    ownPorts: facts?.ownPorts ?? [],
    read: async again => (again === true ? read(true) : (facts ?? (await (reading.current ?? read())))),
  }
}
