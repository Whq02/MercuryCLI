import type { CopyeditEngineRow, CopyeditLocalRow } from '../engine.js'
import { GOHUMANIZE_RECIPE, HUMANIZER_RECIPE } from './local/recipes.js'

const HUMANIZER_KV_BYTES = 469_762_048
const GOHUMANIZE_KV_BYTES = 1_207_959_552

const humanizer = (size: string, bytes: number, sha256: string): CopyeditLocalRow => ({
  kind: 'local',
  id: `humanizer-${size.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  label: `Humanizer · ${size}`,
  group: 'humanizer',
  repo: 'jialinyyzz/humanizer',
  revision: '2e57b6528a4070c33f3e09ca24e3325a84272f68',
  file: `humanizer-12b-${size}.gguf`,
  bytes,
  sha256,
  cacheBytes: HUMANIZER_KV_BYTES,
  needsBuild: 11335,
  recipe: HUMANIZER_RECIPE,
})

export const COPYEDIT_ROWS: readonly CopyeditEngineRow[] = [
  humanizer('Q8_0', 12_669_630_368, '8d7a457b56de6530eaaf0151ccfa7550a4b20dab979737e259da9c63e960e0b0'),
  humanizer('Q6_K', 10_029_799_584, 'c98f03bb9e71456181f99b0e1d3391e07ce1afc357f9db4c33d6d379b8dd9f0d'),
  humanizer('Q4_K_M', 7_625_160_864, '2229574dec5178629575ee4a153dfee7d9e924ab997d0ad9d2ac622b67e44834'),
  humanizer('Q3-QAT', 5_587_794_816, '307bbfdf66fb22bf98aaa93fe7d54a713bf167e646073dc0cf10870b1525eb94'),
  humanizer('IQ2_XS-QAT', 3_893_632_896, '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5'),
  {
    kind: 'local',
    id: 'light-q4-k-m',
    label: 'Light humanizer · Q4_K_M',
    group: 'light',
    repo: 'gohumanize/gohumanize-open-humanizer',
    revision: '1c380827d99255df007f4a9f87eaa7d5ea8eb90e',
    file: 'gguf/gohumanize-open-humanizer-Q4_K_M.gguf',
    bytes: 2_497_280_928,
    sha256: 'eeeea25b981f1e0f0da2f16cbc8d62082f26880d19270a6d38134595d2805cb6',
    cacheBytes: GOHUMANIZE_KV_BYTES,
    recipe: GOHUMANIZE_RECIPE,
  },
]

export function copyeditRow(id: string, rows: readonly CopyeditEngineRow[] = COPYEDIT_ROWS): CopyeditEngineRow | undefined {
  return rows.find(row => row.id === id)
}
