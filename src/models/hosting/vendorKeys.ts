import type { LlmHostRoad } from '../llm-host/index.js'
import { HOST_VENDORS, saveVendorKey, vendorClient, vendorKey, vendorLabel, type HostVendorId } from './vendors/client.js'
import { HOST_VENDOR_INFO, type HostVendor } from './vendors/vendor.js'
import { errorMessage } from '../../platform/errors/errors.js'

export const vendorKeyRows = (): { value: string; label: string }[] => HOST_VENDORS.filter(id => vendorKey(id)).map(id => ({ value: 'key:' + id, label: vendorLabel(id) + (id === 'huggingface' ? ' · Sign out with /logins huggingface' : ' · Replace key / Remove key') }))
export async function checkVendorKey(vendor: HostVendorId, key: string, apiBaseUrl: string | undefined, signal: AbortSignal): Promise<HostVendor | string> {
  let client: HostVendor
  try { client = vendorClient(vendor, { key, apiBaseUrl }) } catch (error) { return errorMessage(error) }
  try { await client.pods(signal) } catch (error) { return errorMessage(error).split(key).join('[redacted]') }
  return client
}
export async function manageVendorKey(vendor: HostVendorId, ask: Parameters<LlmHostRoad>[0], emit: Parameters<LlmHostRoad>[1], signal: AbortSignal, options: { apiBaseUrl?: string; changed?: () => void } = {}): Promise<boolean> {
  if (vendor === 'huggingface') {
    emit({ title: vendorLabel(vendor), words: 'Sign out with /logins huggingface. Existing endpoints keep billing until paused or deleted.' })
    return false
  }
  const choice = await ask({ step: 'host-key-manage', title: vendorLabel(vendor) + ' API key', found: 'Manage the saved key. Removing it does not stop rented machines or their bills.', willRun: '', rows: [{ value: 'replace', label: 'Replace key' }, { value: 'remove', label: 'Remove key' }, { value: 'cancel', label: 'Cancel' }] })
  if (signal.aborted) return false
  if (choice === 'remove') {
    const confirm = await ask({ step: 'host-key-remove', title: 'Remove key — ' + vendorLabel(vendor), found: 'Rented machines and disks keep billing. You can connect again to manage them.', willRun: 'Only the saved key is removed; nothing is stopped or deleted at the provider.', rows: [{ value: 'remove', label: 'Remove key' }, { value: 'cancel', label: 'Cancel' }] })
    if (confirm !== 'remove' || signal.aborted) return false
    saveVendorKey(vendor, null)
    options.changed?.()
    return true
  }
  if (choice !== 'replace') return false
  const help = HOST_VENDOR_INFO[vendor].keyHelp
  let found = help
  for (;;) {
    const entered = await ask({ step: vendor + '-key', title: vendorLabel(vendor) + ' API key', found, willRun: 'The new key is checked before replacing the saved key. Nothing is rented.', secret: true })
    if (signal.aborted || entered === null || !entered.trim() && found === help) return false
    if (!entered.trim()) continue
    const key = entered.trim()
    const checked = await checkVendorKey(vendor, key, options.apiBaseUrl, signal)
    if (typeof checked === 'string') { found = checked + ' · the saved key was kept'; continue }
    signal.throwIfAborted()
    saveVendorKey(vendor, key)
    options.changed?.()
    return true
  }
}
