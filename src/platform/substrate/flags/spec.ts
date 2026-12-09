type FlagKind = 'default-on' | 'opt-in' | 'value' | 'mixed'

export interface FlagSpec {
  env: string
  kind: FlagKind
  summary: string
  off: string
  selfStamped?: true
}
