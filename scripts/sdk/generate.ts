#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import ts from 'typescript'
import { RESULT_SCHEMA_SOURCES, resultSchemas } from './result-schemas.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '0.0.0' }
process.env.MERCURY_CONFIG_DIR ??= mkdtempSync(join(tmpdir(), 'sdk-generate-'))

const argv = process.argv.slice(2)
const argValue = (name: string): string | undefined => {
  const at = argv.indexOf(name)
  return at >= 0 ? argv[at + 1] : undefined
}
const ROOT = resolve(argValue('--root') ?? resolve(import.meta.dir, '..', '..'))
const OUT_DIR = resolve(argValue('--out') ?? join(ROOT, 'sdk', 'src'))
const PY_OUT = resolve(argValue('--python-out') ?? (argValue('--out') ? join(OUT_DIR, 'python') : join(ROOT, 'sdk-py', 'src', 'mercury_cli_sdk')))
const WIRE = 'src/daemon/runner-wire/methods.ts'
const SESSION_VERBS = 'src/daemon/runner-wire/sessionVerbs.ts'
const ERRORS = 'src/daemon/runner-wire/errors.ts'
const RESULT_SOURCES = [RESULT_SCHEMA_SOURCES.projections, 'src/engine/connector/types.ts', RESULT_SCHEMA_SOURCES.encoders, RESULT_SCHEMA_SOURCES.protocol, RESULT_SCHEMA_SOURCES.arms, 'scripts/sdk/result-schemas.ts']
const VOCABULARY = 'src/engine/rows/vocabulary.ts'
const PERMISSIONS = 'src/permissions/rules/permissions.ts'
const EFFORT = 'src/models/effort/effortLadder.ts'
const MAIN = 'src/boot/main.tsx'
const ROOT_OPTIONS = 'src/boot/main/rootOptions.ts'
const MAIN_SOURCES = [MAIN, ROOT_OPTIONS, 'src/boot/main/cli.ts', 'src/boot/main/sessionDoors.ts', 'src/commands/verbs/subcommands.ts']
const GENERATOR = 'scripts/sdk/generate.ts'
const ROW = {
  assets: 'sdk/src/rows.ts sdk/src/door.ts sdk/src/wire.ts sdk-py/src/mercury_cli_sdk/generated.py sdk/README.md sdk-py/README.md',
  generator: `bun ${GENERATOR}`,
  check: 'bun scripts/sdk/generate.ts --check',
  sources: `${RESULT_SOURCES.join(' ')} ${VOCABULARY} ${PERMISSIONS} ${EFFORT} ${MAIN_SOURCES.join(' ')} ${WIRE} ${SESSION_VERBS} ${ERRORS} src/permissions/rules/permissionMode.ts src/permissions/rules/PermissionUpdateSchema.ts src/engine/message-shapes/message.ts src/platform/async/deadline.ts src/platform/primitives/lazySchema.ts src/screen/theme/glyphs.ts src/screen/renderer/stringWidth.ts src/screen/renderer/wrap-text.ts src/screen/renderer/wrapAnsi.ts src/platform/text/textSegments.ts src/platform/text/sliceAnsi.ts src/platform/text/truncate.ts`,
}
if (argv.includes('--register')) {
  const { registerGeneratedAsset } = (await import(join(ROOT, 'scripts/lib/generated-assets-map.mjs'))) as { registerGeneratedAsset: (row: typeof ROW) => { action: string; line: string } }
  const result = registerGeneratedAsset(ROW)
  console.log(`generated-assets: ${result.action} — ${result.line.split('\t')[0]}`)
  process.exit(0)
}

const { z } = await import('zod/v4')
const vocabulary = (await import(join(ROOT, VOCABULARY))) as Record<string, unknown>
const permissions = (await import(join(ROOT, PERMISSIONS))) as { PERMISSION_MODES: readonly string[] }
const effort = (await import(join(ROOT, EFFORT))) as { EFFORT_LEVELS: readonly string[] }

type Schema = Record<string, unknown>
const KEYWORDS = new Set(['type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'propertyNames', 'items', 'oneOf', 'anyOf', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength'])
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

function fail(message: string): never {
  throw new Error(`generate: ${message}`)
}

function audit(schema: unknown, path: string): void {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) fail(`${path}: a schema must be an object`)
  const node = schema as Schema
  for (const key of Object.keys(node)) {
    if (!KEYWORDS.has(key)) fail(`${path}: the keyword "${key}" is outside the set the package interprets`)
  }
  const type = node.type
  if (type !== undefined) {
    for (const t of Array.isArray(type) ? type : [type]) if (!TYPES.has(String(t))) fail(`${path}: unknown type ${String(t)}`)
  }
  if (node.properties !== undefined) for (const [name, inner] of Object.entries(node.properties as Record<string, unknown>)) audit(inner, `${path}.${name}`)
  if (typeof node.additionalProperties === 'object' && node.additionalProperties !== null) audit(node.additionalProperties, `${path}.*`)
  if (node.propertyNames !== undefined) audit(node.propertyNames, `${path}.<keys>`)
  if (node.items !== undefined) audit(node.items, `${path}[]`)
  for (const key of ['oneOf', 'anyOf'] as const) {
    const options = node[key]
    if (options === undefined) continue
    if (!Array.isArray(options) || options.length === 0) fail(`${path}.${key}: an empty union`)
    options.forEach((option, index) => audit(option, `${path}.${key}[${index}]`))
  }
}

function jsonSchemaOf(factory: () => unknown, name: string): Schema {
  const schema = z.toJSONSchema(factory() as never, { io: 'input', unrepresentable: 'throw' }) as Schema
  delete schema.$schema
  audit(schema, name)
  return schema
}

