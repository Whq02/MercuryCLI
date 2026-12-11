import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [receipt, world, program] = process.argv.slice(2)
const root = join(world, 'account', 'root')
const spare = join(world, 'spare')
const elsewhere = join(world, 'elsewhere')
for (const folder of [root, spare, elsewhere]) mkdirSync(folder, { recursive: true })
writeFileSync(join(root, 'kept'), 'made by the proof\n')
const child = join(elsewhere, 'child.cjs')
writeFileSync(child, "const fs = require('node:fs')\nconst [root, spare] = process.argv.slice(2)\nfs.rmSync(root, { recursive: true, force: true })\nfs.symlinkSync(spare, root, 'junction')\n")
const ran = spawnSync(program, [child, root, spare], { cwd: elsewhere, encoding: 'utf8', timeout: 60_000, windowsHide: true })
const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
const stands = lstatSync(root).isDirectory() && existsSync(join(root, 'kept'))
writeFileSync(receipt, JSON.stringify({ status: ran.status, refusals: said.split('\n').filter(line => line.startsWith('proof guard:') && line.includes(' refused: ')), said: said.slice(-600), stands }))
