import { readFileSync } from 'node:fs'
import { parseEnginesNode, POLICY_SOURCES, posixRefusals, SPLASH_SKIP_FLAGS, SPLASH_SKIP_VERBS, STATIC_BANNER_TONES, UI_HEAP_ARG, VENDORED_RUNTIME_POSIX, VENDORED_RUNTIME_WIN32 } from '../../scripts/release/launcherTemplates.mjs'

const family = process.argv[2]
if (family !== 'unix' && family !== 'windows') throw new Error('policy.mjs takes the target family: unix or windows')
const p = parseEnginesNode(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).engines.node)
const literal = value =>
  `"${[...String(value)].map(ch => (ch === '"' || ch === '\\' ? `\\${ch}` : ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f ? `\\u{${ch.codePointAt(0).toString(16)}}` : ch)).join('')}"`
const list = values => `&[${values.map(literal).join(',')}]`
const lines = [
  ...POLICY_SOURCES.map(path => `// reads ${path}`),
  `const NODE_MINIMUM: (u32, u32, u32) = (${p.major}, ${p.minorFloor}, ${p.patchFloor});`,
  `const UI_HEAP_ARG: &str = ${literal(UI_HEAP_ARG)};`,
  `const SKIP_VERBS: &[&str] = ${list(SPLASH_SKIP_VERBS)};`,
  `const SKIP_FLAGS: &[&str] = ${list(SPLASH_SKIP_FLAGS)};`,
]
if (family === 'unix') {
  const words = posixRefusals(p)
  const said = rows => literal(rows.map(row => `${row}\n`).join(''))
  lines.push(
    `const VENDORED_RUNTIME: &[&str] = ${list(VENDORED_RUNTIME_POSIX.split('/'))};`,
    `const NODE_MISSING: &str = ${said(words.nodeMissing)};`,
    `const NODE_UNSUPPORTED: &str = ${said(words.nodeUnsupported)};`,
    `const BUNDLE_MISSING: &str = ${said(words.bundleMissing)};`,
    `const BANNER_TONES: [(&str, &str); 3] = [${[1, 2, 3].map(depth => `(${literal(`\x1b[${STATIC_BANNER_TONES[depth].red}m`)}, ${literal(`\x1b[${STATIC_BANNER_TONES[depth].muted}m`)})`).join(', ')}];`,
  )
} else {
  lines.push(
    `const NODE_RANGE: &str = ${literal(p.range)};`,
    `const VENDORED_RUNTIME: &[&str] = ${list(VENDORED_RUNTIME_WIN32.split('\\'))};`,
  )
}
process.stdout.write(lines.join('\n') + '\n')
