#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven, type Lane, type LaneWorld } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1a5e'
const HOLDER = 'lane-a'
const INTRUDER = 'lane-b'
const WHERE = 'fix: every project write passes assertLeaseAllowsWrite — Gate A in checkWritePermissionForTool (src/permissions/rules/filesystem.ts), Gate B in the shell pre-exec checks (src/tools/shell/pathValidation.ts), Gate C in runTextChangeSetCommit (src/tools/engines/change-transaction/changeSetCommit.ts) and writeTextContent (src/platform/files/file.ts); the acting holder is set in runToolUse (src/engine/tool-dispatch/toolExecution.ts) from the call\'s agentId'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the cross-lane proof ran past 240s: a write tool or the lease check never returned; the last case printed above names the tool. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const SLOTS = ['a', 'b'] as const
const slotOf = (lane: Lane): string => lane.agentId.slice(-1)
const cell = (slot: string): Record<string, unknown> => ({ cell_type: 'code', id: `cell-${slot}`, metadata: {}, execution_count: null, outputs: [], source: [`value_${slot} = 1`] })
const NOTEBOOK = `${JSON.stringify({ cells: SLOTS.map(cell), metadata: { language_info: { name: 'python' } }, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`
const AREAS = ['owned', 'free'] as const
const lines = (make: (slot: string) => string): string => SLOTS.map(slot => `${make(slot)}\n`).join('')
const HELD = 'export const heldEdit = 0\nexport const heldChangeSet = 0\nexport const heldOwner = 0\n'

