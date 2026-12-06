import { join } from 'node:path'

const root = process.env.PROVE_SRC ?? join(import.meta.dir, '../../src')
const source = await import(join(root, 'platform/settings/settingSources.ts'))
let failures = 0
function check(name: string, actual: unknown, wanted: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}; change the matching list or label function in src/platform/settings/settingSources.ts`}`)
  if (!ok) failures++
}
const keys = ['userSettings', 'projectSettings', 'localSettings', 'flagSettings', 'policySettings']
check('stored precedence', source.SETTING_SOURCES, keys)
check('save target order', source.SOURCES, ['localSettings', 'projectSettings', 'userSettings'])
for (const name of ['getSettingSourceName', 'getSourceDisplayName', 'getSettingSourceDisplayNameLowercase', 'getSettingSourceDisplayNameCapitalized']) {
  check(`${name} does not label unknown sources`, source[name]('nonsense'), undefined)
}
check('capitalized domain stays narrow', ['toolsNarrowing', 'mcpServerPolicy'].map(source.getSettingSourceDisplayNameCapitalized), [undefined, undefined])
check('layer spelling keeps order and repeats', source.parseSettingSourcesFlag(' local, ,user,project,local,'), ['localSettings', 'userSettings', 'projectSettings', 'localSettings'])
check('empty layer spelling', source.parseSettingSourcesFlag(''), [])
try {
  source.parseSettingSourcesFlag('elsewhere')
  check('unknown layer refused', false, true)
} catch {
}
console.log(`${failures ? 'FAIL' : 'PASS'} settings source labels: ${failures} failures`)
process.exit(failures ? 1 : 0)
