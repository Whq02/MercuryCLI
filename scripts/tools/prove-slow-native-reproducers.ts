import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { lspToolchain } from '../lib/lspToolchain.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const dist = process.argv.indexOf('--dist')
if (dist !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[dist + 1] ?? '')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'native-reproduce-')))
const toolchain = lspToolchain(scratch, process.env.PATH ?? '')
const tricky = 'a"\\n\r\n\0🌊\uFEFF{name}\\u{45}'
const go = `package ledger

import (
    "errors"
    "os"
)

func Add(a, b int) int {
    os.WriteFile("called", nil, 0600)
    return a - b
}
func Echo(s map[string]interface{}) map[string]interface{} { return s }
func Reject() (int, error) { return 0, errors.New("bad input") }
func Crash() { panic("bad input") }
`
const rust = `pub fn add(a: i64, b: i64) -> i64 {
    std::fs::write("called", b"").unwrap();
    a - b
}
pub fn echo(s: Vec<String>) -> Vec<String> { s }
pub fn reject() -> Result<i32, &'static str> { Err("bad input") }
pub fn crash() { panic!("bad input") }
`

async function exercise(runner: 'go' | 'cargo') {
  const isGo = runner === 'go'
  const cwd = join(scratch, runner)
  const module = isGo ? 'math/sum.go' : 'src/math.rs'
  const source = isGo ? go : rust
  const file = join(cwd, module)
  const generated = join(cwd, isGo ? 'math/add_regression_test.go' : 'tests/add_regression.rs')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, source)
  if (isGo) {
    writeFileSync(join(cwd, 'go.mod'), 'module example.com/demo\n\ngo 1.21\n')
  } else {
    writeFileSync(join(cwd, 'Cargo.toml'), '[package]\nname="example-demo"\nversion="0.1.0"\nedition="2021"\n')
    writeFileSync(join(cwd, 'src/lib.rs'), 'pub mod math;\n')
  }
  function reproduce(name: string, args: unknown[], expected: object, observed?: object): ToolCall {
    const call = isGo ? name : name.toLowerCase()
    return { name: 'Test', input: { op: 'reproduce', framework: runner, example: { module, call, args, expected, observed } } }
  }
  const add = reproduce('Add', [7, 5], { returns: 12 })
  const observed = reproduce('Add', [7, 5], { returns: 12 }, { returns: 2 })
  const data = isGo ? { array: [true, 1, null, tricky] } : [tricky, '']
  const wrong = isGo ? 'other/add_test.go' : 'nested/outside.rs'
  const create: ToolCall[] = [
    observed,
    reproduce('Echo', [data], { returns: data }),
    reproduce('Reject', [], { throws: 'bad' }),
    reproduce('Crash', [], { throws: 'input' }),
    { name: 'Test', input: { ...add.input, name: 'no observation' } },
    { name: 'Test', input: { ...reproduce('Add', [7, 5], { returns: 12 }, { returns: 3 }).input, name: 'other observation' } },
  ]
  const misplacedCall = { name: 'Test', input: { ...add.input, path: wrong } }
  const [, created, faults] = await toolVerdicts([
    { calls: [{ name: 'ToolSearch', input: { query: 'select:Test' } }] },
    { calls: create },
    { calls: [add, misplacedCall] },
  ], { cwd, answer: 'allow', env: toolchain.env })
  const [wrote] = created
  const [duplicate, misplaced] = faults
  assert.equal(wrote?.asked, 'Writing ' + generated, JSON.stringify(wrote))
  assert.equal(created.length, create.length)
  for (const result of created) assert.match(result.said, /reproducer written:/)
  assert.match(duplicate!.said, /exists/)
  assert.match(misplaced!.said, /nothing was written/)
  assert(!existsSync(join(cwd, wrong)))
  const test = readFileSync(generated, 'utf8')
  assert(test.includes(isGo ? 'func TestAddRegression(' : 'fn add_regression()'))
  const marker = join(isGo ? dirname(file) : cwd, 'called')
  assert(!existsSync(marker))
  assert.equal(readFileSync(file, 'utf8'), source)
  console.log(`PASS ${runner}: Write ask, placement, no overwrite and no automatic run`)
  if (isGo ? !toolchain.available('go', ['version']) : !toolchain.rust) {
    noteProofSkip('native-reproducers', `${runner} toolchain unavailable for the red/green run`)
    return
  }
  const env = {
    ...toolchain.env, HOME: scratch, USERPROFILE: scratch, SYSTEMROOT: process.env.SYSTEMROOT, TMPDIR: scratch,
    GOENV: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off', GOPROXY: 'off', GOCACHE: process.env.GOCACHE ?? join(scratch, 'go-cache'),
  }
  function run() {
    const args = isGo ? ['test', '-count=1', './...'] : ['test', '--offline', '--no-fail-fast']
    const result = spawnSync(runner, args, { cwd, env, encoding: 'utf8', windowsHide: true })
    if (result.error) throw result.error
    return { status: result.status, output: result.stdout + result.stderr }
  }
  const red = run()
  assert.notEqual(red.status, 0)
  for (const kind of ['reported', 'other', 'unexpected']) assert(red.output.includes(`reproducer:${kind}-behaviour returned 2`), red.output)
  assert(existsSync(marker))
  writeFileSync(file, source.replace('a - b', 'a + b'))
  const green = run()
  assert.equal(green.status, 0, green.output)
  assert.equal(readFileSync(generated, 'utf8'), test)
  console.log(`PASS ${runner} test: reported return 2 → passing; JSON data, error and panic exercised`)
}

try {
  await exercise('go')
  await exercise('cargo')
} finally {
  removeScratch(scratch)
}
