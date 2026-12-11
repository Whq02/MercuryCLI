import { saveSessionModelChoice } from '../model.js'
import { choiceSignOuts } from '../../../models/roads/providerUsage.js'
import { getEngineModel } from '../../../models/catalogue/engineModel.js'
import { settleClearModel, settleClearNote } from '../../switchboard/sessionReceipts.js'
import { noteGivenLine } from '../../../sessions/mneme/handoffAsk.js'
import { dirname } from 'node:path'
import { getTranscriptPath } from '../../../sessions/transcripts/paths.js'
import { getSessionId } from '../../../boot/process-state/processState.js'
import { recordTranscript } from '../../../sessions/transcripts/writer.js'
import { logError } from '../../../platform/logs/errorLog.js'
import { toError } from '../../../platform/errors/errors.js'
import type { AdvisorQuiet } from '../../../models/advisor/index.js'
import * as runnerDriver from '../runnerDriver.js'
import type { BootMade, BootStep, RunnerPorts } from '../runnerPorts.js'

const RECEIVED_UUID_CAP = 10_000

class BoundedUuidSet {
  readonly #order: string[] = []
  readonly #set = new Set<string>()
  constructor(private readonly cap: number) {}
  add(value: string): void {
    if (this.#set.has(value)) return
    this.#set.add(value)
    this.#order.push(value)
    while (this.#order.length > this.cap) {
      const oldest = this.#order.shift()
      if (oldest !== undefined) this.#set.delete(oldest)
    }
  }
  has(value: string): boolean {
    return this.#set.has(value)
  }
}

function run(ports: RunnerPorts): BootMade<'settleClearBirth' | 'receivedUuids' | 'interruptOutcomes' | 'landAdvisorQuiet'> {
  const { agents, asks, commands, isConcourseWorker, live, messages, options } = ports
  live.activeModel = live.bootModel
  const model = live.activeModel ?? getEngineModel()
  saveSessionModelChoice(model, live.bootModel !== undefined ? live.bootModelSignOuts : choiceSignOuts(model))
  const settleClearBirth = (): void => {
    const home = dirname(getTranscriptPath())
    const sessionId = String(getSessionId())
    for (const settle of [() => settleClearModel(home, sessionId, live.activeModel ?? getEngineModel()), () => settleClearNote(home, sessionId, () => noteGivenLine(sessionId))]) {
      try {
        const row = settle()
        if (row === null || messages.some(message => message.uuid === row.uuid)) continue
        messages.push(row)
        void recordTranscript([row], undefined, messages).catch((error: unknown) => logError(toError(error)))
      } catch (error) {
        logError(toError(error))
      }
    }
  }
  if (isConcourseWorker && !live.awaitingSessionClaim) settleClearBirth()
  live.thinkingConfig = options.thinkingConfig
  live.activeCommands = commands
  live.activeAgents = agents
  const receivedUuids = new BoundedUuidSet(RECEIVED_UUID_CAP)
  const interruptOutcomes = new Map<string, boolean>()
  asks.setOnControlRequestSent(() => live.hostAsks?.noteParked())
  asks.setOnControlRequestResolved(() => live.hostAsks?.noteSettled())
  const landAdvisorQuiet = (quiet: AdvisorQuiet): void => runnerDriver.landAdvisorQuiet(quiet, ports)
  return { settleClearBirth, receivedUuids, interruptOutcomes, landAdvisorQuiet }
}

export const seatSession: BootStep<'settleClearBirth' | 'receivedUuids' | 'interruptOutcomes' | 'landAdvisorQuiet'> = { name: 'seatSession', makes: ['settleClearBirth', 'receivedUuids', 'interruptOutcomes', 'landAdvisorQuiet'], run }
