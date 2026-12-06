#!/usr/bin/env bun

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  BLENDER_BRIDGE_DIGEST,
  BLENDER_BRIDGE_FILES,
} from '../../src/integrations/blender/bridgeFiles.generated.js'
import {
  BLENDER_BRIDGE_PROTOCOL_VERSION,
  BLENDER_BRIDGE_DEFAULT_PORT,
  BLENDER_BRIDGE_MAX_LINE_BYTES,
  BLENDER_BRIDGE_OBJECTS_NODE_CAP,
  BLENDER_BRIDGE_REPORT_RING_CAP,
  BLENDER_BRIDGE_PYTHON_SOURCE_CAP_BYTES,
  BLENDER_BRIDGE_PYTHON_OUTPUT_CAP_BYTES,
  blenderBridgeVerbNames,
} from '../../src/integrations/blender-protocol/bridgeProtocol.js'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
function file(p: string): string {
  return BLENDER_BRIDGE_FILES.find(f => f.path === p)?.content ?? ''
}

const MOD = 'mercury_blender_bridge'

const PROBE = [
  'import importlib.util, json, logging, sys, types',
  'sys.dont_write_bytecode = True',
  'd = sys.argv[1]',
  "pkg = types.ModuleType('mbb'); pkg.__path__ = [d]; sys.modules['mbb'] = pkg",
  "handlers = types.ModuleType('bpy.app.handlers'); handlers.persistent = lambda f: f",
  "app = types.ModuleType('bpy.app'); app.handlers = handlers",
  "bpy = types.ModuleType('bpy'); bpy.app = app",
  'bpy.context = types.SimpleNamespace(scene=None); bpy.data = types.SimpleNamespace(scenes=[], filepath="")',
  "sys.modules.update({'bpy': bpy, 'bpy.app': app, 'bpy.app.handlers': handlers})",
  'def load(name):',
  "    spec = importlib.util.spec_from_file_location('mbb.' + name, d + '/' + name + '.py')",
  "    mod = importlib.util.module_from_spec(spec); sys.modules['mbb.' + name] = mod; spec.loader.exec_module(mod); return mod",
  "state = load('state'); ring = load('ring'); server = load('server'); ops = load('ops')",
  "out = {'python': sys.version.split()[0]}",
  "record = logging.LogRecord('probe', logging.ERROR, 'probe', 1, 'a line', (), None)",
  'append = ring._append',
  'def refuse(*a, **k):',
  "    raise RuntimeError('the ring refused')",
  'ring._append = refuse',
  'try:',
  '    ring._RingLogHandler().emit(record)',
  "    out['emitWithAppendRaising'] = 'returned'",
  'except Exception as error:',
  "    out['emitWithAppendRaising'] = 'raised ' + type(error).__name__",
  'ring._append = append',
  "held = len(ring.tail()['entries'])",
  'try:',
  '    ring._RingLogHandler().emit(record)',
  'except Exception as error:',
  "    out['emitError'] = type(error).__name__",
  "out['emitAppends'] = len(ring.tail()['entries']) - held",
  'seen = []',
  'server.emit = lambda event, data: seen.append(event)',
  "state.render_job['active'] = False",
  "held = len(ring.tail()['entries'])",
  'try:',
  '    ops._on_render_complete(None); ops._on_render_cancel(None)',
  'except Exception as error:',
  "    out['notOursError'] = type(error).__name__",
  "out['eventsNotOurs'] = list(seen); out['reportsNotOurs'] = len(ring.tail()['entries']) - held",
  'del seen[:]',
  "state.render_job.update({'active': True, 'outputPath': d + '/no-such-render.png', 'frame': 1, 'prev_filepath': '', 'prev_frame': 1, 'started_at': 0.0})",
  'try:',
  '    ops._on_render_complete(None)',
  'except Exception as error:',
  "    out['oursError'] = type(error).__name__",
  "out['eventsOurs'] = list(seen); out['activeAfter'] = state.render_job['active']",
  'import socket, time',
  "token = d + '/probe-token'",
  "open(token, 'w', encoding='utf-8').write('probe-token-value')",
  'bridge = server.BridgeServer(0, token)',
  'def said(sock):',
  "    data = b''",
  "    while not data.endswith(b'\\n'):",
  '        chunk = sock.recv(65536)',
  '        if not chunk:',
  '            return None',
  '        data += chunk',
  "    return json.loads(data.decode('utf-8').split('\\n')[0])",
  'def dial():',
  "    sock = socket.create_connection(('127.0.0.1', bridge.listener.getsockname()[1]), timeout=5)",
  '    sock.settimeout(5)',
  '    return sock',
  "hello = (json.dumps({'op': 'hello', 'token': 'probe-token-value', 'version': state.PROTOCOL_VERSION}) + '\\n').encode('utf-8')",
  "ping = (json.dumps({'id': 7, 'op': 'ping'}) + '\\n').encode('utf-8')",
  'try:',
  '    if bridge.start():',
  '        first = dial(); first.sendall(hello); greeted = said(first)',
  '        probe = dial()',
  '        time.sleep(0.3)',
  '        first.sendall(ping); pong = said(first)',
  '        probe.sendall(hello); taken = said(probe)',
  '        try:',
  "            dropped = first.recv(65536) == b''",
  '        except OSError:',
  '            dropped = True',
  "        out['newest'] = {'firstGreeted': bool(greeted and greeted.get('ok')), 'firstAnswersBesideAProbe': bool(pong and pong.get('id') == 7 and pong.get('ok')), 'secondGreeted': bool(taken and taken.get('ok')), 'firstDroppedAtSecondHello': dropped}",
  'except Exception as error:',
  "    out['newestError'] = type(error).__name__ + ': ' + str(error)",
  'finally:',
  '    bridge.stop()',
  'handlers.load_post = []; handlers.save_post = []; handlers.render_complete = []; handlers.render_cancel = []',
  'timers = []',
  'app.timers = types.SimpleNamespace(register=lambda fn, first_interval=0, persistent=False: timers.append(fn), unregister=lambda fn: timers.remove(fn), is_registered=lambda fn: fn in timers)',
  "app.version_string = '5.3.0'; app.background = False",
  'undo_steps = []; opens = []',
  'def undo_push(message=""):',
  "    undo_steps.append(message); bpy.data.is_dirty = True; return {'FINISHED'}",
  'def open_mainfile(filepath=""):',
  "    opens.append(filepath); bpy.data.is_dirty = False; return {'FINISHED'}",
  'bpy.ops = types.SimpleNamespace(ed=types.SimpleNamespace(undo_push=undo_push), wm=types.SimpleNamespace(open_mainfile=open_mainfile))',
  'bpy.data.is_dirty = False',
  "free = socket.socket(); free.bind(('127.0.0.1', 0)); port = free.getsockname()[1]; free.close()",
  "open(d + '/config.json', 'w', encoding='utf-8').write(json.dumps({'port': port}))",
  'class _RestrictData:',
  '    __slots__ = ()',
  'real_data = bpy.data; bpy.data = _RestrictData(); init = None',
  'try:',
  "    spec = importlib.util.spec_from_file_location('mbb', d + '/__init__.py', submodule_search_locations=[d])",
  "    init = importlib.util.module_from_spec(spec); sys.modules['mbb'] = init; spec.loader.exec_module(init)",
  '    init.register()',
  "    out['register'] = 'enabled'",
  'except Exception as error:',
  "    out['register'] = type(error).__name__ + ': ' + str(error)",
  'finally:',
  '    bpy.data = real_data',
  "if out['register'] == 'enabled':",
  '    init.unregister()',
  "blend = d + '/probe.blend'; open(blend, 'w').write('')",
  "ran = ops.dispatch('python_run', {'source': \"made = 'what the agent made'\"})",
  "answer = ops.dispatch('blend_open', {'path': blend})",
  "out['runOk'] = bool(ran[0]); out['openAfterRun'] = 'opened' if answer[0] else answer[1].get('code'); out['undoSteps'] = undo_steps; out['opens'] = len(opens)",
  'print(json.dumps(out))',
  '',
].join('\n')

