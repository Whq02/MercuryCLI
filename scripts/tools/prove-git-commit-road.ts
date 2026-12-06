;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { GitTool } = await import('../../src/tools/git/GitTool.ts')
const prompt = await GitTool.prompt({} as never)
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}`}`)
}
check('Git names its own work without describing another tool', prompt.startsWith('Inspect local repositories') && !/Bash|\bRead\b|optional typed/.test(prompt), prompt)
check('the description stays under 300 bytes without a second operation schema', Buffer.byteLength(prompt) <= 300 && !prompt.includes('op:"'), prompt)
check('the partial-commit effect lives in its field, not the description', !prompt.includes('later group'), prompt)
console.log(`git-commit-road: ${failures} failures`)
process.exit(failures ? 1 : 0)
