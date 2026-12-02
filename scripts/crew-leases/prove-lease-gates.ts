#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven, type Lane } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1c01'
const HOLDER = 'lane-a'
const INTRUDER = 'lane-b'
const WHERE = 'fix: Gate C re-checks the lease where the bytes are written, after every ask is answered — writeUnderLease around the rename in runTextChangeSetCommit (src/tools/engines/change-transaction/changeSetCommit.ts) and in writeTextContent (src/platform/files/file.ts), and the shell re-checks its visible targets before it spawns (src/tools/shell/pathValidation.ts); Gate A answers a lease deny in every permission mode (src/permissions/rules/filesystem.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 800)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the lease gates proof ran past 240s: a write or a lease call never returned; the last section printed above names the tool. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const NOTEBOOK = `${JSON.stringify({ cells: [{ cell_type: 'code', id: 'cell-one', metadata: {}, execution_count: null, outputs: [], source: ['value = 1'] }], metadata: { language_info: { name: 'python' } }, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`
const TOOLS = ['Edit', 'Write', 'NotebookEdit', 'ChangeSet', 'AstEdit', 'LspRename', 'Git', 'Bash'] as const
const MODES = ['default', 'dontAsk', 'implement', 'sovereign'] as const
const raceDir = (tool: string): string => `race-${tool.toLowerCase()}`
const raceFiles = (tool: string): Record<string, string> => ({
  [`${raceDir(tool)}/edit.ts`]: `export const raced = 'base'\n`,
  [`${raceDir(tool)}/notebook.ipynb`]: NOTEBOOK,
  [`${raceDir(tool)}/ast.ts`]: 'declare function compute(n: number): number\nexport const racedAst = compute(1)\n',
  [`${raceDir(tool)}/lsp.ts`]: 'export const racedBudget: number = 1\n',
  [`${raceDir(tool)}/shell.txt`]: 'base\n',
  [`${raceDir(tool)}/conflict.txt`]: 'base\n',
})

const world = await openLaneWorld('crew-lease-gates', SESSION, {
  'package.json': JSON.stringify({ name: 'lease-gates-probe', private: true }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true }, include: ['**/*.ts'] }),
  'quiet/read.ts': 'export const quiet = 1\n',
  'owned/read.ts': 'export const readable = 1\n',
  ...Object.assign({}, ...MODES.map(mode => ({ [`owned/mode-${mode}.ts`]: `export const mode = 'base'\n` }))),
  'hooked/file.ts': 'export const hooked = \'base\'\n',
  ...Object.assign({}, ...TOOLS.map(raceFiles)),
}, seed => {
  const conflicted = TOOLS.map(tool => `${raceDir(tool)}/conflict.txt`)
  seed.git('switch', '--quiet', '-c', 'other')
  for (const file of conflicted) seed.put(file, 'theirs\n')
  seed.git('commit', '--quiet', '-am', 'theirs')
  seed.git('switch', '--quiet', 'main')
  for (const file of conflicted) seed.put(file, 'ours\n')
  seed.git('commit', '--quiet', '-am', 'ours')
  try {
    seed.git('merge', '--no-edit', 'other')
  } catch {
    return
  }
  throw new Error('the scratch repository did not reach a conflicted merge')
})
const abs = (rel: string): string => join(world.root, rel)
const anchorOf = (read: Driven): string => /\(anchor: (fa:[0-9a-f]+)\)/.exec(read.text)?.[1] ?? ''
const storeFile = join(world.root, '.mercury', 'project-leases.sqlite')
const names = (result: Driven, leasedPath: string): string[] => [[HOLDER, 'the holder'], [SESSION, 'its session'], [leasedPath, 'the leased path']].filter(([value]) => !result.text.includes(value!)).map(([value, what]) => `${what} ${value}`)

