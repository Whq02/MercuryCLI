#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1d01'
const HOLDER = 'lane-a'
const INTRUDER = 'lane-b'
const WHERE = 'fix: a write target is resolved through its symlinks and its on-disk spelling against the worktree root before it is projected to a repository-relative key (src/crew/leases/store.ts); a move passes both its ends, and a set of writes passes every member, through assertLeaseAllowsWrite before the first byte lands (src/permissions/rules/filesystem.ts, src/tools/change-set/ChangeSetTool.ts, src/tools/ast-edit/AstEditTool.ts, src/tools/lsp/mercury-ops/apply.ts and pathRename.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 800)} — ${WHERE}`}`)
}
function skip(label: string, why: string): void {
  console.log(`  [SKIP] ${label} — ${why}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the lease paths proof ran past 240s: a write or a lease call never returned; the last section printed above names the case. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

let links = true
const world = await openLaneWorld('crew-lease-paths', SESSION, {
  'package.json': JSON.stringify({ name: 'lease-paths-probe', private: true }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true }, include: ['**/*.ts'] }),
  'owned/edit.ts': "export const viaDoor = 'base'\n",
  'owned/aliased.ts': "export const viaAlias = 'base'\n",
  'owned/case.ts': "export const viaCase = 'base'\n",
  'owned/shell.txt': 'base\n',
  'owned/move-out.ts': 'export const movedOut = 1\n',
  'owned/lsp-out.ts': 'export const lspOut = 1\n',
  'owned/shell-out.txt': 'base\n',
  'free/move-in.ts': 'export const movedIn = 1\n',
  'free/lsp-in.ts': 'export const lspIn = 1\n',
  'free/shell-in.txt': 'base\n',
  'free/copy-source.txt': 'base\n',
  'set/one.ts': "export const one = 'base'\n",
  'set/held/two.ts': "export const two = 'base'\n",
  'set/three.ts': "export const three = 'base'\n",
  'ast/open.ts': 'declare function compute(n: number): number\nexport const open = compute(1)\n',
  'ast/held/shut.ts': 'declare function compute(n: number): number\nexport const shut = compute(2)\n',
  'fan/decl.ts': 'export const fanBudget: number = 1\n',
  'fan/held/user.ts': 'import { fanBudget } from "../decl"\nexport const fanTwice: number = fanBudget * 2\n',
}, seed => {
  links = accountLinks(seed.root)
  symlinkSync('../owned', join(seed.root, 'free', 'door'), 'junction')
  if (links) symlinkSync('../owned/aliased.ts', join(seed.root, 'free', 'alias.ts'), 'file')
  seed.git('add', '--all')
  seed.git('commit', '--quiet', '-m', 'links')
})
const abs = (rel: string): string => join(world.root, rel)
const anchorOf = (read: Driven): string => /\(anchor: (fa:[0-9a-f]+)\)/.exec(read.text)?.[1] ?? ''
const refusedOk = (result: Driven): boolean => result.isError || /"ok":\s*false/.test(result.text)

async function refused(label: string, leasedPath: string, attempt: () => Promise<Driven>): Promise<void> {
  const before = world.snapshot()
  const index = readFileSync(join(world.root, '.git', 'index'))
  const result = await attempt()
  const changed = world.changedSince(before)
  if (!readFileSync(join(world.root, '.git', 'index')).equals(index)) changed.push('.git/index')
  const absent = [[HOLDER, 'the holder'], [leasedPath, 'the leased path']].filter(([value]) => !result.text.includes(value!)).map(([value, what]) => `${what} ${value}`)
  check(label, result.isError && changed.length === 0 && absent.length === 0, `changed on disk: ${changed.join(', ') || 'nothing'}; the result lacks ${absent.join('; ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 260))}`)
}

try {
  const holder = await world.lane(HOLDER)
  const intruder = await world.lane(INTRUDER)
  const took = await holder.call('mcp__mercury__lease_take', { paths: ['owned/', 'set/held/', 'ast/held/', 'fan/held/'] })
  check(`${HOLDER} leases owned/, set/held/, ast/held/ and fan/held/`, !took.isError && ['owned/', 'set/held/', 'ast/held/', 'fan/held/'].every(path => took.text.includes(path)), took.text.slice(0, 300))

  console.log('\n── a symlink into a leased directory ──')
  await refused('Edit through a directory symlink (free/door/edit.ts) is refused by the lease on owned/', 'owned/', async () => {
    await intruder.call('Read', { file_path: abs('free/door/edit.ts') })
    return intruder.call('Edit', { file_path: abs('free/door/edit.ts'), old_string: "'base'", new_string: "'through the door'" })
  })
  await refused('Write of a new file through the same symlink is refused', 'owned/', () => intruder.call('Write', { file_path: abs('free/door/created.ts'), content: 'export const created = 1\n' }))
  await refused('a shell redirect through the same symlink is refused', 'owned/', () => intruder.call('Bash', { command: "printf 'through the door\\n' > free/door/shell.txt" }))
  const throughFileLink = 'Edit of a file symlink (free/alias.ts) whose target is leased is refused'
  if (!links) skip(throughFileLink, LINK_PRIVILEGE)
  else await refused(throughFileLink, 'owned/', async () => {
    await intruder.call('Read', { file_path: abs('free/alias.ts') })
    return intruder.call('Edit', { file_path: abs('free/alias.ts'), old_string: "'base'", new_string: "'through the alias'" })
  })

  console.log('\n── a case-variant path ──')
  if (existsSync(abs('OWNED/CASE.TS'))) {
    await refused('Edit of OWNED/CASE.TS on a case-insensitive disk is refused by the lease on owned/', 'owned/', async () => {
      await intruder.call('Read', { file_path: abs('OWNED/CASE.TS') })
      return intruder.call('Edit', { file_path: abs('OWNED/CASE.TS'), old_string: "'base'", new_string: "'shouted'" })
    })
    await refused('a shell redirect to OWNED/Shell.txt is refused too', 'owned/', () => intruder.call('Bash', { command: "printf 'shouted\\n' > OWNED/Shell.txt" }))
  } else {
    skip('case-variant paths', 'this disk is case-sensitive, so OWNED/CASE.TS names a different file')
  }

  console.log('\n── a move whose source or destination is leased ──')
  await refused('ChangeSet cannot move a leased file out', 'owned/', async () => intruder.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs('owned/move-out.ts'), expected_anchor: anchorOf(await intruder.call('Read', { file_path: abs('owned/move-out.ts') })), op: 'move', new_path: abs('free/moved-out.ts') }] }))
  await refused('ChangeSet cannot move a file into a leased directory', 'owned/', async () => intruder.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs('free/move-in.ts'), expected_anchor: anchorOf(await intruder.call('Read', { file_path: abs('free/move-in.ts') })), op: 'move', new_path: abs('owned/moved-in.ts') }] }))
  const lspMove = async (from: string, to: string): Promise<Driven> => {
    const move = { filePath: abs(from), newPath: abs(to) }
    const preview = await intruder.call('LspMoveFile', move)
    return intruder.call('LspMoveFile', { ...move, apply: true, ...(typeof preview.data?.plan === 'string' ? { plan: preview.data.plan } : {}) })
  }
  await refused('LspMoveFile cannot move a leased file out', 'owned/', () => lspMove('owned/lsp-out.ts', 'free/lsp-moved-out.ts'))
  await refused('LspMoveFile cannot move a file into a leased directory', 'owned/', () => lspMove('free/lsp-in.ts', 'owned/lsp-moved-in.ts'))
  await refused('mv cannot move a leased file out', 'owned/', () => intruder.call('Bash', { command: 'mv owned/shell-out.txt free/shell-moved-out.txt' }))
  await refused('mv cannot move a file into a leased directory', 'owned/', () => intruder.call('Bash', { command: 'mv free/shell-in.txt owned/shell-moved-in.txt' }))
  await refused('cp cannot copy a file into a leased directory', 'owned/', () => intruder.call('Bash', { command: 'cp free/copy-source.txt owned/copied-in.txt' }))
  const copiedOut = await intruder.call('Bash', { command: 'cp owned/shell.txt free/copied-out.txt' })
  check('cp may read a leased file and write the copy to an unleased path', !copiedOut.isError && world.has('free/copied-out.txt'), copiedOut.text.slice(0, 260))

  console.log('\n── a set of writes with one leased member writes nothing at all ──')
  await refused('ChangeSet: three members, the second under set/held/', 'set/held/', async () => {
    const member = async (rel: string, name: string): Promise<Record<string, unknown>> => ({ file_path: abs(rel), expected_anchor: anchorOf(await intruder.call('Read', { file_path: abs(rel) })), hunks: [{ lines: '1', replace: `export const ${name} = 'written'` }] })
    return intruder.call('ChangeSet', { op: 'apply', changes: [await member('set/one.ts', 'one'), await member('set/held/two.ts', 'two'), await member('set/three.ts', 'three')] })
  })
  await refused('AstEdit: one rewrite over a folder that holds a leased file', 'ast/held/', async () => {
    const rewrite = { pattern: 'compute($X)', rewrite: 'derive($X)', path: abs('ast') }
    const dry = await intruder.call('AstEdit', rewrite)
    return intruder.call('AstEdit', { ...rewrite, apply: true, plan: /plan: (ae-[0-9a-f]{12})/.exec(dry.text)?.[1] ?? '' })
  })
  await refused('LspRename: a rename started in an unleased file that reaches a leased one', 'fan/held/', async () => {
    await intruder.call('Read', { file_path: abs('fan/decl.ts') })
    await intruder.call('Read', { file_path: abs('fan/held/user.ts') })
    const rename = { filePath: abs('fan/decl.ts'), line: 1, character: 14, newName: 'fanSpend' }
    const preview = await intruder.call('LspRename', rename)
    return intruder.call('LspRename', { ...rename, apply: true, ...(typeof preview.data?.plan === 'string' ? { plan: preview.data.plan } : {}) })
  })

  console.log('\n── what cannot be leased ──')
  for (const path of ['.git/', '.git/index', '.mercury/', '../outside.ts']) {
    const result = await intruder.call('mcp__mercury__lease_take', { paths: [path] })
    check(`lease_take refuses ${path}`, refusedOk(result), result.text.slice(0, 260))
  }
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
