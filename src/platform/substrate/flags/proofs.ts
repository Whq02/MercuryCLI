import type { FlagSpec } from './spec.js'

export const PROOFS_FLAGS: readonly FlagSpec[] = [
  { env: 'MERCURY_PROOF', kind: 'value', summary: 'marks the process as a proof: the credential writers refuse a write into the account\'s own ~/.mercury (a proof writes only under a scratch home). A script named prove-* is a proof with or without the mark', off: 'unset ⇒ only a prove-* script name marks a proof' },
  { env: 'MERCURY_LOCAL_FIT_MACHINE', kind: 'value', summary: 'proof seam: JSON describing a stand-in machine (platform, ramBytes, availableRamBytes, chip, gpuState, gpu) read uniformly by every reader in src/models/local-fit/ on every OS so local-fit and Copyedit proofs never depend on host-OS preloads; never set in production', off: 'unset ⇒ live machine memory and GPU probing' },
]
