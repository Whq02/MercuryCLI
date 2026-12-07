import { useSyncExternalStore } from 'react'
import { useLoad } from '../../../screen/effects/effects.js'
import { agyInstallCommand, findAgy, type AgyFound } from '../../../integrations/antigravity/agyBinary.js'
import { agySuspension, type AgyFailure } from '../../../integrations/antigravity/agyFailures.js'
import { AGY_MODEL } from '../../catalogue/agyModel.js'
import { getCwd } from '../../../platform/files/cwd.js'
import { enterRootChat } from '../../../screen/routes/surfaceRoute.js'
import { errorMessageWithCause } from '../../../platform/errors/errors.js'

export const AGY_ROW_VALUE = 'agy'
export const AGY_HELP_LINE = "Mercury starts the agy you installed and shows its work. agy signs you in and keeps the sign-in; its agent, tools and quota are Google's."
const AGY_LOOKING_ROW = "Google's agy — looking for it on this computer"
const AGY_SESSION_RECEIPT = "Started a session with Google's agy"

interface AgyRowFacts {
  found: AgyFound | null
  suspension: AgyFailure | null
}

type AgyRowAction = { kind: 'lines'; lines: string[] } | { kind: 'session' }

let found: { read: AgyFound | null } | null = null
let reading: Promise<AgyRowFacts | null> | null = null
let snapshot: AgyRowFacts | null = null
const listeners = new Set<() => void>()

export function refreshAgyRowFacts(): Promise<AgyRowFacts | null> {
  reading ??= findAgy().then(
    read => {
      found = { read }
      reading = null
      for (const listener of [...listeners]) listener()
      return agyRowFacts()
    },
    () => {
      reading = null
      return agyRowFacts()
    },
  )
  return reading
}

export function agyRowFacts(): AgyRowFacts | null {
  if (found === null) return null
  const suspension = agySuspension()
  if (snapshot === null || snapshot.found !== found.read || snapshot.suspension?.text !== suspension?.text) snapshot = { found: found.read, suspension }
  return snapshot
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAgyRowFacts(options: { readOnMount: boolean }): AgyRowFacts | null {
  const { readOnMount } = options
  useLoad(() => {
    if (readOnMount) void refreshAgyRowFacts()
  }, [readOnMount])
  return useSyncExternalStore(subscribe, agyRowFacts, agyRowFacts)
}

export function agyConnectRow(facts: AgyRowFacts | null): { label: string; value: typeof AGY_ROW_VALUE } {
  if (facts === null) return { label: AGY_LOOKING_ROW, value: AGY_ROW_VALUE }
  if (facts.suspension !== null) return { label: "Google's agy — disabled by Google · ↵ shows agy's message", value: AGY_ROW_VALUE }
  if (facts.found === null) return { label: "Google's agy — not found · ↵ shows Google's install command", value: AGY_ROW_VALUE }
  return { label: `Google's agy ${facts.found.version} · ↵ starts a session with it`, value: AGY_ROW_VALUE }
}

export function agyRowAction(facts: AgyRowFacts | null): AgyRowAction {
  if (facts === null) return { kind: 'lines', lines: [AGY_LOOKING_ROW] }
  if (facts.suspension !== null) return { kind: 'lines', lines: [facts.suspension.text] }
  if (facts.found === null) return { kind: 'lines', lines: ["Install Google's agy in a terminal, then open this row again:", agyInstallCommand()] }
  return { kind: 'session' }
}

export async function runAgyRow(): Promise<{ ok: boolean; lines: string[] }> {
  const action = agyRowAction(await refreshAgyRowFacts())
  if (action.kind === 'lines') return { ok: false, lines: action.lines }
  const { bornSession } = await import('../../../daemon/switchboard/bornSession.js')
  const born = await bornSession({ workspaceDir: getCwd(), model: AGY_MODEL }).catch((error: unknown) => ({ ok: false as const, reason: errorMessageWithCause(error) }))
  if (!born.ok) return { ok: false, lines: [born.reason] }
  enterRootChat()
  return { ok: true, lines: [AGY_SESSION_RECEIPT] }
}
