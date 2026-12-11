import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { argvOf, connect, defineAgent, defineTool, MercuryError, run } from '../../sdk/src/index.ts'
import { AGENT_DEF_CASES } from './agent-def-cases.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const base = { description: 'Reads', prompt: 'Read and report.' }
const failures: string[] = []
async function check(name: string, test: () => void | Promise<void>): Promise<void> {
  try { await test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const said = (agentDefs: unknown): unknown => {
  try {
    const args = argvOf({ prompt: 'x', mercury: 'mercury-not-installed-proof', agentDefs: agentDefs as never }).args
    return JSON.parse(args[args.indexOf('--agent-defs') + 1]!)
  } catch (error) {
    assert(error instanceof MercuryError, String(error))
    return error.message
  }
}

await check('every definition of the table is passed on as it came or refused at the key the table names', () => {
  for (const { name, definition, at } of AGENT_DEF_CASES) {
    const answer = said({ probe: definition })
    if (at === undefined) assert.deepEqual(answer, { probe: definition }, name)
    else assert(typeof answer === 'string' && answer.startsWith(`an agent definition is not valid: agentDefs.probe${at}: `), `${name}: ${JSON.stringify(answer)}`)
  }
})
await check('a known key in another spelling, a value that cannot be written as JSON and a text that does not parse with the words of the JSON engine whole, a value that is not an object of definitions, and two faults at once are refused with the place of each', () => {
  for (const [key, right] of [['disallowed_tools', 'disallowedTools'], ['max_turns', 'maxTurns'], ['permission_mode', 'permissionMode'], ['output-schema', 'outputSchema'], ['maxturns', 'maxTurns'], ['Tools', 'tools'], ['MODEL', 'model']] as const) assert.equal(said({ probe: { ...base, [key]: ['Bash'] } }), `an agent definition is not valid: agentDefs.probe.${key}: the key is ${right}`)
  for (const key of ['_model', 'model_', '__tools__', '-skills', 'max_turns_']) assert.deepEqual(said({ probe: { ...base, [key]: 'kept aside' } }), { probe: { ...base, [key]: 'kept aside' } }, `${key} is a key set aside, not another spelling`)
  assert(String(said({ probe: { ...base, maxTurns: 3n } })).startsWith('an agent definition is not valid: agentDefs.probe: cannot be written as JSON ('), String(said({ probe: { ...base, maxTurns: 3n } })))
  const engine = (work: () => unknown): string => { try { work() } catch (error) { return (error as Error).message } return '' }
  const texts = ['{nope', '{"type": anIdentifierWhereTextIsMeantThatRunsOnWellPastSixtyCharactersOfItsOwn}']
  assert(texts.some(text => engine(() => JSON.parse(text)).length > 60), 'neither text gives words of the JSON engine longer than the cut')
  for (const text of texts) assert.equal(said({ probe: { ...base, outputSchema: text } }), `an agent definition is not valid: agentDefs.probe.outputSchema: expected a JSON Schema object or one written as JSON text, and the text given does not parse (${engine(() => JSON.parse(text))})`)
  const unwritten = { ...base, toJSON: (): never => { throw new RangeError('this definition holds a value its own toJSON refuses to write out as JSON') } }
  assert.equal(said({ probe: unwritten }), 'an agent definition is not valid: agentDefs.probe: cannot be written as JSON (this definition holds a value its own toJSON refuses to write out as JSON)')
  assert.equal(said('{"probe": {}}'), 'an agent definition is not valid: agentDefs: expected object, found string "{\\"probe\\": {}}"')
  assert.equal(said([base]), 'an agent definition is not valid: agentDefs: expected object, found array')
  assert.equal(said({ reader: { descripton: 'Reads', prompt: 'x' }, writer: { ...base, maxTurns: 'three' } }), 'an agent definition is not valid: agentDefs.reader.description: required (the definition has the keys descripton, prompt); agentDefs.writer.maxTurns: expected integer, found string "three"')
})
await check('defineAgent says which key is missing or wrong and returns a copy with the keys it does not know', () => {
  for (const [definition, words] of [
    [{ descripton: 'Reads', prompt: 'x' }, 'an agent definition is not valid: description: required (the definition has the keys descripton, prompt)'],
    [{}, 'an agent definition is not valid: description: required (the definition has no keys); prompt: required (the definition has no keys)'],
    [{ ...base, prompt: '' }, 'an agent definition is not valid: prompt: expected text, found an empty string'],
    [{ ...base, max_turns: 3 }, 'an agent definition is not valid: max_turns: the key is maxTurns'],
    ['Reads', 'an agent definition is not valid: the definition: expected object, found string "Reads"'],
    [{ ...base, maxTurns: 0 }, 'an agent definition is not valid: maxTurns: expected at least 1, found 0'],
  ] as const) assert.throws(() => defineAgent(definition as never), (error: unknown) => error instanceof Error && error.message === words, JSON.stringify(definition))
  const given = { ...base, colour: 'blue', outputSchema: { type: 'object' }, schemaMode: 'strict' as const }
  const made = defineAgent(given)
  assert.deepEqual(made, given)
  assert.notEqual(made, given)
})
await check('a definition that is not valid ends run and connect before the process or a tool server starts', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'sdk-agent-defs-'))
  try {
    const marker = join(scratch, 'started')
    const mercury = ['node', '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`]
    const echo = defineTool({ name: 'echo', description: 'Echo the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, execute: () => 'ok' })
    const misspelt = { reader: { descripton: 'Reads', prompt: 'x' } } as never
    const wrong = { reader: { ...base, tools: 'Read' } } as never
    for (const start of [() => run({ prompt: 'x', mercury, agentDefs: misspelt }).outcome, () => connect({ mercury, agentDefs: misspelt }), () => run({ prompt: 'x', mercury, tools: [echo], agentDefs: wrong }).outcome, () => connect({ mercury, tools: [echo], autoAllowTools: false, agentDefs: wrong })]) {
      const error = await Promise.resolve().then(async () => { await start() }).then(() => undefined, (raised: unknown) => raised)
      assert(error instanceof MercuryError && error.message.startsWith('an agent definition is not valid: agentDefs.reader.'), String(error))
    }
    await new Promise(done => setTimeout(done, 150))
    assert.equal(existsSync(marker), false, 'the process was started')
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})
await check('the names of inline tools join the tools of a definition that lists tools, and the caller\'s definitions are not changed', async () => {
  const echo = defineTool({ name: 'echo', description: 'Echo the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, execute: () => 'ok' })
  const given = { reader: { ...base, tools: ['Read'] }, writer: { ...base } }
  const task = run({ prompt: 'x', mercury: ['node', '-e', ''], tools: [echo], agentDefs: given })
  await task.ready
  try { assert.deepEqual(JSON.parse(task.args[task.args.indexOf('--agent-defs') + 1]!), { reader: { ...base, tools: ['Read', 'mcp__sdk-tools__echo'] }, writer: base }) }
  finally { await task.close() }
  assert.deepEqual(given, { reader: { ...base, tools: ['Read'] }, writer: base })
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-agent-defs.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify(AGENT_DEF_CASES), encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-agent-defs.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; a definition is read in sdk/src/helpers.ts (readAgentDefs) and sdk-py/src/mercury_cli_sdk/helpers.py (read_agent_defs), and the table is scripts/sdk/agent-def-cases.ts`)
  process.exit(1)
}
console.log(`PASS the ${AGENT_DEF_CASES.length} agent definitions of the table are passed on or refused at the same key in both languages before anything starts, and defineAgent says its own words`)
