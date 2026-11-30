#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = realpathSync(join(import.meta.dir, '..', '..'))
process.chdir(ROOT)
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const FIXTURE = join(import.meta.dir, 'parser-corpus-parity.json')
const RECORD = process.argv.includes('--record')

type Entry = {
  from: string
  command: string
  tree: string
  walk: unknown
  semantics: unknown
  abort: unknown
  string: unknown
  raw: unknown
}
type Fixture = {
  grammar: string
  nodeTypeIds: Record<string, number>
  emptySemantics: unknown
  entries: Entry[]
}
type TreeNode = { type: string; text: string; startIndex: number; endIndex: number; children: TreeNode[] }
type GrammarNode = {
  type: string
  text: string
  startIndex: number
  endIndex: number
  children: (GrammarNode | null)[]
}

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(72) + '\n' + t)
const hash16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

console.log('============================================================')
console.log(' Bash parser — corpus parity (the tree and the verdict)')
console.log('============================================================')

const ast = await import('../../src/platform/shell/bash/ast.ts')
const parser = await import('../../src/platform/shell/bash/parser.ts')

const grammarDir = join(ROOT, 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm')
const grammarWasm = join(grammarDir, 'tree-sitter-bash.wasm')
const grammarModule = (await import(join(grammarDir, 'tree-sitter.js'))) as {
  Parser: {
    init(options: { locateFile: (file: string) => string }): Promise<void>
    new (): { setLanguage(language: unknown): void; parse(text: string): { rootNode: GrammarNode } | null }
  }
  Language: { load(path: string): Promise<unknown> }
}
await grammarModule.Parser.init({ locateFile: (file: string) => join(grammarDir, file) })
const bash = new grammarModule.Parser()
bash.setLanguage(await grammarModule.Language.load(grammarWasm))
const grammarId = hash16(readFileSync(grammarWasm).toString('base64'))

function toTree(node: GrammarNode): TreeNode {
  const children: TreeNode[] = []
  for (const child of node.children) if (child) children.push(toTree(child))
  return { type: node.type, text: node.text, startIndex: node.startIndex, endIndex: node.endIndex, children }
}

function treeOf(command: string): TreeNode | null {
  const parsed = bash.parse(command)
  return parsed ? toTree(parsed.rootNode) : null
}

async function settle(from: string, command: string): Promise<Entry> {
  const tree = treeOf(command)
  const walk = tree ? ast.parseForSecurityFromAst(command, tree) : { kind: 'no-tree' }
  const semantics = walk.kind === 'simple' ? ast.checkSemantics(walk.commands) : null
  return {
    from,
    command,
    tree: tree ? hash16(JSON.stringify(tree)) : 'none',
    walk,
    semantics,
    abort: ast.parseForSecurityFromAst(command, parser.PARSE_ABORTED),
    string: await ast.parseForSecurity(command),
    raw: await parser.parseCommandRaw(command),
  }
}

const bindingRepins = new Map<string, { walk: unknown; semantics: unknown; string: unknown; abort?: unknown }>()
function pinWalk(command: string, walk: unknown, semantics: unknown): void {
  bindingRepins.set(command, { walk, semantics, string: walk })
}
const hashedRepins = new Map<string, { walk: unknown; semantics: unknown; string: unknown; abort: unknown }>()
function pinWalkByHash(commandHash: string, walk: unknown, semantics: unknown, abort: unknown): void {
  hashedRepins.set(commandHash, { walk, semantics, string: walk, abort })
}
function simple(...commands: Array<[string[], string]>): unknown {
  return { kind: 'simple', commands: commands.map(([argv, text]) => ({ argv, envVars: [], redirects: [], text })) }
}
function refusal(reason: string, nodeType: string): unknown {
  return { kind: 'too-complex', reason, nodeType }
}
pinWalk('(cd /tmp; ls)', simple([['cd', '/tmp'], 'cd /tmp'], [['ls'], 'ls']), { ok: true })
pinWalk('(a & b)', refusal('the background operator & starts work outside the foreground command; run it in the foreground, or approve', '&'), null)
for (const command of ['x=1; while read x; do :; done', 'x=lit; if read x; then :; fi']) {
  pinWalk(command, simple([['read', 'x'], 'read x'], [[':'], ':']), { ok: true })
}
for (const command of ['local x=1', 'local -i n=1', 'readonly R=1', 'readonly x[1]=2']) {
  const name = command.split(' ')[0]!
  pinWalk(command, refusal(`${name} changes whether later variable assignments take effect; use a plain assignment in this command, or approve`, 'declaration_command'), null)
}
for (const command of ['typeset -r x', 'declare -r x=1']) {
  pinWalk(command, refusal('declaration flag "-r" can change or prevent assignment; use a plain assignment, or approve', 'declaration_command'), null)
}
pinWalk('export FOO+=bar; echo "$FOO"', refusal('Bash needs approval for this variable-only argument because its value is unknown. Use its literal path or value.', 'string'), null)
pinWalk('alias x=ls', simple([['alias', 'x=ls'], 'alias x=ls']), { ok: false, reason: 'alias can define a name that later commands run' })
function globbed(argv: string[], text: string): unknown {
  return { argv, envVars: [], redirects: [], text, globOperand: true }
}
function plain(argv: string[], text: string): unknown {
  return { argv, envVars: [], redirects: [], text }
}
function stages(...commands: unknown[]): unknown {
  return { kind: 'simple', commands }
}
const readAborted = refusal('the shell parser did not finish reading this command; split it into simpler commands, or approve', 'PARSE_ABORT')
function pinRead(command: string, walk: unknown): void {
  bindingRepins.set(command, { walk, semantics: { ok: true }, string: walk, abort: readAborted })
}
pinRead('echo ~[x]', stages(globbed(['echo', '~[x]'], 'echo ~[x]')))
pinRead('=ls', stages(plain(['=ls'], '=ls')))
pinRead('echo =foo', stages(plain(['echo', '=foo'], 'echo =foo')))
for (const command of ['zmodload zsh/system', 'emulate sh', 'zf_rm x', 'sysopen', 'zpty']) {
  pinWalk(command, stages(plain(command.split(' '), command)), { ok: true })
}
for (const command of ['rm *', 'npm *', 'npm run *', 'npm *build', 'npm * *', 'bash *', 'git *', 'git push *', 'rm -rf *', 'du -sh *']) {
  pinWalk(command, stages(globbed(command.split(' '), command)), { ok: true })
}
pinWalk('cat src/*.js | wc -l', stages(globbed(['cat', 'src/*.js'], 'cat src/*.js'), plain(['wc', '-l'], 'wc -l')), { ok: true })
pinWalk('ls /tmp/a/*.txt | head -1', stages(globbed(['ls', '/tmp/a/*.txt'], 'ls /tmp/a/*.txt'), plain(['head', '-1'], 'head -1')), { ok: true })
pinWalk('ls "/tmp/a b/"*.txt | head -1', stages(globbed(['ls', '/tmp/a b/*.txt'], 'ls "/tmp/a b/"*.txt'), plain(['head', '-1'], 'head -1')), { ok: true })
pinWalk('grep -rn "x" src/ --include=*.ts | wc -l', stages(globbed(['grep', '-rn', 'x', 'src/', '--include=*.ts'], 'grep -rn "x" src/ --include=*.ts'), plain(['wc', '-l'], 'wc -l')), { ok: true })
pinWalk(
  'cp "/t/a b&c/"*.m4a "/t/out/" && find "/t/out" -name \'*.m4a\' | wc -l',
  stages(globbed(['cp', '/t/a b&c/*.m4a', '/t/out/'], 'cp "/t/a b&c/"*.m4a "/t/out/"'), plain(['find', '/t/out', '-name', '*.m4a'], 'find "/t/out" -name \'*.m4a\''), plain(['wc', '-l'], 'wc -l')),
  { ok: true },
)
pinWalk('printf -va[0] x', stages(globbed(['printf', '-va[0]', 'x'], 'printf -va[0] x')), { ok: false, reason: 'printf -v with a bracketed name evaluates array subscripts, which can execute code' })
pinWalk('for i in 1 2 3 4 5; do echo $i; sleep 1; done', simple([["echo","1"], 'echo 1'], [["sleep","1"], 'sleep 1'], [["echo","2"], 'echo 2'], [["sleep","1"], 'sleep 1'], [["echo","3"], 'echo 3'], [["sleep","1"], 'sleep 1'], [["echo","4"], 'echo 4'], [["sleep","1"], 'sleep 1'], [["echo","5"], 'echo 5'], [["sleep","1"], 'sleep 1']), { ok: true })
pinWalk('for f in index.html styles.css quiz.js score.js questions.json; do printf \'%-16s\' "$f"; curl -sS -o /dev/null -D - "http://127.0.0.1:8765/$f" | awk \'NR==1{status=$2} tolower($1)=="content-type:"{ct=$2" "$3} END{print status, ct}\'; done', simple([["printf","%-16s","index.html"], 'printf %-16s index.html'], [["curl","-sS","-o","/dev/null","-D","-","http://127.0.0.1:8765/index.html"], 'curl -sS -o /dev/null -D - http://127.0.0.1:8765/index.html'], [["awk","NR==1{status=$2} tolower($1)==\"content-type:\"{ct=$2\" \"$3} END{print status, ct}"], 'awk \'NR==1{status=$2} tolower($1)=="content-type:"{ct=$2" "$3} END{print status, ct}\''], [["printf","%-16s","styles.css"], 'printf %-16s styles.css'], [["curl","-sS","-o","/dev/null","-D","-","http://127.0.0.1:8765/styles.css"], 'curl -sS -o /dev/null -D - http://127.0.0.1:8765/styles.css'], [["awk","NR==1{status=$2} tolower($1)==\"content-type:\"{ct=$2\" \"$3} END{print status, ct}"], 'awk \'NR==1{status=$2} tolower($1)=="content-type:"{ct=$2" "$3} END{print status, ct}\''], [["printf","%-16s","quiz.js"], 'printf %-16s quiz.js'], [["curl","-sS","-o","/dev/null","-D","-","http://127.0.0.1:8765/quiz.js"], 'curl -sS -o /dev/null -D - http://127.0.0.1:8765/quiz.js'], [["awk","NR==1{status=$2} tolower($1)==\"content-type:\"{ct=$2\" \"$3} END{print status, ct}"], 'awk \'NR==1{status=$2} tolower($1)=="content-type:"{ct=$2" "$3} END{print status, ct}\''], [["printf","%-16s","score.js"], 'printf %-16s score.js'], [["curl","-sS","-o","/dev/null","-D","-","http://127.0.0.1:8765/score.js"], 'curl -sS -o /dev/null -D - http://127.0.0.1:8765/score.js'], [["awk","NR==1{status=$2} tolower($1)==\"content-type:\"{ct=$2\" \"$3} END{print status, ct}"], 'awk \'NR==1{status=$2} tolower($1)=="content-type:"{ct=$2" "$3} END{print status, ct}\''], [["printf","%-16s","questions.json"], 'printf %-16s questions.json'], [["curl","-sS","-o","/dev/null","-D","-","http://127.0.0.1:8765/questions.json"], 'curl -sS -o /dev/null -D - http://127.0.0.1:8765/questions.json'], [["awk","NR==1{status=$2} tolower($1)==\"content-type:\"{ct=$2\" \"$3} END{print status, ct}"], 'awk \'NR==1{status=$2} tolower($1)=="content-type:"{ct=$2" "$3} END{print status, ct}\'']), { ok: true })
pinWalk('S=/private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site && mkdir -p "$S" && cp index.html quiz.js score.js styles.css "$S"/ && ls -1 "$S"', simple([["mkdir","-p","/private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site"], 'mkdir -p /private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site'], [["cp","index.html","quiz.js","score.js","styles.css","/private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site/"], 'cp index.html quiz.js score.js styles.css /private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site/'], [["ls","-1","/private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site"], 'ls -1 /private/tmp/mercury-501/-private-tmp-mw-lead29-drives-switch-sonnet55-to-k3-project/6411e36f-9b82-44ba-99a0-4526b3ecf3de/scratchpad/errpath-site']), { ok: true })
pinWalk('x=1 || echo $x', simple([["echo","1"], 'echo 1']), { ok: true })
pinWalk('for f in a b; do echo $f; done', simple([["echo","a"], 'echo a'], [["echo","b"], 'echo b']), { ok: true })
pinWalk('for f in a b; do echo "$f"; done', simple([["echo","a"], 'echo a'], [["echo","b"], 'echo b']), { ok: true })
pinWalk('for f in a\ndo\necho "$f"\ndone', simple([["echo","a"], 'echo a']), { ok: true })
pinWalk('for f in *.txt; do cat "$f"; done', stages(globbed(['cat', '*.txt'], "cat '*.txt'")), { ok: true })
const parseAbort = refusal('the shell parser did not finish reading this command; split it into simpler commands, or approve', 'PARSE_ABORT')
function heredocWrite(target: string, ...rest: Array<[string[], string]>): unknown {
  return { kind: 'simple', commands: [{ argv: ['cat'], envVars: [], redirects: [{ op: '>', target }], text: 'cat' }, ...rest.map(([argv, text]) => ({ argv, envVars: [], redirects: [], text }))] }
}
pinWalkByHash('22324e863b644c32', heredocWrite('/private/tmp/mw/lead29/drives/grok43/project/questions.json'), { ok: true }, parseAbort)
const questionsCheck = 'const q=JSON.parse(require("fs").readFileSync("questions.json","utf8"));console.log(q.length,q.every(x=>x.answers.length==4&&x.answers.filter(a=>a.correct).length==1),q.map(x=>x.answers.findIndex(a=>a.correct)).join(","))'
pinWalkByHash('e060ab4c86995292', heredocWrite('questions.json', [['node', '-e', questionsCheck], `node -e '${questionsCheck}'`]), { ok: true }, parseAbort)

function nodeTypeTable(entries: Entry[]): Record<string, number> {
  const names = new Set<string>(['', 'ERROR', 'PARSE_ABORT', 'command', 'program'])
  for (const entry of entries) {
    const verdict = entry.walk as { nodeType?: string }
    if (typeof verdict.nodeType === 'string') names.add(verdict.nodeType)
  }
  const table: Record<string, number> = { undefined: ast.nodeTypeId(undefined) }
  for (const name of [...names].sort()) table[name] = ast.nodeTypeId(name)
  return table
}

if (!existsSync(FIXTURE)) {
  check('the corpus fixture exists beside the proof (record it once from the base with --record)', false, FIXTURE + ' — record it with: bun run scripts/bash/prove-parser-corpus-parity.ts --record')
} else {
  const recorded = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture
  const current: Entry[] = []
  for (const entry of recorded.entries) current.push(await settle(entry.from, entry.command))
  const fixture: Fixture = {
    grammar: grammarId,
    nodeTypeIds: nodeTypeTable(current),
    emptySemantics: ast.checkSemantics([]),
    entries: current,
  }

  if (RECORD) {
    const lines = fixture.entries.map(entry => '  ' + JSON.stringify(entry))
    const head = JSON.stringify({ grammar: fixture.grammar, nodeTypeIds: fixture.nodeTypeIds, emptySemantics: fixture.emptySemantics }).slice(1, -1)
    writeFileSync(FIXTURE, `{${head},\n "entries": [\n${lines.join(',\n')}\n ]\n}\n`)
    console.log(`\n  [RECORDED] ${fixture.entries.length} commands → ${FIXTURE}`)
  } else {
    section(`(1) the grammar and the id table (${Object.keys(recorded.nodeTypeIds).length} node kinds)`)
    check('the grammar that builds the trees is the recorded one', recorded.grammar === grammarId, `${recorded.grammar} vs ${grammarId} — node_modules/@vscode/tree-sitter-wasm changed; restore the pinned version, or re-record scripts/bash/parser-corpus-parity.json with --record after review`)
    const recordedKindsNow = Object.fromEntries(Object.keys(recorded.nodeTypeIds).map(name => [name, ast.nodeTypeId(name === 'undefined' ? undefined : name)]))
    check('nodeTypeId gives the recorded id for every recorded kind', same(recorded.nodeTypeIds, recordedKindsNow), JSON.stringify(recordedKindsNow) + ' — nodeTypeId in src/platform/shell/bash/ast.ts must keep the id of every recorded node kind; append new kinds, never renumber')
    check('each binding re-pin names an existing corpus command', [...bindingRepins.keys()].every(command => recorded.entries.some(entry => entry.command === command)) && [...hashedRepins.keys()].every(commandHash => recorded.entries.some(entry => hash16(entry.command) === commandHash)), 'a bindingRepins or hashedRepins pin in this file names a command that is not in scripts/bash/parser-corpus-parity.json; fix or remove the pin')
    check('checkSemantics over no commands is the recorded verdict', same(recorded.emptySemantics, fixture.emptySemantics), JSON.stringify(fixture.emptySemantics) + ' — checkSemantics in src/platform/shell/bash/ast.ts must keep its verdict for an empty command list')

    section(`(2) the corpus — ${recorded.entries.length} commands, trees unchanged; verdicts exact with reviewed binding fixes`)
    const fields: (keyof Entry)[] = ['tree', 'walk', 'semantics', 'abort', 'string', 'raw']
    const moved: string[] = []
    const perSource = new Map<string, number>()
    const kinds = new Map<string, number>()
    for (let i = 0; i < recorded.entries.length; i++) {
      const stored = recorded.entries[i] as Entry
      const want = { ...stored, ...bindingRepins.get(stored.command), ...hashedRepins.get(hash16(stored.command)) }
      const got = current[i] as Entry
      perSource.set(want.from, (perSource.get(want.from) ?? 0) + 1)
      const kind = (want.walk as { kind: string }).kind
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
      for (const field of fields) {
        if (!same(want[field], got[field])) {
          moved.push(`${JSON.stringify(want.command.slice(0, 60))} ${field}: got ${JSON.stringify(got[field])} want ${JSON.stringify(want[field])}`)
        }
      }
    }
    for (const [from, count] of [...perSource.entries()].sort()) console.log(`    ${from}: ${count}`)
    for (const [kind, count] of [...kinds.entries()].sort()) console.log(`    walk verdict ${kind}: ${count}`)
    check(`every command's tree hash, walk verdict, semantic verdict, abort verdict, string-road verdict and raw parse match their exact pins (${recorded.entries.length} commands; ${bindingRepins.size} binding fixes)`, moved.length === 0, `${moved.length} moved; first: ${moved[0] ?? ''} — the verdict from src/platform/shell/bash/ast.ts or parser.ts changed; fix it there, or add a reviewed pin (pinWalk, pinRead, pinWalkByHash) in this file`)
    for (const line of moved.slice(0, 12)) console.log(`      ${line}`)
    check('the corpus reaches every walk verdict kind', kinds.has('simple') && kinds.has('too-complex'), [...kinds.keys()].join(',') + ' — parseForSecurityFromAst in src/platform/shell/bash/ast.ts must still return both simple and too-complex verdicts across the corpus')
    check('the corpus holds at least one command refused by each pre-check and the abort road', recorded.entries.some(e => (e.abort as { nodeType?: string }).nodeType === 'PARSE_ABORT') && recorded.entries.filter(e => (e.abort as { nodeType?: string }).nodeType === undefined).length >= 6, 'parseForSecurityFromAst in src/platform/shell/bash/ast.ts must abort with PARSE_ABORT on a PARSE_ABORTED tree, and at least six corpus commands must not abort; compare against scripts/bash/parser-corpus-parity.json')
  }
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(RECORD ? ' ✅ CORPUS RECORDED' : ` ✅ PARSER CORPUS PARITY GREEN (${checks} checks)`)
  process.exit(0)
}
console.log(` ❌ ${failures} PARSER CORPUS PARITY FAILURE(S)`)
process.exit(1)
