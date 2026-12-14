import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { skipProof } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { endProcessGroup, spawnInOwnGroup } from '../lib/processGroup.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { GoSnapshot } from '../../src/integrations/lsp/goSnapshot.ts'

const root = resolve(import.meta.dir, '../..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const dist = resolve(arg('--dist') ?? join(root, 'dist/mercury.mjs'))
const out = arg('--out')
if (out) mkdirSync(out, { recursive: true })
if (!existsSync(dist)) throw new Error(`Build the product first: ${dist}`)
const gopls = Bun.which('gopls')
const go = Bun.which('go')
if (!gopls || !go) skipProof('prove-slow-go-move', 'gopls or Go is not installed')
const goplsVersion = /v(\d+)\.(\d+)\.\d+\S*/.exec(spawnSync(gopls, ['version'], { encoding: 'utf8', windowsHide: true }).stdout ?? '')
if (!goplsVersion) skipProof('prove-slow-go-move', 'gopls does not report a version')
const declarations = Number(goplsVersion![1]) > 0 || Number(goplsVersion![2]) >= 25
console.log(`[INFO] ${spawnSync(go, ['version'], { encoding: 'utf8', windowsHide: true }).stdout.trim()}; gopls ${goplsVersion![0]} at ${gopls}; ${declarations ? 'moves across packages' : 'before v0.25: moves to a new file in the same package only'}`)
const node = Bun.which('node')!
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'go-move-proof-')))
const model = 'qwen3.5:9b'
const host = process.platform === 'win32' ? 'windows' : process.platform
const other = host === 'linux' ? 'windows' : 'linux'

type Call = { name: string; input: Record<string, unknown> }
type Step = { call: Call | ((last: string) => Call); before?: () => void }
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

function tree(dir: string): Map<string, string> {
  const entries = new Map<string, string>()
  const walk = (at: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name)
      const rel = relative(dir, path).replaceAll('\\', '/')
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) entries.set(rel, 'link')
      else if (stat.isDirectory()) {
        entries.set(`${rel}/`, 'dir')
        walk(path)
      } else entries.set(rel, createHash('sha256').update(readFileSync(path)).digest('hex'))
    }
  }
  walk(dir)
  return entries
}
const sameTree = (a: Map<string, string> | undefined, b: Map<string, string> | undefined): boolean => !!a && !!b && a.size === b.size && [...a].every(([path, hash]) => b.get(path) === hash)
const treeChange = (a: Map<string, string> | undefined, b: Map<string, string> | undefined): string => !a || !b ? 'no tree recorded' : [...new Set([...a.keys(), ...b.keys()])].filter(path => a.get(path) !== b.get(path)).join(', ') || 'none'