const world: LaneWorld = await openLaneWorld('crew-cross-lane', SESSION, {
  'package.json': JSON.stringify({ name: 'cross-lane-probe', private: true }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true }, include: ['**/*.ts'] }),
  'held.ts': HELD,
  ...Object.assign({}, ...AREAS.map(area => ({
    [`${area}/edit.ts`]: lines(slot => `export const ${area}Edit_${slot} = 'base'`),
    [`${area}/write.ts`]: `export const ${area}Write = 'base'\n`,
    [`${area}/changeset.ts`]: lines(slot => `export const ${area}ChangeSet_${slot} = 'base'`),
    [`${area}/ast.ts`]: `${lines(slot => `declare function compute_${slot}(n: number): number`)}${lines(slot => `export const ${area}Ast_${slot} = compute_${slot}(1)`)}`,
    [`${area}/notebook.ipynb`]: NOTEBOOK,
    [`${area}/lsp.ts`]: lines(slot => `export const ${area}Budget_${slot}: number = 1`),
    [`${area}/shell.txt`]: 'base\n',
    ...Object.assign({}, ...SLOTS.map(slot => ({ [`${area}/conflict-${slot}.txt`]: 'base\n' }))),
  }))),
}, seed => {
  const conflicted = AREAS.flatMap(area => SLOTS.map(slot => `${area}/conflict-${slot}.txt`))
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

interface WriteCase {
  tool: string
  write(lane: Lane, area: string): Promise<Driven>
  landed(lane: Lane, area: string): boolean
}

const CASES: WriteCase[] = [
  {
    tool: 'Edit',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/edit.ts`) })
      return lane.call('Edit', { file_path: abs(`${area}/edit.ts`), old_string: `${area}Edit_${slotOf(lane)} = 'base'`, new_string: `${area}Edit_${slotOf(lane)} = 'written'` })
    },
    landed: (lane, area) => world.get(`${area}/edit.ts`).includes(`${area}Edit_${slotOf(lane)} = 'written'`),
  },
  {
    tool: 'Write',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/write.ts`) })
      return lane.call('Write', { file_path: abs(`${area}/write.ts`), content: `export const ${area}Write = '${lane.agentId}'\n` })
    },
    landed: (lane, area) => world.get(`${area}/write.ts`).includes(`'${lane.agentId}'`),
  },
  {
    tool: 'ChangeSet',
    write: async (lane, area) => {
      const read = await lane.call('Read', { file_path: abs(`${area}/changeset.ts`) })
      const line = SLOTS.indexOf(slotOf(lane) as (typeof SLOTS)[number]) + 1
      return lane.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs(`${area}/changeset.ts`), expected_anchor: anchorOf(read), hunks: [{ lines: String(line), replace: `export const ${area}ChangeSet_${slotOf(lane)} = 'written'` }] }] })
    },
    landed: (lane, area) => world.get(`${area}/changeset.ts`).includes(`${area}ChangeSet_${slotOf(lane)} = 'written'`),
  },
  {
    tool: 'AstEdit',
    write: async (lane, area) => {
      const rewrite = { pattern: `compute_${slotOf(lane)}($X)`, rewrite: `derive_${slotOf(lane)}($X)`, path: abs(`${area}/ast.ts`) }
      const dry = await lane.call('AstEdit', rewrite)
      return lane.call('AstEdit', { ...rewrite, apply: true, plan: /plan: (ae-[0-9a-f]{12})/.exec(dry.text)?.[1] ?? '' })
    },
    landed: (lane, area) => world.get(`${area}/ast.ts`).includes(`derive_${slotOf(lane)}(1)`),
  },
  {
    tool: 'NotebookEdit',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/notebook.ipynb`) })
      return lane.call('NotebookEdit', { notebook_path: abs(`${area}/notebook.ipynb`), cell_id: `cell-${slotOf(lane)}`, new_source: `value_${slotOf(lane)} = 2`, edit_mode: 'replace' })
    },
    landed: (lane, area) => world.get(`${area}/notebook.ipynb`).includes(`value_${slotOf(lane)} = 2`),
  },
  {
    tool: 'LspRename',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/lsp.ts`) })
      const line = SLOTS.indexOf(slotOf(lane) as (typeof SLOTS)[number]) + 1
      const rename = { filePath: abs(`${area}/lsp.ts`), line, character: 14, newName: `${area}Spend_${slotOf(lane)}` }
      const preview = await lane.call('LspRename', rename)
      return lane.call('LspRename', { ...rename, apply: true, ...(typeof preview.data?.plan === 'string' ? { plan: preview.data.plan } : {}) })
    },
    landed: (lane, area) => world.get(`${area}/lsp.ts`).includes(`${area}Spend_${slotOf(lane)}`),
  },
  {
    tool: 'Git',
    write: async (lane, area) => {
      const file = `${area}/conflict-${slotOf(lane)}.txt`
      const listed = await lane.call('Git', { op: 'conflicts', cwd: world.root })
      const region = listed.text.slice(listed.text.indexOf(` ${file} (`)).match(/gr-[a-f0-9]+/)?.[0] ?? ''
      return lane.call('Git', { op: 'resolve', cwd: world.root, resolutions: [{ region, take: 'theirs' }] })
    },
    landed: (lane, area) => world.get(`${area}/conflict-${slotOf(lane)}.txt`) === 'theirs\n',
  },
  {
    tool: 'Bash',
    write: (lane, area) => lane.call('Bash', { command: `printf '%s\\n' ${lane.agentId} > ${area}/shell.txt` }),
    landed: (lane, area) => world.get(`${area}/shell.txt`) === `${lane.agentId}\n`,
  },
]

function absentFromRefusal(result: Driven, leasedPath: string): string[] {
  const absent: string[] = []
  if (!result.isError) absent.push('an error result')
  if (!result.text.includes(HOLDER)) absent.push(`the holding agent ${HOLDER}`)
  if (!result.text.includes(SESSION)) absent.push(`the holding session ${SESSION}`)
  if (!new RegExp(`\\b${process.pid}\\b`).test(result.text)) absent.push(`the holding pid ${process.pid}`)
  if (!result.text.includes(leasedPath)) absent.push(`the leased path ${leasedPath}`)
  if (!/\b(ask|board|hand\s?off|lease_transfer|transfer|wait|release)/i.test(result.text)) absent.push('the next step (ask the holder, ask for a handoff, or wait)')
  return absent
}

