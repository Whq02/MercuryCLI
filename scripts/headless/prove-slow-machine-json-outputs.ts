#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { FIXTURE_MODEL, builtCli, builtRun, builtWorld } from '../lib/builtProduct.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { machineJsonFromText, machineJsonText } from '../../src/platform/text/machineJson.ts'

const TREE = join(import.meta.dir, '..', '..')
const WINDOWS = process.platform === 'win32'
const WRITER = 'src/platform/text/machineJson.ts'
let checks = 0
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || !detail ? '' : `: ${detail}`}`); if (!ok) failures++ }

const aboveTilde = (text: string): number => [...text].filter(ch => ch.charCodeAt(0) > 0x7e).length
const unescapedAbove = (text: string): string => text.replace(/\\u([0-9a-f]{4})/g, (whole, hex: string) => (Number.parseInt(hex, 16) > 0x7e ? String.fromCharCode(Number.parseInt(hex, 16)) : whole))
const parsed = (text: string): { value: unknown } | null => { try { return { value: JSON.parse(text) } } catch { return null } }
const field = (value: unknown, key: string): unknown => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined)

const world = builtWorld()
const home = join(world.home, 'hé—ü')
const local = join(home, 'AppData', 'Local')
mkdirSync(join(home, '.mercury'), { recursive: true })
mkdirSync(local, { recursive: true })
const odd = { ...world, cwd: home, env: { ...world.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: local, MERCURY_CONFIG_DIR: join(home, '.mercury'), MERCURY_USER_PATH_FILE: join(home, 'user-path.json') } }
const run = (args: string[], env: Record<string, string> = {}) => builtRun(args, { world: odd, env, timeoutMs: 90_000 })

function oneOutput(label: string, out: string, space: number | undefined, is: (value: unknown) => boolean, says: boolean, where: string, quiet = false): void {
  const read = parsed(out)
  const own = read === null ? '' : `${WINDOWS ? machineJsonText(read.value, space, { isTTY: false }, 'win32') : JSON.stringify(read.value, null, space)}\n`
  const held = read === null ? 0 : aboveTilde(JSON.stringify(read.value))
  const claim = WINDOWS ? 'nothing above U+007E on the pipe, and it is the writer’s own text for the value it reads back as' : 'it is the text JSON.stringify writes of the value it reads back as'
  check(
    `${label}: ${claim}${says ? ', a value that holds characters above U+007E' : ' (in a scratch home it has nothing above U+007E to say)'}`,
    read !== null && is(read.value) && (!WINDOWS || aboveTilde(out) === 0) && out === own && (!says || held > 0),
    `${read === null ? 'not JSON' : is(read.value) ? 'parses' : 'not this output'} · ${aboveTilde(out)} character(s) above U+007E in ${out.length} · ${held} in the value${quiet ? '' : ` · ${JSON.stringify(out.slice(0, 160))}`} — ${where} must write through machineJsonText (${WRITER})`,
  )
}

try {
  console.log('§1 the writer’s text entry, for lines that are already JSON')
  {
    const stored = '{"a":  "é — ü",\t"b": [1, "😀"]}'
    const piped = machineJsonFromText(stored, { isTTY: false }, 'win32')
    check(
      'on a Windows pipe every character above U+007E leaves as its \\u escape, the line keeps its own spacing, and it parses to the same value',
      aboveTilde(piped) === 0 && unescapedAbove(piped) === stored && JSON.stringify(JSON.parse(piped)) === JSON.stringify(JSON.parse(stored)),
      `${piped} — machineJsonFromText in ${WRITER}`,
    )
    check(
      'on a Windows console, and on macOS and Linux to any output, the line leaves as it came',
      [machineJsonFromText(stored, { isTTY: true }, 'win32'), machineJsonFromText(stored, { isTTY: false }, 'darwin'), machineJsonFromText(stored, { isTTY: false }, 'linux')].every(text => text === stored),
      `machineJsonFromText in ${WRITER} changes nothing but a win32 output that is not a console`,
    )
    const value = { remedy: 'install it — then retry · → é 😀 \u2028', plain: 'ascii' }
    check(
      'machineJsonText is JSON.stringify and then that same escape: one escape, not two',
      machineJsonText(value, 2, { isTTY: false }, 'win32') === machineJsonFromText(JSON.stringify(value, null, 2), { isTTY: false }, 'win32'),
      `machineJsonText in ${WRITER} must hand its text to machineJsonFromText`,
    )
    const nothing = [machineJsonText(undefined, 2, { isTTY: false }, 'win32'), machineJsonText(undefined, 2, { isTTY: true }, 'win32'), machineJsonText(undefined, 2, { isTTY: false }, 'linux')]
    check('a value with no JSON text of its own (undefined) leaves as null on every output, and never as the word undefined', nothing.every(text => text === 'null'), `${JSON.stringify(nothing)} — machineJsonText in ${WRITER}`)
  }

  console.log('\n§2 the refused outcome envelope, on stdout through refusedOutcomeLine')
  {
    const envelope = async (label: string, args: string[], words: string, where: string): Promise<void> => {
      const r = await run(args)
      oneOutput(label, r.stdout, undefined, value => field(value, 'type') === 'outcome' && field(value, 'status') === 'refused' && String(field(field(value, 'error'), 'message') ?? '').includes(words), true, where)
    }
    await envelope('an option refusal (run --format rows --continue --resume <id>)', ['run', '--format', 'rows', '--continue', '--resume', randomUUID(), '--', 'hi'], 'two different sessions —', 'failCli in src/boot/main/cli.ts')
    await envelope('a project root that is not there (--project <path> run --format rows)', ['--project', join(home, 'nö-such-prøject'), 'run', '--format', 'rows', '--', 'hi'], 'Project root:', 'preflight in src/boot/entrypoints/preflight.ts')
    await envelope('a model the runner refuses at its boot (run --format rows --model nö-such-model)', ['run', '--format', 'rows', '--model', 'nö-such-model', '--', 'hi'], "'nö-such-model'", 'resolveRequestedModel in src/daemon/runner/boot/resolveRequestedModel.ts')
    await envelope('the same refusal as --format json', ['run', '--format', 'json', '--model', 'nö-such-model', '--', 'hi'], "'nö-such-model'", 'resolveRequestedModel in src/daemon/runner/boot/resolveRequestedModel.ts')
    await envelope('a resume the runner cannot load (run --format rows --resume nö-such-session)', ['run', '--format', 'rows', '--resume', 'nö-such-session', '--', 'hi'], 'nö-such-session', 'emitLoadError in src/daemon/runner/resume.ts')
    for (const [label, path] of [['a start that fails', 'src/boot/entrypoints/startupFailure.ts'], ['a signal before the turn', 'src/boot/entrypoints/dispatchStart.ts']] as const) {
      const text = readFileSync(join(TREE, path), 'utf8')
      check(
        `the envelope of ${label} leaves through refusedOutcomeLine like the four above (read from ${path}: no run reaches it without breaking the start)`,
        text.includes('writeSync(1, refusedOutcomeLine(') && !/JSON\.stringify\(|jsonStringify\(/.test(text),
        `${path} must write its envelope with refusedOutcomeLine (src/daemon/runner/refusalEnvelope.ts)`,
      )
    }
  }

  console.log('\n§3 the commands’ JSON')
  {
    oneOutput('mercury auth status --json', (await run(['auth', 'status', '--json'])).stdout, 2, value => field(value, 'loggedIn') === false, true, 'src/commands/verbs/auth.ts')
    oneOutput('mercury auth status openai --json', (await run(['auth', 'status', 'openai', '--json'])).stdout, 2, value => field(value, 'family') === 'openai', false, 'providerAuthStatus in src/commands/verbs/providerAuth.ts')
    oneOutput('mercury auth list --json', (await run(['auth', 'list', '--json'])).stdout, 2, value => Array.isArray(field(value, 'families')), true, 'providerAuthList in src/commands/verbs/providerAuth.ts')
    oneOutput('mercury models --json', (await run(['models', '--json'])).stdout, 2, value => Array.isArray(field(value, 'providers')), false, 'src/commands/verbs/models.ts')
    oneOutput('mercury usage --json', (await run(['usage', '--json'])).stdout, 2, value => field(value, 'schema') === 1, true, 'src/commands/verbs/usage.ts')
    const api = await startFixtureApi([{ kind: 'text', text: 'Answered.' }])
    try {
      await run(['run', '--model', FIXTURE_MODEL, '--', 'hi'], { ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: api.url })
    } finally {
      await api.close()
    }
    oneOutput('mercury usage --history --days 3 --json, after one turn in a project whose path holds them', (await run(['usage', '--history', '--days', '3', '--json'])).stdout, 2, value => field(field(value, 'totals'), 'turns') === 1, true, 'src/commands/verbs/usageHistory.ts')
    oneOutput('mercury update --json', (await run(['update', '--json'])).stdout, 1, value => field(value, 'mode') === 'update', true, 'emitJson and failJson in src/commands/verbs/update.ts')
    oneOutput('mercury install --dry-run --json (the user PATH read from its file seam)', (await run(['install', '--dry-run', '--json'])).stdout, 1, value => field(value, 'mode') === 'dry-run', true, 'emitJson in src/commands/verbs/installVerb.ts')
    oneOutput('mercury health processes --json', (await run(['health', 'processes', '--json'])).stdout, 2, value => Array.isArray(field(value, 'entries')), true, 'src/commands/verbs/healthProcesses.ts', true)
    const sweep = readFileSync(join(TREE, 'src/commands/verbs/healthProcesses.ts'), 'utf8')
    check(
      'mercury health processes --end-stale writes its report through the same writer (read from the source: it ends whatever the listing calls stale, and on a box in use that need not be this proof’s)',
      sweep.split('process.stdout.write(`${machineJsonText(').length === 3 && !/JSON\.stringify\(|jsonStringify\(/.test(sweep),
      'both reports of src/commands/verbs/healthProcesses.ts must leave through machineJsonText',
    )
    oneOutput('mercury cloud profile --json', (await run(['cloud', 'profile', '--json'])).stdout, undefined, value => field(value, 'status') === 'generated', true, 'src/integrations/skills/cloudCiSkill.ts')
    oneOutput('mercury --local-engine models --json', (await run(['--local-engine', 'models', '--json'])).stdout, undefined, value => Array.isArray(field(value, 'models')), true, 'src/models/local-engine/server/main.ts')
    for (const [label, input, ok] of [['a request it answers', JSON.stringify({ version: 1, op: 'redact', value: 'é — ü' }), true], ['a request that is not JSON', 'é — not JSON', false]] as const) {
      oneOutput(`mercury extension-api --json, ${label}`, builtCli(['extension-api', '--json'], { input }).stdout, undefined, value => field(value, 'version') === 1 && field(value, 'ok') === ok, true, 'src/commands/verbs/extensionApi.ts')
    }
  }

  console.log('\n§4 the extensions command’s JSON, with a source whose path holds them')
  {
    const sources = join(home, 'sourcé')
    const root = join(sources, 'demo')
    const gone = join(sources, 'gone')
    await run(['extensions', 'scaffold', 'demo', '--source', '--dir', sources])
    await run(['extensions', 'scaffold', 'gone', '--source', '--dir', sources])
    const where = 'src/integrations/extensions/cli.ts'
    oneOutput('mercury extensions add <source> --label demo --json', (await run(['extensions', 'add', root, '--label', 'demo', '--json'])).stdout, 2, value => field(value, 'label') === 'demo', true, where)
    await run(['extensions', 'add', gone, '--label', 'gone'])
    rmSync(gone, { recursive: true, force: true })
    oneOutput('mercury extensions sources --json', (await run(['extensions', 'sources', '--json'])).stdout, 2, value => Array.isArray(field(value, 'sources')), true, where)
    oneOutput('mercury extensions list --json', (await run(['extensions', 'list', '--json'])).stdout, 2, value => Array.isArray(field(value, 'extensions')), true, where)
    oneOutput('mercury extensions list --source demo --json', (await run(['extensions', 'list', '--source', 'demo', '--json'])).stdout, 2, value => field(value, 'label') === 'demo', true, where)
    oneOutput('mercury extensions refresh --json, with one source whose folder is gone', (await run(['extensions', 'refresh', '--json'])).stdout, 2, value => Array.isArray(field(value, 'checked')), true, where)
    oneOutput('mercury extensions inspect <path> --json', (await run(['extensions', 'inspect', root, '--json'])).stdout, 2, value => typeof field(value, 'kind') === 'string', true, where)
  }

  console.log('\n§5 the cloud’s rows that are already text: a runner’s stored log lines')
  {
    const id = `run-${randomUUID()}`
    const runners = join(home, '.mercury', 'host', 'runners')
    mkdirSync(runners, { recursive: true })
    const now = new Date().toISOString()
    writeFileSync(join(runners, `${id}.json`), `${JSON.stringify({ id, vendor: 'fixture', status: 'released', startedAt: now, expiresAt: now })}\n`)
    const stored = ['{"type":"text",  "words": "é — ü",  "n": 1}', '{"kéy": ["—", {"x": "😀"}]}', 'plain words — not JSON é']
    const db = new Database(join(runners, `${id}.events`))
    try {
      db.exec('CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL, bytes INTEGER NOT NULL)')
      const insert = db.prepare('INSERT INTO events(line, bytes) VALUES (?, ?)')
      for (const line of stored) insert.run(line, Buffer.byteLength(line))
    } finally {
      db.close()
    }
    const out = (await run(['cloud', 'logs', id])).stdout
    const lines = out.split('\n')
    const where = 'the program-mode write of src/commands/cloud/index.ts must pass each line through machineJsonFromText'
    check('mercury cloud logs <runner> writes the three stored lines and its cursor row, one per line', lines.length === 5 && lines[4] === '', `${lines.length - 1} line(s) · ${JSON.stringify(out.slice(0, 200))}`)
    for (const at of [0, 1]) {
      const line = lines[at] ?? ''
      const read = parsed(line)
      check(
        `stored JSON line ${at + 1}: ${WINDOWS ? 'nothing above U+007E, it parses to the same value as the line it came from, and its spacing is the stored line’s' : 'it leaves as it was stored'}`,
        WINDOWS ? aboveTilde(line) === 0 && read !== null && JSON.stringify(read.value) === JSON.stringify(JSON.parse(stored[at]!)) && unescapedAbove(line) === stored[at] : line === stored[at],
        `${JSON.stringify(line)} — ${where}`,
      )
    }
    check(
      `the stored line that is not JSON: ${WINDOWS ? 'it goes through the same escape and leaves as ASCII, still not JSON' : 'it leaves as it was stored'}`,
      WINDOWS ? aboveTilde(lines[2] ?? '') === 0 && unescapedAbove(lines[2] ?? '') === stored[2] : lines[2] === stored[2],
      `${JSON.stringify(lines[2])} — ${where}`,
    )
    const cursor = parsed(lines[3] ?? '')
    check('the cursor row parses and names the runner and the next line', cursor !== null && field(cursor.value, 'type') === 'cursor' && field(cursor.value, 'runner') === id && field(cursor.value, 'next') === 3, `${JSON.stringify(lines[3])} — ${where}`)
  }
} finally {
  console.log(`\n${failures ? 'FAIL' : 'PASS'} machine-json-outputs: ${checks} checks, ${failures} failed`)
}
process.exit(failures ? 1 : 0)