type Racer = (lane: Lane, dir: string, onAsk: () => Promise<void>) => Promise<Driven>
const RACERS: Record<(typeof TOOLS)[number], Racer> = {
  Edit: async (lane, dir, onAsk) => {
    await lane.call('Read', { file_path: abs(`${dir}/edit.ts`) })
    return lane.call('Edit', { file_path: abs(`${dir}/edit.ts`), old_string: "'base'", new_string: "'raced'" }, { onAsk })
  },
  Write: async (lane, dir, onAsk) => {
    await lane.call('Read', { file_path: abs(`${dir}/edit.ts`) })
    return lane.call('Write', { file_path: abs(`${dir}/edit.ts`), content: "export const raced = 'raced'\n" }, { onAsk })
  },
  NotebookEdit: async (lane, dir, onAsk) => {
    await lane.call('Read', { file_path: abs(`${dir}/notebook.ipynb`) })
    return lane.call('NotebookEdit', { notebook_path: abs(`${dir}/notebook.ipynb`), cell_id: 'cell-one', new_source: 'value = 2', edit_mode: 'replace' }, { onAsk })
  },
  ChangeSet: async (lane, dir, onAsk) => {
    const read = await lane.call('Read', { file_path: abs(`${dir}/edit.ts`) })
    return lane.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs(`${dir}/edit.ts`), expected_anchor: anchorOf(read), hunks: [{ lines: '1', replace: "export const raced = 'raced'" }] }] }, { onAsk })
  },
  AstEdit: async (lane, dir, onAsk) => {
    const rewrite = { pattern: 'compute($X)', rewrite: 'derive($X)', path: abs(`${dir}/ast.ts`) }
    const dry = await lane.call('AstEdit', rewrite)
    return lane.call('AstEdit', { ...rewrite, apply: true, plan: /plan: (ae-[0-9a-f]{12})/.exec(dry.text)?.[1] ?? '' }, { onAsk })
  },
  LspRename: async (lane, dir, onAsk) => {
    await lane.call('Read', { file_path: abs(`${dir}/lsp.ts`) })
    const rename = { filePath: abs(`${dir}/lsp.ts`), line: 1, character: 14, newName: 'racedSpend' }
    const preview = await lane.call('LspRename', rename)
    return lane.call('LspRename', { ...rename, apply: true, ...(typeof preview.data?.plan === 'string' ? { plan: preview.data.plan } : {}) }, { onAsk })
  },
  Git: async (lane, dir, onAsk) => {
    const listed = await lane.call('Git', { op: 'conflicts', cwd: world.root })
    const region = listed.text.slice(listed.text.indexOf(` ${dir}/conflict.txt (`)).match(/gr-[a-f0-9]+/)?.[0] ?? ''
    return lane.call('Git', { op: 'resolve', cwd: world.root, resolutions: [{ region, take: 'theirs' }] }, { onAsk })
  },
  Bash: (lane, dir, onAsk) => lane.call('Bash', { command: `printf 'raced\\n' > ${dir}/shell.txt` }, { onAsk }),
}