const source = readFileSync(join(ROOT, VOCABULARY), 'utf8')
const schemaNames = [...source.matchAll(/^export const (\w+Schema) = lazySchema\(/gm)].map(m => m[1]!)
if (schemaNames.length === 0) fail('no lazySchema exports found in the vocabulary')
const named = new Map<string, { typeName: string; schema: Schema; text: string }>()
for (const exportName of schemaNames) {
  const factory = vocabulary[exportName]
  if (typeof factory !== 'function') fail(`${exportName} is not a schema factory`)
  const schema = jsonSchemaOf(factory as () => unknown, exportName)
  named.set(exportName, { typeName: exportName.replace(/Schema$/, ''), schema, text: JSON.stringify(schema) })
}
const byText = new Map<string, string>()
for (const [, entry] of named) if (!byText.has(entry.text)) byText.set(entry.text, entry.typeName)

const lists = ['ROW_TYPES', 'PARTIAL_ROW_TYPES', 'INPUT_ROW_TYPES', 'OUTCOME_STATUSES', 'STOP_WORDS', 'ERROR_CLASSES'] as const
const listValues: Record<(typeof lists)[number], readonly string[]> = {} as never
for (const name of lists) {
  const value = vocabulary[name]
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) fail(`${name} is not a list of strings`)
  listValues[name] = value as string[]
}
const rowsSchema = vocabulary.ROWS_SCHEMA
if (typeof rowsSchema !== 'number') fail('ROWS_SCHEMA is not a number')
const exitCodeOf = vocabulary.exitCodeOf
if (typeof exitCodeOf !== 'function') fail('exitCodeOf is not a function')

