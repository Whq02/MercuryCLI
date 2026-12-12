import { isExtendedCsiSafe } from '../terminal-session/capabilities.js'
import { terminalTextCells } from '../terminal-session/terminalTextCells.js'
import { CLEAR_TAB_STATUS, wrapForMultiplexer } from '../termio/osc.js'
import { TEARDOWN_SUITE } from '../../../platform/terminal/teardown.js'

export type TeardownHost = {
  altScreenActive: boolean
  tabStatusSupported: boolean
  write: (bytes: string) => void
  drainStdin: () => void
  resetPointer: (write: (s: string) => void) => void
}

export function runTeardownSuite(host: TeardownHost): void {
  for (const step of TEARDOWN_SUITE) {
    switch (step.kind) {
      case 'bytes':
        if (step.when === 'extended-csi' && !isExtendedCsiSafe()) break
        if (step.when === 'alt-only' && !host.altScreenActive) break
        if (step.when === 'explicit-bidi' && !terminalTextCells().explicitBidi) break
        if (step.when === 'tab-status') {
          if (host.tabStatusSupported) host.write(wrapForMultiplexer(CLEAR_TAB_STATUS))
          break
        }
        host.write(step.bytes)
        break
      case 'pointer-reset':
        host.resetPointer(host.write)
        break
      case 'drain-stdin':
        host.drainStdin()
        break
    }
  }
}
