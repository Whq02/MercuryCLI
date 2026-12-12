import type { LlmHostRoad } from '../../models/llm-host/index.js'
import { HOST_VENDORS, saveVendorKey, vendorClient, vendorKey, vendorLabel, vendorSetup, type HostVendorId } from '../../models/hosting/vendors/client.js'
import { HOST_VENDOR_INFO, type HostVendor } from '../../models/hosting/vendors/vendor.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { CLOUD_WORDS } from './words.js'

type Ask = Parameters<LlmHostRoad>[0]
type Emit = Parameters<LlmHostRoad>[1]

export const vendorKeyRows = (): { value: string; label: string }[] => HOST_VENDORS.filter(id => vendorKey(id)).map(id => ({ value: 'key:' + id, label: vendorLabel(id) + ' · ' + (HOST_VENDOR_INFO[id].signIn?.keys ?? 'Replace key / Remove key') }))
export async function checkVendorKey(vendor: HostVendorId, key: string, apiBaseUrl: string | undefined, signal: AbortSignal): Promise<HostVendor | string> {
  let client: HostVendor
  try { client = vendorClient(vendor, { key, apiBaseUrl }) } catch (error) { return errorMessage(error).split(key).join('[redacted]') }
  try {
    await client.checkKey?.(signal)
    await client.pods(signal)
  } catch (error) { return errorMessage(error).split(key).join('[redacted]') }
  return client
}
export async function askVendorKey(vendor: HostVendorId, ask: Ask, signal: AbortSignal, card: { apiBaseUrl?: string; replaces?: boolean; refused?: string } = {}): Promise<{ key: string; client: HostVendor } | undefined> {
  const info = HOST_VENDOR_INFO[vendor]
  const title = CLOUD_WORDS.keyTitle(vendorLabel(vendor), info.keyWord, card.replaces === true)
  const unsaved = card.replaces ? CLOUD_WORDS.keyKept : CLOUD_WORDS.keyUnsaved
  let found = card.refused === undefined ? info.keyHelp : card.refused + CLOUD_WORDS.keyUnsaved
  let kept: string | undefined
  for (;;) {
    const entered = await ask({ step: vendor + '-key', title, found, willRun: card.replaces ? CLOUD_WORDS.keyReplaces : CLOUD_WORDS.keyGoes, secret: true })
    if (signal.aborted || entered === null || !entered.trim() && found === info.keyHelp) return undefined
    if (!entered.trim()) continue
    const joined = info.joinKey?.(entered.trim(), kept) ?? { key: entered.trim() }
    if ('kept' in joined) { kept = joined.kept; found = joined.words; continue }
    kept = undefined
    const checked = await checkVendorKey(vendor, joined.key, card.apiBaseUrl, signal)
    if (typeof checked !== 'string') return { key: joined.key, client: checked }
    found = checked + unsaved
  }
}
export async function setupVendorTool(vendor: HostVendorId, ask: Ask, emit: Emit, signal: AbortSignal): Promise<boolean> {
  const stop = async (words: string, willRun: string): Promise<false> => { await ask({ step: vendor + '-setup', title: vendorLabel(vendor), found: words, willRun, rows: [{ value: 'back', label: 'Back' }] }); return false }
  let setup: Awaited<ReturnType<typeof vendorSetup>>
  try { setup = await vendorSetup(vendor, signal) } catch (error) { return stop(errorMessage(error), 'Nothing was installed.') }
  if (setup === undefined) return true
  const choice = await ask({ step: vendor + '-setup', title: vendorLabel(vendor) + ' · its tool', found: setup.words, willRun: 'Nothing is installed until you choose Install.', rows: [{ value: 'install', label: 'Install' }, { value: 'cancel', label: 'Cancel' }] })
  if (choice !== 'install' || signal.aborted) return false
  try { await setup.run(signal, words => emit({ title: vendorLabel(vendor), words })) } catch (error) {
    if (signal.aborted) return false
    return stop(errorMessage(error), 'No ' + HOST_VENDOR_INFO[vendor].keyWord + ' was asked for.')
  }
  return true
}
export async function manageVendorKey(vendor: HostVendorId, ask: Ask, emit: Emit, signal: AbortSignal, options: { apiBaseUrl?: string; changed?: () => void } = {}): Promise<boolean> {
  const signIn = HOST_VENDOR_INFO[vendor].signIn
  if (signIn) {
    emit({ title: vendorLabel(vendor), words: signIn.manage })
    return false
  }
  const title = vendorLabel(vendor) + ' ' + HOST_VENDOR_INFO[vendor].keyWord
  const choice = await ask({ step: 'host-key-manage', title, found: 'Manage the saved key. Removing it does not stop rented machines or their bills.', willRun: '', rows: [{ value: 'replace', label: 'Replace key' }, { value: 'remove', label: 'Remove key' }, { value: 'cancel', label: 'Cancel' }] })
  if (signal.aborted) return false
  if (choice === 'remove') {
    const confirm = await ask({ step: 'host-key-remove', title: 'Remove key — ' + vendorLabel(vendor), found: 'Rented machines and disks keep billing. You can connect again to manage them.', willRun: 'Only the saved key is removed; nothing is stopped or deleted at the provider.', rows: [{ value: 'remove', label: 'Remove key' }, { value: 'cancel', label: 'Cancel' }] })
    if (confirm !== 'remove' || signal.aborted) return false
    saveVendorKey(vendor, null)
    options.changed?.()
    return true
  }
  if (choice !== 'replace') return false
  const entered = await askVendorKey(vendor, ask, signal, { ...(options.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}), replaces: true })
  if (!entered) return false
  signal.throwIfAborted()
  saveVendorKey(vendor, entered.key)
  options.changed?.()
  return true
}
