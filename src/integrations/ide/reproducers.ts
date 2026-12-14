import { existsSync } from 'node:fs'
import * as path from 'node:path'

export type Behaviour = { returns: unknown } | { throws: string }

export interface BehaviourExample {
  module: string
  call: string
  construct?: unknown[]
  args?: unknown[]
  expected: Behaviour
  observed?: Behaviour
}

export type SourceKind = 'python' | 'script' | 'go' | 'rust'
export type ReproducerWriter = 'unittest' | 'node-test' | 'vitest' | 'jest'

type Seen = readonly ['returned', unknown] | readonly ['raised', string]

const SCRIPT_SOURCES = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])
const TYPED_SOURCES = new Set(['.ts', '.mts', '.cts'])
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const PYTHON_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const PYTHON_WORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally',
  'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
])

export function sourceKind(module: string): SourceKind | null {
  const extension = path.extname(module).toLowerCase()
  if (extension === '.py') return 'python'
  if (extension === '.go') return 'go'
  if (extension === '.rs') return 'rust'
  return SCRIPT_SOURCES.has(extension) ? 'script' : null
}

function isData(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isData)
  return typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && Object.values(value as object).every(isData)
}

function seenOf(behaviour: Behaviour): Seen {
  return 'throws' in behaviour ? ['raised', behaviour.throws] : ['returned', behaviour.returns]
}

export function exampleFault(example: BehaviourExample): string | null {
  const segments = example.call.split('.')
  if (!segments.every(segment => NAME.test(segment))) return `call '${example.call}' is not an exported name (dotted for a member, like Cart.total)`
  if (example.construct !== undefined && segments.length < 2) return 'construct builds an instance of the first name, so call needs a member after it (Cart.total)'
  const expected = seenOf(example.expected)
  const reported = example.observed === undefined ? undefined : seenOf(example.observed)
  if (![example.args ?? [], example.construct ?? [], expected[1], reported?.[1] ?? null].every(isData)) return 'example values are JSON data: null, booleans, finite numbers, strings, arrays and plain objects'
  if (reported !== undefined && JSON.stringify(reported) === JSON.stringify(expected)) return 'observed is the expected behaviour: a reproducer of it could not fail'
  return null
}

export function behaviourWords(behaviour: Behaviour): string {
  return 'throws' in behaviour ? `raises an error naming ${JSON.stringify(behaviour.throws)}` : `returns ${JSON.stringify(behaviour.returns)}`
}

export function exerciseWords(example: BehaviourExample): string {
  const list = (values: unknown[] | undefined): string => (values ?? []).map(value => JSON.stringify(value)).join(', ')
  const [first, ...rest] = example.call.split('.')
  return `${first}${example.construct !== undefined ? `(${list(example.construct)})` : ''}${rest.map(segment => `.${segment}`).join('')}(${list(example.args)})`
}

function wordsOf(name: string): string[] {
  return name.match(/[A-Za-z0-9]+/g) ?? []
}

export function defaultReproducerName(example: BehaviourExample): string {
  const subject = example.call === 'default' ? path.basename(example.module, path.extname(example.module)) : example.call.split('.').join(' ')
  return `${subject} regression`
}

export function reproducerExtension(writer: ReproducerWriter, module: string): string {
  if (writer === 'unittest') return '.py'
  if (writer === 'node-test') return '.mjs'
  return TYPED_SOURCES.has(path.extname(module).toLowerCase()) ? '.ts' : '.js'
}

export function reproducerFileName(writer: ReproducerWriter, name: string, module: string): string | null {
  const words = wordsOf(name).map(word => word.toLowerCase())
  if (words.length === 0) return null
  return writer === 'unittest' ? `test_${words.join('_')}.py` : `${words.join('-')}.test${reproducerExtension(writer, module)}`
}

