import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { useClaim, useLoad, usePublish, useTimer } from '../effects/effects.js'
import { enginePickerFactsOf, readEngineFacts, type EngineFacts } from '../../commands/model/engine/facts.js'
import { engineRoadActs, engineRoadNotice, engineRoadVersion, subscribeEngineRoad } from '../../commands/model/engine/road.js'
import type { EngineServed } from '../../models/local-engine/contracts.js'
import type { LocalEngine } from '../../models/local-engine/engine.js'
import { enginePortHeld, servedByEngine } from '../../models/local-engine/serve.js'
import { localServerProbingOff } from '../../models/local-server/localServerTruth.js'
import { getCachedLocalDiscovery, refreshLocalDiscovery } from '../../models/roads/local/localDiscovery.js'
import { subscribeUiClock } from '../cockpit/uiClock.js'
import type { EnginePickerFacts } from './engineRows.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'

type ModelEngine = {
  picker: EnginePickerFacts | undefined
  ownPorts: readonly number[]
  read: (again?: boolean) => Promise<EngineFacts>
}

const ENGINE_LIVENESS_MS = 1000

let factsSnapshot: EngineFacts | undefined

const servedWords = (served: readonly EngineServed[]): string => served.map(row => `${row.port} ${row.pid}`).join(',')

const outsidePorts = (facts: EngineFacts): number[] => facts.rows.flatMap(row => (row.outside === true && row.port !== undefined ? [row.port] : []))

function servedNow(): string | undefined {
  try {
    return servedWords(servedByEngine())
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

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
  useTimer(() => {
    if (off || facts === undefined) return
    let asked = servedWords(facts.served)
    const outside = outsidePorts(facts)
    let knocking = false
    let closed = false
    const reread = (): void => {
      void refreshLocalDiscovery({ force: true })
        .catch(passedOverAs(undefined))
        .then(() => read())
        .catch(passedOverAs(undefined))
    }
    const stop = subscribeUiClock(ENGINE_LIVENESS_MS, () => {
      const now = servedNow()
      if (now !== undefined && now !== asked) {
        asked = now
        reread()
        return
      }
      if (outside.length === 0 || knocking) return
      knocking = true
      void Promise.all(outside.map(port => enginePortHeld(port, ENGINE_LIVENESS_MS))).then(held => {
        knocking = false
        if (!closed && held.includes(false)) reread()
      })
    })
    return () => {
      closed = true
      stop()
    }
  }, [off, facts, read])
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
