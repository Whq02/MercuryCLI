import { CritterSelect } from './CritterSelect.js'
import type { LocalJSXCommandCall } from '../catalogue/command.js'
import { isCritterShown, setCritterShown } from '../../screen/widgets/sessionAccent.js'

export function critterVisibilityReceipt(shown: boolean, changed: boolean): string {
  if (!changed) {
    return shown
      ? 'critter is already on — kept across relaunches'
      : 'critter is already off — click the thinking verb to change colours; kept across relaunches'
  }
  return shown
    ? 'critter on — shown in the working band; kept across relaunches'
    : 'critter off — working line moves left; click the thinking verb to change colours; kept across relaunches'
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  const token = (args ?? '').trim().toLowerCase()
  if (token === 'off' || token === 'on') {
    const next = token === 'on'
    const changed = isCritterShown() !== next
    setCritterShown(next)
    onDone(critterVisibilityReceipt(next, changed))
    return null
  }
  if (token !== '') {
    onDone(`unknown /critter argument '${token}' — use /critter, /critter off, or /critter on`)
    return null
  }
  return <CritterSelect onClose={(value?: unknown, options?: Parameters<typeof onDone>[1]) => { const v = typeof value === 'string' ? value : undefined; onDone(v, options ?? (v === undefined ? { display: 'skip' } : undefined)) }} />
}
