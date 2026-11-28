import type { LocalCommandCall } from '../catalogue/command.js'
import { enterConcourse } from '../../screen/routes/surfaceRoute.js'
import { isFullscreenEnvEnabled } from '../../screen/fullscreen-layout/fullscreen.js'

export const call: LocalCommandCall = async () => {
  if (!isFullscreenEnvEnabled()) {
    return {
      type: 'text',
      value:
        'The Session Manager needs the fullscreen surface (MERCURY_FULLSCREEN=0 boots). Boot with the Session Manager policy set, or from a fullscreen session run /concourse.',
    }
  }
  const res = enterConcourse()
  if (!res.ok) {
    return {
      type: 'text',
      value:
        res.code === 'already-current'
          ? 'The Session Manager is already open.'
          : `The Session Manager is unavailable — ${res.reason}`,
    }
  }
  return {
    type: 'text',
    value: 'Session Manager opened — esc returns to the root chat.',
  }
}