function place(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}
function at(file: string, needle: string, offset = 0): { filePath: string; line: number; character: number } {
  const text = readFileSync(file, 'utf8')
  const index = text.indexOf(needle)
  if (index < 0) throw new Error(`${needle} is not in ${file}`)
  const before = text.slice(0, index + offset).split('\n')
  return { filePath: file, line: before.length, character: before.at(-1)!.length + 1 }
}
const move = (file: string, needle: string, targetPath: string, extra: Record<string, unknown> = {}, offset = 5) => (): Call => ({ name: 'LspMoveSymbol', input: { ...at(file, needle, offset), targetPath, ...extra } })
const plan = (text: string): string => /plan: (lsp-[0-9a-f]+)/.exec(text)?.[1] ?? 'no-plan-in-preview'
const moveSteps = (file: string, needle: string, targetPath: string): Step[] => {
  const call = move(file, needle, targetPath)
  return [{ call }, { call: last => ({ name: 'LspMoveSymbol', input: { ...call().input, apply: true, plan: plan(last) } }) }]
}
const extraction = (file: string): Step => ({ call: () => ({ name: 'LspCodeAction', input: { ...at(file, 'func Whisper', 5), kind: 'refactor.extract.toNewFile', apply: true } }) })
const goRun = (cwd: string, args: string[]): { ok: boolean; output: string } => {
  const run = spawnSync(go, args, { cwd, env: { ...process.env, GOWORK: 'auto' }, encoding: 'utf8', windowsHide: true, timeout: 300_000 })
  return { ok: run.status === 0, output: `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() }
}

let steps: Step[] = []
let requests = 0
let results: string[] = []
let trees: Array<Map<string, string>> = []
let watched = ''
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', chunk => { raw += String(chunk) })
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model, owned_by: 'vllm', max_model_len: 262144 }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404)
      res.end('{}')
      return
    }
    const body = JSON.parse(raw) as { model: string; messages: Array<{ role: string; content?: unknown }> }
    const index = requests++
    const tool = body.messages.filter(message => message.role === 'tool').at(-1)
    const last = typeof tool?.content === 'string' ? tool.content : JSON.stringify(tool?.content ?? '')
    if (index > 0) results.push(last)
    trees.push(tree(watched))
    const step = steps[index]
    step?.before?.()
    const call = typeof step?.call === 'function' ? step.call(last) : step?.call
    if (step?.before) trees[trees.length - 1] = tree(watched)
    const sse = (delta: unknown, finish: string | null = null): string => `data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 10 } } : {}) })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ role: 'assistant' }) + sse(call ? { tool_calls: [{ index: 0, id: `call_${index + 1}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }] } : { content: 'GO-MOVE-DONE' }) + sse({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
  })
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

async function session(label: string, cwd: string, script: Step[], extra: Record<string, string> = {}, temp = join(scratch, label, 'tmp')): Promise<{ code: number | null; results: string[]; trees: Array<Map<string, string>>; temp: string }> {
  const home = join(scratch, label, 'home')
  mkdirSync(temp, { recursive: true })
  seedFirstRun(home, [cwd])
  steps = [{ call: { name: 'ToolSearch', input: { query: 'select:LspMoveSymbol,LspCodeAction' } } }, ...script]
  requests = 0
  results = []
  trees = []
  watched = cwd
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'), TEMP: temp, TMP: temp, TMPDIR: temp,
    ...Object.fromEntries(['GOCACHE', 'GOMODCACHE', 'GOPATH', 'GOTOOLCHAIN', 'GOFLAGS'].flatMap(name => process.env[name] ? [[name, process.env[name]]] : [])),
    TERM: 'dumb', NO_COLOR: '1', MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_LOCAL_PROBE_TARGETS: `vllm=${base}`, MERCURY_BOOT_PREFLIGHT: '0', ...extra,
  }
  const started = performance.now()
  const run = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawnInOwnGroup(node, [dist, 'run', '--input=rows', '--model', `local/${model}`, '--ephemeral', '--mode', 'implement', '--format', 'rows'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => endProcessGroup(child), 900_000)
    child.stdout!.on('data', chunk => { stdout += String(chunk) })
    child.stderr!.on('data', chunk => { stderr += String(chunk) })
    child.on('error', error => { clearTimeout(timer); endProcessGroup(child); reject(error) })
    child.on('close', code => { clearTimeout(timer); endProcessGroup(child); done({ code, stdout, stderr }) })
    child.stdin!.end(`${JSON.stringify({ type: 'prompt', content: 'Move the Go declarations as scripted.' })}\n`)
  })
  if (out) {
    writeFileSync(join(out, `${label}-rows.jsonl`), run.stdout)
    writeFileSync(join(out, `${label}-stderr.txt`), run.stderr)
    writeFileSync(join(out, `${label}-results.txt`), results.map((text, i) => `=== call_${i + 1}\n${text}`).join('\n'))
  }
  console.log(`[INFO] ${label}: ${steps.length} scripted calls, ${requests} requests, exit ${run.code}, ${Math.round(performance.now() - started)} ms`)
  check(`${label}: the built run asks for every scripted call and completes`, run.code === 0 && requests === steps.length + 1, `exit ${run.code}, ${requests} requests: ${run.stderr.slice(0, 400)}`)
  return { code: run.code, results: results.slice(1), trees: trees.slice(1), temp }
}
const refused = (label: string, outcome: { results: string[]; trees: Array<Map<string, string>>; temp: string }, index: number, words: RegExp): void => {
  const text = outcome.results[index] ?? ''
  const left = readdirSync(outcome.temp).filter(name => name.startsWith('go-move-') || name.startsWith('gopls-index-'))
  check(`${label}: refused with no write`, words.test(text) && /Nothing was written|nothing written/i.test(text) && sameTree(outcome.trees[index], outcome.trees[index + 1]) && !left.length, `${text.slice(0, 600)} | changed: ${treeChange(outcome.trees[index], outcome.trees[index + 1])} | left in temp: ${left.join(', ')}`)
}

const shop = {
  'go.mod': 'module example.com/shop\n\ngo 1.22\n',
  'money/money.go': 'package money\n\nimport (\n\t"fmt"\n\t"strings"\n)\n\n// Cents is an amount of money in cents.\ntype Cents int64\n\n// Format renders c with a currency symbol, as in "$12.34".\nfunc Format(c Cents, symbol string) string {\n\tsign := ""\n\tif c < 0 {\n\t\tsign, c = "-", -c\n\t}\n\treturn fmt.Sprintf("%s%s%d.%02d", sign, symbol, c/100, c%100)\n}\n\n// Sum adds the amounts.\nfunc Sum(items ...Cents) Cents {\n\tvar total Cents\n\tfor _, item := range items {\n\t\ttotal += item\n\t}\n\treturn total\n}\n\n// Shout upper-cases s and adds an exclamation mark.\nfunc Shout(s string) string {\n\treturn strings.ToUpper(s) + "!"\n}\n\n// Receipt formats the total of the amounts.\nfunc Receipt(items ...Cents) string {\n\treturn "total " + Format(Sum(items...), "$")\n}\n\n// Label brackets s.\nfunc Label(s string) string {\n\treturn "[" + s + "]"\n}\n',
  'money/alias.go': 'package money\n\n// Price is the older name of Cents.\ntype Price = Cents\n',
  'money/money_test.go': 'package money\n\nimport "testing"\n\nfunc TestFormat(t *testing.T) {\n\tif got := Format(-1234, "$"); got != "-$12.34" {\n\t\tt.Fatalf("Format = %q", got)\n\t}\n}\n\nfunc TestShout(t *testing.T) {\n\tif got := Shout("hi"); got != "HI!" {\n\t\tt.Fatalf("Shout = %q", got)\n\t}\n}\n',
  'money/example_test.go': 'package money_test\n\nimport (\n\t"fmt"\n\n\t"example.com/shop/money"\n)\n\nfunc ExampleShout() {\n\tfmt.Println(money.Shout("sale"))\n\t// Output: SALE!\n}\n',
  'text/text.go': 'package text\n\nimport "strings"\n\n// Title capitalises the first letter of s.\nfunc Title(s string) string {\n\tif s == "" {\n\t\treturn s\n\t}\n\treturn strings.ToUpper(s[:1]) + s[1:]\n}\n',
  'cart/cart.go': 'package cart\n\nimport "example.com/shop/money"\n\n// Total renders the sum of the prices.\nfunc Total(prices ...money.Cents) string {\n\treturn money.Format(money.Sum(prices...), "$")\n}\n',
  'cart/price.go': 'package cart\n\nimport "example.com/shop/money"\n\n// Double doubles a price.\nfunc Double(p money.Price) money.Price { return p * 2 }\n',
  'report/report.go': 'package report\n\nimport (\n\tm "example.com/shop/money"\n\t"example.com/shop/text"\n)\n\n// Line renders a report line for an item.\nfunc Line(item string, price m.Cents) string {\n\treturn m.Shout(text.Title(item)) + " " + m.Receipt(price)\n}\n',
  'report/titles.go': 'package report\n\nimport (\n\tm "example.com/shop/money"\n\tt "example.com/shop/text"\n)\n\n// Heading brackets a title.\nfunc Heading(s string) string { return t.Title(m.Label(s)) }\n',
  'cmd/shop/main.go': 'package main\n\nimport (\n\t"fmt"\n\n\t"example.com/shop/cart"\n\t"example.com/shop/report"\n)\n\nfunc main() {\n\tfmt.Println(cart.Total(1999, 1))\n\tfmt.Println(report.Line("tea", 250))\n\tfmt.Println(report.Heading("menu"))\n}\n',
}
const storefront = (extlib: string) => ({
  'go.mod': `module example.com/storefront\n\ngo 1.22\n\nrequire example.com/extlib v0.0.0\n\nreplace example.com/extlib => ${JSON.stringify(extlib)}\n`,
  'main.go': 'package main\n\nimport (\n\t"fmt"\n\n\t"example.com/extlib"\n\t"example.com/shop/money"\n)\n\nfunc banner() string { return money.Shout("open") + " " + money.Format(1999, "$") + " " + extlib.Greeting() }\n\nfunc main() { fmt.Println(banner()) }\n',
  'main_test.go': 'package main\n\nimport "testing"\n\nfunc TestBanner(t *testing.T) {\n\tif got := banner(); got != "OPEN! $19.99 hello from extlib" {\n\t\tt.Fatalf("banner = %q", got)\n\t}\n}\n',
})
const extlib = { 'go.mod': 'module example.com/extlib\n\ngo 1.22\n', 'extlib.go': 'package extlib\n\n// Greeting is the greeting of the external library.\nfunc Greeting() string { return "hello from extlib" }\n' }
const visibility = {
  'go.mod': 'module example.com/visibility\n\ngo 1.22\n',
  'a/a.go': 'package a\n\nfunc pad(s string) string { return " " + s + " " }\n\n// Label pads s.\nfunc Label(s string) string { return "[" + pad(s) + "]" }\n\n// Banner pads s with stars.\nfunc Banner(s string) string { return "*" + pad(s) + "*" }\n',
  'a/shape.go': 'package a\n\ntype sizer interface{ size() int }\n\n// Box has a size.\ntype Box struct{ N int }\n\nfunc (b Box) size() int { return b.N }\n\n// Measure sizes s.\nfunc Measure(s sizer) int { return s.size() }\n\n// Default is the size of a default box.\nvar Default = Measure(Box{N: 3})\n',
  'b/b.go': 'package b\n\n// Noop does nothing.\nfunc Noop() {}\n',
}
const dots = {
  'go.mod': 'module example.com/dots\n\ngo 1.22\n',
  'money/money.go': 'package money\n\nimport "strings"\n\n// Shout upper-cases s.\nfunc Shout(s string) string { return strings.ToUpper(s) }\n',
  'legacy/legacy.go': 'package legacy\n\nimport . "example.com/dots/money"\n\n// Loud shouts.\nfunc Loud() string { return Shout("old") }\n',
}
const cycles = {
  'go.mod': 'module example.com/cycles\n\ngo 1.22\n',
  'money/money.go': 'package money\n\nimport "fmt"\n\n// Format renders c.\nfunc Format(c int64) string { return fmt.Sprint(c) }\n\n// Receipt renders a total.\nfunc Receipt(c int64) string { return "total " + Format(c) }\n',
  'money/banner.go': 'package money\n\nimport "example.com/cycles/deco"\n\n// Banner decorates s.\nfunc Banner(s string) string { return deco.Stars(s) }\n',
  'labels/labels.go': 'package labels\n\nimport "example.com/cycles/money"\n\n// Price labels c.\nfunc Price(c int64) string { return "price " + money.Format(c) }\n',
  'text/text.go': 'package text\n\nimport "strings"\n\n// Title upper-cases s.\nfunc Title(s string) string { return strings.ToUpper(s) }\n',
  'deco/deco.go': 'package deco\n\nimport "example.com/cycles/text"\n\n// Stars decorates s.\nfunc Stars(s string) string { return "*" + text.Title(s) + "*" }\n',
}
const internals = {
  'go.mod': 'module example.com/internals\n\ngo 1.22\n',
  'money/internal/round/round.go': 'package round\n\n// Even rounds n down to an even number.\nfunc Even(n int64) int64 { return n - n%2 }\n',
  'money/even.go': 'package money\n\nimport "example.com/internals/money/internal/round"\n\n// Even rounds n down to an even number.\nfunc Even(n int64) int64 { return round.Even(n) }\n',
  'money/money.go': 'package money\n\nimport "fmt"\n\n// Format renders c.\nfunc Format(c int64) string { return fmt.Sprint(c) }\n\n// Receipt renders a total.\nfunc Receipt(c int64) string { return "total " + Format(c) }\n',
  'text/text.go': 'package text\n\n// Title returns s.\nfunc Title(s string) string { return s }\n',
  'cart/internal/fmtx/fmtx.go': 'package fmtx\n\n// Noop does nothing.\nfunc Noop() {}\n',
  'cart/cart.go': 'package cart\n\nimport "example.com/internals/cart/internal/fmtx"\n\n// Ready prepares the cart.\nfunc Ready() { fmtx.Noop() }\n',
}
const builds = {
  'go.mod': 'module example.com/builds\n\ngo 1.22\n',
  'money/money.go': 'package money\n\nimport "strings"\n\n// Shout upper-cases s.\nfunc Shout(s string) string { return strings.ToUpper(s) }\n',
  'money/tagged.go': `//go:build ${host}\n\npackage money\n\n// Tagged names the platform.\nfunc Tagged() string { return "${host}" }\n`,
  [`cart/cart_${other}.go`]: 'package cart\n\nimport "example.com/builds/money"\n\n// Loud shouts on the other platform.\nfunc Loud() string { return money.Shout("other") }\n',
  'cart/cart.go': 'package cart\n\n// Ready prepares the cart.\nfunc Ready() {}\n',
  'text/text.go': 'package text\n\n// Title returns s.\nfunc Title(s string) string { return s }\n',
}
const ambiguous = {
  'go.mod': 'module example.com/ambiguous\n\ngo 1.22\n',
  'money/money.go': 'package money\n\nimport "strings"\n\n// Red and Green are colour codes.\nvar Red, Green = 1, 2\n\n// Shout upper-cases s.\nfunc Shout(s string) string { return strings.ToUpper(s) }\n\n// Format renders c.\nfunc Format(c int) string { return strings.Repeat("$", c) }\n\n// Receipt renders a total.\nfunc Receipt(c int) string { return "total " + Format(c) + Shout("ok") }\n',
  'text/text.go': 'package text\n\n// Shout returns s.\nfunc Shout(s string) string { return s }\n',
}
const drift = {
  'go.mod': 'module example.com/drift\n\ngo 1.22\n',
  'money/money.go': 'package money\n\nimport "strings"\n\n// Shout upper-cases s.\nfunc Shout(s string) string { return strings.ToUpper(s) }\n\n// Whisper lower-cases s.\nfunc Whisper(s string) string { return strings.ToLower(s) }\n',
  'report/report.go': 'package report\n\nimport "example.com/drift/money"\n\n// Line shouts the item.\nfunc Line(item string) string { return money.Shout(item) }\n',
}

try {
  const project = join(scratch, 'workspace', 'project')
  const modules = { ambiguous, builds, cycles, dots, drift, internals, shop, visibility }
  for (const [name, files] of Object.entries(modules)) place(join(project, name), files)
  place(join(project, 'extlib'), extlib)
  place(join(project, 'storefront'), storefront(join(project, 'extlib')))
  writeFileSync(join(project, 'go.work'), `go 1.22\n\nuse (\n${[...Object.keys(modules), 'storefront'].map(name => `\t./${name}\n`).join('')})\n`)
  const p = (path: string) => join(project, ...path.split('/'))
  const copied = await GoSnapshot.copy({ path: p('storefront/main.go'), text: readFileSync(p('storefront/main.go'), 'utf8') }, () => undefined, undefined)
  try {
    const mod = readFileSync(join(copied.root, 'storefront', 'go.mod'), 'utf8')
    check('snapshot: an absolute replace path into the workspace points at the private copy, and GOWORK at the copied go.work', mod.includes(JSON.stringify(join(copied.root, 'extlib'))) && !mod.includes(JSON.stringify(join(project, 'extlib'))) && copied.env.GOWORK === join(copied.root, 'go.work') && copied.env.GOPROXY === 'off', `${mod} | ${JSON.stringify(copied.env)}`)
  } finally { await copied.dispose() }
  const outside = join(scratch, 'workspace', 'elsewhere', 'x.go')
  const script: Step[] = [
    ...moveSteps(p('shop/money/money.go'), 'func Shout', p('shop/words/words.go')),
    ...moveSteps(p('shop/money/money.go'), 'func Label', p('shop/text/label.go')),
    ...moveSteps(p('shop/money/money.go'), 'func Sum', p('shop/money/sum.go')),
    ...moveSteps(p('shop/money/money.go'), 'func Receipt', p('shop/money/sum.go')),
    ...moveSteps(p('shop/money/alias.go'), 'type Price', p('shop/text/price.go')),
    { call: move(p('visibility/a/a.go'), 'func pad', p('visibility/b/pad.go'), { apply: true }) },
    { call: move(p('visibility/a/a.go'), 'func Banner', p('visibility/b/banner.go'), { apply: true }) },
    { call: move(p('visibility/a/shape.go'), 'type Box', p('visibility/b/box.go'), { apply: true }) },
    { call: move(p('dots/money/money.go'), 'func Shout', p('dots/words/words.go'), { apply: true }) },
    { call: move(p('cycles/money/money.go'), 'func Format', p('cycles/labels/format.go'), { apply: true }) },
    { call: move(p('cycles/money/banner.go'), 'func Banner', p('cycles/text/banner.go'), { apply: true }) },
    { call: move(p('internals/money/even.go'), 'func Even', p('internals/text/even.go'), { apply: true }) },
    { call: move(p('internals/money/money.go'), 'func Format', p('internals/cart/internal/fmtx/format.go'), { apply: true }) },
    { call: move(p('builds/money/money.go'), 'func Shout', p(`builds/words/words_${other}.go`), { apply: true }) },
    { call: move(p('builds/money/tagged.go'), 'func Tagged', p('builds/text/tagged.go'), { apply: true }) },
    { call: move(p('builds/money/money.go'), 'func Shout', p('builds/words/words.go'), { apply: true }) },
    { call: move(p('ambiguous/money/money.go'), 'var Red', p('ambiguous/text/colors.go'), { apply: true }, 4) },
    { call: move(p('ambiguous/money/money.go'), 'func Shout', p('ambiguous/text/loud.go'), { apply: true }) },
    { call: move(p('ambiguous/money/money.go'), 'func Format', p('ambiguous/text/format_test.go'), { apply: true }) },
    { call: move(p('ambiguous/money/money.go'), 'import "strings"', p('ambiguous/text/x.go'), { apply: true }, 8) },
    { call: move(p('ambiguous/money/money.go'), 'func Shout', outside, { apply: true }) },
    { call: move(p('ambiguous/money/money.go'), 'func Shout', p('ambiguous/text/_x.go'), { apply: true }) },
    { call: move(p('drift/money/money.go'), 'func Shout', p('drift/words/words.go')) },
    { call: last => ({ name: 'LspMoveSymbol', input: { ...move(p('drift/money/money.go'), 'func Shout', p('drift/words/words.go'))().input, apply: true, plan: plan(last) } }), before: () => writeFileSync(p('drift/report/report.go'), `${drift['report/report.go']}\n// edited after the preview\n`) },
    { call: move(p('drift/money/money.go'), 'func Whisper', p('drift/quiet/quiet.go')) },
    { call: last => ({ name: 'LspMoveSymbol', input: { ...move(p('drift/money/money.go'), 'func Whisper', p('drift/quiet/quiet.go'))().input, apply: true, plan: plan(last) } }), before: () => place(p('drift'), { 'quiet/quiet.go': 'package quiet\n' }) },
    extraction(p('drift/money/money.go')),
  ]
  const legacy: Step[] = [
    ...moveSteps(p('shop/money/money.go'), 'func Sum', p('shop/money/sum.go')),
    { call: move(p('shop/money/money.go'), 'func Shout', p('shop/words/words.go'), { apply: true }) },
    { call: move(p('shop/money/money.go'), 'func Receipt', p('shop/money/sum.go'), { apply: true }) },
    { call: move(p('shop/money/money.go'), 'func Label', p('shop/money/label_test.go'), { apply: true }) },
    extraction(p('drift/money/money.go')),
  ]
  const first = tree(project)
  const a = await session('workspace', project, declarations ? script : legacy)
  const result = (n: number): string => a.results[n] ?? ''
  const read = (path: string): string => existsSync(p(path)) ? readFileSync(p(path), 'utf8') : ''
  const boundary = declarations ? 31 : 5
  if (!declarations) {
    check('older gopls: a same-package move to a new file previews without writing, with a plan', /Preview only/.test(result(0)) && /plan: lsp-/.test(result(0)) && sameTree(first, a.trees[1]), `${result(0).slice(0, 800)} | changed: ${treeChange(first, a.trees[1])}`)
    check('older gopls: the same-package move applies through the file extraction', /Post-apply diagnostics: 0 error/.test(result(1)) && read('shop/money/sum.go').startsWith('package money') && read('shop/money/sum.go').includes('func Sum(') && !read('shop/money/money.go').includes('func Sum('), result(1).slice(0, 1200))
    refused('older gopls: a move into another package names the v0.25 requirement', a, 2, /needs gopls v0\.25 or newer/)
    refused('older gopls: a move into an existing file names the v0.25 requirement', a, 3, /needs gopls v0\.25 or newer/)
    refused('older gopls: a move across the _test.go boundary names the v0.25 requirement', a, 4, /needs gopls v0\.25 or newer/)
  } else {
    check('Go: a cross-package move previews without writing, with a plan', /Preview only/.test(result(0)) && /plan: lsp-/.test(result(0)) && sameTree(first, a.trees[1]), `${result(0).slice(0, 800)} | changed: ${treeChange(first, a.trees[1])}`)
    check('Go: Shout moves to a new package; qualified, named-import, test and consumer callers are rewritten, unused imports go', /Post-apply diagnostics: 0 error/.test(result(1)) && read('shop/words/words.go').includes('func Shout(') && !read('shop/money/money.go').includes('func Shout(') && read('shop/report/report.go').includes('words.Shout(') && read('shop/report/report.go').includes('m.Receipt(') && read('shop/money/money_test.go').includes('words.Shout(') && read('shop/money/example_test.go').includes('words.Shout(') && !read('shop/money/example_test.go').includes('"example.com/shop/money"') && read('storefront/main.go').includes('words.Shout("open")'), result(1).slice(0, 1200))
    check('Go: Label moves into an existing package and reuses its existing import name', /Post-apply diagnostics: 0 error/.test(result(3)) && read('shop/text/label.go').includes('func Label(') && read('shop/report/titles.go').includes('t.Label(s)') && !read('shop/report/titles.go').includes('m.Label'), result(3).slice(0, 1200))
    check('Go: a same-package move to a new file still works', /Post-apply diagnostics: 0 error/.test(result(5)) && read('shop/money/sum.go').startsWith('package money') && read('shop/money/sum.go').includes('func Sum(') && !read('shop/money/money.go').includes('func Sum('), result(5).slice(0, 1200))
    check('Go: a same-package move appends to an existing file', /Post-apply diagnostics: 0 error/.test(result(7)) && read('shop/money/sum.go').includes('func Receipt(') && !read('shop/money/money.go').includes('func Receipt('), result(7).slice(0, 1200))
    check('Go: a type alias moves with the type it names, and every use follows', /Post-apply diagnostics: 0 error/.test(result(9)) && read('shop/text/price.go').includes('type Price = Cents') && read('shop/text/price.go').includes('type Cents int64') && read('shop/cart/price.go').includes('text.Price') && read('shop/cart/cart.go').includes('text.Cents'), result(9).slice(0, 1200))
    refused('visibility: an unexported declaration the source still uses', a, 10, /illegal reference.*pad/)
    refused('visibility: an exported declaration that drags an unexported one', a, 11, /illegal reference.*pad/)
    refused('visibility: unexported methods leave the interface they satisfied', a, 12, /does not implement sizer \(unexported method size\)/)
    refused('aliases: a dot import of the source package', a, 13, /legacy\/legacy\.go:\d+: undefined: Shout/)
    refused('cycles: the target already imports the source', a, 14, /import cycle: the move requires source package money to import destination package labels/)
    refused('cycles: an import the moved code brings', a, 15, /import cycle not allowed/)
    refused('internal: the moved code imports an internal package the target cannot see', a, 16, /use of internal package example\.com\/internals\/money\/internal\/round not allowed/)
    refused('internal: the source cannot import an internal target', a, 17, /illegal import/)
    refused('build: a target with another platform suffix', a, 18, /different filename suffix can change the Go build/)
    refused('build: a //go:build source into an unconstrained target', a, 19, new RegExp(`go:build ${host}.*no build constraint`))
    refused(`build: a caller this platform does not build (cart_${other}.go)`, a, 20, new RegExp(`cart/cart_${other}\\.go has build constraints and still names money\\.Shout, which gopls left unchanged`))
    refused('ambiguous: one name of a multi-name var', a, 21, /could not resolve target declaration/)
    refused('ambiguous: the target package already declares the name', a, 22, /Shout is already declared in package text/)
    refused('test: a test-file target the remaining code needs', a, 23, /cannot move into test file format_test\.go/)
    refused('ambiguous: no declaration at the position', a, 24, /could not resolve target declaration|no declarations to move/)
    refused('scope: a target outside the Go workspace', a, 25, /outside the Go workspace/)
    refused('scope: a target name the go command ignores', a, 26, /does not start with _ or \./)
    check('stale: a file edited after the preview refuses the planned apply with no write', /Preview only/.test(result(27)) && /refused|changed/i.test(result(28)) && !/Post-apply/.test(result(28)) && sameTree(a.trees[28], a.trees[29]) && read('drift/money/money.go').includes('func Shout('), `${result(28).slice(0, 600)} | changed: ${treeChange(a.trees[28], a.trees[29])}`)
    check('collision: a target created after the preview refuses the planned apply with no write', /Preview only/.test(result(29)) && /refused|exists|changed/i.test(result(30)) && !/Post-apply/.test(result(30)) && sameTree(a.trees[30], a.trees[31]) && read('drift/quiet/quiet.go') === 'package quiet\n' && read('drift/money/money.go').includes('func Whisper('), `${result(30).slice(0, 600)} | changed: ${treeChange(a.trees[30], a.trees[31])}`)
  }
  if (process.platform === 'win32') check('a model-selected command action still needs the read-only sandbox, as at base', /write confinement unavailable/.test(result(boundary)) && sameTree(a.trees[boundary], a.trees[boundary + 1]), `${result(boundary).slice(0, 600)} | changed: ${treeChange(a.trees[boundary], a.trees[boundary + 1])}`)
  else check('a confined command action may propose a new file, but only a move can create it', result(boundary).includes("resource operation 'create' not supported") && sameTree(a.trees[boundary], a.trees[boundary + 1]), result(boundary).slice(0, 600))
  check('no private copy or index is left behind', !readdirSync(a.temp).some(name => name.startsWith('go-move-') || name.startsWith('gopls-index-')), readdirSync(a.temp).join(', '))
  for (const [module, label] of [['shop', 'the moved module'], ['storefront', 'the consumer module']] as const) {
    for (const args of [['build', './...'], ['vet', './...'], ['test', './...']]) {
      const run = goRun(p(module), args)
      check(`go ${args.join(' ')} passes in ${label} after the moves`, run.ok, run.output.slice(0, 1200))
    }
  }
  const consumer = goRun(p('storefront'), ['run', '.'])
  check('the consumer module runs against the moved API', consumer.ok && consumer.output === 'OPEN! $19.99 hello from extlib', consumer.output)
  for (const module of ['visibility', 'dots', 'cycles', 'internals', 'builds', 'ambiguous']) {
    const run = goRun(p(module), ['vet', './...'])
    check(`${module}: untouched by its refusals and still builds`, run.ok, run.output.slice(0, 800))
  }

  const plain = { 'go.mod': 'module example.com/plain\n\ngo 1.22\n', 'a/a.go': 'package a\n\nimport "strings"\n\n// Shout upper-cases s.\nfunc Shout(s string) string { return strings.ToUpper(s) }\n', 'b/b.go': 'package b\n\n// Noop does nothing.\nfunc Noop() {}\n' }
  const single = (label: string, cwd: string, extra: Record<string, string> = {}, temp?: string) => session(label, cwd, [{ call: move(join(cwd, 'a', 'a.go'), 'func Shout', join(cwd, 'b', 'shout.go'), { apply: true }) }], extra, temp)

  const linked = join(scratch, 'linked', 'project')
  place(linked, plain)
  place(join(scratch, 'linked', 'shared'), { 'shared.go': 'package shared\n' })
  symlinkSync(join(scratch, 'linked', 'shared'), join(linked, 'a', 'shared'), process.platform === 'win32' ? 'junction' : 'dir')
  refused('links: a linked package folder inside the workspace refuses the copy', await single('linked', linked), 0, /is a link; a Go move is planned on a link-free copy/)

  const packaged = join(scratch, 'packaged', 'project')
  place(packaged, plain)
  place(join(scratch, 'packaged', 'packages'), { 'left-pad/index.js': 'module.exports = s => s\n' })
  symlinkSync(join(scratch, 'packaged', 'packages'), join(packaged, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const linkedPackages = await session('packaged', packaged, moveSteps(join(packaged, 'a', 'a.go'), 'func Shout', join(packaged, 'a', 'shout.go')))
  check('links: a linked node_modules folder is left out of the copy and the move applies', sameTree(linkedPackages.trees[0], linkedPackages.trees[1]) && /Preview only/.test(linkedPackages.results[0] ?? '') && /Post-apply diagnostics: 0 error/.test(linkedPackages.results[1] ?? '') && readFileSync(join(packaged, 'a', 'shout.go'), 'utf8').includes('func Shout(') && goRun(packaged, ['vet', './...']).ok, (linkedPackages.results[1] ?? '').slice(0, 800))

  const unclaimed = join(scratch, 'unclaimed', 'folder')
  place(join(unclaimed, 'mod'), plain)
  const loose = await session('unclaimed', unclaimed, [{ call: move(join(unclaimed, 'mod', 'a', 'a.go'), 'func Shout', join(unclaimed, 'mod', 'b', 'shout.go'), { apply: true }) }])
  check('unclaimed: with no go.mod or go.work in the working folder no server claims the file, and nothing is written', /No language server claims .*a\.go/.test(loose.results[0] ?? '') && sameTree(loose.trees[0], loose.trees[1]), `${(loose.results[0] ?? '').slice(0, 600)} | changed: ${treeChange(loose.trees[0], loose.trees[1])}`)

  const guarded = join(scratch, 'denied', 'project')
  place(guarded, plain)
  place(join(scratch, 'denied', 'home'), { 'settings.json': JSON.stringify({ guardrails: { deny: ['Read(./b/b.go)'] } }) })
  refused('permission: a Read deny rule on a module file refuses the copy and names the file', await single('denied', guarded), 0, /needs permission to read .*b[\\/]b\.go/)

  const forbidden = join(scratch, 'forbidden', 'project')
  place(forbidden, plain)
  place(join(scratch, 'forbidden', 'home'), { 'settings.json': JSON.stringify({ guardrails: { deny: ['LspMoveSymbol'] } }) })
  const deniedMove = await single('forbidden', forbidden)
  console.log(`[INFO] forbidden: ${(deniedMove.results[0] ?? '').slice(0, 300).replaceAll('\n', ' ')}`)
  check('permission: a deny rule on LspMoveSymbol stops the move before any copy, and nothing is written', /deni|not available|no such tool|unknown tool/i.test(deniedMove.results[0] ?? '') && !/Preview only|Post-apply/.test(deniedMove.results[0] ?? '') && sameTree(deniedMove.trees[0], deniedMove.trees[1]) && !readdirSync(deniedMove.temp).some(name => name.startsWith('go-move-') || name.startsWith('gopls-index-')), `${(deniedMove.results[0] ?? '').slice(0, 600)} | changed: ${treeChange(deniedMove.trees[0], deniedMove.trees[1])}`)

  const piled = join(scratch, 'piled', 'project')
  place(piled, plain)
  place(join(piled, 'pile'), { 'go.mod': 'module example.com/pile\n\ngo 1.22\n' })
  for (let n = 0; n <= 10_000; n++) writeFileSync(join(piled, 'pile', `p${n}.go`), '//go:build ignore\n\npackage pile\n')
  refused('bound: more than 10000 Go and module files refuses the copy and names the bound', await single('piled', piled), 0, /more than 10000 Go and module files/)

  if (process.platform === 'win32') {
    const longRoot = join(scratch, 'long', 'project')
    const temp = join(scratch, 'long', 'temporary-folder-whose-name-is-long-enough-to-matter')
    const budget = 259 - longRoot.length - 1 - 'deep.go'.length - 1
    const folders: string[] = []
    while (folders.join('\\').length + 12 <= budget) folders.push('d'.repeat(10))
    place(longRoot, { ...plain, [`a/${folders.join('/')}/deep.go`]: 'package deep\n' })
    const deep = join(longRoot, 'a', ...folders, 'deep.go')
    const copy = join(temp, 'go-move-XXXXXX', 'workspace', relative(longRoot, deep))
    check('long path: the real file stays under the old limit while its copy would not', deep.length < 260 && copy.length >= 260, `${deep.length} / ${copy.length}`)
    refused('long path: a private copy past the Windows path limit refuses before copying', await single('long', longRoot, {}, temp), 0, /Windows paths stop at 259 characters/)
  }

  const replaced = join(scratch, 'replaced', 'app')
  place(replaced, { ...plain, 'go.mod': `module example.com/plain\n\ngo 1.22\n\nrequire example.com/extlib v0.0.0\n\nreplace example.com/extlib => ${JSON.stringify(join(scratch, 'replaced', 'extlib'))}\n` })
  place(join(scratch, 'replaced', 'extlib'), extlib)
  refused('replace: an absolute replace path outside the workspace refuses the copy', await single('replaced', replaced), 0, /points to .*extlib, outside the workspace/)

  const parity = join(scratch, 'parity', 'project')
  place(parity, plain)
  const record = join(scratch, 'parity', 'starts.txt')
  const fake = join(scratch, 'parity', process.platform === 'win32' ? 'gopls.cmd' : 'gopls')
  writeFileSync(fake, process.platform === 'win32' ? `@echo %CD%>>"${record}"\r\n@exit /b 1\r\n` : `#!/bin/sh\npwd >> '${record}'\nexit 1\n`, { mode: 0o755 })
  const denied = await session('parity', parity, [{ call: move(join(parity, 'a', 'a.go'), 'func Shout', join(parity, 'b', 'shout.go'), { apply: true }) }, { call: move(join(parity, 'a', 'a.go'), 'func Shout', join(parity, 'b', 'shout.go'), { apply: true }) }], { MERCURY_LSP_SERVERS: JSON.stringify({ 'go-unstartable': { command: fake, extensionToLanguage: { '.go': 'go' } } }) })
  const starts = existsSync(record) ? readFileSync(record, 'utf8').split(/\r?\n/).filter(Boolean) : []
  const sameFolder = (left: string, right: string): boolean => {
    try {
      const [a, b] = [realpathSync.native(left), realpathSync.native(right)]
      return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
    } catch {
      return false
    }
  }
  check('parity: when the live server cannot start, the move is refused, no worker starts and nothing is written', denied.results.every(text => !/Preview only|Post-apply/.test(text)) && starts.length > 0 && starts.every(line => sameFolder(line, parity)) && sameTree(denied.trees[0], denied.trees[2]) && !readdirSync(denied.temp).some(name => name.startsWith('go-move-')), `${denied.results.join(' | ').slice(0, 800)} | starts: ${starts.join(', ')} | changed: ${treeChange(denied.trees[0], denied.trees[2])} | temp: ${readdirSync(denied.temp).join(', ')}`)
} finally {
  server.closeAllConnections()
  await new Promise<void>(done => server.close(() => done()))
  removeScratch(scratch)
}
console.log(`prove-slow-go-move: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
