import type { FlagSpec } from './spec.js'

export const PROOFS_FLAGS: readonly FlagSpec[] = [
  { env: 'MERCURY_PROOF', kind: 'value', summary: 'marks the process as a proof: the credential writers refuse a write into the account\'s own ~/.mercury (a proof writes only under a scratch home). A script named prove-* is a proof with or without the mark', off: 'unset ⇒ only a prove-* script name marks a proof' },
]
