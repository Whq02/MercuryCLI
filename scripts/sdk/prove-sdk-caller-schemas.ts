import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { argvOf, connect, MercurySchemaError, run, schemaProblem, validate, validateOutcome } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow, startFixtureServer } from '../../sdk/src/testing.ts'
import { compileJsonSchema } from '../../src/platform/json-schema/jsonSchemaEngine.ts'
import { PYTHON } from './runtime.ts'
import { SCHEMA_CASES } from './schema-cases.ts'

const root = resolve(import.meta.dir, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'sdk-caller-schemas-'))
const failures: string[] = []
async function check(name: string, test: () => void | Promise<void>): Promise<void> {
  try { await test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const ACCEPTED: Record<string, string> = {
  'described.ts': `import { run } from 'mercury-cli-sdk'
const task = run({
  prompt: 'Summarise the repository',
  schema: {
    type: 'object',
    description: 'A summary of the repository',
    properties: {
      title: { type: 'string', description: 'A short title' },
      files: { type: 'integer', description: 'How many files were read', default: 0 },
    },
    required: ['title', 'files'],
  },
})
console.log((await task.outcome).structured)
`,
  'tool.ts': `import { defineTool, run } from 'mercury-cli-sdk'
const weather = defineTool({
  name: 'weather',
  description: 'Look up the weather for a city',
  inputSchema: {
    type: 'object',
    properties: {
      city: { type: 'string', description: 'The city to look up' },
      unit: { type: 'string', enum: ['celsius', 'fahrenheit'], default: 'celsius' },
    },
    required: ['city'],
  },
  execute: input => 'Sunny in ' + String(input.city),
})
console.log((await run({ prompt: 'What is the weather in Paris?', tools: [weather] }).outcome).answer)
`,
  'numeric-enum.ts': `import { run } from 'mercury-cli-sdk'
const task = run({ prompt: 'Rate the change', schema: { type: 'object', properties: { rating: { type: 'integer', enum: [1, 2, 3, 4, 5] }, nothing: { const: null } }, required: ['rating'] } })
console.log((await task.outcome).structured)
`,
  'references.ts': `import { run } from 'mercury-cli-sdk'
const task = run({
  prompt: 'List the steps',
  schema: {
    $defs: { step: { type: 'object', properties: { title: { type: 'string', pattern: '^[A-Z]' } }, required: ['title'] } },
    type: 'object',
    properties: { steps: { type: 'array', items: { $ref: '#/$defs/step' }, minItems: 1 }, pair: { type: 'array', items: [{ type: 'string' }, { type: 'integer' }] } },
    required: ['steps'],
  },
})
console.log((await task.outcome).structured)
`,
  'variable.ts': `import { connect, defineTool, run, structuredSchema } from 'mercury-cli-sdk'
const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }
const typed = structuredSchema(schema, value => value as { title: string })
const title: string | undefined = (await run({ prompt: 'Name it', schema: typed }).outcome).structured?.title
console.log(title, (await run({ prompt: 'Name it', schema }).outcome).structured)
const tool = defineTool({ name: 'name', description: 'Name it', inputSchema: schema, execute: () => 'named' })
const session = await connect({ schema, tools: [tool] })
console.log((await session.prompt('Name it', { schema })).structured, (await session.prompt('Name it', { schema: typed })).structured?.title)
await session.steer('Again', { schema })
await session.close()
`,
  'library.ts': `import { defineTool, run, structuredSchema } from 'mercury-cli-sdk'
interface LibrarySchema { $schema?: string; type?: string | string[]; description?: string; properties?: { [name: string]: LibrarySchema }; required?: string[]; items?: LibrarySchema | LibrarySchema[]; enum?: unknown[] }
declare const fromALibrary: LibrarySchema
console.log((await run({ prompt: 'x', schema: fromALibrary }).outcome).structured)
console.log(structuredSchema(fromALibrary, value => String(value)), defineTool({ name: 'library', description: 'From a library', inputSchema: fromALibrary, execute: () => 'ok' }))
`,
}
const REFUSED: Record<string, string> = {
  'not-a-schema.ts': `import { defineTool, run } from 'mercury-cli-sdk'
run({ prompt: 'x', schema: 5 })
defineTool({ name: 'broken', description: 'No schema', inputSchema: 'none', execute: () => 'ok' })
`,
}
try {
  const consumer = join(scratch, 'consumer')
  const installed = join(consumer, 'node_modules', 'mercury-cli-sdk')
  mkdirSync(installed, { recursive: true })
  const built = spawnSync('node', [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'sdk/tsconfig.json'), '--outDir', join(installed, 'dist')], { cwd: root, encoding: 'utf8', timeout: 120000 })
  assert.equal(built.status, 0, `the package does not build: ${built.stdout}${built.stderr}`)
  cpSync(join(root, 'sdk/package.json'), join(installed, 'package.json'))
  symlinkSync(join(root, 'node_modules/@types'), join(consumer, 'node_modules/@types'), 'junction')
  symlinkSync(join(root, 'node_modules/undici-types'), join(consumer, 'node_modules/undici-types'), 'junction')
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ type: 'module' }))
  for (const [name, source] of Object.entries({ ...ACCEPTED, ...REFUSED })) writeFileSync(join(consumer, name), source)
  writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, exactOptionalPropertyTypes: true, skipLibCheck: false, noEmit: true }, files: Object.keys({ ...ACCEPTED, ...REFUSED }) }))
  const compiled = spawnSync('node', [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(consumer, 'tsconfig.json')], { cwd: consumer, encoding: 'utf8', timeout: 120000 })
  const errors = `${compiled.stdout}${compiled.stderr}`.split('\n').filter(line => /error TS\d+/.test(line))
  for (const name of Object.keys(ACCEPTED)) await check(`a caller's ${name} compiles against the built package`, () => assert.deepEqual(errors.filter(line => line.startsWith(`${name}(`)), []))
  await check('a number as a schema and a string as a tool input schema are still refused by the compiler', () => {
    assert.deepEqual(errors.filter(line => line.startsWith('not-a-schema.ts(')).map(line => /^not-a-schema\.ts\((\d+),/.exec(line)![1]), ['2', '3'], errors.join('\n'))
  })
  const tuple = { type: 'object', properties: { pair: { type: 'array', items: [{ type: 'string' }, { type: 'integer' }] } }, required: ['pair'] }
  const boolean = { type: 'object', properties: { anything: true, nothing: false }, additionalProperties: true }
  const described = { $defs: { step: { type: 'object', properties: { title: { type: 'string', description: 'A short title', default: 'Step' } } } }, type: 'object', description: 'Steps', properties: { steps: { type: 'array', items: { $ref: '#/$defs/step' } }, rating: { type: 'integer', enum: [1, 2, 3] } } }
  await check('a tuple schema, a schema with boolean members and a described schema with references are schemas, are read past, and reach the command line', () => {
    for (const schema of [tuple, boolean, described]) {
      assert.equal(schemaProblem(schema), undefined)
      assert.deepEqual(validate(schema, { pair: ['a', 1], anything: 3, rating: 2 }), [])
      assert.deepEqual(validateOutcome(fixtureOutcomeRow({ structured: { pair: ['a', 1], rating: 2 } }), schema).structured, { pair: ['a', 1], rating: 2 })
      const args = argvOf({ prompt: 'x', schema, mercury: 'mercury-not-installed-proof' }).args
      assert.deepEqual(JSON.parse(args[args.indexOf('--schema') + 1]!), schema)
    }
    assert.deepEqual(validate(tuple, { pair: ['a', 'b'] }).map(issue => issue.path), ['pair[1]'])
    assert.deepEqual(validate(described, { rating: 9 }).map(issue => issue.path), ['rating'])
  })
  await check('what is not a schema is still refused before anything is sent, with the place of the fault', () => {
    for (const [schema, at] of [[5, 'schema must be an object'], [{ type: 'strng' }, 'schema.type'], [{ properties: 5 }, 'schema.properties'], [{ required: 'title' }, 'schema.required'], [{ properties: { title: { type: 'text' } } }, 'schema.properties.title.type'], [{ items: 5 }, 'schema.items'], [{ items: [{ type: 'text' }] }, 'schema.items[0].type']] as const) {
      assert(schemaProblem(schema)?.includes(at), `${JSON.stringify(schema)}: ${schemaProblem(schema)}`)
      assert.throws(() => argvOf({ prompt: 'x', schema: schema as never, mercury: 'mercury-not-installed-proof' }), MercurySchemaError)
    }
  })
  await check('an object or a list under enum or const is compared by its value', () => {
    const schema = { type: 'object', properties: { unit: { enum: [{ unit: 'c' }, { unit: 'f' }] }, pair: { const: [1, 2] } }, required: ['unit'] }
    assert.deepEqual(validate(schema, { unit: { unit: 'c' }, pair: [1, 2] }), [])
    assert.deepEqual(validate(schema, { unit: { unit: 'k' }, pair: [2, 1] }).map(issue => issue.path), ['unit', 'pair'])
    assert.deepEqual(validateOutcome(fixtureOutcomeRow({ structured: { unit: { unit: 'f' } } }), schema).structured, { unit: { unit: 'f' } })
  })
  await check('patternProperties beside additionalProperties false refuses no key, and prefixItems are read by position with items for the rest', () => {
    assert.deepEqual(validate({ type: 'object', patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false }, { 'x-a': 'b' }), [])
    const tuple = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: { type: 'boolean' } }
    assert.deepEqual(validate(tuple, ['a', 1, true, false]), [])
    assert.deepEqual(validate(tuple, ['a', 'b', 3]).map(issue => issue.path), ['[1]', '[2]'])
  })
  await check('a property named like one every object inherits is read as the value\'s own', () => {
    assert.deepEqual(validate({ type: 'object', properties: { constructor: { type: 'string' }, toString: { type: 'string' } } }, {}), [])
    assert.deepEqual(validate({ type: 'object', required: ['valueOf'] }, {}).map(issue => issue.path), ['valueOf'])
    assert.deepEqual(validate({ type: 'object', properties: {}, additionalProperties: false }, JSON.parse('{"constructor":1}')).map(issue => issue.path), ['constructor'])
  })
  await check('an empty union, an empty enum and an empty list of types are refused as schemas before anything is sent, by run and by a prompt, and the reader steps over an empty union', async () => {
    const empty = [[{ anyOf: [] }, 'schema.anyOf'], [{ properties: { a: { oneOf: [] } } }, 'schema.properties.a.oneOf'], [{ enum: [] }, 'schema.enum'], [{ type: [] }, 'schema.type']] as const
    for (const [schema, at] of empty) {
      assert(schemaProblem(schema)?.includes(`${at} must hold at least one`), `${JSON.stringify(schema)}: ${schemaProblem(schema)}`)
      assert.throws(() => run({ prompt: 'x', schema, mercury: 'mercury-not-installed-proof' }), MercurySchemaError)
    }
    assert.deepEqual(validate({ anyOf: [] }, 5), [])
    assert.deepEqual(validate({ properties: { a: { oneOf: [] } } }, { a: 5 }), [])
    const fixture = await startFixtureServer({ methods: { initialize: [{ result: { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' } }] } })
    try {
      const session = await connect({ mercury: fixture.mercury })
      try {
        for (const [schema] of empty) {
          const error = await session.prompt('x', { schema, timeoutMs: 5000 }).then(() => undefined, (raised: unknown) => raised)
          assert(error instanceof MercurySchemaError, `${JSON.stringify(schema)}: ${String(error)}`)
        }
        assert.deepEqual(fixture.received.map(message => message.method), ['initialize'])
      } finally { await session.close() }
    } finally { await fixture.close() }
  })
  await check(`the ${SCHEMA_CASES.reduce((count, row) => count + row.valid.length + row.invalid.length, 0)} values of the ${SCHEMA_CASES.length} schemas of the table are taken or refused as the engine of the command line takes or refuses them, and a value only a keyword the package does not read refuses is taken`, () => {
    const differences: string[] = []
    for (const { name, schema, valid, invalid, unread } of SCHEMA_CASES) {
      const engine = compileJsonSchema(structuredClone(schema))
      assert(engine.ok, `${name}: the engine does not take the schema: ${engine.ok ? '' : engine.error}`)
      for (const [values, taken] of [[valid, true], [invalid, false]] as const) {
        for (const value of values) {
          assert.equal(engine.check(value).length === 0, taken, `${name}: the table has ${JSON.stringify(value)} as ${taken ? 'taken' : 'refused'} and the engine says the opposite`)
          const issues = validate(schema as object, value)
          if ((issues.length === 0) !== (taken || unread !== undefined)) differences.push(`${name}: the engine ${taken ? 'takes' : 'refuses'} ${JSON.stringify(value)}${unread === undefined ? '' : ` for ${unread}, which the package does not read`}, and the package says ${JSON.stringify(issues.map(issue => issue.message))}`)
        }
      }
    }
    assert.deepEqual(differences, [])
  })
  const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-caller-schemas.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify(SCHEMA_CASES), encoding: 'utf8', timeout: 60000 })
  process.stdout.write(py.stdout)
  process.stderr.write(py.stderr)
  if (py.status !== 0) failures.push(`python-caller-schemas.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
} finally { rmSync(scratch, { recursive: true, force: true }) }
assert.deepEqual(failures, [], `these checks failed: ${JSON.stringify(failures)}; the type a caller's schema takes is in sdk/src/structured.ts and sdk/src/helpers.ts, the reading of it in sdk/src/validate.ts, sdk-py/src/mercury_cli_sdk/structured.py and parse.py, and the table both languages read is scripts/sdk/schema-cases.ts`)
console.log('PASS a schema a caller would write (described, with defaults, references, numeric enums, tuples, objects under enum, pattern properties, held in a variable or typed by a library) compiles and is read in both languages as the engine of the command line reads it; what is not a schema, an empty union among it, is refused before anything is sent')
