import { useState } from 'react'
import { useLoad } from '../../../screen/effects/effects.js'
import { openBrowser } from '../../../platform/host-os/browser.js'
import { XAI_MANAGEMENT_KEY_PAGE } from '../../roads/xai/xaiUsageState.js'
import { MISTRAL_ADMIN_KEY_PAGE } from '../../roads/mistral/mistralUsageState.js'
import { KEY_PAGES, keyPageLine, keyPageMenuWord, type KeyFamilyValue } from './loginFamilyRows.js'

export type KeyPageId = Exclude<KeyFamilyValue, 'gemini'> | 'xai-management' | 'mistral-admin'

const XAI_MANAGEMENT_KEYS = 'console.x.ai/team/default/management-keys'
const MISTRAL_ADMIN = 'admin.mistral.ai'

export function keyPageOf(id: KeyPageId): { address: string; line: (opened: boolean) => string } {
  if (id === 'xai-management') return { address: `https://${XAI_MANAGEMENT_KEYS}`, line: opened => (opened ? `${XAI_MANAGEMENT_KEYS} is open in your browser: an optional management key from there unlocks the team usage meter.` : XAI_MANAGEMENT_KEY_PAGE) }
  if (id === 'mistral-admin') return { address: `https://${MISTRAL_ADMIN}`, line: opened => (opened ? `${MISTRAL_ADMIN} is open in your browser: an optional Admin API key from its API keys (Enterprise plans) unlocks the organisation usage meter and spend limit.` : MISTRAL_ADMIN_KEY_PAGE) }
  return { address: `https://${KEY_PAGES[id]}`, line: opened => (opened ? `${KEY_PAGES[id]} is open in your browser: sign in, ${keyPageMenuWord(id)}, create, paste it here.` : keyPageLine(id)) }
}

export function askKeyPage(id: KeyPageId): Promise<boolean> {
  return openBrowser(keyPageOf(id).address)
}

export function useKeyPageLine(id: KeyPageId | null): string | null {
  const [opened, setOpened] = useState<KeyPageId | null>(null)
  useLoad(signal => {
    if (id === null) return
    void askKeyPage(id).then(answer => {
      if (answer && !signal.aborted) setOpened(id)
    })
  }, [id])
  return id === null ? null : keyPageOf(id).line(opened === id)
}