const literal = (value: unknown): string => JSON.stringify(value).replace(/"/g, "'")
const isIdentifier = (key: string): boolean => /^[A-Za-z_$][\w$]*$/.test(key)
const keyOf = (key: string): string => (isIdentifier(key) ? key : literal(key))

function typeOf(schema: Schema, indent: string, top: boolean): string {
  if (!top) {
    const name = byText.get(JSON.stringify(schema))
    if (name !== undefined) return name
  }
  const keys = Object.keys(schema)
  if (keys.length === 0) return 'unknown'
  const union = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined
  if (union !== undefined) return union.map(option => typeOf(option, indent, false)).join(' | ')
  const type = schema.type
  if (Array.isArray(type)) return type.map(t => (t === 'null' ? 'null' : typeOf({ ...schema, type: t }, indent, false))).join(' | ')
  if (schema.const !== undefined) return literal(schema.const)
  if (schema.enum !== undefined) return (schema.enum as unknown[]).map(literal).join(' | ')
  switch (type) {
    case 'string':
      return 'string'
    case 'number':
    case 'integer':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'null':
      return 'null'
    case 'array': {
      const item = typeOf(schema.items as Schema, indent, false)
      return item.includes(' | ') || item.includes(' ') ? `Array<${item}>` : `${item}[]`
    }
    case 'object': {
      const properties = (schema.properties ?? {}) as Record<string, Schema>
      const required = new Set((schema.required ?? []) as string[])
      const extra = schema.additionalProperties
      const names = Object.keys(properties)
      if (names.length === 0 && typeof extra === 'object' && extra !== null) return `Record<string, ${typeOf(extra as Schema, indent, false)}>`
      const inner = `${indent}  `
      const lines = names.map(name => `${inner}${keyOf(name)}${required.has(name) ? '' : '?'}: ${typeOf(properties[name]!, inner, false)}`)
      if (typeof extra === 'object' && extra !== null) lines.push(`${inner}[key: string]: ${typeOf(extra as Schema, inner, false)}`)
      return `{\n${lines.join('\n')}\n${indent}}`
    }
    default:
      return fail(`unprintable schema ${JSON.stringify(schema)}`)
  }
}

const rowTypeSet = new Set([...listValues.ROW_TYPES, ...listValues.PARTIAL_ROW_TYPES])
const inputTypeSet = new Set(listValues.INPUT_ROW_TYPES)
const rowSchemas = new Map<string, string>()
const inputSchemas = new Map<string, string>()
for (const [exportName, entry] of named) {
  const type = ((entry.schema.properties as Record<string, Schema> | undefined)?.type as Schema | undefined)?.const
  if (typeof type !== 'string') continue
  if (rowTypeSet.has(type)) {
    if (rowSchemas.has(type)) fail(`two schemas carry the row type ${type}`)
    rowSchemas.set(type, exportName)
  } else if (inputTypeSet.has(type)) {
    if (inputSchemas.has(type)) fail(`two schemas carry the input row type ${type}`)
    inputSchemas.set(type, exportName)
  } else fail(`${exportName} carries a type ${type} that no list declares`)
}
for (const type of rowTypeSet) if (!rowSchemas.has(type)) fail(`row type ${type} has no schema`)
for (const type of inputTypeSet) if (!inputSchemas.has(type)) fail(`input row type ${type} has no schema`)
const unionMembers = (exportName: string, members: Map<string, string>): void => {
  const union = named.get(exportName)?.schema.oneOf as Schema[] | undefined
  if (union === undefined) fail(`${exportName} is not a union`)
  const expected = [...members.values()].map(name => named.get(name)!.text).sort()
  const found = union.map(option => JSON.stringify(option)).sort()
  if (JSON.stringify(expected) !== JSON.stringify(found)) fail(`${exportName} does not unite exactly the declared row schemas`)
}
unionMembers('RowSchema', rowSchemas)
unionMembers('InputRowSchema', inputSchemas)

const mainSources = MAIN_SOURCES.map(path => ({ path, text: readFileSync(join(ROOT, path), 'utf8') }))
const mainSource = mainSources.map(source => source.text).join('\n')
let sourceBase = 0
type Option = { flag: string; short?: string; value: 'none' | 'required' | 'optional' | 'variadic'; choices?: readonly string[]; hidden: boolean; help?: string; field?: string }
const text = (node: ts.Node): string | undefined => (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined)
const parseFlags = (flags: string): Pick<Option, 'flag' | 'short' | 'value'> => {
  const m = /^(?:(-[A-Za-z]), )?(-{1,2}[A-Za-z][\w-]*)(?: (<[^>]+>|\[[^\]]+\]))?$/.exec(flags)
  if (!m) fail(`unreadable option flags ${JSON.stringify(flags)}`)
  const value = m[3] === undefined ? 'none' : m[3].endsWith('...>') ? 'variadic' : m[3].startsWith('<') ? 'required' : 'optional'
  return { flag: m[2]!, ...(m[1] !== undefined ? { short: m[1] } : {}), value }
}
const stringList = (node: ts.Node): string[] | undefined => {
  const inner = ts.isAsExpression(node) ? node.expression : node
  if (!ts.isArrayLiteralExpression(inner)) return undefined
  const items = inner.elements.map(text)
  return items.every((item): item is string => item !== undefined) ? items : undefined
}
const constLists = new Map<string, string[]>()
const declared: Array<{ at: number; option: Option }> = []
const seen = new Set<string>()
const addOption = (at: number, option: Option): void => {
  if (seen.has(option.flag)) fail(`the option ${option.flag} is declared twice`)
  seen.add(option.flag)
  declared.push({ at: sourceBase + at, option })
}
const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isNewExpression(node.initializer) && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === 'Set') {
    const list = node.initializer.arguments?.[0] ? stringList(node.initializer.arguments[0]) : undefined
    if (list) constLists.set(node.name.text, list)
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const method = node.expression.name.text
    const receiverIsProgram = ((): boolean => {
      let cursor: ts.Expression = node.expression.expression
      for (;;) {
        if (ts.isIdentifier(cursor)) return cursor.text === 'program'
        if (ts.isCallExpression(cursor) && ts.isPropertyAccessExpression(cursor.expression)) {
          if (cursor.expression.name.text === 'command') return false
          cursor = cursor.expression.expression
          continue
        }
        return false
      }
    })()
    if (method === 'option' && receiverIsProgram) {
      const flags = text(node.arguments[0]!)
      if (flags === undefined) fail('an option call without a literal flag string')
      const option: Option = { ...parseFlags(flags), hidden: false }
      if (option.flag === '--effort') option.choices = effort.EFFORT_LEVELS
      addOption(node.expression.name.getStart(), option)
    }
    if (method === 'addOption' && receiverIsProgram) {
      let chain: ts.Expression = node.arguments[0]!
      let hidden = false
      let choices: readonly string[] | undefined
      while (ts.isCallExpression(chain) && ts.isPropertyAccessExpression(chain.expression)) {
        const name = chain.expression.name.text
        if (name === 'hideHelp') hidden = true
        else if (name === 'choices') {
          const arg = chain.arguments[0]!
          choices = stringList(arg) ?? (ts.isIdentifier(arg) && arg.text === 'PERMISSION_MODES' ? permissions.PERMISSION_MODES : undefined)
          if (choices === undefined) fail('an option choices list the generator cannot read')
        } else if (name !== 'argParser') fail(`an option chain method the generator does not read: ${name}`)
        chain = chain.expression.expression
      }
      if (ts.isNewExpression(chain) && chain.arguments?.[0]) {
        const flags = text(chain.arguments[0])
        if (flags !== undefined) addOption(node.expression.name.getStart(), { ...parseFlags(flags), ...(choices !== undefined ? { choices } : {}), hidden })
        else if (ts.isIdentifier(chain.arguments[0]) && chain.arguments[0].text === 'flags') {
          const loop = (function up(n: ts.Node): ts.ForOfStatement | undefined {
            return n.parent === undefined ? undefined : ts.isForOfStatement(n.parent) ? n.parent : up(n.parent)
          })(node)
          if (!loop) fail('an addOption(flags) outside a for-of loop')
          const rows = ts.isAsExpression(loop.expression) ? loop.expression.expression : loop.expression
          if (!ts.isArrayLiteralExpression(rows)) fail('a for-of option loop without a literal list')
          for (const row of rows.elements) {
            if (!ts.isArrayLiteralExpression(row)) fail('a for-of option row that is not a tuple')
            const flags = text(row.elements[0]!)
            if (flags === undefined) fail('a for-of option row without a literal flag string')
            addOption(row.getStart(), { ...parseFlags(flags), hidden })
          }
        } else fail('an addOption whose flags the generator cannot read')
      }
    }
  }
  ts.forEachChild(node, visit)
}
for (const source of mainSources) {
  visit(ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true, source.path === MAIN ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  sourceBase += source.text.length + 1
}
const programOptions = declared.sort((a, b) => a.at - b.at).map(entry => entry.option)
if (programOptions.length < 40) fail(`only ${programOptions.length} root options read from ${MAIN_SOURCES.join(', ')}`)
const interactiveBoot = constLists.get('INTERACTIVE_BOOT_OPTIONS')
const runOutput = constLists.get('RUN_OUTPUT_OPTIONS')
if (!interactiveBoot || !runOutput) fail('INTERACTIVE_BOOT_OPTIONS or RUN_OUTPUT_OPTIONS not read')
for (const flag of [...interactiveBoot, ...runOutput]) if (!seen.has(flag)) fail(`${flag} is listed but never declared`)
const headlessResume = /new Option\('(-r, --resume <value>)', '([^']+)'\)/.exec(mainSource)
if (headlessResume === null) fail('the run resume option was not read')
const rootProgram = new Command()
;((await import(join(ROOT, ROOT_OPTIONS))) as { addRootOptions: (program: Command) => void }).addRootOptions(rootProgram)
const helpLines = new Map(rootProgram.options.flatMap(option => [option.long, option.short].filter((flag): flag is string => flag != null).map(flag => [flag, option.description] as const)))
helpLines.set('--resume', headlessResume[2]!)
const SDK_CLIENT = 'sdk/src/client.ts'
const optionFields = new Set<string>()
ts.forEachChild(ts.createSourceFile(SDK_CLIENT, readFileSync(join(ROOT, SDK_CLIENT), 'utf8'), ts.ScriptTarget.Latest, true), node => {
  if (ts.isInterfaceDeclaration(node) && node.name.text === 'RunOptions') for (const member of node.members) if (ts.isPropertySignature(member) && ts.isIdentifier(member.name)) optionFields.add(member.name.text)
})
if (optionFields.size === 0) fail(`no field of RunOptions was read from ${SDK_CLIENT}`)
const ODD_FIELDS: Record<string, string> = { '--budget': 'budgetUsd', '--extension': 'extensions' }
const fieldOf = (flag: string): string => ODD_FIELDS[flag] ?? flag.replace(/^-+/, '').replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
const runOptions: Option[] = programOptions
  .filter(option => !interactiveBoot.includes(option.flag))
  .map(option => (option.flag === '--resume' ? { ...parseFlags(headlessResume[1]!), hidden: false } : option))
  .map(option => {
    const help = helpLines.get(option.flag)
    if (help === undefined || help === '') fail(`the option ${option.flag} has no help line in ${ROOT_OPTIONS}`)
    return { ...option, help, ...(optionFields.has(fieldOf(option.flag)) ? { field: fieldOf(option.flag) } : {}) }
  })
