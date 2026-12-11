import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { run, type RunOptions } from '../../sdk/src/index.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { AGENT_DEF_CASES } from './agent-def-cases.ts'

const root = resolve(import.meta.dir, '../..')
const mercury = ['node', join(root, 'dist/mercury.mjs')]
const READING = 'the package reads a definition in sdk/src/helpers.ts (AGENT_SCHEMA and agentProblems) and sdk-py/src/mercury_cli_sdk/helpers.py, and the table is scripts/sdk/agent-def-cases.ts'
const ACCEPTED = `import { connect, defineAgent, run, type AgentDefinition } from 'mercury-cli-sdk'
const reviewer = defineAgent({ description: 'Reviews a change', prompt: 'Review the change.', tools: ['Read'], maxTurns: 3, outputSchema: { type: 'object', properties: { verdict: { type: 'string', description: 'approve or reject' } }, required: ['verdict'] }, schemaMode: 'strict' })
const reader: AgentDefinition = { description: 'Reads', prompt: 'Read and report.', effort: 'high', permissionMode: 'default', instructionProfile: 'auto', memory: 'project', isolation: 'worktree', outputSchema: '{"type":"object"}' }
const task = run({ prompt: 'Review it', agent: 'reviewer', agentDefs: { reviewer, reader, planner: { description: 'Plans', prompt: 'Plan the work.', effort: 2, background: true } } })
console.log((await task.outcome).answer)
const session = await connect({ agentDefs: { reviewer } })
await session.close()
`
const REFUSED = `import { defineAgent, run } from 'mercury-cli-sdk'
run({ prompt: 'x', agentDefs: { reader: { descripton: 'Reads', prompt: 'Read and report.' } } })
run({ prompt: 'x', agentDefs: { reader: { description: 'Reads', prompt: 'Read and report.', maxTurns: 'three' } } })
defineAgent({ description: 'Reads', prompt: 'Read and report.', schemaMode: 'loose' })
defineAgent({ description: 'Reads', prompt: 'Read and report.', memory: 'global' })
`
const guard = setTimeout(() => { console.error('FAIL the agent definitions proof timed out'); process.exit(1) }, 240000)
const home = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-agent-defs-')))
const cwd = join(home, 'project')
mkdirSync(cwd)
seedFirstRun(home, [cwd])
const api = await startFixtureApi([])
const env = { HOME: home, PATH: process.env.PATH!, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DAEMON_DIR: join(home, 'daemon'), ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: api.url }
try {
  const loads = async (options: RunOptions): Promise<boolean> => {
    const task = run({ mercury, cwd, env, prompt: 'x', ephemeral: true, ...options })
    try { return (await task.session).agents.includes('probe') } finally { await task.close() }
  }
  const apart: string[] = []
  for (const { name, definition, at } of AGENT_DEF_CASES) {
    const loaded = await loads({ extraArgs: ['--agent-defs', JSON.stringify({ probe: definition })] })
    if (loaded !== (at === undefined)) apart.push(at === undefined ? `the package passes on "${name}" and the built Mercury starts without that agent: ${JSON.stringify(definition)}` : `the package refuses "${name}" at agentDefs.probe${at} and the built Mercury takes it: ${JSON.stringify(definition)}`)
  }
  assert.deepEqual(apart, [], `the package and the built Mercury read these agent definitions differently; ${READING}`)
  console.log(`PASS the built Mercury starts with each of the ${AGENT_DEF_CASES.filter(entry => entry.at === undefined).length} agent definitions the package passes on, and without each of the ${AGENT_DEF_CASES.filter(entry => entry.at !== undefined).length} it refuses`)
  const base = { description: 'Reads', prompt: 'Read and report.', tools: ['Read', 'Bash'] }
  const barred = (key: string): Promise<boolean> => loads({ extraArgs: ['--agent-defs', JSON.stringify({ probe: { ...base, [key]: 5 } })] })
  assert.equal(await barred('disallowedTools'), false, 'the built Mercury starts an agent whose disallowedTools is a number')
  assert.equal(await barred('disallowed_tools'), true, `the built Mercury no longer starts an agent that carries the key disallowed_tools: it reads that spelling now, so the package's refusal of it is to be weighed again; ${READING}`)
  assert.throws(() => run({ mercury, cwd, env, prompt: 'x', agentDefs: { probe: { ...base, disallowed_tools: ['Bash'] } as never } }), (error: unknown) => error instanceof Error && error.message === 'an agent definition is not valid: agentDefs.probe.disallowed_tools: the key is disallowedTools')
  console.log('PASS the built Mercury does not read disallowed_tools (it starts the agent with a value there that ends the agent under disallowedTools), and the package refuses that spelling with the right one')
  assert.equal(await loads({ extraArgs: ['--agent-defs', '{"probe": {"description": "Reads", "prompt": "Read and report.", "maxTurns": 3.0, "effort": 2.0}}'] }), true, `the built Mercury does not start an agent whose maxTurns and effort are whole numbers written as 3.0 and 2.0, which the Python package sends as they are given; ${READING}`)
  console.log('PASS the built Mercury starts an agent whose whole numbers are written as floats, as the Python package sends them')
  const whole = AGENT_DEF_CASES[0]!.definition as NonNullable<RunOptions['agentDefs']>[string]
  assert.equal(await loads({ agentDefs: { probe: whole } }), true, `an agent given every key the package knows through agentDefs is not among the agents of the session row; ${READING}`)
  console.log('PASS an agent given every key the package knows through the agentDefs option is among the agents of the session')

  const consumer = join(home, 'consumer')
  const installed = join(consumer, 'node_modules', 'mercury-cli-sdk')
  mkdirSync(installed, { recursive: true })
  const built = spawnSync('node', [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'sdk/tsconfig.json'), '--outDir', join(installed, 'dist')], { cwd: root, encoding: 'utf8', timeout: 120000 })
  assert.equal(built.status, 0, `the package does not build: ${built.stdout}${built.stderr}`)
  cpSync(join(root, 'sdk/package.json'), join(installed, 'package.json'))
  symlinkSync(join(root, 'node_modules/@types'), join(consumer, 'node_modules/@types'), 'junction')
  symlinkSync(join(root, 'node_modules/undici-types'), join(consumer, 'node_modules/undici-types'), 'junction')
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(consumer, 'agents.ts'), ACCEPTED)
  writeFileSync(join(consumer, 'wrong-agents.ts'), REFUSED)
  writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, exactOptionalPropertyTypes: true, skipLibCheck: false, noEmit: true }, files: ['agents.ts', 'wrong-agents.ts'] }))
  const compiled = spawnSync('node', [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(consumer, 'tsconfig.json')], { cwd: consumer, encoding: 'utf8', timeout: 120000 })
  const errors = `${compiled.stdout}${compiled.stderr}`.split('\n').filter(line => /error TS\d+/.test(line))
  assert.deepEqual(errors.filter(line => line.startsWith('agents.ts(')), [], 'a caller\'s agent definitions with an output schema, a schema mode and every kind of value do not compile against the built package')
  assert.deepEqual([...new Set(errors.filter(line => line.startsWith('wrong-agents.ts(')).map(line => /^wrong-agents\.ts\((\d+),/.exec(line)![1]))], ['2', '3', '4', '5'], `the compiler must refuse a misspelt key, a word as maxTurns, and a schema mode and a memory scope that are not one:\n${errors.join('\n')}`)
  console.log('PASS a TypeScript caller\'s agent definitions compile against the built package, and a misspelt key or a value of the wrong kind does not')

  const pyright = [join(root, 'vendor/pyright/extracted/index.js'), join(root, 'vendor/pyright/index.js')].find(existsSync)
  assert(pyright, 'the vendored Python type checker must be installed')
  const typed = join(home, 'typed')
  mkdirSync(typed)
  cpSync(join(root, 'scripts/sdk/python-agent-defs-types.py'), join(typed, 'agents.py'))
  cpSync(join(root, 'scripts/sdk/python-agent-defs-negative.py'), join(typed, 'wrong_agents.py'))
  writeFileSync(join(typed, 'pyrightconfig.json'), JSON.stringify({ extraPaths: [join(root, 'sdk-py/src')], include: ['agents.py', 'wrong_agents.py'], pythonVersion: '3.11', typeCheckingMode: 'strict' }))
  const checked = spawnSync('node', [pyright, '--project', join(typed, 'pyrightconfig.json'), '--outputjson'], { cwd: typed, encoding: 'utf8', timeout: 180000 })
  const found = (JSON.parse(checked.stdout) as { generalDiagnostics: Array<{ file: string; severity: string; message: string; range: { start: { line: number } } }> }).generalDiagnostics.filter(entry => entry.severity === 'error')
  assert.deepEqual(found.filter(entry => entry.file.endsWith('agents.py') && !entry.file.endsWith('wrong_agents.py')).map(entry => entry.message), [], 'a Python caller\'s agent definitions are not clean under pyright strict')
  assert.deepEqual(found.filter(entry => entry.file.endsWith('wrong_agents.py')).map(entry => entry.range.start.line + 1), [3, 4, 5, 6], `pyright strict must refuse a misspelt key, a word as maxTurns, and a schema mode and a memory scope that are not one:\n${found.map(entry => entry.message).join('\n')}`)
  console.log('PASS a Python caller\'s agent definitions are clean under pyright strict, and a misspelt key or a value of the wrong kind is not')
} finally { clearTimeout(guard); await api.close(); rmSync(home, { recursive: true, force: true }) }