function pythonString(text: string): string {
  let out = '"'
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (char === '"' || char === '\\') out += `\\${char}`
    else if (char === '\n') out += '\\n'
    else if (char === '\r') out += '\\r'
    else if (char === '\t') out += '\\t'
    else if (code >= 0x20 && code < 0x7f) out += char
    else if (code < 0x100) out += `\\x${code.toString(16).padStart(2, '0')}`
    else if (code < 0x10000) out += `\\u${code.toString(16).padStart(4, '0')}`
    else out += `\\U${code.toString(16).padStart(8, '0')}`
  }
  return `${out}"`
}

function pythonLiteral(value: unknown): string {
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'number') return Number.isInteger(value) && !Number.isSafeInteger(value) ? value.toExponential() : String(value)
  if (typeof value === 'string') return pythonString(value)
  if (Array.isArray(value)) return `[${value.map(pythonLiteral).join(', ')}]`
  return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${pythonString(key)}: ${pythonLiteral(item)}`).join(', ')}}`
}

function pythonImport(module: string): { root: string; dotted: string } | null {
  const parts = [path.basename(module, '.py')]
  if (parts[0] === '__init__') parts.pop()
  let dir = path.dirname(module)
  while (existsSync(path.join(dir, '__init__.py')) && path.dirname(dir) !== dir) {
    parts.unshift(path.basename(dir))
    dir = path.dirname(dir)
  }
  return parts.length > 0 && parts.every(part => PYTHON_NAME.test(part) && !PYTHON_WORDS.has(part)) ? { root: dir, dotted: parts.join('.') } : null
}

function posixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/')
}

function pythonReproducer(spec: ReproducerSpec, expected: Seen, reported: Seen | undefined): { content: string } | { refused: string } {
  const { example } = spec
  const segments = example.call.split('.')
  const unusable = segments.find(segment => !PYTHON_NAME.test(segment) || PYTHON_WORDS.has(segment))
  if (unusable !== undefined) return { refused: `'${unusable}' in call '${example.call}' is not a Python name` }
  const imported = pythonImport(spec.module)
  if (imported === null) return { refused: `${path.basename(spec.module)} is not importable by name (its file or a package folder above it is not a Python name)` }
  const words = wordsOf(spec.name)
  const title = words.map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
  const hop = posixRelative(path.dirname(spec.file), imported.root)
  const list = (values: unknown[] | undefined): string => (values ?? []).map(pythonLiteral).join(', ')
  const [first, ...rest] = segments
  const call = `importlib.import_module(${pythonString(imported.dotted)}).${first}${example.construct !== undefined ? `(${list(example.construct)})` : ''}${rest.map(segment => `.${segment}`).join('')}`
  const pair = (seen: Seen): string => `(${pythonString(seen[0])}, ${pythonLiteral(seen[1])})`
  return {
    content: [
      'import asyncio',
      'import importlib',
      'import inspect',
      'import json',
      'import sys',
      'import unittest',
      'from pathlib import Path',
      '',
      `sys.path.insert(0, str(${hop === '' ? 'Path(__file__).resolve().parent' : `(Path(__file__).resolve().parent / ${pythonString(hop)}).resolve()`}))`,
      '',
      `EXPECTED = ${pair(expected)}`,
      ...(reported !== undefined ? [`REPORTED = ${pair(reported)}`] : []),
      '',
      '',
      'def shown(value):',
      '    def data(item):',
      '        if isinstance(item, float) and item.is_integer():',
      '            return int(item)',
      '        if isinstance(item, (list, tuple)):',
      '            return [data(part) for part in item]',
      '        if isinstance(item, dict):',
      '            return {str(key): data(part) for key, part in item.items()}',
      '        return item',
      '',
      '    return json.dumps(data(value), sort_keys=True, default=repr)',
      '',
      '',
      'def shows(seen, wanted):',
      '    if wanted[0] == "raised":',
      '        return seen[0] == "raised" and wanted[1] in seen[1]',
      '    return seen == ("returned", shown(wanted[1]))',
      '',
      '',
      `class ${/^[0-9]/.test(title) ? 'Test' : ''}${title}(unittest.TestCase):`,
      `    def test_${words.map(word => word.toLowerCase()).join('_')}(self):`,
      `        call = ${call}`,
      '        try:',
      `            result = call(${list(example.args)})`,
      '            if inspect.iscoroutine(result):',
      '                result = asyncio.run(result)',
      '        except Exception as error:',
      '            seen = ("raised", f"{type(error).__name__}: {error}")',
      '        else:',
      '            seen = ("returned", shown(result))',
      '        if not shows(seen, EXPECTED):',
      ...(reported !== undefined
        ? ['            kind = "reported" if shows(seen, REPORTED) else "other"', '            self.fail(f"reproducer:{kind}-behaviour {seen[0]} {seen[1][:200]}")']
        : ['            self.fail(f"reproducer:unexpected-behaviour {seen[0]} {seen[1][:200]}")']),
      '',
    ].join('\n'),
  }
}