type BridgeProbe = { python?: string; emitWithAppendRaising?: string; emitAppends?: number; eventsNotOurs?: string[]; reportsNotOurs?: number; eventsOurs?: string[]; activeAfter?: boolean; newest?: { firstGreeted: boolean; firstAnswersBesideAProbe: boolean; secondGreeted: boolean; firstDroppedAtSecondHello: boolean }; newestError?: string; register?: string; runOk?: boolean; openAfterRun?: string; undoSteps?: string[]; opens?: number }

type BridgeRun = { ran: string; probe: BridgeProbe; said: string }
let bridgeRun: BridgeRun | null = null
function bridgeUnderPython(): BridgeRun {
  bridgeRun ??= runBridgeUnderPython()
  return bridgeRun
}

function runBridgeUnderPython(): BridgeRun {
  const pack = join(import.meta.dir, '..', '..', 'vendor', 'python', 'extracted', `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`, process.platform === 'win32' ? 'python.exe' : join('bin', 'python3'))
  const python = existsSync(pack) ? pack : 'python3'
  const home = mkdtempSync(join(tmpdir(), 'blender-bridge-probe-'))
  try {
    for (const f of BLENDER_BRIDGE_FILES) {
      mkdirSync(dirname(join(home, f.path)), { recursive: true })
      writeFileSync(join(home, f.path), f.content)
    }
    writeFileSync(join(home, 'probe.py'), PROBE)
    const run = spawnSync(python, ['-B', join(home, 'probe.py'), join(home, MOD)], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, timeout: 30_000 })
    const said = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim()
    let probe: BridgeProbe = {}
    try {
      probe = JSON.parse((run.stdout ?? '').trim().split('\n').at(-1) ?? '') as BridgeProbe
    } catch {
      probe = {}
    }
    return { ran: `${existsSync(pack) ? 'the vendored Python' : 'python3 on PATH (no vendored pack here)'} ${probe.python ?? '?'}`, probe, said }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

section('1. the bundle — files present, digest sane')
{
  const expected = [
    `${MOD}/README.md`,
    `${MOD}/__init__.py`,
    `${MOD}/ops.py`,
    `${MOD}/pump.py`,
    `${MOD}/ring.py`,
    `${MOD}/server.py`,
    `${MOD}/state.py`,
  ]
  check(
    'exactly the expected files, sorted',
    JSON.stringify(BLENDER_BRIDGE_FILES.map(f => f.path)) === JSON.stringify(expected),
    BLENDER_BRIDGE_FILES.map(f => f.path).join(','),
  )
  check('64-hex digest', /^[0-9a-f]{64}$/.test(BLENDER_BRIDGE_DIGEST))
  check('every file non-empty', BLENDER_BRIDGE_FILES.every(f => f.content.length > 0))
  check(
    'no bytecode shipped (__pycache__/.pyc never bake)',
    BLENDER_BRIDGE_FILES.every(f => !f.path.includes('__pycache__') && !f.path.endsWith('.pyc')),
  )
  check(
    'neither token nor config.json ship in the bundle (the installer writes those)',
    BLENDER_BRIDGE_FILES.every(f => !f.path.endsWith('/token') && !f.path.endsWith('/config.json')),
  )
}

section('2. bl_info — the legacy-add-on identity (the ruling)')
{
  const enable = bridgeUnderPython()
  check(
    'the add-on enables the way Blender enables it: imported and register()ed with bpy.data swapped for a _RestrictData that has no members (addon_utils.enable, RestrictBlend), and its bridge starts',
    enable.probe.register === 'enabled',
    `under ${enable.ran}: ${enable.probe.register ?? enable.said.slice(-300)}`,
  )
}

section('3. the contract constants — ONE truth, two languages')
{
  const state = file(`${MOD}/state.py`)
  check(`PROTOCOL_VERSION = ${BLENDER_BRIDGE_PROTOCOL_VERSION}`, state.includes(`PROTOCOL_VERSION = ${BLENDER_BRIDGE_PROTOCOL_VERSION}\n`))
  check(`DEFAULT_PORT = ${BLENDER_BRIDGE_DEFAULT_PORT}`, state.includes(`DEFAULT_PORT = ${BLENDER_BRIDGE_DEFAULT_PORT}`))
  check('MAX_LINE_BYTES = 8 * 1024 * 1024', state.includes('MAX_LINE_BYTES = 8 * 1024 * 1024') && BLENDER_BRIDGE_MAX_LINE_BYTES === 8 * 1024 * 1024)
  check(`OBJECTS_NODE_CAP = ${BLENDER_BRIDGE_OBJECTS_NODE_CAP}`, state.includes(`OBJECTS_NODE_CAP = ${BLENDER_BRIDGE_OBJECTS_NODE_CAP}`))
  check(`REPORT_RING_CAP = ${BLENDER_BRIDGE_REPORT_RING_CAP}`, state.includes(`REPORT_RING_CAP = ${BLENDER_BRIDGE_REPORT_RING_CAP}`))
  check('PYTHON_SOURCE_CAP_BYTES = 64 * 1024', state.includes('PYTHON_SOURCE_CAP_BYTES = 64 * 1024') && BLENDER_BRIDGE_PYTHON_SOURCE_CAP_BYTES === 64 * 1024)
  check('PYTHON_OUTPUT_CAP_BYTES = 32 * 1024', state.includes('PYTHON_OUTPUT_CAP_BYTES = 32 * 1024') && BLENDER_BRIDGE_PYTHON_OUTPUT_CAP_BYTES === 32 * 1024)
  check('the unauthed deadline is 10s', state.includes('UNAUTHED_DEADLINE_S = 10.0'))
  const verbTuple = state.match(/VERBS = \(([^)]+)\)/s)?.[1] ?? ''
  const pyVerbs = [...verbTuple.matchAll(/"([a-z_]+)"/g)].map(m => m[1])
  check(
    'the Python VERBS tuple equals the TypeScript verb table, in order',
    JSON.stringify(pyVerbs) === JSON.stringify(blenderBridgeVerbNames()),
    pyVerbs.join(','),
  )
  const ops = file(`${MOD}/ops.py`)
  for (const verb of blenderBridgeVerbNames()) {
    check(`ops.HANDLERS carries "${verb}"`, new RegExp(`"${verb}": ${verb}`).test(ops))
  }
}

