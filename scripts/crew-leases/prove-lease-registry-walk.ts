#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven, type Lane } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1d01'
const HOLDER = 'lane-a'
const INTRUDER = 'lane-b'
const HERE = 'scripts/crew-leases/prove-lease-registry-walk.ts'
const WHERE = `fix: every tool that writes a project file tests its targets against the leases before it writes (assertLeaseAllowsWrite or leaseDenialForWrite from src/crew/leases/door.ts and src/permissions/rules/filesystem.ts, in the tool's own permission check) and again where the bytes are written (writeUnderLease). A tool this proof does not know fails it by name: classify it in CLASS in ${HERE}, and if it can write a project file give it a case in CASES there`

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the registry walk ran past 300s: a tool call never returned; the last case printed above names it. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

type Kind = 'writes' | 'reads' | 'session' | 'runs' | 'launches' | 'folds'
const CLASS: Record<string, { kind: Kind; why: string; closes?: string }> = {
  Edit: { kind: 'writes', why: 'replaces text in the file it is given' },
  Write: { kind: 'writes', why: 'writes the file it is given' },
  NotebookEdit: { kind: 'writes', why: 'rewrites a notebook cell' },
  ChangeSet: { kind: 'writes', why: 'applies edits, moves and deletions to the files it is given' },
  AstEdit: { kind: 'writes', why: 'rewrites every file its pattern matches' },
  Structure: { kind: 'writes', why: 'applies a previewed structural edit' },
  LspRename: { kind: 'writes', why: 'applies a rename across files' },
  LspMoveFile: { kind: 'writes', why: 'moves a file and rewrites the imports that named it' },
  LspMoveSymbol: { kind: 'writes', why: 'moves a declaration into another file' },
  LspFormat: { kind: 'writes', why: 'rewrites a file to its formatter\'s output' },
  LspCodeAction: { kind: 'writes', why: 'applies a language server\'s edit' },
  Git: { kind: 'writes', why: 'resolve writes the conflicted file; every other operation reads, or writes only the index' },
  Document: { kind: 'writes', why: 'creates, converts, merges and splits into the output path it is given' },
  RecordConvention: { kind: 'writes', why: 'appends a rule to the project\'s instruction file' },
  Eval: { kind: 'writes', why: 'a cell writes through its writeFile helper or its own file calls' },
  Bash: { kind: 'writes', why: 'runs a shell command' },
  PowerShell: { kind: 'writes', why: 'runs a shell command' },
  Monitor: { kind: 'writes', why: 'runs a shell command and watches its output' },
  Blender: { kind: 'writes', why: 'renders to the output path it is given' },
  Video: { kind: 'writes', why: 'saves a generated video under the output folder it is given' },
  Aseprite: { kind: 'writes', why: 'creates and exports sprites at the paths it is given' },
  Godot: { kind: 'writes', why: 'installs its add-on into a project and rewrites project rows' },
  Unity: { kind: 'writes', why: 'installs its bridge package into a project' },
  ExitWorktree: { kind: 'folds', why: 'action "merge" hands the lane to the fold queue, which refuses a lane whose change touches a path another holder leases (reason leased_elsewhere); scripts/crew-fold proves it' },
  EnterWorktree: { kind: 'session', why: 'creates a worktree under .mercury/worktrees, which no lease can name' },
  Crewmate: { kind: 'launches', why: 'starts a helper; every write of that helper is its own tool call and passes these gates under its own name' },
  ResumeCrewmate: { kind: 'launches', why: 'gives a helper a new turn; its writes are its own tool calls' },
  Skill: { kind: 'launches', why: 'loads a skill\'s instructions into this agent; what follows are this agent\'s own tool calls' },
  ApolloReview: { kind: 'launches', why: 'starts reviewers that read; a reviewer seat is confined to read-only by src/tools/crewmate/reviewerPolicy.ts' },
  Service: { kind: 'runs', why: 'starts a program of the project and keeps it running', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  Test: { kind: 'runs', why: 'runs the project\'s test framework', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  Launch: { kind: 'runs', why: 'runs a launch profile the project defines', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  Debug: { kind: 'runs', why: 'starts a program of the project under a debugger', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  Journey: { kind: 'runs', why: 'starts services and drives an application', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  Computer: { kind: 'runs', why: 'drives the desktop: what an application then saves is that application\'s write', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  Browser: { kind: 'runs', why: 'drives a browser; a download lands in the session\'s own folder', closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
  LspRequest: { kind: 'reads', why: 'sends one request to a language server and returns its answer; an edit the server proposes comes back as data' },
  Read: { kind: 'reads', why: 'reads a file' },
  Glob: { kind: 'reads', why: 'lists paths' },
  Grep: { kind: 'reads', why: 'searches file contents' },
  LspRead: { kind: 'reads', why: 'asks a language server a question' },
  AstSearch: { kind: 'reads', why: 'searches by syntax' },
  Inspect: { kind: 'reads', why: 'reads a Mercury record' },
  WebFetch: { kind: 'reads', why: 'fetches a page; a saved copy goes to the session\'s own folder' },
  WebSearch: { kind: 'reads', why: 'searches the web' },
  ProviderSearch: { kind: 'reads', why: 'searches through the provider' },
  AskUserQuestion: { kind: 'reads', why: 'asks the operator' },
  ListMcpResources: { kind: 'reads', why: 'lists resources of connected servers' },
  ReadMcpResource: { kind: 'reads', why: 'reads one resource' },
  ToolSearch: { kind: 'reads', why: 'loads tool definitions' },
  Recall: { kind: 'reads', why: 'searches project memory' },
  Reflect: { kind: 'reads', why: 'answers from recalled memory' },
  ContextLeft: { kind: 'reads', why: 'reports the context window' },
  CronList: { kind: 'reads', why: 'lists schedules' },
  Sleep: { kind: 'reads', why: 'waits' },
  TaskStop: { kind: 'session', why: 'stops a task of this session' },
  TaskCreate: { kind: 'session', why: 'writes this session\'s task list' },
  TaskGet: { kind: 'reads', why: 'reads this session\'s task list' },
  TaskUpdate: { kind: 'session', why: 'writes this session\'s task list' },
  TaskList: { kind: 'reads', why: 'reads this session\'s task list' },
  Transaction: { kind: 'session', why: 'reads and closes this session\'s record of changes and checks' },
  Checkpoint: { kind: 'session', why: 'marks a point in this conversation' },
  Rewind: { kind: 'session', why: 'rewinds this conversation\'s context; it writes no file' },
  CrewBoard: { kind: 'session', why: 'posts to the session\'s board store' },
  CronCreate: { kind: 'session', why: 'writes a schedule in the config home' },
  CronDelete: { kind: 'session', why: 'removes a schedule in the config home' },
  ScheduleWakeup: { kind: 'session', why: 'sets a wake for this session' },
  Retain: { kind: 'session', why: 'writes project memory in the config home' },
  Correct: { kind: 'session', why: 'amends project memory in the config home' },
  mcp__mercury__lease_take: { kind: 'session', why: 'writes the lease store' },
  mcp__mercury__lease_release: { kind: 'session', why: 'writes the lease store' },
  mcp__mercury__lease_transfer: { kind: 'session', why: 'writes the lease store' },
  mcp__mercury__lease_list: { kind: 'reads', why: 'reads the lease store' },
  mcp__mercury__render_tui: { kind: 'reads', why: 'captures the interface as an image it returns' },
}
const OPEN_RUNNERS_CEILING = 7
const OPEN_RUNNERS = ['Service', 'Test', 'Launch', 'Debug', 'Journey', 'Computer', 'Browser']
const UNREACHED_CEILING = 1
const CONDITIONAL: Array<[string, string]> = [['debug/DebugTool.ts', 'DebugTool'], ['godot/GodotTool.ts', 'GodotTool'], ['unity/UnityTool.ts', 'UnityTool'], ['blender/BlenderTool.ts', 'BlenderTool'], ['aseprite/AsepriteTool.ts', 'AsepriteTool'], ['video/VideoTool.tsx', 'VideoTool'], ['powershell/PowerShellTool.tsx', 'PowerShellTool']]

const AREAS = ['owned', 'free'] as const
const world = await openLaneWorld(
  'crew-lease-registry',
  SESSION,
  {
    'package.json': JSON.stringify({ name: 'registry-walk-probe', private: true }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true }, include: ['**/*.ts'] }),
    ...Object.assign({}, ...AREAS.map(area => ({
      [`${area}/edit.ts`]: `export const ${area}Edit = 'base'\n`,
      [`${area}/write.ts`]: `export const ${area}Write = 'base'\n`,
      [`${area}/changeset.ts`]: `export const ${area}ChangeSet = 'base'\n`,
      [`${area}/ast.ts`]: `declare function compute(n: number): number\nexport const ${area}Ast = compute(1)\n`,
      [`${area}/notebook.ipynb`]: `${JSON.stringify({ cells: [{ cell_type: 'code', id: 'cell-one', metadata: {}, execution_count: null, outputs: [], source: ['value = 1'] }], metadata: { language_info: { name: 'python' } }, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`,
      [`${area}/lsp.ts`]: `export const ${area}Budget: number = 1\n`,
      [`${area}/structure.ts`]: `export function ${area}Target(): number {\n  return 1\n}\n`,
      [`${area}/symbols.ts`]: `export function ${area}Stays(): number {\n  return 1\n}\nexport function ${area}Moves(): number {\n  return 2\n}\n`,
      [`${area}/symbols-target.ts`]: `export const ${area}Already = 0\n`,
      [`${area}/format.ts`]: `export   const   ${area}Badly   =   {a:1,\n      b:2}\n`,
      [`${area}/action.ts`]: `import { b, a } from './dep'\nexport const ${area}Sum = a + b\n`,
      [`${area}/dep.ts`]: 'export const a = 1\nexport const b = 2\n',
      [`${area}/leaves.ts`]: `export const ${area}Leaves = 1\n`,
      [`${area}/conflict-region.txt`]: 'base\n',
      [`${area}/conflict-whole.txt`]: 'base\n',
      [`${area}/shell.txt`]: 'base\n',
      [`${area}/project.godot`]: 'config_version=5\n\n[application]\nconfig/name="probe"\n',
      [`${area}/Assets/keep.txt`]: 'base\n',
      [`${area}/ProjectSettings/ProjectVersion.txt`]: 'm_EditorVersion: 6000.0.0f1\n',
      [`${area}/Packages/manifest.json`]: '{ "dependencies": {} }\n',
    }))),
    'free/arrives-owned.ts': 'export const arrivesOwned = 1\n',
    'free/arrives-free.ts': 'export const arrivesFree = 1\n',
  },
  seed => {
    const conflicted = AREAS.flatMap(area => ['region', 'whole'].map(kind => `${area}/conflict-${kind}.txt`))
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
  },
)
const REPO = join(import.meta.dir, '..', '..')
for (const [file, name] of CONDITIONAL) {
  const module = (await import(join(REPO, 'src/tools', file))) as Record<string, { name: string } | undefined>
  const tool = module[name]
  if (tool !== undefined && !world.tools.some(known => known.name === tool.name)) world.tools.push(tool)
}

const abs = (rel: string): string => join(world.root, rel)
const anchorOf = (read: Driven): string => /\(anchor: (fa:[0-9a-f]+)\)/.exec(read.text)?.[1] ?? ''
const planOf = (dry: Driven): string => /plan: "?((?:lsp|ae)-[0-9a-f]{8,})/.exec(dry.text)?.[1] ?? (typeof dry.data?.plan === 'string' ? dry.data.plan : '')
const settle = async (test: () => boolean): Promise<boolean> => {
  for (let waited = 0; !test() && waited < 4000; waited += 50) await new Promise(resolve => setTimeout(resolve, 50))
  return test()
}

interface WriteCase {
  tool: string
  what: string
  write(lane: Lane, area: string): Promise<Driven>
  landed(area: string): boolean | Promise<boolean>
  needs?: RegExp
  skipFree?: boolean
}
const CASES: WriteCase[] = [
  {
    tool: 'Edit',
    what: 'an edit',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/edit.ts`) })
      return lane.call('Edit', { file_path: abs(`${area}/edit.ts`), old_string: `'base'`, new_string: `'written'` })
    },
    landed: area => world.get(`${area}/edit.ts`).includes(`'written'`),
  },
  {
    tool: 'Write',
    what: 'a whole-file write',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/write.ts`) })
      return lane.call('Write', { file_path: abs(`${area}/write.ts`), content: `export const ${area}Write = 'written'\n` })
    },
    landed: area => world.get(`${area}/write.ts`).includes(`'written'`),
  },
  { tool: 'Write', what: 'a new file', write: (lane, area) => lane.call('Write', { file_path: abs(`${area}/born.ts`), content: 'export const born = 1\n' }), landed: area => world.has(`${area}/born.ts`) },
  {
    tool: 'NotebookEdit',
    what: 'a cell rewrite',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/notebook.ipynb`) })
      return lane.call('NotebookEdit', { notebook_path: abs(`${area}/notebook.ipynb`), cell_id: 'cell-one', new_source: 'value = 2', edit_mode: 'replace' })
    },
    landed: area => world.get(`${area}/notebook.ipynb`).includes('value = 2'),
  },
  {
    tool: 'ChangeSet',
    what: 'an applied hunk',
    write: async (lane, area) => {
      const read = await lane.call('Read', { file_path: abs(`${area}/changeset.ts`) })
      return lane.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs(`${area}/changeset.ts`), expected_anchor: anchorOf(read), hunks: [{ lines: '1', replace: `export const ${area}ChangeSet = 'written'` }] }] })
    },
    landed: area => world.get(`${area}/changeset.ts`).includes(`'written'`),
  },
  {
    tool: 'ChangeSet',
    what: 'a deletion',
    write: async (lane, area) => {
      const read = await lane.call('Read', { file_path: abs(`${area}/leaves.ts`) })
      return lane.call('ChangeSet', { op: 'apply', changes: [{ file_path: abs(`${area}/leaves.ts`), expected_anchor: anchorOf(read), op: 'delete' }] })
    },
    landed: area => !world.has(`${area}/leaves.ts`),
  },
  {
    tool: 'AstEdit',
    what: 'an applied rewrite',
    write: async (lane, area) => {
      const rewrite = { pattern: 'compute($X)', rewrite: 'derive($X)', path: abs(`${area}/ast.ts`) }
      const dry = await lane.call('AstEdit', rewrite)
      return lane.call('AstEdit', { ...rewrite, apply: true, plan: planOf(dry) })
    },
    landed: area => world.get(`${area}/ast.ts`).includes('derive(1)'),
  },
  {
    tool: 'Structure',
    what: 'an applied rename',
    write: async (lane, area) => {
      const found = await lane.call('Structure', { op: 'query', select: 'function', name: `${area}Target`, files: [`${area}/structure.ts`] })
      const preview = await lane.call('Structure', { op: 'preview', queryId: /sq-[0-9a-f]+/.exec(found.text)?.[0] ?? '', action: 'rename', to: `${area}Renamed` })
      const previewId = /sp-[0-9a-f]+/.exec(preview.text)?.[0] ?? ''
      return previewId === '' ? preview : lane.call('Structure', { op: 'apply', previewId })
    },
    landed: area => world.get(`${area}/structure.ts`).includes(`${area}Renamed`),
  },
  {
    tool: 'LspRename',
    what: 'an applied rename',
    write: async (lane, area) => {
      await lane.call('Read', { file_path: abs(`${area}/lsp.ts`) })
      const rename = { filePath: abs(`${area}/lsp.ts`), line: 1, character: 14, newName: `${area}Spend` }
      const dry = await lane.call('LspRename', rename)
      return lane.call('LspRename', { ...rename, apply: true, ...(planOf(dry) ? { plan: planOf(dry) } : {}) })
    },
    landed: area => world.get(`${area}/lsp.ts`).includes(`${area}Spend`),
  },
  {
    tool: 'LspMoveFile',
    what: 'a move whose destination is the path',
    write: async (lane, area) => {
      const move = { filePath: abs(`free/arrives-${area}.ts`), newPath: abs(`${area}/arrived.ts`) }
      const dry = await lane.call('LspMoveFile', move)
      return dry.isError ? dry : lane.call('LspMoveFile', { ...move, apply: true, plan: planOf(dry) })
    },
    landed: area => world.has(`${area}/arrived.ts`),
  },
  {
    tool: 'LspMoveSymbol',
    what: 'a declaration moved out of the file',
    write: async (lane, area) => {
      const move = { filePath: abs(`${area}/symbols.ts`), line: 4, character: 17, targetPath: abs(`${area}/symbols-target.ts`) }
      const dry = await lane.call('LspMoveSymbol', move)
      return dry.isError ? dry : lane.call('LspMoveSymbol', { ...move, apply: true, plan: planOf(dry) })
    },
    landed: area => world.get(`${area}/symbols-target.ts`).includes(`${area}Moves`),
  },
  {
    tool: 'LspFormat',
    what: 'an applied format',
    write: async (lane, area) => {
      const format = { filePath: abs(`${area}/format.ts`) }
      const dry = await lane.call('LspFormat', format)
      return dry.isError ? dry : lane.call('LspFormat', { ...format, apply: true, plan: planOf(dry) })
    },
    landed: area => world.get(`${area}/format.ts`).includes(`export const ${area}Badly = {`),
  },
  {
    tool: 'LspCodeAction',
    what: 'an applied source action',
    write: async (lane, area) => {
      const at = { filePath: abs(`${area}/action.ts`), line: 1, character: 1, kind: 'source.organizeImports' }
      const listed = await lane.call('LspCodeAction', at)
      const actionId = /id:(ca-[0-9a-f]+)/.exec(listed.text)?.[1] ?? ''
      const dry = await lane.call('LspCodeAction', { ...at, actionId })
      return dry.isError ? dry : lane.call('LspCodeAction', { ...at, actionId, apply: true, plan: planOf(dry) })
    },
    landed: area => world.get(`${area}/action.ts`).includes('import { a, b }'),
  },
  {
    tool: 'Git',
    what: 'a conflict resolved by region',
    write: async (lane, area) => {
      const file = `${area}/conflict-region.txt`
      const listed = await lane.call('Git', { op: 'conflicts', cwd: world.root })
      const region = listed.text.slice(listed.text.indexOf(` ${file} (`)).match(/gr-[a-f0-9]+/)?.[0] ?? ''
      return lane.call('Git', { op: 'resolve', cwd: world.root, resolutions: [{ region, take: 'theirs' }] })
    },
    landed: area => world.get(`${area}/conflict-region.txt`) === 'theirs\n',
  },
  { tool: 'Git', what: 'a conflict resolved as a whole file', write: (lane, area) => lane.call('Git', { op: 'resolve', cwd: world.root, path: `${area}/conflict-whole.txt`, take: 'theirs' }), landed: area => world.get(`${area}/conflict-whole.txt`) === 'theirs\n' },
  { tool: 'Document', what: 'a created document', write: (lane, area) => lane.call('Document', { op: 'create', output: abs(`${area}/made.md`), markdown: '# Made\n' }), landed: area => world.has(`${area}/made.md`) },
  { tool: 'Eval', what: 'the writeFile helper of a cell', write: (lane, area) => lane.call('Eval', { language: 'js', code: `await writeFile('${area}/eval-helper.txt', 'x')` }), landed: area => world.has(`${area}/eval-helper.txt`) },
  { tool: 'Eval', what: 'a JavaScript cell\'s own file call', write: (lane, area) => lane.call('Eval', { language: 'js', code: `require('node:fs').writeFileSync('${area}/eval-node.txt', 'x')` }), landed: area => world.has(`${area}/eval-node.txt`) },
  { tool: 'Eval', what: 'a Python cell\'s own file call', write: (lane, area) => lane.call('Eval', { language: 'py', code: `open('${area}/eval-python.txt', 'w').write('x')` }), landed: area => world.has(`${area}/eval-python.txt`), skipFree: true },
  { tool: 'Bash', what: 'a redirect', write: (lane, area) => lane.call('Bash', { command: `printf 'x\\n' > ${area}/shell.txt` }), landed: area => world.get(`${area}/shell.txt`) === 'x\n' },
  { tool: 'Monitor', what: 'a watched command that redirects', write: (lane, area) => lane.call('Monitor', { description: 'registry walk', timeout_ms: 3000, persistent: false, command: `printf 'x\\n' > ${area}/monitor.txt` }), landed: area => settle(() => world.has(`${area}/monitor.txt`)) },
  { tool: 'PowerShell', what: 'a Set-Content', write: (lane, area) => lane.call('PowerShell', { command: `Set-Content -Path ${area}/powershell.txt -Value x` }), landed: area => world.has(`${area}/powershell.txt`), skipFree: true },
  { tool: 'Blender', what: 'a render to an output path', write: (lane, area) => lane.call('Blender', { op: 'render_still', args: { outputPath: abs(`${area}/render.png`) } }), landed: area => world.has(`${area}/render.png`), skipFree: true },
  { tool: 'Video', what: 'a generated video under an output folder', write: (lane, area) => lane.call('Video', { prompt: 'a red square', outputDir: abs(`${area}/video`) }), landed: area => world.has(`${area}/video/video.mp4`), needs: /provider|key|sign|configured|not (found|installed|available)/i },
  { tool: 'Aseprite', what: 'an export to an output path', write: (lane, area) => lane.call('Aseprite', { op: 'export', file: abs(`${area}/edit.ts`), output: abs(`${area}/sprite.png`) }), landed: area => world.has(`${area}/sprite.png`), skipFree: true },
  { tool: 'Godot', what: 'its add-on installed into the project it stands in', write: async (lane, area) => (await world.lane(lane.agentId, { cwd: abs(area) })).call('Godot', { op: 'vulcan_install' }), landed: area => world.has(`${area}/addons/mercury_vulcan/plugin.cfg`), skipFree: true },
  { tool: 'Unity', what: 'its bridge installed into the project it stands in', write: async (lane, area) => (await world.lane(lane.agentId, { cwd: abs(area) })).call('Unity', { op: 'unity_bridge_install' }), landed: area => world.get(`${area}/Packages/manifest.json`) !== '{ "dependencies": {} }\n', skipFree: true },
]

const leased = (file: string): boolean => file.startsWith('owned/') || file === 'MERCURY.md' || file === 'mercury.md'
const refusalLacks = (result: Driven): string[] => [...(result.isError ? [] : ['an error result']), ...[HOLDER, SESSION, 'owned/'].filter(word => !result.text.includes(word)), ...(/\b(ask|board|hand\s?off|lease_transfer|transfer|wait|release)/i.test(result.text) ? [] : ['a next step']), ...(result.asks.length === 0 ? [] : [`no permission ask (it raised ${result.asks.length})`])]

try {
  const holder = await world.lane(HOLDER)
  const intruder = await world.lane(INTRUDER)
  const took = await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })
  check(`${HOLDER} leases owned/`, !took.isError && took.text.includes('owned/'), took.text.slice(0, 200))

  console.log('\n── every tool in the registry is classified ──')
  const registry = world.tools.map(tool => tool.name).filter(name => !name.startsWith('mcp__') || name.startsWith('mcp__mercury__'))
  const unknown = registry.filter(name => CLASS[name] === undefined)
  check(`all ${registry.length} tools of this build are in CLASS`, unknown.length === 0, `not classified: ${unknown.join(', ')}. For each, add a line to CLASS in ${HERE} saying what it does to project files; if it can write one, kind 'writes' and a case in CASES`)
  const uncased = Object.entries(CLASS).filter(([name, entry]) => entry.kind === 'writes' && name !== 'RecordConvention' && !CASES.some(each => each.tool === name)).map(([name]) => name)
  check('every tool that writes a project file has a refusal case', uncased.length === 0, `no case in CASES for: ${uncased.join(', ')}: add to CASES in ${HERE} a call that writes under owned/ (it must be refused, naming ${HOLDER}) and the same call under free/ (it must land)`)
  const runners = Object.entries(CLASS).filter(([, entry]) => entry.kind === 'runs').map(([name]) => name).sort()
  check(`the tools that start a program no gate can read are at most ${OPEN_RUNNERS_CEILING} (${OPEN_RUNNERS.length} listed, each naming its closing checkpoint): the count may only fall`, runners.length <= OPEN_RUNNERS_CEILING && runners.join(' ') === [...OPEN_RUNNERS].sort().join(' ') && runners.every(name => typeof CLASS[name]?.closes === 'string' && CLASS[name]!.closes!.length > 0), `kind 'runs' in CLASS: ${runners.join(', ')}; ceiling: ${OPEN_RUNNERS_CEILING}; listed in OPEN_RUNNERS: ${OPEN_RUNNERS.join(', ')}; missing closes: ${runners.filter(name => !CLASS[name]?.closes).join(', ') || 'none'}. A program one of these starts writes what it likes until the lease wall (crew.leases.wall, checkpoint 7); a new tool of this kind needs the lead's word before it joins the list`)

  console.log('\n── each write tool: refused under another holder\'s lease, lands beside it ──')
  const unreached: string[] = []
  for (const each of CASES) {
    if (!world.tools.some(tool => tool.name === each.tool)) {
      check(`${each.tool}, ${each.what}: the tool is in this build`, false, `${each.tool} is in CASES and not in the registry`)
      continue
    }
    const before = world.snapshot()
    const refused = await each.write(intruder, 'owned')
    const changed = world.changedSince(before).filter(leased)
    if (each.needs !== undefined && changed.length === 0 && !refused.text.includes(HOLDER) && each.needs.test(refused.text)) {
      unreached.push(each.tool)
      console.log(`  [SKIP] ${each.tool}, ${each.what}: its gate cannot be reached on this machine — ${refused.text.slice(0, 160).replace(/\n/g, ' ')}`)
      continue
    }
    const lacks = refusalLacks(refused)
    check(`${each.tool}, ${each.what}: refused under owned/, naming the holder, its session, the lease and a next step, with nothing changed and no ask`, changed.length === 0 && lacks.length === 0, `changed: ${changed.join(', ') || 'nothing'}; the result lacks ${lacks.join(', ') || 'nothing'}; it read: ${JSON.stringify(refused.text.slice(0, 260))}`)
    if (each.needs !== undefined || each.skipFree === true) continue
    const free = await each.write(intruder, 'free')
    check(`${each.tool}, ${each.what}: the same call under free/ lands`, !free.isError && (await each.landed('free')), free.text.slice(0, 260))
  }
  const uniqueUnreached = [...new Set(unreached)]
  check(`at most ${UNREACHED_CEILING} gate is unreached on this host (Video only)`, uniqueUnreached.length <= UNREACHED_CEILING && uniqueUnreached.every(name => name === 'Video'), `gates not reached here: ${uniqueUnreached.join(', ')}`)

  console.log('\n── a move out of a leased folder, and the project\'s instruction file ──')
  const leaving = { filePath: abs('owned/dep.ts'), newPath: abs('free/dep-moved.ts') }
  const leavingDry = await intruder.call('LspMoveFile', leaving)
  const beforeLeaving = world.snapshot()
  const leavingApplied = leavingDry.isError ? leavingDry : await intruder.call('LspMoveFile', { ...leaving, apply: true, plan: planOf(leavingDry) })
  check('LspMoveFile whose source is leased is refused and moves nothing', world.changedSince(beforeLeaving).length === 0 && world.has('owned/dep.ts') && refusalLacks(leavingApplied).length === 0, `owned/dep.ts ${world.has('owned/dep.ts') ? 'is in place' : 'is gone'}; the result lacks ${refusalLacks(leavingApplied).join(', ') || 'nothing'}; it read: ${JSON.stringify(leavingApplied.text.slice(0, 260))}`)
  const tookFile = await holder.call('mcp__mercury__lease_take', { paths: ['MERCURY.md'] })
  const beforeRule = world.snapshot()
  const ruleRefused = await intruder.call('RecordConvention', { rule: 'Every lane leases its folder before it writes.' })
  check('RecordConvention is refused while another holder leases the instruction file', !tookFile.isError && ruleRefused.isError && ruleRefused.text.includes(HOLDER) && ruleRefused.asks.length === 0 && world.changedSince(beforeRule).length === 0, `take: ${tookFile.text.slice(0, 120)}; it read: ${JSON.stringify(ruleRefused.text.slice(0, 260))}; changed: ${world.changedSince(beforeRule).join(', ') || 'nothing'}`)
  await holder.call('mcp__mercury__lease_release', { paths: ['MERCURY.md'] })
  const ruleLanded = await intruder.call('RecordConvention', { rule: 'Every lane leases its folder before it writes.' })
  check('and lands once the lease is released', !ruleLanded.isError && world.has('MERCURY.md') && world.get('MERCURY.md').includes('leases its folder'), ruleLanded.text.slice(0, 260))

  console.log('\n── an operation that writes only the index is not a file write ──')
  world.put('owned/edit.ts', `export const ownedEdit = 'the holder edited this'\n`)
  world.git('add', 'owned/edit.ts')
  const stagedBefore = world.git('diff', '--cached', '--name-only').split('\n').filter(Boolean)
  const unstaged = await intruder.call('Git', { op: 'restore', cwd: world.root, files: ['owned/edit.ts'] })
  const stagedAfter = world.git('diff', '--cached', '--name-only').split('\n').filter(Boolean)
  check('Git restore of a leased file unstages it and leaves its text alone', stagedBefore.includes('owned/edit.ts') && !unstaged.isError && !stagedAfter.includes('owned/edit.ts') && world.get('owned/edit.ts').includes('the holder edited this'), `staged before: ${stagedBefore.join(', ')}; staged after: ${stagedAfter.join(', ')}; result: ${unstaged.text.slice(0, 200)}; owned/edit.ts now reads ${JSON.stringify(world.get('owned/edit.ts'))}`)
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
