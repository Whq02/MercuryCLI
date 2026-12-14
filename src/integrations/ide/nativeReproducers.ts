import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { BehaviourExample } from './reproducers.js'

export type NativeRunner = 'go' | 'cargo'

export interface NativeReproducerInput {
  runner: NativeRunner
  example: BehaviourExample
  name: string
  module: string
  source: string
  root: string
  manifest: string
  file: string
}

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/

type Proposal = { content: string } | { refused: string }

function words(name: string): string[] {
  return name.match(/[a-zA-Z0-9]+/g) ?? []
}

export function nativeTestName(runner: NativeRunner, name: string): string | null {
  const parts = words(name)
  if (!parts.length) return null
  if (runner === 'go') return 'Test' + parts.map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
  const stem = parts.join('_').toLowerCase()
  return parts.length === 1 || /^[0-9]/.test(stem) ? 'test_' + stem : stem
}

export function nativeReproducerFile(input: Pick<NativeReproducerInput, 'runner' | 'name' | 'module' | 'root'>): string | null {
  const stem = words(input.name).join('_').toLowerCase()
  if (!stem) return null
  return input.runner === 'go' ? join(dirname(input.module), stem + '_test.go') : join(input.root, 'tests', stem + '.rs')
}

function goString(text: string): string {
  return JSON.stringify(text).replaceAll('\uFEFF', '\\uFEFF')
}

