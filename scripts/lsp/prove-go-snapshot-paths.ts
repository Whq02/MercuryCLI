#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { GoSnapshot } from '../../src/integrations/lsp/goSnapshot.ts'

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const place = (dir: string, files: Record<string, string>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}
const library = (name: string) => ({ 'go.mod': `module example.com/${name}\n\ngo 1.22\n`, [`${name}.go`]: `package ${name}\n\n// Name names the library.\nconst Name = "${name}"\n` })
const main = 'package main\n\nimport (\n\t"fmt"\n\n\t"example.com/abs"\n\t"example.com/lib"\n\t"example.com/quoted"\n\t"example.com/tools"\n)\n\nfunc main() { fmt.Println(abs.Name, lib.Name, quoted.Name, tools.Name) }\n'
const go = Bun.which('go')
const build = (cwd: string, env: Record<string, string>): { ok: boolean; output: string } => {
  const run = spawnSync(go!, ['build', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '.'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...process.env, ...env, GOPROXY: 'off', GOFLAGS: '' } })
  return { ok: run.status === 0, output: `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() }
}
const leftovers = () => readdirSync(tmpdir()).filter(name => name.startsWith('go-move-')).length

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'go-snapshot-paths-')))
try {
  if (!go) console.log('[INFO] Go is not installed: the copies are checked as text only')
  const app = join(scratch, 'module', 'app')
  const quotedTarget = join(app, 'third_party', 'quoted')
  const absTarget = join(app, 'third_party', 'abs')
  const moduleFile = [
    'module example.com/app', '', 'go 1.22', '',
    'require (', '\texample.com/abs v0.0.0', '\texample.com/lib v0.0.0', '\texample.com/quoted v0.0.0', '\texample.com/tools v0.0.0', ')', '',
    'replace (',
    '\texample.com/lib v0.0.0 => "./third_party/with space/lib" // quoted, with a space and a version on the left',
    '\texample.com/tools => ./third_party/tools // a trailing comment',
    `\texample.com/quoted => ${JSON.stringify(quotedTarget)}`,
    '\texample.com/remote => example.com/elsewhere v1.0.0',
    ')', '',
    `replace example.com/abs v0.0.0 => ${absTarget} // unquoted and absolute`, '',
  ].join('\n')
  place(app, { 'go.mod': moduleFile, 'main.go': main })
  for (const [folder, name] of [['third_party/with space/lib', 'lib'], ['third_party/tools', 'tools'], ['third_party/quoted', 'quoted'], ['third_party/abs', 'abs']]) place(join(app, folder!), library(name!))
  const before = leftovers()
  const copied = await GoSnapshot.copy({ path: join(app, 'main.go'), text: main }, () => undefined, 'off')
  try {
    const text = readFileSync(join(copied.root, 'go.mod'), 'utf8')
    check('go.mod: relative paths, quoted or not, with a version on the left or a trailing comment, stay as written', text.includes('\texample.com/lib v0.0.0 => "./third_party/with space/lib" // quoted, with a space and a version on the left\n') && text.includes('\texample.com/tools => ./third_party/tools // a trailing comment\n'), text)
    check('go.mod: a quoted absolute path in a replace block points into the private copy', text.includes(`\texample.com/quoted => ${JSON.stringify(join(copied.root, 'third_party', 'quoted'))}\n`) && !text.includes(JSON.stringify(quotedTarget)), text)
    check('go.mod: an unquoted absolute path keeps its version on the left and its comment and points into the private copy', text.includes(`replace example.com/abs v0.0.0 => ${JSON.stringify(join(copied.root, 'third_party', 'abs'))} // unquoted and absolute\n`) && !text.includes(absTarget), text)
    check('go.mod: a module replacement that names no path is left alone', text.includes('\texample.com/remote => example.com/elsewhere v1.0.0\n'), text)
    check('module mode: the copy runs without a workspace file and without the module proxy', copied.env.GOWORK === 'off' && copied.env.GOPROXY === 'off', JSON.stringify(copied.env))
    if (go) {
      const run = build(copied.root, { GOWORK: copied.env.GOWORK! })
      check('module mode: the copied module builds against its copied replacements', run.ok, run.output.slice(0, 800))
    }
  } finally { await copied.dispose() }

  const work = join(scratch, 'work')
  const workFile = ['go 1.22', '', 'use (', '\t./app // the application', '\t"./with space/lib"', '\t./tools', `\t${JSON.stringify(join(work, 'quoted'))}`, ')', '', `use ${join(work, 'abs')}`, ''].join('\n')
  place(work, { 'go.work': workFile, 'app/go.mod': 'module example.com/app\n\ngo 1.22\n', 'app/main.go': main })
  for (const [folder, name] of [['with space/lib', 'lib'], ['tools', 'tools'], ['quoted', 'quoted'], ['abs', 'abs']]) place(join(work, folder!), library(name!))
  const workspace = await GoSnapshot.copy({ path: join(work, 'app', 'main.go'), text: main }, () => undefined, undefined)
  try {
    const text = readFileSync(join(workspace.root, 'go.work'), 'utf8')
    check('go.work: relative use paths, quoted or not, with or without a comment, stay as written', text.includes('\t./app // the application\n') && text.includes('\t"./with space/lib"\n') && text.includes('\t./tools\n'), text)
    check('go.work: quoted and unquoted absolute use paths point into the private copy', text.includes(`\t${JSON.stringify(join(workspace.root, 'quoted'))}\n`) && text.includes(`use ${JSON.stringify(join(workspace.root, 'abs'))}\n`) && !text.includes(join(work, 'abs')), text)
    check('workspace mode: GOWORK names the copied go.work', workspace.env.GOWORK === join(workspace.root, 'go.work'), JSON.stringify(workspace.env))
    if (go) {
      const run = build(join(workspace.root, 'app'), { GOWORK: workspace.env.GOWORK! })
      check('workspace mode: the copied workspace builds from its copied modules', run.ok, run.output.slice(0, 800))
    }
  } finally { await workspace.dispose() }

  for (const [label, files, words] of [
    ['a relative replace that leaves the module', { 'go.mod': 'module example.com/out\n\ngo 1.22\n\nreplace example.com/x => ../outside // escapes\n' }, /points to \.\.\/outside, outside the workspace/],
    ['an absolute replace that leaves the module', { 'go.mod': `module example.com/out\n\ngo 1.22\n\nreplace (\n\texample.com/x v1.0.0 => ${JSON.stringify(join(scratch, 'elsewhere'))}\n)\n` }, /outside the workspace/],
  ] as const) {
    const root = join(scratch, 'refused', label.replaceAll(' ', '-'))
    place(root, { ...files, 'main.go': 'package main\n\nfunc main() {}\n' })
    const error = await GoSnapshot.copy({ path: join(root, 'main.go'), text: 'package main\n\nfunc main() {}\n' }, () => undefined, 'off').then(snapshot => snapshot.dispose().then(() => ''), (failure: Error) => failure.message)
    check(`refused: ${label}, with no private copy left`, words.test(error) && leftovers() === before, `${error} | go-move folders: ${leftovers()}`)
  }
  const outsideWork = join(scratch, 'outside-work')
  place(outsideWork, { 'go.work': 'go 1.22\n\nuse (\n\t./app\n\t../shared // outside\n)\n', 'app/go.mod': 'module example.com/app\n\ngo 1.22\n', 'app/main.go': 'package main\n\nfunc main() {}\n' })
  const workError = await GoSnapshot.copy({ path: join(outsideWork, 'app', 'main.go'), text: 'package main\n\nfunc main() {}\n' }, () => undefined, undefined).then(snapshot => snapshot.dispose().then(() => ''), (failure: Error) => failure.message)
  check('refused: a go.work use path outside the workspace, with no private copy left', /points to \.\.\/shared, outside the workspace/.test(workError) && leftovers() === before, `${workError} | go-move folders: ${leftovers()}`)
} finally {
  removeScratch(scratch)
}
console.log(`prove-go-snapshot-paths: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