for (const odd of Object.values(ODD_FIELDS)) if (!runOptions.some(option => option.field === odd)) fail(`RunOptions in ${SDK_CLIENT} has no field ${odd}, which the generator names for an option`)
const formatOption = runOptions.find(option => option.flag === '--format')
if (!formatOption?.choices?.includes('rows')) fail('--format does not offer rows')
const modeOption = runOptions.find(option => option.flag === '--mode')
if (!modeOption?.choices || modeOption.choices.join(',') !== permissions.PERMISSION_MODES.join(',')) fail('--mode does not offer the permission modes')

const schemaText = (schema: Schema, indent: string): string => JSON.stringify(schema, null, 2).split('\n').map((line, i) => (i === 0 ? line : `${indent}${line}`)).join('\n')
const constList = (name: string, values: readonly string[]): string => `export const ${name} = [${values.map(literal).join(', ')}] as const`

const MARK = `generated by bun ${GENERATOR}`
const rows: string[] = []
rows.push(`export const GENERATED = '${MARK}'`)
rows.push(`export const GENERATED_BY = '${GENERATOR}'`)
rows.push(`export const GENERATED_FROM = [${[VOCABULARY].map(literal).join(', ')}] as const`)
rows.push(`export const ROWS_SCHEMA = ${rowsSchema} as const`)
rows.push(constList('ROW_TYPES', listValues.ROW_TYPES))
rows.push('export type RowType = (typeof ROW_TYPES)[number]')
rows.push(constList('PARTIAL_ROW_TYPES', listValues.PARTIAL_ROW_TYPES))
rows.push('export type PartialRowType = (typeof PARTIAL_ROW_TYPES)[number]')
rows.push(constList('INPUT_ROW_TYPES', listValues.INPUT_ROW_TYPES))
rows.push('export type InputRowType = (typeof INPUT_ROW_TYPES)[number]')
rows.push(constList('OUTCOME_STATUSES', listValues.OUTCOME_STATUSES))
rows.push('export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number]')
rows.push(constList('STOP_WORDS', listValues.STOP_WORDS))
rows.push('export type StopWord = (typeof STOP_WORDS)[number]')
rows.push(constList('ERROR_CLASSES', listValues.ERROR_CLASSES))
rows.push('export type ErrorClass = (typeof ERROR_CLASSES)[number]')
const exitCodes = Object.fromEntries(listValues.OUTCOME_STATUSES.map(status => [status, (exitCodeOf as (s: string) => number)(status)]))
rows.push(`export const OUTCOME_EXIT_CODES = ${JSON.stringify(exitCodes).replace(/"/g, '').replace(/,/g, ', ').replace(/:/g, ': ').replace('{', '{ ').replace('}', ' }')} as const`)
rows.push('export type JsonSchema = {')
rows.push("  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null' | readonly string[]")
rows.push('  const?: string | number | boolean')
rows.push('  enum?: readonly string[]')
rows.push('  properties?: Readonly<Record<string, JsonSchema>>')
rows.push('  required?: readonly string[]')
rows.push('  additionalProperties?: boolean | JsonSchema')
rows.push('  propertyNames?: JsonSchema')
rows.push('  items?: JsonSchema')
rows.push('  oneOf?: readonly JsonSchema[]')
rows.push('  anyOf?: readonly JsonSchema[]')
rows.push('  minimum?: number')
rows.push('  maximum?: number')
for (const key of ['exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength']) rows.push(`  ${key}?: number`)
rows.push('}')
for (const [, entry] of named) {
  const body = typeOf(entry.schema, '', true).replace(entry.typeName === 'OutcomeRow' ? 'structured?: unknown' : '\0', 'structured?: T')
  if (entry.schema.type === 'object' && entry.schema.properties !== undefined) rows.push(`export interface ${entry.typeName}${entry.typeName === 'OutcomeRow' ? '<T = unknown>' : ''} ${body}`)
  else rows.push(`export type ${entry.typeName} = ${body}`)
}
rows.push(`export const ROW_SCHEMAS: Readonly<Record<RowType | PartialRowType, JsonSchema>> = {`)
for (const type of [...listValues.ROW_TYPES, ...listValues.PARTIAL_ROW_TYPES]) rows.push(`  ${keyOf(type)}: ${schemaText(named.get(rowSchemas.get(type)!)!.schema, '  ')},`)
rows.push('}')
rows.push(`export const INPUT_ROW_SCHEMAS: Readonly<Record<InputRowType, JsonSchema>> = {`)
for (const type of listValues.INPUT_ROW_TYPES) rows.push(`  ${keyOf(type)}: ${schemaText(named.get(inputSchemas.get(type)!)!.schema, '  ')},`)
rows.push('}')
rows.push('')

