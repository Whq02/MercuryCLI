import { armedRelay } from '../../models/agent-host/remote/relayArm.js'
import { untrustedWorkspaceHeadless } from '../../platform/config/trust.js'
import { isSettingSourceAllowedAtLaunch, isSettingSourceEnabled } from '../../platform/settings/settingSources.js'

const checkoutIsTheSentCommit = (): boolean => armedRelay() !== undefined

export function checkoutInstructionsHeld(): boolean {
  return untrustedWorkspaceHeadless() && !checkoutIsTheSentCommit()
}

export function checkoutInstructionsOn(source: 'projectSettings' | 'localSettings'): boolean {
  return checkoutIsTheSentCommit() ? isSettingSourceAllowedAtLaunch(source) : isSettingSourceEnabled(source)
}