try {
  const holder = await world.lane(HOLDER)
  const intruder = await world.lane(INTRUDER)

  console.log('\n── a session in which nobody leases pays nothing ──')
  const quietRead = await intruder.call('Read', { file_path: abs('quiet/read.ts') })
  const quietEdit = await intruder.call('Edit', { file_path: abs('quiet/read.ts'), old_string: 'quiet = 1', new_string: 'quiet = 2' })
  check('with no lease anywhere a read and a write succeed and neither creates the lease store', !quietRead.isError && !quietEdit.isError && !existsSync(storeFile), `store present: ${existsSync(storeFile)}; read: ${quietRead.text.slice(0, 120)}; edit: ${quietEdit.text.slice(0, 120)} — the gates must test for the store before they open it`)

  console.log('\n── a lease taken after the permission check and before the write ──')
  for (const tool of TOOLS) {
    const dir = raceDir(tool)
    const before = world.snapshot()
    const index = readFileSync(join(world.root, '.git', 'index'))
    let took: Driven | null = null
    const result = await RACERS[tool](intruder, dir, async () => {
      took ??= await holder.call('mcp__mercury__lease_take', { paths: [`${dir}/`] })
    })
    const taken = took as Driven | null
    const changed = world.changedSince(before)
    if (!readFileSync(join(world.root, '.git', 'index')).equals(index)) changed.push('.git/index')
    check(`${tool}: the ask was raised and ${HOLDER} took ${dir}/ while it stood open`, result.asks.length > 0 && taken !== null && !taken.isError && taken.text.includes(`${dir}/`), `asks: ${result.asks.length}; lease_take: ${taken?.text.slice(0, 200) ?? 'never called'}`)
    const absent = names(result, `${dir}/`)
    check(`${tool}: the approved write is refused where the bytes are written, by the holder's name, and nothing changes`, result.isError && changed.length === 0 && absent.length === 0, `changed on disk: ${changed.join(', ') || 'nothing'}; the result lacks ${absent.join('; ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 240))}`)
  }

  console.log('\n── a lease taken between a commit\'s own check and its rename ──')
  const { _setBeforeRenameHookForProofs } = await import('../../src/tools/engines/change-transaction/changeSetCommit.ts')
  const hookedRead = await intruder.call('Read', { file_path: abs('hooked/file.ts') })
  let granted: boolean | null = null
  let fired = 0
  _setBeforeRenameHookForProofs(async () => {
    fired++
    if (granted !== null) return
    const answer = await holder.call('mcp__mercury__lease_take', { paths: ['hooked/'] })
    granted = !answer.isError && /"ok":\s*true/.test(answer.text)
  })
  const startedAt = performance.now()
  const hooked = await intruder.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs('hooked/file.ts'), expected_anchor: anchorOf(hookedRead), hunks: [{ lines: '1', replace: "export const hooked = 'written'" }] }] })
  _setBeforeRenameHookForProofs(null)
  const elapsed = performance.now() - startedAt
  const finalBytes = world.get('hooked/file.ts')
  check('the commit reached its rename step and the take was attempted inside it', fired > 0 && granted !== null, `the before-rename hook fired ${fired} time(s)`)
  check('a lease granted before the rename stops the rename: the file keeps its bytes and the result names the holder', granted === true ? hooked.isError && finalBytes.includes("'base'") && names(hooked, 'hooked/').length === 0 : !hooked.isError && finalBytes.includes("'written'"), `the take was ${granted === true ? 'granted' : 'not granted'} inside the commit, the file ended as ${JSON.stringify(finalBytes)}, and the write answered: ${hooked.text.slice(0, 240)}`)
  check('the two settle without stalling the process (under 3 s)', elapsed < 3000, `${Math.round(elapsed)} ms: a take that waits on the store while a commit in the same process pins it must not block the event loop for the busy timeout`)

  console.log('\n── every permission mode ──')
  const owned = await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })
  check(`${HOLDER} leases owned/`, !owned.isError && owned.text.includes('owned/'), owned.text.slice(0, 200))
  for (const mode of MODES) {
    const lane = await world.lane(INTRUDER, { mode })
    const before = world.snapshot()
    await lane.call('Read', { file_path: abs(`owned/mode-${mode}.ts`) })
    const result = await lane.call('Edit', { file_path: abs(`owned/mode-${mode}.ts`), old_string: "'base'", new_string: "'written'" })
    const absent = names(result, 'owned/')
    check(`mode ${mode}: the write under the lease is refused by name, with no ask and no byte changed`, result.isError && result.asks.length === 0 && absent.length === 0 && world.changedSince(before).length === 0, `asks: ${result.asks.length}; changed: ${world.changedSince(before).join(', ') || 'nothing'}; the result lacks ${absent.join('; ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 200))}`)
  }

  console.log('\n── reading is never refused ──')
  const read = await intruder.call('Read', { file_path: abs('owned/read.ts') })
  check('a helper reads a file another helper has leased', !read.isError && read.text.includes('readable = 1'), read.text.slice(0, 200))

  console.log('\n── creating and deleting under a lease ──')
  const beforeCreate = world.snapshot()
  const created = await intruder.call('Write', { file_path: abs('owned/brand-new.ts'), content: 'export const fresh = 1\n' })
  check('Write cannot create a new file under another helper\'s directory lease', created.isError && !world.has('owned/brand-new.ts') && names(created, 'owned/').length === 0 && world.changedSince(beforeCreate).length === 0, created.text.slice(0, 240))
  const touched = await intruder.call('Bash', { command: 'touch owned/touched.ts && mkdir owned/made' })
  check('the shell cannot create a file or a folder there either', touched.isError && !world.has('owned/touched.ts') && !world.has('owned/made') && names(touched, 'owned/').length === 0, touched.text.slice(0, 240))
  const victim = await intruder.call('Read', { file_path: abs('owned/read.ts') })
  const deleted = await intruder.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs('owned/read.ts'), expected_anchor: anchorOf(victim), op: 'delete' }] })
  check('ChangeSet cannot delete a leased file', deleted.isError && world.has('owned/read.ts') && names(deleted, 'owned/').length === 0, deleted.text.slice(0, 240))
  const removed = await intruder.call('Bash', { command: 'rm owned/read.ts' })
  check('and neither can rm', removed.isError && world.has('owned/read.ts') && names(removed, 'owned/').length === 0, removed.text.slice(0, 240))
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
