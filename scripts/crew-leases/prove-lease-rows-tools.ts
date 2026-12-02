#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, REPO, say } from './rowsKit.ts'

process.env.MERCURY_BLENDER = '1'
process.env.MERCURY_ASEPRITE = '1'
process.env.MERCURY_GODOT_TOOLS = '1'

const door = await import('../../src/crew/leases/door.ts')
const mcp = await import('../../src/integrations/mcp/client.ts')
const toolModules = [
  [await import('../../src/tools/blender/BlenderTool.ts') as Record<string, unknown>, 'Blender'],
  [await import('../../src/tools/aseprite/AsepriteTool.ts') as Record<string, unknown>, 'Aseprite'],
  [await import('../../src/tools/godot/GodotTool.ts') as Record<string, unknown>, 'Godot'],
  [await import('../../src/tools/unity/UnityTool.ts') as Record<string, unknown>, 'Unity'],
  [await import('../../src/tools/service/ServiceTool.ts') as Record<string, unknown>, 'Service'],
  [await import('../../src/tools/eval/EvalTool.ts') as Record<string, unknown>, 'Eval'],
] as const

function registerExtraTools(world: { tools: Array<{ name: string }> }, labels: readonly string[]): Record<string, string> {
  const named: Record<string, string> = {}
  for (const [module, label] of toolModules) {
    if (!labels.includes(label)) continue
    const tool = Object.values(module).find((value): value is { name: string } => typeof value === 'object' && value !== null && typeof (value as { checkPermissions?: unknown }).checkPermissions === 'function' && typeof (value as { name?: unknown }).name === 'string')
    if (tool === undefined) continue
    named[label] = tool.name
    if (!world.tools.some(known => known.name === tool.name)) world.tools.push(tool)
  }
  return named
}

type Driven = { isError: boolean; text: string; asks: unknown[] }
const refusedFor = (driven: Driven, who = 'lane-a'): boolean => driven.isError && driven.text.includes(who) && driven.asks.length === 0
const reachedItsAsk = (driven: Driven): boolean => driven.asks.length === 1 && !/leased by|is refused/.test(driven.text)
const refusedAfterItsAsk = (driven: Driven): boolean => driven.asks.length === 1 && driven.isError && driven.text.includes('lane-a')
const shown = (driven: Driven): string => `asks ${driven.asks.length}; error ${driven.isError} :: ${driven.text}`