function goTest({ example, module, source, file }: NativeReproducerInput, test: string): Proposal {
  if (dirname(file) !== dirname(module) || !/^[^._].*_test\.go$/.test(basename(file))) {
    return { refused: 'go test needs a *_test.go file beside the source file' }
  }
  const header = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ').trimStart()
  const pkg = /^package\s+([\p{L}_][\p{L}\p{Nd}_]*)/u.exec(header)?.[1]
  if (!pkg || pkg === '_') return { refused: 'no Go package declaration found in the source' }
  const data = (value: unknown) => goString(JSON.stringify(value))
  const match = (behaviour: BehaviourExample['expected']) => 'throws' in behaviour
    ? `raised && strings.Contains(text, ${goString(behaviour.throws)})`
    : `!raised && reflect.DeepEqual(decode(text), decode(${data(behaviour.returns)}))`
  const observed = example.observed
  const kind = observed ? `kind := "other"
	if ${match(observed)} {
		kind = "reported"
	}` : 'kind := "unexpected"'
  return { content: `package ${pkg}

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func ${test}(t *testing.T) {
	fn := reflect.ValueOf(${example.call})
	args := []string{${(example.args ?? []).map(data).join(', ')}}
	typ := fn.Type()
	fixed := typ.NumIn()
	if typ.IsVariadic() {
		fixed--
	}
	if len(args) < fixed || (!typ.IsVariadic() && len(args) != fixed) {
		t.Fatal("argument count does not match the function")
	}
	in := make([]reflect.Value, len(args))
	for i, arg := range args {
		var target reflect.Type
		if i < fixed {
			target = typ.In(i)
		} else {
			target = typ.In(fixed).Elem()
		}
		v := reflect.New(target)
		if arg == "null" {
			switch v.Elem().Kind() {
			case reflect.Interface, reflect.Map, reflect.Ptr, reflect.Slice:
			default:
				t.Fatalf("null cannot be passed to %s", target)
			}
		}
		d := json.NewDecoder(strings.NewReader(arg))
		d.DisallowUnknownFields()
		if err := d.Decode(v.Interface()); err != nil {
			t.Fatal(err)
		}
		in[i] = v.Elem()
	}
	var result []reflect.Value
	var failure interface{}
	func() {
		defer func() { failure = recover() }()
		result = fn.Call(in)
	}()
	if n := len(result); n > 0 && result[n-1].Type().Implements(reflect.TypeOf((*error)(nil)).Elem()) {
		last := result[n-1]
		if last.Kind() != reflect.Ptr || !last.IsNil() {
			failure = last.Interface()
		}
		result = result[:n-1]
	}
	raised := failure != nil
	verb, text := "raised", fmt.Sprint(failure)
	if !raised {
		var value interface{}
		switch len(result) {
		case 1:
			value = result[0].Interface()
		case 0:
		default:
			t.Fatal("example expects a single return value and optional error")
		}
		encoded, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		verb, text = "returned", string(encoded)
	}
	${[example.expected, observed].some(b => b && 'returns' in b) ? `decode := func(s string) interface{} {
		var v interface{}
		d := json.NewDecoder(strings.NewReader(s))
		d.UseNumber()
		if err := d.Decode(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	` : ''}if ${match(example.expected)} {
		return
	}
	${kind}
	t.Fatalf("reproducer:%s-behaviour %s %.200s", kind, verb, strings.ReplaceAll(strings.ReplaceAll(text, "\\n", "\\\\n"), "\\r", "\\\\r"))
}
` }
}

function rustString(text: string): string {
  return '"' + text.replace(/["\\\p{Cc}\p{Cf}]/gu, char => `\\u{${char.codePointAt(0)!.toString(16)}}`) + '"'
}

function rustValue(value: unknown, type: string): string | undefined {
  if (type.startsWith('Option<') && type.endsWith('>')) {
    if (value === null) return 'None'
    const inner = rustValue(value, type.slice(7, -1))
    return inner === undefined ? undefined : `Some(${inner})`
  }
  if (value === null && type === '()') return '()'
  if (typeof value === 'boolean' && type === 'bool') return String(value)
  if (typeof value === 'string') {
    if (type === 'String') return `String::from(${rustString(value)})`
    if (type === '&str' || type === "&'staticstr") return rustString(value)
  }
  if (typeof value === 'number') {
    if (/^f(?:32|64)$/.test(type)) return /[.e]/i.test(String(value)) ? String(value) : value + '.0'
    const integer = /^([iu])(8|16|32|64|128|size)$/.exec(type)
    if (integer && Number.isSafeInteger(value)) {
      const signed = integer[1] === 'i'
      const limit = 2 ** ((integer[2] === 'size' ? 64 : Number(integer[2])) - Number(signed))
      if (value >= (signed ? -limit : 0) && value < limit) return String(value)
    }
  }
  if (Array.isArray(value)) {
    const parts = /^(?:Vec<(.+)>|(&?)\[([^;]+)(?:;(\d+))?\])$/.exec(type)
    if (!parts || (parts[4] && Number(parts[4]) !== value.length)) return undefined
    const items = value.map(item => rustValue(item, parts[1] ?? parts[3]!))
    if (!items.includes(undefined)) return `${parts[1] ? 'vec!' : parts[2]}[${items.join(', ')}]`
  }
  return undefined
}

function cargoLibrary(input: NativeReproducerInput): { subject: string } | { refused: string } {
  const fields = new Map<string, string>()
  let section = ''
  for (const line of input.manifest.split(/\r?\n/)) {
    const heading = /^\s*\[([^\]]+)\]/.exec(line)
    if (heading) section = heading[1]!.trim()
    const entry = /^\s*(name|path|autotests)\s*=\s*(?:"([^"]*)"|'([^']*)'|(false|true))\s*(?:#.*)?$/.exec(line)
    if (entry) fields.set(section + '.' + entry[1], entry[2] ?? entry[3] ?? entry[4]!)
  }
  if (fields.get('package.autotests') === 'false') return { refused: 'Cargo.toml disables automatic discovery of integration tests' }
  const name = fields.get('lib.name') ?? fields.get('package.name')?.replaceAll('-', '_')
  if (!name || !IDENTIFIER.test(name)) return { refused: 'cannot determine the Rust library name from Cargo.toml' }
  const lib = resolve(input.root, fields.get('lib.path') ?? 'src/lib.rs')
  const nested = relative(dirname(lib), input.module).split(sep)
  if (input.module === lib) nested.length = 0
  else {
    const last = nested.pop()!
    if (last !== 'mod.rs') nested.push(basename(last, '.rs'))
    if (!nested.length || nested[0] === 'bin' || nested[0] === 'main' || !nested.every(part => IDENTIFIER.test(part))) {
      return { refused: 'cargo test needs a library source or one of its public modules' }
    }
  }
  return { subject: [name, ...nested, ...input.example.call.split('.')].join('::') }
}

function cargoTest(input: NativeReproducerInput, test: string): Proposal {
  if (dirname(input.file) !== join(input.root, 'tests') || !/^[^.].*\.rs$/.test(basename(input.file))) {
    return { refused: 'cargo test needs a .rs file directly under the package’s tests folder' }
  }
  const library = cargoLibrary(input)
  if ('refused' in library) return library
  const { example, source } = input
  const name = example.call.split('.').at(-1)!
  const declarations = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"/g, ' ')
  const signature = new RegExp(`\\bpub\\s+fn\\s+${name}\\s*\\(([^()]*)\\)\\s*(?:->\\s*([^{;]+))?\\s*\\{`).exec(declarations)
  if (!signature) return { refused: `could not find a public Rust function signature for ${name} in this source` }
  const parameters = signature[1]!.split(',').filter(s => s.trim()).map(s => s.slice(s.indexOf(':') + 1).replace(/\s+/g, ''))
  const args = example.args ?? []
  if (parameters.length !== args.length) return { refused: `${name} takes ${parameters.length} arguments, not ${args.length}` }
  const literals = parameters.map((type, i) => rustValue(args[i], type))
  const bad = literals.indexOf(undefined)
  if (bad !== -1) return { refused: `argument ${bad + 1} cannot be expressed as ${parameters[bad]} in a Rust test` }
  const returns = signature[2]?.replace(/\s+/g, '') ?? '()'
  const result = /^(?:(?:std|core)::result::)?Result<([^,>]+(?:<.+>)?),.+>$/.exec(returns)
  const type = result?.[1] ?? returns
  const match = (value: BehaviourExample['expected']) => 'throws' in value
    ? `message.contains(${rustString(value.throws)})`
    : rustValue(value.returns, type)
  const expected = match(example.expected)
  const observed = example.observed && match(example.observed)
  if (expected === undefined || (example.observed && observed === undefined)) {
    return { refused: `the example result cannot be expressed as ${type} in a Rust test` }
  }
  const check = (raised: boolean) => {
    const condition = (value: string) => raised ? value : `value == ${value}`
    const returns = ('throws' in example.expected) === raised ? `if ${condition(expected)} { return; }\n            ` : ''
    const reported = example.observed && ('throws' in example.observed) === raised ? condition(observed!) : 'false'
    return returns + `(${reported}, "${raised ? 'raised' : 'returned'}", format!("{:?}", ${raised ? 'message' : 'value'}))`
  }
  const kind = example.observed ? 'if reported { "reported" } else { "other" }' : '"unexpected"'
  return { content: `extern crate ${library.subject.split('::')[0]};

#[test]
fn ${test}() {
    let outcome = std::panic::catch_unwind(|| ${library.subject}(${literals.join(', ')}))
        .map_err(|payload| {
            payload.downcast_ref::<String>().cloned()
                .or_else(|| payload.downcast_ref::<&str>().map(|s| s.to_string()))
                .unwrap_or_else(|| "non-text panic".to_string())
        })${result ? '\n        .and_then(|r| r.map_err(|error| error.to_string()))' : ''};
    let (${example.observed ? 'reported' : '_'}, verb, text) = match outcome {
        Ok(value) => {
            ${check(false)}
        }
        Err(message) => {
            ${check(true)}
        }
    };
    let kind = ${kind};
    panic!("reproducer:{}-behaviour {} {:.200}", kind, verb, text);
}
` }
}

export function nativeReproducer(input: NativeReproducerInput): Proposal {
  const test = nativeTestName(input.runner, input.name)
  if (!test) return { refused: 'the test name needs a letter or digit' }
  if (input.example.construct || !input.example.call.split('.').every(part => IDENTIFIER.test(part))) {
    return { refused: 'a native reproducer needs a function name without a constructor' }
  }
  return input.runner === 'go' ? goTest(input, test) : cargoTest(input, test)
}
