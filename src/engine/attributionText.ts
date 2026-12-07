import { getInitialSettings } from '../platform/settings/settings.js'

type AttributionTexts = {
  commit: string
  pr: string
}

const MERCURY_COMMIT_ATTRIBUTION = 'Co-Authored-By: Mercury <https://mercury-cli.ai>'
const MERCURY_PR_ATTRIBUTION = 'Generated with [Mercury CLI](https://mercury-cli.ai)'

export function getAttributionTexts(): AttributionTexts {
  const credit = getInitialSettings().credit
  const mercury = credit?.mercury === true
  return {
    commit: credit?.lines?.commit ?? (mercury ? MERCURY_COMMIT_ATTRIBUTION : ''),
    pr: credit?.lines?.pr ?? (mercury ? MERCURY_PR_ATTRIBUTION : ''),
  }
}
