import { enginesOwnLocalModel, localWireId } from '../../models/roads/local/localCatalogue.js'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { recordToEntry } from '../../sessions/fabric/entryCodec.js'
import type { MercuryRecord } from '../../sessions/fabric/record.js'
import { sessionModelOfEntry, servedModelOfAssistantRow, billingSafeRetainedForm } from '../../models/catalogue/retainedModel.js'
import { getProjectDir } from '../../sessions/transcripts/paths.js'
import { scanTranscriptLinesBackward } from '../../sessions/transcripts/transcriptReader.js'
import { rememberedEngineRepos } from '../../models/local-engine/remembered.js'
import { ENGINE_WORDS } from '../../models/local-engine/server/identity.js'
import { engineCheckpointOf } from '../../models/local-engine/server/models.js'
import { canonicalWorkspaceId } from './admission.js'
import { readSessionWorkers } from './store.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { describeSignInRead } from '../session-seat/signInView.js'

export function resumeModelKeyOf(sessionId: string, workspaceDir: string, dir?: string): string | undefined {
  return resumeModelChoiceOf(sessionId, workspaceDir, dir)?.modelKey
}

export function resumeModelChoiceOf(sessionId: string, workspaceDir: string, dir?: string): { modelKey: string; signOuts?: number } | undefined {
  const fromRecord = Object.values(readSessionWorkers(dir))
    .filter(r => r.sessionId === sessionId && r.modelKey !== undefined && r.keyless !== true)
    .sort((a, b) => b.spawnedAt - a.spawnedAt)[0]
  if (fromRecord !== undefined) return { modelKey: fromRecord.modelKey, ...(fromRecord.modelSignOuts !== undefined ? { signOuts: fromRecord.modelSignOuts } : {}) }
  let workspaceId = workspaceDir
  try {
    workspaceId = canonicalWorkspaceId(workspaceDir)
  } catch (error) {
    passedOver(error)
  }
  const transcript = join(getProjectDir(workspaceId), `${sessionId}.jsonl`)
  if (!existsSync(transcript)) return undefined
  let retained: { modelKey: string; signOuts?: number } | undefined
  try {
    scanTranscriptLinesBackward(transcript, line => {
      if (!line.includes('assistant') && !line.includes('output') && !line.includes('"metaKind":"model"')) return
      try {
        const row = JSON.parse(line) as Partial<MercuryRecord> & { type?: unknown; model?: unknown; message?: { model?: unknown } }
        const entry = (
          typeof row.recordId === 'string' && row.payload !== undefined
            ? recordToEntry(row as MercuryRecord)
            : row
        ) as { type?: unknown; model?: unknown; signOuts?: unknown; message?: { model?: unknown } }
        const chosen = sessionModelOfEntry(entry)
        if (chosen !== undefined) {
          retained = { modelKey: chosen, ...(typeof entry.signOuts === 'number' ? { signOuts: entry.signOuts } : {}) }
          return true
        }
        const served = servedModelOfAssistantRow(entry)
        if (served !== undefined) {
          retained = { modelKey: billingSafeRetainedForm(served) }
          return true
        }
      } catch (error) {
        passedOver(error)
      }
      return
    })
  } catch (error) {
    passedOver(error)
  }
  return retained
}

export function codeModeChoiceOf(sessionId: string, workspaceDir: string, dir?: string): boolean | undefined {
  return recordedCodeModeOf(sessionId, workspaceDir) ?? startedInCodeMode(sessionId, dir)
}

function startedInCodeMode(sessionId: string, dir?: string): boolean | undefined {
  const born = Object.values(readSessionWorkers(dir))
    .filter(r => r.sessionId === sessionId)
    .sort((a, b) => b.spawnedAt - a.spawnedAt)[0]
  return born === undefined ? undefined : born.runnerArgv?.includes('--code-mode') === true
}

function recordedCodeModeOf(sessionId: string, workspaceDir: string): boolean | undefined {
  let workspaceId = workspaceDir
  try {
    workspaceId = canonicalWorkspaceId(workspaceDir)
  } catch (error) {
    passedOver(error)
  }
  const transcript = join(getProjectDir(workspaceId), `${sessionId}.jsonl`)
  if (!existsSync(transcript)) return undefined
  let chosen: boolean | undefined
  try {
    scanTranscriptLinesBackward(transcript, line => {
      if (!line.includes('"metaKind":"code-mode"')) return
      try {
        const entry = recordToEntry(JSON.parse(line) as MercuryRecord) as { type?: unknown; on?: unknown }
        if (entry.type !== 'code-mode') return
        chosen = entry.on === true
        return true
      } catch (error) {
        passedOver(error)
      }
      return
    }, { maxBytes: statSync(transcript).size })
  } catch (error) {
    passedOver(error)
  }
  return chosen
}

export function dashJoined(clauses: readonly string[]): string {
  return clauses.map((clause, at) => (at < clauses.length - 1 ? clause.replace(/\.$/, '') : clause)).join(' — ')
}

export function modelRefusalWords(refusal: { reason: string; action?: string; detail?: string }): string {
  const family = refusal.reason.startsWith('no-credential:') ? refusal.reason.slice('no-credential:'.length) : undefined
  const head = `model refused (${refusal.reason})${refusal.action !== undefined ? ` · ${refusal.action}` : ''}`
  return dashJoined([head, ...(refusal.detail !== undefined ? [refusal.detail] : []), ...(family !== undefined ? [describeSignInRead(family)] : [])])
}

export function localModelNotServedNote(id: string): string {
  const wire = localWireId(id).toLowerCase()
  const servedHere = rememberedEngineRepos().some(repo => engineCheckpointOf(repo)?.shortName === wire)
  const way = servedHere ? '/model serves it again' : enginesOwnLocalModel(id) ? `/model serves it on ${ENGINE_WORDS}` : 'start a local server, or set MERCURY_LOCAL_BASE_URL'
  return `${id} is not being served — ${way} · /model chooses another`
}
