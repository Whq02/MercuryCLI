import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { BUN } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const check = spawnSync(BUN, [join(root, 'scripts/sdk/generate.ts'), '--check'], { cwd: root, encoding: 'utf8', timeout: 120000 })
const lines = check.stdout.split('\n').filter(line => line !== '')
const named = (word: string): string[] => lines.filter(line => line.startsWith(`${word} `)).map(line => relative(root, line.slice(word.length + 1)).replaceAll('\\', '/'))
const drifted = named('DRIFT')
const same = named('SAME')
assert.deepEqual(drifted, [], `these generated files are not what scripts/sdk/generate.ts writes from the product's definitions today: ${drifted.join(', ')}; run bun scripts/sdk/generate.ts and commit what it writes (a generated file is never edited by hand: the generator is)`)
assert.equal(check.status, 0, `bun scripts/sdk/generate.ts --check exited ${check.status ?? check.signal}${check.error ? `: ${check.error.message}` : ''}\n${check.stdout}${check.stderr}`)
assert(same.length > 0 && same.length === lines.length, `bun scripts/sdk/generate.ts --check named no file it compared, or said something else:\n${check.stdout}`)
console.log(`PASS the ${same.length} generated files are what scripts/sdk/generate.ts writes from the product's definitions today: ${same.join(', ')}`)