function nodeString(text: string): string {
  return `'${text.replace(/[\\'\u0000-\u001f\u2028\u2029]/g, char => (char === '\\' || char === "'" ? `\\${char}` : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`))}'`
}

function nodeData(value: unknown): string {
  const text = JSON.stringify(value)
  return text.includes('"__proto__"') ? `JSON.parse(${nodeString(text)})` : text
}

function scriptReproducer(spec: ReproducerSpec, expected: Seen, reported: Seen | undefined): { content: string } | { refused: string } {
  const { example, writer } = spec
  const extension = path.extname(spec.module).toLowerCase()
  const source = path.basename(spec.module)
  if (writer === 'jest' && (extension === '.mts' || extension === '.cts')) return { refused: `how a jest test imports a ${extension} source depends on the project's transform and module mapping, so reproduce writes none for ${source}: write this test by hand` }
  if (writer === 'jest' && extension === '.mjs' && spec.esm !== true) return { refused: `${source} is an ES module, and a jest test in this CommonJS package (no "type": "module" in package.json) cannot load it: write this test by hand` }
  const framework = writer !== 'node-test'
  const requires = writer === 'jest' && spec.esm !== true && !TYPED_SOURCES.has(extension)
  const typed = reproducerExtension(writer, spec.module) === '.ts'
  const hop = posixRelative(path.dirname(spec.file), spec.module)
  const pointed = hop.startsWith('.') ? hop : `./${hop}`
  const specifier = framework && extension === '.ts' ? pointed.slice(0, -extension.length) : pointed
  const list = (values: unknown[] | undefined): string => (values ?? []).map(nodeData).join(', ')
  const pair = (seen: Seen): string => `[${nodeString(seen[0])}, ${seen[0] === 'raised' ? nodeString(seen[1]) : nodeData(seen[1])}]`
  const segments = example.call.split('.')
  const first = segments[0]!
  const method = segments.length > 1 ? segments.at(-1)! : null
  const owner = `${example.construct !== undefined ? `new base(${list(example.construct)})` : 'base'}${segments.slice(1, -1).map(segment => `?.${segment}`).join('')}`
  const exports = typed || requires ? 'exported' : 'subject'
  const located = requires && first === 'default' ? `'default' in exported ? exported.default : subject` : `${nodeString(first)} in ${exports} ? ${exports}.${first} : ${exports}.default?.${first}`
  const missing = nodeString(`${example.call} is not a function exported by ${specifier}`)
  const seenWords = "${seen[0]} ${String(seen[0] === 'raised' ? seen[1] : JSON.stringify(seen[1])).slice(0, 200)}"
  const typing = typed ? ': unknown[]' : ''
  const exists = (what: string): string => (framework ? `  if (typeof ${what} !== 'function') throw new TypeError(${missing})` : `  assert.equal(typeof ${what}, 'function', ${missing})`)
  const fails = (kind: string): string => `    ${framework ? 'throw new Error' : 'assert.fail'}(\`reproducer:${kind}-behaviour ${seenWords}\`)`
  const globals = writer === 'vitest' ? 'vitest' : writer === 'jest' && spec.jestGlobals === true ? '@jest/globals' : null
  return {
    content: [
      ...(!framework
        ? ["import assert from 'node:assert/strict'", "import { test } from 'node:test'", "import { isDeepStrictEqual } from 'node:util'", `import * as subject from ${nodeString(specifier)}`]
        : requires
          ? [...(globals !== null ? [`const { expect, test } = require(${nodeString(globals)})`] : []), `const subject = require(${nodeString(specifier)})`]
          : [...(globals !== null ? [`import { expect, test } from ${nodeString(globals)}`] : []), `import * as subject from ${nodeString(specifier)}`]),
      '',
      ...(typed ? ['const exported: Record<string, any> = subject'] : requires ? ['const exported = Object(subject)'] : []),
      `const EXPECTED${typing} = ${pair(expected)}`,
      ...(reported !== undefined ? [`const REPORTED${typing} = ${pair(reported)}`] : []),
      '',
      `const data = (value${typed ? ': unknown' : ''})${typed ? ': unknown' : ''} => (value === undefined ? undefined : JSON.parse(JSON.stringify(value, (_, item) => (typeof item === 'number' && !Number.isFinite(item) ? String(item) : item))))`,
      ...(framework
        ? [
            `const same = (seen${typing}, wanted${typing})${typed ? ': boolean' : ''} => {`,
            '  try {',
            '    expect(seen).toStrictEqual(wanted)',
            '    return true',
            '  } catch {',
            '    return false',
            '  }',
            '}',
            `const shows = (seen${typing}, wanted${typing})${typed ? ': boolean' : ''} => (wanted[0] === 'raised' ? seen[0] === 'raised' && String(seen[1]).includes(String(wanted[1])) : same(seen, wanted))`,
          ]
        : ["const shows = (seen, wanted) => (wanted[0] === 'raised' ? seen[0] === 'raised' && seen[1].includes(wanted[1]) : isDeepStrictEqual(seen, wanted))"]),
      '',
      `test(${nodeString(spec.name)}, async () => {`,
      ...(method === null ? [`  const target = ${located}`, exists('target')] : [`  const base = ${located}`, `  const owner = ${owner}`, exists(`owner?.${method}`)]),
      `  let seen${typing}`,
      '  try {',
      `    seen = ['returned', await ${method === null ? 'target' : `owner.${method}`}(${list(example.args)})]`,
      '  } catch (error) {',
      typed
        ? "    seen = ['raised', `${(error as Error)?.name ?? 'Error'}: ${(error as Error)?.message ?? error}`]"
        : "    seen = ['raised', `${error?.name ?? 'Error'}: ${error?.message ?? error}`]",
      '  }',
      "  if (seen[0] === 'returned') seen[1] = data(seen[1])",
      '  if (!shows(seen, EXPECTED)) {',
      ...(reported !== undefined ? ["    const kind = shows(seen, REPORTED) ? 'reported' : 'other'", fails('${kind}')] : [fails('unexpected')]),
      '  }',
      ...(framework ? ['  expect(shows(seen, EXPECTED)).toBe(true)'] : []),
      '})',
      '',
    ].join('\n'),
  }
}

export interface ReproducerSpec {
  example: BehaviourExample
  writer: ReproducerWriter
  module: string
  file: string
  name: string
  esm?: boolean
  jestGlobals?: boolean
}

export function reproducerText(spec: ReproducerSpec): { content: string } | { refused: string } {
  const expected = seenOf(spec.example.expected)
  const reported = spec.example.observed === undefined ? undefined : seenOf(spec.example.observed)
  return spec.writer === 'unittest' ? pythonReproducer(spec, expected, reported) : scriptReproducer(spec, expected, reported)
}
