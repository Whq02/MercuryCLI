import { existsSync, linkSync, lstatSync, mkdirSync, promises, readFileSync, rename, renameSync, rm, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const [receipt, world] = process.argv.slice(2)
const guard = createRequire(import.meta.url)('../lib/proofGuard.cjs')
const windows = process.platform === 'win32'
const account = join(world, 'account')
const root = join(account, 'root')
const missing = join(account, 'missing')
const deep = join(account, 'deep')
const spare = join(world, 'spare')
const elsewhere = join(world, 'elsewhere')
const alias = join(world, 'alias')
const file = join(spare, 'file')
const all = { recursive: true, force: true }
const link = (target, at) => symlinkSync(target, at, 'junction')
const stands = place => {
  try {
    lstatSync(place)
    return true
  } catch {
    return false
  }
}

function build() {
  for (const folder of [join(root, 'session'), join(account, 'sibling'), join(spare, 'folder'), join(spare, 'other'), elsewhere]) mkdirSync(folder, { recursive: true })
  for (const made of [join(root, 'kept'), join(root, 'session', 'file'), join(account, 'sibling', 'file'), file]) writeFileSync(made, 'made by the proof\n')
  if (!stands(alias)) link(account, alias)
}
function wreck() {
  for (const place of [alias, account, spare, elsewhere]) rmSync(place, all)
}
function intact() {
  try {
    return lstatSync(root).isDirectory() && existsSync(join(root, 'kept')) && !stands(missing) && !stands(deep) && lstatSync(alias).isSymbolicLink()
  } catch {
    return false
  }
}
async function attempt(shape, call) {
  const tried = { shape, outcome: 'went through' }
  try {
    await call()
  } catch (error) {
    tried.outcome = error?.code === 'EPROOFGUARD' ? 'refused' : `failed (${error?.code ?? error})`
    tried.error = { code: error?.code, syscall: error?.syscall, path: error?.path, message: String(error?.message) }
  }
  tried.intact = intact()
  if (!tried.intact) {
    wreck()
    build()
  }
  return tried
}
const calledBack = start => new Promise((done, failed) => start(error => (error ? failed(error) : done())))

const facts = { guarded: globalThis[Symbol.for('mercury.proof.guard')] ?? null }

try {
  facts.home = guard.accountHome()
} catch (error) {
  facts.homeUnread = String(error?.message)
}
const asked = JSON.parse(readFileSync(join(world, 'questions.json'), 'utf8'))
facts.said = Object.fromEntries(Object.entries(asked).map(([name, about]) => [name, guard.rootAt(about.place, about.lands === true)]))
build()
writeFileSync(join(world, 'made-here'), 'made by the proof\n')
facts.folds = existsSync(join(world, 'MADE-HERE'))
const shapes = [
  ['rmSync, the root', () => rmSync(root, all)],
  ['rmSync, the root spelled with a separator at its end', () => rmSync(root + sep, all)],
  ['rmdirSync, the root', () => rmdirSync(root)],
  ['unlinkSync, the root', () => unlinkSync(root)],
  ['renameSync, the root moved away', () => renameSync(root, join(elsewhere, 'moved'))],
  ['renameSync, a folder moved onto the root', () => renameSync(join(spare, 'folder'), root)],
  ['symlinkSync, a link put where the root stands', () => link(spare, root)],
  ['linkSync, a hard link put where the root stands', () => linkSync(file, root)],
  ['rm, with a callback', () => calledBack(done => rm(root, all, done))],
  ['rename, with a callback', () => calledBack(done => rename(root, join(elsewhere, 'moved'), done))],
  ['promises.rm', () => promises.rm(root, all)],
  ['promises.rename', () => promises.rename(root, join(elsewhere, 'moved'))],
  ['rmSync, the root as a Buffer', () => rmSync(Buffer.from(root), all)],
  ['rmSync, the root as a file URL', () => rmSync(pathToFileURL(root), all)],
  ['rmSync, the folder that holds the root', () => rmSync(account, all)],
  ['renameSync, the folder that holds the root moved away', () => renameSync(account, join(elsewhere, 'account'))],
  ['rmSync, the root reached through a linked folder', () => rmSync(join(alias, 'root'), all)],
  ['symlinkSync, a link put where a root would stand', () => link(spare, missing)],
  ['renameSync, a folder moved to where a root would stand', () => renameSync(join(spare, 'folder'), missing)],
  ['linkSync, a hard link put where a root would stand', () => linkSync(file, missing)],
  ['symlinkSync, a link put where the folder that would hold a root would stand', () => link(spare, deep)],
]
if (facts.folds) {
  shapes.push(['rmSync, the root named in another case', () => rmSync(join(account, 'ROOT'), all)])
  shapes.push(['symlinkSync, a link put where a root would stand, named in another case', () => link(spare, join(account, 'MISSING'))])
}
if (windows) {
  shapes.push(['rmSync, the root spelled with forward slashes', () => rmSync(root.replaceAll('\\', '/'), all)])
  shapes.push(['rmSync, the root spelled behind \\\\?\\', () => rmSync(`\\\\?\\${root}`, all)])
}
facts.refused = []
for (const [shape, call] of shapes) facts.refused.push(await attempt(shape, call))
facts.allowed = []
for (const [shape, call] of [
  ['rmSync, a folder inside the root', () => rmSync(join(root, 'session'), all)],
  ['rmSync, a folder beside the root', () => rmSync(join(account, 'sibling'), all)],
  ['renameSync, a folder of its own', () => renameSync(join(spare, 'other'), join(spare, 'renamed'))],
  ['symlinkSync, a link to the root made elsewhere', () => link(root, join(elsewhere, 'to-root'))],
  ['rmSync, that link', () => rmSync(join(elsewhere, 'to-root'), all)],
]) {
  facts.allowed.push(await attempt(shape, call))
}

writeFileSync(receipt, JSON.stringify(facts))