async function refusedUntouched(tool: string, leasedPath: string, attempt: () => Promise<Driven>): Promise<void> {
  const before = world.snapshot()
  const index = readFileSync(join(world.root, '.git', 'index'))
  const result = await attempt()
  const changed = world.changedSince(before)
  if (!readFileSync(join(world.root, '.git', 'index')).equals(index)) changed.push('.git/index')
  check(`${tool}: ${INTRUDER}'s write under ${HOLDER}'s lease on ${leasedPath} changes no byte`, changed.length === 0, `changed on disk: ${changed.join(', ')} — ${WHERE}`)
  const absent = absentFromRefusal(result, leasedPath)
  check(`${tool}: the refusal names the holder (agent, session, pid), the leased path and the next step`, absent.length === 0, `the result lacks ${absent.join('; ')} — it read: ${JSON.stringify(result.text.slice(0, 260))} — ${WHERE}`)
  check(`${tool}: the refusal is a deny, so nobody is asked to approve a write that cannot land`, result.isError && result.asks.length === 0, `${result.asks.length} ask(s) raised: ${JSON.stringify(result.asks).slice(0, 200)} — a lease refusal is returned as behavior "deny" from the tool's checkPermissions, before any ask`)
}

try {
  const registry = new Set(world.tools.map(tool => tool.name))
  for (const name of [...CASES.map(entry => entry.tool), 'Read', 'mcp__mercury__lease_take']) {
    check(`the registry holds ${name}`, registry.has(name), `the real tool registry (getAllBaseTools in src/tools/kit/toolList.ts, plus the in-process mercury server) no longer lists ${name}: give its refusal case in scripts/crew-leases/prove-cross-lane-write-refused.ts the new name`)
  }
  const holder = await world.lane(HOLDER)
  const intruder = await world.lane(INTRUDER)

  const took = await holder.call('mcp__mercury__lease_take', { paths: ['held.ts', 'owned/'] })
  check(`${HOLDER} leases one file (held.ts) and one directory (owned/)`, !took.isError && took.text.includes('held.ts') && took.text.includes('owned/') && took.text.includes(HOLDER), `lease_take answered: ${took.text} — the lease_take handler is in src/integrations/mcp/mercuryServer.ts`)

  for (const entry of CASES) {
    console.log(`\n── ${entry.tool} ──`)
    await refusedUntouched(entry.tool, 'owned/', () => entry.write(intruder, 'owned'))
    const free = await entry.write(intruder, 'free')
    check(`${entry.tool}: ${INTRUDER}'s write to an unleased path lands`, !free.isError && entry.landed(intruder, 'free'), `${free.text} — a lease must refuse only paths another live holder covers`)
    const own = await entry.write(holder, 'owned')
    check(`${entry.tool}: ${HOLDER}'s own write under its lease lands`, !own.isError && entry.landed(holder, 'owned'), `${own.text} — a holder is never refused by its own lease`)
  }

  console.log('\n── the file lease ──')
  const read = (): Promise<Driven> => intruder.call('Read', { file_path: abs('held.ts') })
  await refusedUntouched('Edit', 'held.ts', async () => { await read(); return intruder.call('Edit', { file_path: abs('held.ts'), old_string: 'heldEdit = 0', new_string: 'heldEdit = 1' }) })
  await refusedUntouched('Write', 'held.ts', async () => { await read(); return intruder.call('Write', { file_path: abs('held.ts'), content: `${HELD}export const heldWrite = 1\n` }) })
  await refusedUntouched('ChangeSet', 'held.ts', async () => intruder.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs('held.ts'), expected_anchor: anchorOf(await read()), hunks: [{ lines: '2', replace: 'export const heldChangeSet = 1' }] }] }))
  await refusedUntouched('Bash', 'held.ts', () => intruder.call('Bash', { command: 'printf "export const heldShell = 1\\n" >> held.ts' }))
  await holder.call('Read', { file_path: abs('held.ts') })
  const ownFile = await holder.call('Edit', { file_path: abs('held.ts'), old_string: 'heldOwner = 0', new_string: 'heldOwner = 1' })
  check(`${HOLDER}'s own edit of its leased file lands`, !ownFile.isError && world.get('held.ts').includes('heldOwner = 1'), `${ownFile.text} — a holder is never refused by its own lease`)
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