section('4. the main-thread law lives in the source')
{
  const server = file(`${MOD}/server.py`)
  check('server.py imports NO bpy (the load-bearing pin)', !/^\s*(import bpy|from bpy)/m.test(server))
  check(
    'loopback only by construction (the bind itself, not just the docstring)',
    server.includes('listener.bind(("127.0.0.1"') && !/bind\(\("0\.0\.0\.0"/.test(server),
  )
  const newest = bridgeUnderPython()
  check(
    'accept-newest fires at HELLO time (probe-immune)',
    newest.probe.newest !== undefined && Object.values(newest.probe.newest).every(held => held === true),
    `under ${newest.ran}, the add-on's own server on a loopback port: ${JSON.stringify(newest.probe.newest ?? newest.probe.newestError ?? newest.said.slice(-300))}`,
  )
}

section('5. the verb mechanics live in the source')
{
  const bridge = bridgeUnderPython()
  check(
    'the finish handlers guard renders the bridge did not start',
    bridge.probe.eventsNotOurs?.length === 0 && bridge.probe.reportsNotOurs === 0 && bridge.probe.eventsOurs?.join() === 'render_finished' && bridge.probe.activeAfter === false,
    `under ${bridge.ran}: both finish handlers called with a render that is not the bridge's emit ${JSON.stringify(bridge.probe.eventsNotOurs ?? bridge.said.slice(-300))} and report ${bridge.probe.reportsNotOurs ?? '?'} line(s); with a render of the bridge's they emit ${JSON.stringify(bridge.probe.eventsOurs ?? [])}`,
  )
  check(
    'a python_run through the bridge leaves the file marked unsaved with one undo step, so the next blend_open refuses BLEND_DIRTY and discards nothing',
    bridge.probe.runOk === true && bridge.probe.openAfterRun === 'BLEND_DIRTY' && bridge.probe.undoSteps?.length === 1 && bridge.probe.opens === 0,
    `under ${bridge.ran}: the open after a run answered ${bridge.probe.openAfterRun ?? bridge.said.slice(-300)}; undo steps ${JSON.stringify(bridge.probe.undoSteps ?? [])}; opens ${bridge.probe.opens ?? '?'}`,
  )
  check(
    'the logging handler tolerates any thread and never raises',
    bridge.probe.emitWithAppendRaising === 'returned' && bridge.probe.emitAppends === 1,
    `under ${bridge.ran}: emit with the ring refusing ${bridge.probe.emitWithAppendRaising ?? bridge.said.slice(-300)}; emit with the ring open appends ${bridge.probe.emitAppends ?? '?'} line(s)`,
  )
}

section('6. nothing dials out or spawns')
{
  const allPy = BLENDER_BRIDGE_FILES.filter(f => f.path.endsWith('.py')).map(f => f.content).join('\n')
  check('no outbound connects (the server only accepts)', !allPy.includes('.connect(') && !allPy.includes('create_connection'))
  check('no subprocess/os.system surface', !allPy.includes('subprocess') && !allPy.includes('os.system'))
  check('no urllib/http surface', !allPy.includes('urllib') && !allPy.includes('http.client'))
}

console.log('\n' + (failures === 0 ? '✅ blender-bridge package proof PASS' : `❌ ${failures} FAILURES`))
process.exit(failures === 0 ? 0 : 1)