const door: string[] = []
door.push(`export const DOOR_GENERATED = '${MARK}'`)
door.push(`export const DOOR_GENERATED_FROM = [${[PERMISSIONS, EFFORT, MAIN].map(literal).join(', ')}] as const`)
door.push(constList('PERMISSION_MODES', permissions.PERMISSION_MODES))
door.push('export type PermissionMode = (typeof PERMISSION_MODES)[number]')
door.push(constList('EFFORT_LEVELS', effort.EFFORT_LEVELS))
door.push('export type EffortLevel = (typeof EFFORT_LEVELS)[number]')
door.push(constList('RUN_FORMATS', formatOption.choices!))
door.push('export type RunFormat = (typeof RUN_FORMATS)[number]')
door.push("export type RunOptionValue = 'none' | 'required' | 'optional' | 'variadic'")
door.push('export type RunOption = { flag: string; short?: string; value: RunOptionValue; choices?: readonly string[]; hidden: boolean; help: string; field?: string }')
door.push('export const RUN_OPTIONS = [')
for (const option of runOptions) {
  const parts = [`flag: ${literal(option.flag)}`]
  if (option.short !== undefined) parts.push(`short: ${literal(option.short)}`)
  parts.push(`value: ${literal(option.value)}`)
  if (option.choices !== undefined) parts.push(`choices: [${option.choices.map(literal).join(', ')}]`)
  parts.push(`hidden: ${option.hidden}`)
  parts.push(`help: ${JSON.stringify(option.help)}`)
  if (option.field !== undefined) parts.push(`field: ${literal(option.field)}`)
  door.push(`  { ${parts.join(', ')} },`)
}
door.push('] as const satisfies readonly RunOption[]')
door.push("export type RunOptionFlag = (typeof RUN_OPTIONS)[number]['flag']")
door.push('')