{
  const world = await openLaneWorld('audit-tools', '00000000-0000-4000-8000-0000000a0005', {
    'owned/secret.ts': 'base\n', 'free/b.txt': 'base\n', 'mine/a.txt': 'base\n', 'art/a.txt': 'base\n', 'art2/a.txt': 'base\n',
    'free/scene.blend': 'BLENDER', 'free/in.aseprite': 'x', 'project.godot': '', 'Assets/keep.txt': 'x\n', 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 2022.3.0f1\n',
    'free/tool.py': "open('owned/secret.ts', 'w').write('x')\n", 'free/reader.py': "print(open('owned/secret.ts').read())\n", 'wf.json': '{}\n', 'free/ast.ts': 'export const a = compute_x(1)\n', 'free/c5.ts': 'base\n',
  })
  const SERVER = 'ext:mercury-media:engine'
  const serverRef = { type: 'stdio' as const, command: 'node', args: [join(REPO, 'src/integrations/extensions/bundled/mercury-media/server/server.js')], env: { PATH: process.env.PATH!, MEDIA_ROOT: join(world.scratch, 'media-root') }, scope: 'dynamic' as const }
  const named = registerExtraTools(world, ['Blender', 'Aseprite', 'Godot', 'Unity', 'Service', 'Eval'])
  mkdirSync(join(world.scratch, 'media-root'), { recursive: true })
  const connection = await mcp.connectToServer(SERVER, serverRef)
  const mediaTools: Array<{ name: string; mcpInfo?: { toolName: string } }> = connection.type === 'connected' ? await mcp.fetchToolsForClient(connection) : []
  world.tools.push(...(mediaTools as never[]))
  const media = (tool: string): string => mediaTools.find(candidate => candidate.mcpInfo?.toolName === tool)?.name ?? `media ${tool} missing`
  try {
    const holder = await world.lane('lane-a')
    const lane = await world.lane('lane-b', { mode: 'sovereign' })
    const asker = await world.lane('lane-b')
    const take = async (...paths: string[]): Promise<boolean> => !(await holder.call('mcp__mercury__lease_take', { paths })).isError
    say('lane-a leases the folder owned/', await take('owned/'))
    console.log(`  (tools: ${Object.entries(named).map(([label, name]) => `${label}=${name}`).join(' ')}; media tools ${mediaTools.length})`)

    const indirect = await lane.call(named.Eval!, { language: 'js', code: "const p = 'owned/secret.ts'\nrequire('node:fs').writeFileSync(p, 'x')" })
    say('Eval: a cell that reaches a leased file through a variable is refused before it runs', refusedFor(indirect) && world.get('owned/secret.ts') === 'base\n', shown(indirect))
    const lateCell = await asker.call(named.Eval!, { language: 'js', code: "require('node:fs').writeFileSync('free/late-eval.txt', 'x')" }, { onAsk: async () => { await take('free/late-eval.txt') } })
    say('Eval: a lease taken while its ask is open refuses the cell before it runs', lateCell.asks.length === 1 && lateCell.isError && lateCell.text.includes('lane-a') && !world.has('free/late-eval.txt'), shown(lateCell))
    const plainCell = await asker.call(named.Eval!, { language: 'js', code: "require('node:fs').readFileSync('free/b.txt', 'utf8')" }, { answer: 'deny' })
    say('Eval: a cell that names nothing leased reaches its ask', reachedItsAsk(plainCell), shown(plainCell))

    const typed = await lane.call(named.Blender!, { op: 'python_run', args: { source: "import bpy\nopen('owned/secret.ts', 'w').write('x')" } })
    say('Blender python_run: typed source that writes a leased file is refused before its ask', refusedFor(typed), shown(typed))
    const mention = await lane.call(named.Blender!, { op: 'python_run', args: { source: "import bpy\nbpy.ops.wm.save_as_mainfile(filepath='owned/scene.blend')" } })
    say('Blender python_run: typed source that names a leased path gets the mention rule', refusedFor(mention), shown(mention))
    const scriptWrites = await lane.call(named.Blender!, { op: 'python_run', args: { script: 'free/tool.py' } })
    say('Blender python_run: a script file whose text shows a write to a leased file is refused', refusedFor(scriptWrites), shown(scriptWrites))
    const scriptReads = await asker.call(named.Blender!, { op: 'python_run', args: { script: 'free/reader.py' } }, { answer: 'deny' })
    say('Blender python_run: a script file that only reads the leased file reaches its ask (ruling A2)', reachedItsAsk(scriptReads), shown(scriptReads))
    const typedFree = await asker.call(named.Blender!, { op: 'python_run', args: { source: "import bpy\nprint(len(bpy.data.objects))" } }, { answer: 'deny' })
    say('Blender python_run: typed source that names nothing leased reaches its ask', reachedItsAsk(typedFree), shown(typedFree))
    const lateRender = await asker.call(named.Blender!, { op: 'render_still', args: { outputPath: 'free/late-render.png' } }, { onAsk: async () => { await take('free/late-render.png') } })
    say('Blender render_still: a lease taken while its ask is open refuses before Blender starts', lateRender.asks.length === 1 && lateRender.isError && lateRender.text.includes('lane-a'), shown(lateRender))

    const sprite = await lane.call(named.Aseprite!, { op: 'run-script', file: 'owned/sprite.aseprite', source: 'print(1)' })
    say('Aseprite run-script: a leased sprite opened by the script is refused before its ask', refusedFor(sprite), shown(sprite))
    const lua = await lane.call(named.Aseprite!, { op: 'run-script', source: "local s = app.activeSprite\ns:saveAs('owned/out.png')" })
    say('Aseprite run-script: Lua that names a leased path gets the mention rule', refusedFor(lua), shown(lua))
    const luaFree = await asker.call(named.Aseprite!, { op: 'run-script', source: "print('hello')" }, { answer: 'deny' })
    say('Aseprite run-script: Lua that names nothing leased reaches its ask', reachedItsAsk(luaFree), shown(luaFree))
    const lateExport = await asker.call(named.Aseprite!, { op: 'export', file: 'free/in.aseprite', output: 'free/late-export.png' }, { onAsk: async () => { await take('free/late-export.png') } })
    say('Aseprite export: a lease taken while its ask is open refuses before Aseprite starts', lateExport.asks.length === 1 && lateExport.isError && lateExport.text.includes('lane-a') && !world.has('free/late-export.png'), shown(lateExport))

    const readSet = await asker.call('Read', { file_path: join(world.root, 'free/c5.ts') })
    const previewed = await asker.call('ChangeSet', { op: 'preview', changes: [{ file_path: join(world.root, 'free/c5.ts'), expected_anchor: /\(anchor: (fa:[0-9a-f]+)\)/.exec(readSet.text)?.[1] ?? '', hunks: [{ lines: '1', replace: 'changed' }] }] })
    const set = await asker.call('ChangeSet', { op: 'apply', plan_id: /\b(cs-[0-9a-z-]+)/.exec(previewed.text)?.[1] ?? '' }, { onAsk: async () => { await take('free/c5.ts') } })
    console.log(`  (ChangeSet said: ${set.text.replace(/\s+/g, ' ').slice(0, 700)})`)
    say('C5: a ChangeSet stopped by a lease taken while its ask was open does not tell the agent to adjust permission rules', set.asks.length === 1 && set.text.includes('lane-a') && !/Adjust permission rules/.test(set.text) && world.get('free/c5.ts') === 'base\n', shown(set))
    const rewrite = { pattern: 'compute_x($X)', rewrite: 'derive_x($X)', path: join(world.root, 'free/ast.ts') }
    const planned = await asker.call('AstEdit', rewrite)
    const applied = await asker.call('AstEdit', { ...rewrite, apply: true, plan: /plan: (ae-[0-9a-f]{12})/.exec(planned.text)?.[1] ?? '' }, { onAsk: async () => { await take('free/ast.ts') } })
    console.log(`  (AstEdit said: ${applied.text.replace(/\s+/g, ' ').slice(0, 700)})`)
    say('C5: nor an AstEdit apply', applied.asks.length === 1 && applied.text.includes('lane-a') && !/Adjust permission rules/.test(applied.text) && world.get('free/ast.ts').includes('compute_x'), shown(applied))

    const started = await lane.call(named.Service!, { op: 'start', name: 'w', command: 'sh', args: ['-c', 'echo x >> free/service.log; exec sleep 20'] })
    try {
      const tookLog = await take('free/service.log')
      const restarted = await lane.call(named.Service!, { op: 'restart', name: 'w' })
      say('Service restart: a stored command that writes a path leased since its start is refused', !started.isError && tookLog && restarted.isError && restarted.text.includes('lane-a'), `${started.text.slice(0, 160)} :: ${shown(restarted)}`)
    } finally {
      console.log(`  (stop w: ${(await lane.call(named.Service!, { op: 'stop', name: 'w' })).text.replace(/\s+/g, ' ').slice(0, 200)})`)
    }
    const startedFree = await lane.call(named.Service!, { op: 'start', name: 'v', command: 'sh', args: ['-c', 'echo x >> free/other.log; exec sleep 20'] })
    try {
      const restartedFree = await lane.call(named.Service!, { op: 'restart', name: 'v' })
      say('Service restart: a stored command that writes nothing leased restarts', !startedFree.isError && !restartedFree.isError, `${startedFree.text.slice(0, 160)} :: ${shown(restartedFree)}`)
    } finally {
      console.log(`  (stop v: ${(await lane.call(named.Service!, { op: 'stop', name: 'v' })).text.replace(/\s+/g, ' ').slice(0, 200)})`)
    }

    const importSet = await lane.call(named.Godot!, { op: 'import_set', args: { path: 'res://owned/icon.png', params: { 'compress/mode': 0 } } })
    say('Godot import_set: the .import file of an asset under a leased folder is refused before its ask', refusedFor(importSet), shown(importSet))
    const rename = await lane.call(named.Godot!, { op: 'refactor_rename_signal', args: { script: 'res://owned/a.gd', from: 'a', to: 'b' } })
    say('Godot refactor_rename_signal: a leased declaring script is refused before its ask', refusedFor(rename), shown(rename))
    const renameDry = await asker.call(named.Godot!, { op: 'refactor_rename_signal', args: { script: 'res://owned/a.gd', from: 'a', to: 'b', dry_run: true } }, { answer: 'deny' })
    say('Godot refactor_rename_signal: a dry run of the same reaches its ask', reachedItsAsk(renameDry), shown(renameDry))
    const importFree = await asker.call(named.Godot!, { op: 'import_set', args: { path: 'res://free/icon.png', params: { 'compress/mode': 0 } } }, { answer: 'deny' })
    say('Godot import_set: an asset nobody leases reaches its ask', reachedItsAsk(importFree), shown(importFree))

    say('lane-a leases Library/', await take('Library/'))
    const install = await lane.call(named.Unity!, { op: 'unity_bridge_install' })
    say('Unity bridge install: the session token under a leased Library/ is refused before its ask', refusedFor(install) && !world.has('Library/mercury-unity-bridge-token') && !world.has('Packages/com.mercury.unity-bridge/package.json'), shown(install))

    say('lane-a leases media/, art/media/keep.png and late/', await take('media/', 'art/media/keep.png'))
    const image = await lane.call(media('image_generate'), { prompt: 'x', cwd: world.root })
    say('mercury-media image_generate: refused while another agent leases the media folder of its cwd', refusedFor(image) && /Saving a new file into media\/ is refused/.test(image.text) && /cwd argument/.test(image.text), shown(image))
    const video = await lane.call(media('video_generate'), { prompt: 'x', cwd: world.root })
    say('mercury-media video_generate: the same', refusedFor(video) && /Saving a new file into media\//.test(video.text), shown(video))
    const beside = await asker.call(media('image_generate'), { prompt: 'x', cwd: join(world.root, 'art') }, { answer: 'deny' })
    say('mercury-media image_generate: a lease on one file inside the folder does not refuse a new file beside it', reachedItsAsk(beside), shown(beside))
    const dry = await asker.call(media('image_generate'), { prompt: 'x', cwd: world.root, dry: true }, { answer: 'deny' })
    say('mercury-media image_generate: a dry request saves nothing and reaches its ask', reachedItsAsk(dry), shown(dry))
    const dryExport = await lane.call(media('image_generate'), { prompt: 'x', cwd: world.root, dry: true, export_workflow: 'owned/wf.json' })
    say('mercury-media image_generate: export_workflow into a leased folder is refused by name', refusedFor(dryExport) && /Writing owned\/wf\.json is refused/.test(dryExport.text), shown(dryExport))
    const drawn = { version: 1, name: 'P', steps: [{ id: 'draw', kind: 'generate', inputs: { prompt: 'a', width: 64, height: 64 } }, { id: 'save', kind: 'output', inputs: { image: { step: 'draw', output: 'image' } } }] }
    const masked = { version: 1, name: 'M', steps: [{ id: 'src', kind: 'file', inputs: { path: 'free/in.png', mask: { channel: 'alpha', grow: 0 } } }, { id: 'draw', kind: 'edit', inputs: { prompt: 'a', reference_image: { step: 'src', output: 'image' }, mask: { step: 'src', output: 'image' } } }] }
    const run = await lane.call(media('pipeline_run'), { pipeline: drawn })
    say('mercury-media pipeline_run: refused while another agent leases the media folder of the project', refusedFor(run) && /Saving a new file into media\//.test(run.text), shown(run))
    const dryRun = await asker.call(media('pipeline_run'), { pipeline: drawn, dry: true }, { answer: 'deny' })
    say('mercury-media pipeline_run: a dry run reaches its ask', reachedItsAsk(dryRun), shown(dryRun))
    const imported = await lane.call(media('pipeline_import_workflow'), { workflow: join(world.root, 'wf.json'), destination: 'owned/p.pipeline.json' })
    say('mercury-media pipeline_import_workflow: a destination under a leased folder is refused by name', refusedFor(imported) && /Writing owned\/p\.pipeline\.json is refused/.test(imported.text) && !world.has('owned/p.pipeline.json'), shown(imported))
    const importedFree = await asker.call(media('pipeline_import_workflow'), { workflow: join(world.root, 'wf.json'), destination: 'free/p.pipeline.json' }, { answer: 'deny' })
    say('mercury-media pipeline_import_workflow: a destination nobody leases reaches its ask', reachedItsAsk(importedFree), shown(importedFree))
    const exportPlain = await asker.call(media('pipeline_export_workflow'), { pipeline: drawn, destination: 'free/wf-out.json' }, { answer: 'deny' })
    say('mercury-media pipeline_export_workflow: with no mask to save it reaches its ask though media/ is leased', reachedItsAsk(exportPlain), shown(exportPlain))
    const exportMasked = await lane.call(media('pipeline_export_workflow'), { pipeline: masked, destination: 'free/wf-out.json' })
    say('mercury-media pipeline_export_workflow: a pipeline whose mask would be saved into the leased media folder is refused', refusedFor(exportMasked) && /Saving a new file into media\//.test(exportMasked.text), shown(exportMasked))
    const lateImport = await asker.call(media('pipeline_import_workflow'), { workflow: join(world.root, 'wf.json'), destination: 'late/p.pipeline.json' }, { onAsk: async () => { await take('late/') } })
    say('mercury-media: a lease taken while the ask is open refuses before the server is called', lateImport.asks.length === 1 && lateImport.isError && lateImport.text.includes('lane-a') && !world.has('late/p.pipeline.json'), shown(lateImport))

    const controller = new AbortController()
    door.beginCrewmateProjectLeases('strict-3', controller.signal)
    const granted = await door.grantLaunchLeases('strict-3', { root: world.root, leases: ['mine/'] })
    const strict = await world.lane('strict-3', { mode: 'sovereign' })
    const strictAsker = await world.lane('strict-3')
    const outside = await strict.call(media('image_generate'), { prompt: 'x', cwd: join(world.root, 'art2') })
    say('mercury-media: a strict lane is refused a media folder no lease of its own covers', granted.ok === true && outside.isError && /no lease of its own covers art2\/media\//.test(outside.text) && outside.asks.length === 0, shown(outside))
    const inside = await strictAsker.call(media('image_generate'), { prompt: 'x', cwd: join(world.root, 'mine') }, { answer: 'deny' })
    say('mercury-media: and reaches its ask where its own lease covers the media folder', reachedItsAsk(inside), shown(inside))

    const tree = world.worktree('wm')
    const helper = await world.lane('helper-m', { cwd: tree, crewmate: true, mode: 'sovereign' })
    const helperAsker = await world.lane('helper-m', { cwd: tree, crewmate: true })
    const escaped = await helper.call(media('image_generate'), { prompt: 'x' })
    say('mercury-media: a helper in its own worktree is refused the main checkout\'s media folder when it passes no cwd', escaped.isError && /another checkout of the same repository/.test(escaped.text) && /cwd argument/.test(escaped.text) && escaped.asks.length === 0, shown(escaped))
    const stayed = await helperAsker.call(media('image_generate'), { prompt: 'x', cwd: join(tree, 'art') }, { answer: 'deny' })
    say('mercury-media: and reaches its ask with cwd inside its own worktree', reachedItsAsk(stayed), shown(stayed))
  } finally {
    if (connection.type === 'connected') await mcp.clearServerCache(SERVER, serverRef)
    await closeRowWorld(world)
  }
}

{
  const world = await openLaneWorld('closing-tools', '00000000-0000-4000-8000-0000000c0004', {
    'owned/secret.ts': 'base\n', 'free/b.txt': 'base\n', 'mine/a.txt': 'base\n',
    'secret.txt': 'top secret\n', 'sprite.png': 'png\n', 'notes/a.txt': 'note\n',
    'free/in.aseprite': 'x', 'project.godot': '', 'Assets/keep.txt': 'x\n', 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 2022.3.0f1\n',
    'free/lsp.ts': 'export const racedBudget: number = 1\n',
  })
  const named = registerExtraTools(world, ['Blender', 'Aseprite', 'Godot', 'Unity', 'Eval'])
  try {
    const holder = await world.lane('lane-a')
    const lane = await world.lane('lane-b', { mode: 'sovereign' })
    const asker = await world.lane('lane-b')
    const take = async (...paths: string[]): Promise<boolean> => !(await holder.call('mcp__mercury__lease_take', { paths })).isError
    const release = async (...paths: string[]): Promise<boolean> => !(await holder.call('mcp__mercury__lease_release', { paths })).isError
    say('lane-a leases at the top of the tree: secret.txt, sprite.png, fresh.txt (not there yet) and the folder notes/', await take('secret.txt', 'sprite.png', 'fresh.txt', 'notes/'))

    const viaName = await lane.call(named.Eval!, { language: 'js', code: "const p = 'secret.txt'\nrequire('node:fs').writeFileSync(p, 'x')" })
    say('N5 Eval: a cell that holds a leased name at the top of the tree in a variable is refused before it runs', refusedFor(viaName) && world.get('secret.txt') === 'top secret\n', shown(viaName))
    const viaFresh = await lane.call(named.Eval!, { language: 'js', code: 'const p = "fresh.txt"\nrequire("node:fs").writeFileSync(p, "x")' })
    say('N5 Eval: the same for a leased name that is not on disk yet', refusedFor(viaFresh) && !world.has('fresh.txt'), shown(viaFresh))
    const viaFolder = await lane.call(named.Eval!, { language: 'js', code: "const d = 'notes'\nrequire('node:fs').writeFileSync(d + '/b.txt', 'x')" })
    say('N5 Eval: the same for a leased folder named without a slash', refusedFor(viaFolder) && !world.has('notes/b.txt'), shown(viaFolder))
    const plainWords = await asker.call(named.Eval!, { language: 'js', code: "const mode = 'w'\nconst branch = \"main\"\nconst kind = 'secret'\nconsole.log(mode, branch, kind)" }, { answer: 'deny' })
    say('N5 Eval: a cell whose quoted words are not leased names reaches its ask', reachedItsAsk(plainWords), shown(plainWords))
    const typed = await lane.call(named.Blender!, { op: 'python_run', args: { source: 'import bpy\np = "secret.txt"\nopen(p, "w").write("x")' } })
    say('N5 Blender python_run: typed source that holds a leased name at the top in a variable is refused before its ask', refusedFor(typed) && world.get('secret.txt') === 'top secret\n', shown(typed))
    const typedFree = await asker.call(named.Blender!, { op: 'python_run', args: { source: 'import bpy\nmode = "w"\nprint(mode)' } }, { answer: 'deny' })
    say('N5 Blender python_run: typed source with plain quoted words reaches its ask', reachedItsAsk(typedFree), shown(typedFree))
    const shell = await lane.call('Bash', { command: "python3 -c \"p = 'secret.txt'; open(p, 'w').write('x')\"" })
    say('N5 Bash: python -c that holds a leased name at the top in a variable is refused', refusedFor(shell) && world.get('secret.txt') === 'top secret\n', shown(shell))
    const shellFree = await lane.call('Bash', { command: "python3 -c \"print('main', 'w', 'secret')\"" })
    say('N5 Bash: python -c with plain quoted words runs', !shellFree.isError && shellFree.asks.length === 0, shown(shellFree))
    const luaSave = await lane.call(named.Aseprite!, { op: 'run-script', source: 'app.activeSprite:saveCopyAs("sprite.png")' })
    say('N5 Aseprite run-script: saveCopyAs onto a leased name at the top is refused before its ask', refusedFor(luaSave), shown(luaSave))
    const luaOpen = await lane.call(named.Aseprite!, { op: 'run-script', source: 'local f = io.open("secret.txt", "w")\nf:write("x")\nf:close()' })
    say('N5 Aseprite run-script: io.open(…, "w") onto a leased name at the top is refused before its ask', refusedFor(luaOpen) && world.get('secret.txt') === 'top secret\n', shown(luaOpen))
    const luaFree = await asker.call(named.Aseprite!, { op: 'run-script', source: 'local mode = "w"\nprint(mode, "main")' }, { answer: 'deny' })
    say('N5 Aseprite run-script: Lua with plain quoted words reaches its ask', reachedItsAsk(luaFree), shown(luaFree))

    const controller = new AbortController()
    door.beginCrewmateProjectLeases('strict-t', controller.signal)
    const granted = await door.grantLaunchLeases('strict-t', { root: world.root, leases: ['mine/'] })
    const strict = await world.lane('strict-t', { mode: 'sovereign' })
    const strictAsker = await world.lane('strict-t')
    const strictSave = await strict.call(named.Aseprite!, { op: 'run-script', source: 'app.activeSprite:saveAs("free/out.png")' })
    say('N5 Aseprite run-script: a strict lane is refused a saveAs outside its lease', granted.ok === true && strictSave.isError && /no lease of its own covers free\/out\.png/.test(strictSave.text) && strictSave.asks.length === 0, shown(strictSave))
    const strictInside = await strictAsker.call(named.Aseprite!, { op: 'run-script', source: 'app.activeSprite:saveAs("mine/out.png")' }, { answer: 'deny' })
    say('N5 Aseprite run-script: and reaches its ask for a saveAs inside its lease', reachedItsAsk(strictInside), shown(strictInside))

    const lateImport = await asker.call(named.Godot!, { op: 'import_set', args: { path: 'res://free/icon.png', params: { 'compress/mode': 0 } } }, { onAsk: async () => { await take('free/icon.png.import') } })
    say('N4 Godot import_set: a lease taken on the .import file while its ask is open refuses before the editor is asked', refusedAfterItsAsk(lateImport), shown(lateImport))
    const lateSignal = await asker.call(named.Godot!, { op: 'refactor_rename_signal', args: { script: 'res://free/a.gd', from: 'a', to: 'b' } }, { onAsk: async () => { await take('free/a.gd') } })
    say('N4 Godot refactor_rename_signal: the same for the declaring script', refusedAfterItsAsk(lateSignal), shown(lateSignal))
    const lateExport = await asker.call(named.Godot!, { op: 'refactor_rename_export', args: { script: 'res://free/b.gd', from: 'a', to: 'b' } }, { onAsk: async () => { await take('free/b.gd') } })
    say('N4 Godot refactor_rename_export: the same', refusedAfterItsAsk(lateExport), shown(lateExport))
    const freeImport = await asker.call(named.Godot!, { op: 'import_set', args: { path: 'res://free/other.png', params: { 'compress/mode': 0 } } })
    say('N4 Godot import_set: with nobody leasing the file it goes on to the editor, and no editor answers in the words 1.1.2 gave', freeImport.asks.length === 1 && !freeImport.isError && /no unique Godot instance is available/.test(freeImport.text), shown(freeImport))

    const lateAddon = await asker.call(named.Godot!, { op: 'vulcan_install' }, { onAsk: async () => { await take('addons/') } })
    say('S6 Godot: a lease refusal met inside the addon installer stays a lease refusal, an error with no bridge hint', refusedAfterItsAsk(lateAddon) && !/vulcan_status/.test(lateAddon.text) && !existsSync(join(world.root, 'addons/mercury_vulcan')), shown(lateAddon))
    const lateBridge = await asker.call(named.Unity!, { op: 'unity_bridge_install' }, { onAsk: async () => { await take('Packages/') } })
    say('S6 Unity: a lease refusal met inside the bridge installer stays a lease refusal, an error with no bridge hint', refusedAfterItsAsk(lateBridge) && !/hint:/.test(lateBridge.text) && !existsSync(join(world.root, 'Packages/com.mercury.unity-bridge')), shown(lateBridge))
    say('lane-a gives addons/ and Packages/ back', await release('addons/', 'Packages/'))

    const installed = await lane.call(named.Godot!, { op: 'vulcan_install' })
    mkdirSync(join(world.root, '.godot'), { recursive: true })
    writeFileSync(join(world.root, '.godot/mercury-vulcan-token'), 'legacy\n')
    const settings = world.get('project.godot')
    say('the addon is installed and an older token file stands', !installed.isError && existsSync(join(world.root, 'addons/mercury_vulcan')) && settings.includes('mercury_vulcan'), installed.text)
    say('lane-a leases .godot/', await take('.godot/'))
    const partial = await lane.call(named.Godot!, { op: 'vulcan_uninstall' })
    say('N10 Godot vulcan_uninstall: with the token under another agent\'s lease it removes nothing at all', partial.text.includes('lane-a') && existsSync(join(world.root, 'addons/mercury_vulcan')) && world.get('project.godot') === settings && world.has('.godot/mercury-vulcan-token'), `addon ${existsSync(join(world.root, 'addons/mercury_vulcan'))}; settings same ${world.get('project.godot') === settings}; ${shown(partial)}`)
    const before = await asker.call(named.Godot!, { op: 'vulcan_uninstall' }, { answer: 'deny' })
    say('N10 Godot vulcan_uninstall: and is refused before its ask', refusedFor(before), shown(before))
    say('lane-a gives .godot/ back', await release('.godot/'))
    const whole = await lane.call(named.Godot!, { op: 'vulcan_uninstall' })
    say('N10 Godot vulcan_uninstall: with nobody leasing those paths it removes the addon, its settings rows and the token', !whole.isError && !existsSync(join(world.root, 'addons/mercury_vulcan')) && !world.get('project.godot').includes('mercury_vulcan') && !world.has('.godot/mercury-vulcan-token'), shown(whole))
    const again = await lane.call(named.Godot!, { op: 'vulcan_install' })
    say('the addon is installed again, with no older token this time', !again.isError && existsSync(join(world.root, 'addons/mercury_vulcan')) && !world.has('.godot/mercury-vulcan-token'), again.text)
    say('lane-a leases .godot/ again', await take('.godot/'))
    const noToken = await lane.call(named.Godot!, { op: 'vulcan_uninstall' })
    say('N10 Godot vulcan_uninstall: with no token on disk a lease on .godot/ does not stop it', !noToken.isError && !noToken.text.includes('lane-a') && !existsSync(join(world.root, 'addons/mercury_vulcan')), shown(noToken))

    await asker.call('Read', { file_path: join(world.root, 'free/lsp.ts') })
    const rename = { filePath: join(world.root, 'free/lsp.ts'), line: 1, character: 14, newName: 'racedSpend' }
    const preview = await asker.call('LspRename', rename)
    const renamed = await asker.call('LspRename', { ...rename, apply: true, ...(typeof preview.data?.plan === 'string' ? { plan: preview.data.plan } : {}) }, { onAsk: async () => { await take('free/lsp.ts') } })
    console.log(`  (LspRename said: ${renamed.text.replace(/\s+/g, ' ').slice(0, 600)})`)
    say('S2 LspRename: an apply stopped by a lease taken while its ask was open does not tell the agent to adjust permission rules', renamed.text.includes('lane-a') && !/adjust permission rules/i.test(renamed.text) && world.get('free/lsp.ts').includes('racedBudget'), shown(renamed))
  } finally {
    await closeRowWorld(world)
  }
}
done()