const wireSource = await import(join(ROOT, WIRE))
const wireErrors = await import(join(ROOT, ERRORS))
const methodSchemas = Object.fromEntries(Object.entries(wireSource.METHODS).map(([name, spec]: [string, any]) => [name, {
  from: spec.from, kind: spec.kind, scope: spec.scope, deadlineMs: spec.deadlineMs,
  ...(spec.capability ? { capability: spec.capability } : {}),
  params: jsonSchemaOf(spec.params, `${name}.params`), result: jsonSchemaOf(spec.result, `${name}.result`),
}]))
const resultShapes = await resultSchemas(ROOT)
for (const [method, schema] of Object.entries(resultShapes)) audit(schema, method)
const FLOORS = [
  { feature: 'perTurnSchema', floor: '1.0.0-beta.41', asked: ['A schema on one prompt: `prompt(content, { schema })`, `steer`, `followUp` and the `schema` of a prompt row', 'A schema on one prompt: `prompt(content, schema=...)`, `steer`, `follow_up` and the `schema` of a prompt row'], older: 'The package refuses the prompt before it is sent and names both versions' },
  { feature: 'fileCheckpoints', floor: '1.0.0-beta.41', asked: ['File checkpoints asked for on `initialize`: `connect`, unless `checkpoints: false`', 'File checkpoints asked for on `initialize`: `connect`, unless `checkpoints=False`'], older: 'The runner captures none and its answer carries no `file_checkpoints`' },
] as const
const snake = (name: string): string => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
const wire = [`export const WIRE_GENERATED = '${MARK}'`, `export const WIRE_GENERATED_FROM = [${[WIRE, SESSION_VERBS, ERRORS, VOCABULARY, ...RESULT_SOURCES].map(literal).join(', ')}] as const`, "import type * as Rows from './rows.js'", "import type { JsonSchema } from './rows.js'", `export const RUNNER_PROTOCOL = ${wireSource.RUNNER_PROTOCOL} as const`]
for (const [name, value] of Object.entries(wireErrors)) if (/^(RPC_\w+|BAD_LINE_LIMIT|MAX_LINE_BYTES|REFUSAL_KINDS)$/.test(name) && typeof value !== 'function') wire.push(`export const ${name} = ${JSON.stringify(value)} as const`)
wire.push(`export const FEATURE_FLOORS = { ${FLOORS.map(entry => `${entry.feature}: ${literal(entry.floor)}`).join(', ')} } as const`)
const rowRefs = new Set([...named.values()].map(e => e.typeName))
const wireType = (schema: Schema): string => typeOf(schema, '', true).replace(/\b[A-Za-z]\w*\b/g, word => rowRefs.has(word) ? `Rows.${word}` : word)
for (const method of Object.keys(resultShapes)) wire.push(`export type ${method.split('/').map(s => s[0]!.toUpperCase() + s.slice(1)).join('')}Result = ${wireType(resultShapes[method]!)}`)
wire.push('export interface MethodParams {')
for (const [name, spec] of Object.entries(methodSchemas)) wire.push(`  ${JSON.stringify(name)}: ${wireType(spec.params)}`)
wire.push('}', 'export interface MethodResults {')
for (const [name, spec] of Object.entries(methodSchemas)) wire.push(`  ${JSON.stringify(name)}: ${resultShapes[name] ? name.split('/').map(s => s[0]!.toUpperCase() + s.slice(1)).join('') + 'Result' : wireType(spec.result)}`)
wire.push('}', 'export type MethodName = keyof MethodParams', 'export type ParamsOf<M extends MethodName> = MethodParams[M]', 'export type ResultOf<M extends MethodName> = MethodResults[M]')
for (const [alias, side, kind] of [['HostRequestName', 'host', 'request'], ['HostNotificationName', 'host', 'notification'], ['RunnerRequestName', 'runner', 'request'], ['RunnerNotificationName', 'runner', 'notification']]) wire.push(`export type ${alias} = ${Object.entries(methodSchemas).filter(([, s]) => (s.from === side || s.from === 'both') && s.kind === kind).map(([n]) => JSON.stringify(n)).join(' | ')}`)
wire.push('export type MethodSchema = { from: string; kind: string; scope: string; deadlineMs: number | null; capability?: string; params: JsonSchema; result: JsonSchema }')
wire.push(`export const METHODS: Record<MethodName, MethodSchema> = ${JSON.stringify(methodSchemas, null, 2)}`, '')
const py = ['from __future__ import annotations', 'import json', 'from typing import Any, Callable, Generic, Literal, NotRequired, TypeAlias, TypeVar, TypedDict, overload', '']
py.push(`GENERATED = ${JSON.stringify(MARK)}`, `GENERATED_BY = ${JSON.stringify(GENERATOR)}`, `GENERATED_FROM = ${JSON.stringify([VOCABULARY, WIRE, SESSION_VERBS, ERRORS, PERMISSIONS, EFFORT, MAIN, ...RESULT_SOURCES])}`, '')
const pyNames: string[] = ['GENERATED', 'GENERATED_BY', 'GENERATED_FROM']
const pyShapes = new Map<string, string>()
const pyLit = (value: unknown): string => value === null ? 'None' : value === true ? 'True' : value === false ? 'False' : JSON.stringify(value)
const pascal = (words: string): string => words.split(/[^A-Za-z0-9]+/).filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
const shaped = (schema: Schema): boolean => schema.type === 'object' && Object.keys((schema.properties ?? {}) as object).length > 0
function memberLabel(member: Schema, alone: boolean, at: string): string {
  const fields = (member.properties ?? {}) as Record<string, Schema>
  const required = ((member.required ?? []) as string[]).filter(key => fields[key] !== undefined)
  const constants = required.filter(key => typeof fields[key]!.const === 'string').map(key => pascal(fields[key]!.const as string))
  if (constants.length > 0) return constants.join('')
  const flag = required.find(key => typeof fields[key]!.const === 'boolean')
  if (flag !== undefined) return `${fields[flag]!.const === true ? '' : 'Not'}${pascal(flag)}`
  if (alone) return ''
  for (const key of required) {
    const first = ((fields[key]!.enum as unknown[] | undefined) ?? ((fields[key]!.oneOf ?? fields[key]!.anyOf) as Schema[] | undefined)?.map(option => option.const))?.[0]
    if (typeof first === 'string') return pascal(first)
  }
  if (required.length === 0) fail(`a member of the union at ${at} has nothing to be named from in generated.py: no required constant, no required list and no required field (its fields: ${Object.keys(fields).map(key => `${key}?`).join(', ')}); give it a required constant field in the wire that tells it from its siblings`)
  return required.map(pascal).join('')
}
function pyType(schema: Schema, name: string, top = false): string {
  if (!top) { const known = byText.get(JSON.stringify(schema)); if (known) return known }
  const union = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined
  if (union) {
    const alone = union.filter(shaped).length === 1
    return union.map(member => pyType(member, shaped(member) && byText.get(JSON.stringify(member)) === undefined ? `${name}${memberLabel(member, alone, name)}` : name)).join(' | ')
  }
  if (schema.const !== undefined) return `Literal[${pyLit(schema.const)}]`
  if (schema.enum) return `Literal[${(schema.enum as unknown[]).map(pyLit).join(', ')}]`
  const type = schema.type
  if (Array.isArray(type)) return type.map(t => pyType({ ...schema, type: t }, name)).join(' | ')
  if (type === 'string') return 'str'
  if (type === 'integer') return 'int'
  if (type === 'number') return 'float'
  if (type === 'boolean') return 'bool'
  if (type === 'null') return 'None'
  if (type === 'array') return `list[${pyType(schema.items as Schema, name + 'Item')}]`
  if (type !== 'object') return 'Any'
  const props = (schema.properties ?? {}) as Record<string, Schema>
  if (Object.keys(props).length === 0) return `dict[str, ${typeof schema.additionalProperties === 'object' ? pyType(schema.additionalProperties as Schema, name + 'Value') : 'Any'}]`
  const required = new Set((schema.required ?? []) as string[])
  const fields = Object.entries(props).map(([key, value]) => {
    const t = pyType(value, name + key.replace(/[^a-z0-9]/gi, '_').replace(/^./, c => c.toUpperCase()))
    return `    ${JSON.stringify(key)}: ${JSON.stringify(required.has(key) ? t : `NotRequired[${t}]`)},`
  })
  const body = fields.join('\n')
  const held = pyShapes.get(name)
  if (held !== undefined && held !== body) fail(`two different shapes would both be named ${name} in generated.py: one with the fields ${[...held.matchAll(/^    "([^"]+)"/gm)].map(match => match[1]).join(', ')} and one with ${Object.keys(props).join(', ')}; give one of them a required constant field in the wire that the other lacks`)
  if (held === undefined) {
    pyShapes.set(name, body)
    py.push(`${name} = TypedDict(${JSON.stringify(name)}, {`, ...fields, '})', '')
    pyNames.push(name)
  }
  return name
}
for (const [, entry] of named) {
  if (entry.typeName === 'OutcomeRow') {
    const required = new Set(entry.schema.required as string[])
    const fields = Object.entries(entry.schema.properties as Record<string, Schema>).map(([key, value]) => {
      const t = key === 'structured' ? '_Structured' : pyType(value, 'OutcomeRow' + key.replace(/[^a-z0-9]/gi, '_').replace(/^./, c => c.toUpperCase()))
      return '    ' + key + ': ' + (required.has(key) ? t : 'NotRequired[' + t + ']')
    })
    py.push("_Structured = TypeVar('_Structured')", 'class TypedOutcome(TypedDict, Generic[_Structured]):', ...fields, '', 'OutcomeRow: TypeAlias = TypedOutcome[Any]', '')
    pyNames.push('TypedOutcome', 'OutcomeRow')
    continue
  }
  const t = pyType(entry.schema, entry.typeName, true)
  if (t !== entry.typeName) { py.push(`${entry.typeName}: TypeAlias = ${t}`, ''); pyNames.push(entry.typeName) }
}
for (const type of listValues.INPUT_ROW_TYPES) {
  const entry = named.get(inputSchemas.get(type)!)!
  const required = new Set((entry.schema.required ?? []) as string[])
  const name = `${entry.typeName}Options`
  const fields = Object.entries(entry.schema.properties as Record<string, Schema>).filter(([key]) => !required.has(key)).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(`NotRequired[${pyType(value, entry.typeName + key.replace(/[^a-z0-9]/gi, '_').replace(/^./, c => c.toUpperCase()))}]`)},`)
  py.push(`${name} = TypedDict(${JSON.stringify(name)}, {`, ...fields, '})', '')
  pyNames.push(name)
}
for (const [method, spec] of Object.entries(methodSchemas)) {
  const prefix = method.replace(/[^a-z0-9]+/gi, '_').split('_').filter(Boolean).map(s => s[0]!.toUpperCase() + s.slice(1)).join('')
  for (const [suffix, schema] of [['Params', spec.params], ['Result', resultShapes[method] ?? spec.result]] as const) {
    const name = prefix + suffix
    const t = pyType(schema, name, true)
    if (t !== name) { py.push(`${name}: TypeAlias = ${t}`, ''); pyNames.push(name) }
  }
}
const pyData = { ROWS_SCHEMA: rowsSchema, ...listValues, OUTCOME_EXIT_CODES: exitCodes,
  ROW_SCHEMAS: Object.fromEntries([...rowSchemas].map(([type, name]) => [type, named.get(name)!.schema])),
  INPUT_ROW_SCHEMAS: Object.fromEntries([...inputSchemas].map(([type, name]) => [type, named.get(name)!.schema])),
  PERMISSION_MODES: permissions.PERMISSION_MODES, EFFORT_LEVELS: effort.EFFORT_LEVELS, RUN_OPTIONS: runOptions.map(option => (option.field === undefined ? option : { ...option, field: option.field === 'continue' ? 'continue_' : snake(option.field) })),
  RUNNER_PROTOCOL: wireSource.RUNNER_PROTOCOL, METHODS: methodSchemas, FEATURE_FLOORS: Object.fromEntries(FLOORS.map(entry => [snake(entry.feature), entry.floor])),
  ...Object.fromEntries(Object.entries(wireErrors).filter(([n, v]) => /^(RPC_\w+|BAD_LINE_LIMIT|MAX_LINE_BYTES|REFUSAL_KINDS)$/.test(n) && typeof v !== 'function')) }
py.push(`MethodSchema = TypedDict('MethodSchema', {'from': str, 'kind': str, 'scope': str, 'deadlineMs': int | None, 'capability': NotRequired[str], 'params': dict[str, Any], 'result': dict[str, Any]})`, '')
pyNames.push('MethodSchema')
for (const [name, value] of Object.entries(pyData)) {
  const annotation = name === 'METHODS' ? 'dict[str, MethodSchema]' : name === 'FEATURE_FLOORS' ? 'dict[str, str]' : name === 'RUNNER_PROTOCOL' ? `Literal[${value}]` : typeof value === 'number' ? 'int' : Array.isArray(value) ? (value.every(v => typeof v === 'string') ? 'list[str]' : 'list[dict[str, Any]]') : name === 'OUTCOME_EXIT_CODES' ? 'dict[str, int]' : 'dict[str, Any]'
  py.push(`${name}: ${annotation} = json.loads(${JSON.stringify(JSON.stringify(value))})`)
}
for (const [name, values] of Object.entries({ RowType: listValues.ROW_TYPES, PartialRowType: listValues.PARTIAL_ROW_TYPES, InputRowType: listValues.INPUT_ROW_TYPES, OutcomeStatus: listValues.OUTCOME_STATUSES, StopWord: listValues.STOP_WORDS, ErrorClass: listValues.ERROR_CLASSES, PermissionMode: permissions.PERMISSION_MODES, EffortLevel: effort.EFFORT_LEVELS, RunFormat: formatOption.choices! })) {
  py.push(`${name}: TypeAlias = Literal[${values.map(pyLit).join(', ')}]`)
  pyNames.push(name)
}
const methodsOf = (side: string, kind: string): string[] => Object.entries(methodSchemas).filter(([, s]) => (s.from === side || s.from === 'both') && s.kind === kind).map(([n]) => n)
const pyPrefix = (method: string): string => method.replace(/[^a-z0-9]+/gi, '_').split('_').filter(Boolean).map(s => s[0]!.toUpperCase() + s.slice(1)).join('')
for (const [alias, side, kind] of [['HostRequestName', 'host', 'request'], ['HostNotificationName', 'host', 'notification'], ['RunnerRequestName', 'runner', 'request'], ['RunnerNotificationName', 'runner', 'notification']] as const) {
  py.push(`${alias}: TypeAlias = Literal[${methodsOf(side, kind).map(pyLit).join(', ')}]`)
  pyNames.push(alias)
}
py.push('', 'class DefaultTimeout: pass', 'DEFAULT_TIMEOUT = DefaultTimeout()', '', '', 'class TypedRequests:')
const optionalParams = (method: string): boolean => ((methodSchemas[method]!.params.required as string[] | undefined) ?? []).length === 0
for (const method of methodsOf('host', 'request')) py.push('    @overload', `    async def request(self, method: Literal[${pyLit(method)}], params: ${pyPrefix(method)}Params${optionalParams(method) ? ' | None = None' : ''}, *, timeout: float | None | DefaultTimeout = ...) -> ${pyPrefix(method)}Result: ...`)
py.push('    async def request(self, method: str, params: Any = None, *, timeout: float | None | DefaultTimeout = DEFAULT_TIMEOUT) -> Any:', '        return await self._request(method, params, timeout=timeout)', '')
for (const method of methodsOf('host', 'notification')) py.push('    @overload', `    async def notify(self, method: Literal[${pyLit(method)}], params: ${pyPrefix(method)}Params${optionalParams(method) ? ' | None = None' : ''}) -> None: ...`)
py.push('    async def notify(self, method: str, params: Any = None) -> None:', '        await self._notify(method, params)', '')
py.push('    async def _request(self, method: str, params: Any, *, timeout: float | None | DefaultTimeout) -> Any:', '        raise NotImplementedError', '')
py.push('    async def _notify(self, method: str, params: Any) -> None:', '        raise NotImplementedError', '')
py.push('', 'class TypedSyncRequests:', '    def __init__(self, request: Callable[..., Any], notify: Callable[..., None]):', '        self._sync_request = request', '        self._sync_notify = notify', '')
for (const method of methodsOf('host', 'request')) py.push('    @overload', '    def request(self, method: Literal[' + pyLit(method) + '], params: ' + pyPrefix(method) + 'Params' + (optionalParams(method) ? ' | None = None' : '') + ', *, timeout: float | None | DefaultTimeout = ...) -> ' + pyPrefix(method) + 'Result: ...')
py.push('    def request(self, method: str, params: Any = None, *, timeout: float | None | DefaultTimeout = DEFAULT_TIMEOUT) -> Any:', '        return self._sync_request(method, params, timeout=timeout)', '')
for (const method of methodsOf('host', 'notification')) py.push('    @overload', '    def notify(self, method: Literal[' + pyLit(method) + '], params: ' + pyPrefix(method) + 'Params' + (optionalParams(method) ? ' | None = None' : '') + ') -> None: ...')
py.push('    def notify(self, method: str, params: Any = None) -> None:', '        self._sync_notify(method, params)', '')
pyNames.push('DefaultTimeout', 'DEFAULT_TIMEOUT', 'TypedRequests', 'TypedSyncRequests')
py.push(`__all__ = ${JSON.stringify([...pyNames, ...Object.keys(pyData)])}`, '')

const outputs: Array<[string, string]> = [
  [join(OUT_DIR, 'wire.ts'), wire.join('\n')],
  [join(PY_OUT, 'generated.py'), py.join('\n')],
  [join(OUT_DIR, 'rows.ts'), rows.join('\n')],
  [join(OUT_DIR, 'door.ts'), door.join('\n')],
]
if (!argValue('--out') && !argValue('--python-out')) {
  const table = ['| Row | Required fields |', '| --- | --- |', ...[...rowSchemas].map(([type, name]) => `| \`${type}\` | ${(named.get(name)!.schema.required as string[]).map(key => `\`${key}\``).join(', ')} |`)].join('\n')
  for (const [language, dir] of ['sdk', 'sdk-py'].entries()) {
    const path = join(ROOT, dir, 'README.md')
    const floors = ['| Asked of the runner | Needs Mercury | `session.supports` | On an older Mercury |', '| --- | --- | --- | --- |', ...FLOORS.map(entry => `| ${entry.asked[language]} | ${entry.floor} | \`${language === 0 ? entry.feature : snake(entry.feature)}\` | ${entry.older} |`)].join('\n')
    let readme = readFileSync(path, 'utf8')
    for (const [name, body] of [['vocabulary', table], ['floors', floors]] as const) {
      const section = new RegExp(`<!-- ${name}:start -->[\\s\\S]*?<!-- ${name}:end -->`)
      if (!section.test(readme)) fail(`${dir}/README.md has no "<!-- ${name}:start -->" and "<!-- ${name}:end -->" lines for the generated ${name} table to stand between; put the two lines where the table belongs`)
      readme = readme.replace(section, () => `<!-- ${name}:start -->\n${body}\n<!-- ${name}:end -->`)
    }
    outputs.push([path, readme])
  }
}
if (argv.includes('--check')) {
  if (!existsSync(OUT_DIR)) {
    console.log('PARKED the SDK is not on this tree (the published lineage carries no sdk/): nothing to check')
    process.exit(0)
  }
  let drift = 0
  for (const [path, content] of outputs) {
    let current = ''
    try {
      current = readFileSync(path, 'utf8')
    } catch {
      current = ''
    }
    if (current !== content) {
      drift++
      console.log(`DRIFT ${path}`)
    } else console.log(`SAME ${path}`)
  }
  process.exit(drift === 0 ? 0 : 1)
}
for (const [path, content] of outputs) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  console.log(`wrote ${path} (${content.length} bytes)`)
}
