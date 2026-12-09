#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { accountLinks } from '../lib/cloneRoad.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'resolution-not-stale-')))
const run = join(scratch, 'run')
const outside = join(scratch, 'outside')
mkdirSync(join(run, 'dir'), { recursive: true })
mkdirSync(outside)
mkdirSync(join(scratch, 'home'))
writeFileSync(join(run, 'dir', 'secret.txt'), 'inside\n')
writeFileSync(join(outside, 'secret.txt'), 'outside\n')
writeFileSync(join(outside, 'other.txt'), 'outside\n')
const previousCwd = process.cwd()
process.chdir(run)
process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
process.env.MERCURY_TMPDIR = join(scratch, 'tmp')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { decideToolPermissionWithModes } = await import('../../src/permissions/rules/decision/wrapper.ts')
const { bashToolHasPermission } = await import('../../src/tools/shell/bashPermissions.ts')
const { checkReadPermissionForTool, checkWritePermissionForTool, getBundledSkillsRoot, getResolvedWorkingDirPaths, getScratchpadDir } = await import('../../src/permissions/rules/filesystem.ts')
const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { getPathsForPermissionCheck } = await import('../../src/platform/files/fsOperations.ts')
const { getToolResultsDir } = await import('../../src/engine/tool-dispatch/toolResultStorage.ts')
const { runWithCwdOverride } = await import('../../src/platform/files/cwd.ts')
const { quote } = await import('../../src/platform/shell/bash/shellQuote.js')

let failures = 0
let checks = 0
const staleResolutionHint = 'change getResolvedWorkingDirPaths (its per-burst cache and the clearCache sweep that runs on the next loop turn) and checkReadPermissionForTool in src/permissions/rules/filesystem.ts, so a path is resolved again after the folder becomes a link; the Bash side is bashToolHasPermission in src/tools/shell/bashPermissions.ts'
const check = (label: string, ok: boolean, detail = '', hint = staleResolutionHint): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail ? detail + ' — ' : ''}${hint}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)

type Decision = { behavior: string; message?: string }
const permissionContext = (mode: string) => ({ ...getEmptyToolPermissionContext(), mode, isBypassPermissionsModeAvailable: mode === 'sovereign' })
const readTool = { name: 'Read', getPath: (input: { file_path: string }) => input.file_path }
const read = (path: string, mode = 'default'): Decision => checkReadPermissionForTool(readTool, { file_path: path }, permissionContext(mode) as never) as Decision
const writeTool = { name: 'Write', getPath: (input: { file_path: string }) => input.file_path }
const write = (path: string, mode: string): Decision => checkWritePermissionForTool(writeTool, { file_path: path }, permissionContext(mode) as never) as Decision
const readThroughTool = async (path: string, mode = 'default'): Promise<Decision> => {
  const state = { toolPermissionContext: permissionContext(mode) }
  const context = { abortController: new AbortController(), getAppState: () => state, setAppState: () => {}, messages: [], options: {} } as never
  return (await decideToolPermissionWithModes(ReadTool as never, { file_path: path }, context, { message: { id: 'stale' } } as never, 'stale')).decision as Decision
}
const bash = { name: 'Bash', inputSchema: z.object({ command: z.string() }), checkPermissions: (input: { command: string }, context: { getAppState: () => { toolPermissionContext: unknown } }) => bashToolHasPermission(input, context.getAppState().toolPermissionContext as never) } as never
const decide = async (command: string, mode = 'default'): Promise<Decision> => {
  const state = { toolPermissionContext: permissionContext(mode) }
  const context = { abortController: new AbortController(), getAppState: () => state, setAppState: () => {}, messages: [], options: {} } as never
  return (await decideToolPermissionWithModes(bash, { command }, context, { message: { id: 'stale' } } as never, 'stale')).decision as Decision
}
const shown = (decision: Decision): string => `${decision.behavior}: ${decision.message ?? ''}`
const laterCall = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))
const file = join(run, 'dir', 'secret.txt')
const linkOut = (): void => symlinkSync(outside, join(run, 'dir'), process.platform === 'win32' ? 'junction' : 'dir')
const unlinkDir = (): void => { if (process.platform === 'win32') rmdirSync(join(run, 'dir')); else unlinkSync(join(run, 'dir')) }

console.log('prove-resolution-not-stale — a path judged inside the starting folder is judged again once the folder becomes a link out of it')

section('§1 before the swap: the file under the real folder is read without a question')
check('Read tool: dir/secret.txt → allow', read(file).behavior === 'allow', shown(read(file)))
check('Read tool through the decision chain: dir/secret.txt → allow', (await readThroughTool(file)).behavior === 'allow')
check('Bash: cat dir/secret.txt → allow', (await decide('cat dir/secret.txt')).behavior === 'allow')

rmSync(join(run, 'dir'), { recursive: true })
linkOut()
check('the folder is now a link to the outside folder and the same path reads the outside file', readFileSync(file, 'utf8') === 'outside\n')
await laterCall()

section('§2 after the swap, on the next call: the same path is outside the starting folder and asks')
{
  const verdict = read(file)
  check('Read tool: dir/secret.txt → ask, naming the outside folder', verdict.behavior === 'ask' && String(verdict.message).includes('has not been granted'), shown(verdict))
  const chain = await readThroughTool(file)
  check('Read tool through the decision chain: dir/secret.txt → ask', chain.behavior === 'ask', shown(chain))
  const never = read(join(run, 'dir', 'other.txt'))
  check('a path never seen before through the link asks too', never.behavior === 'ask', shown(never))
  const shell = await decide('cat dir/secret.txt')
  check('Bash: cat dir/secret.txt → ask, naming the outside file', shell.behavior === 'ask' && String(shell.message).includes(join(outside, 'secret.txt')), shown(shell))
  if (process.platform !== 'win32' && spawnSync('mkfifo', [join(outside, 'pipe')]).status === 0) {
    const forms = getPathsForPermissionCheck(join(run, 'dir', 'pipe'))
    const pipe = read(join(run, 'dir', 'pipe'))
    check('a named pipe through the link is judged where it lives: its outside form is checked and the read asks', forms.includes(join(outside, 'pipe')) && pipe.behavior === 'ask', `forms ${JSON.stringify(forms)}; ${shown(pipe)} — getPathsForPermissionCheck in src/platform/files/fsOperations.ts must add the real folder's form of a pipe, socket or device (realpath of its parent joined with its name) instead of stopping at the spelled path`)
  }
}

section('§3 the cache still serves one burst of checks and clearCache() still empties it')
{
  const first = getResolvedWorkingDirPaths(file)
  const second = getResolvedWorkingDirPaths(file)
  check('two resolutions in one burst share one answer', first === second)
  getResolvedWorkingDirPaths.clearCache()
  const third = getResolvedWorkingDirPaths(file)
  check('after clearCache() the path is resolved afresh with the same forms', third !== first && JSON.stringify(third) === JSON.stringify(first))
  await laterCall()
  const fourth = getResolvedWorkingDirPaths(file)
  check('after the loop turns, the path is resolved afresh', fourth !== third && JSON.stringify(fourth) === JSON.stringify(third))
}

section('§4 sovereign asks nothing: the same reads before and after the swap are allowed, never a question')
{
  unlinkDir()
  mkdirSync(join(run, 'dir'))
  writeFileSync(file, 'inside\n')
  await laterCall()
  check('sovereign: Read tool dir/secret.txt (real folder) → allow', read(file, 'sovereign').behavior === 'allow')
  check('sovereign: Bash cat dir/secret.txt (real folder) → allow', (await decide('cat dir/secret.txt', 'sovereign')).behavior === 'allow')
  rmSync(join(run, 'dir'), { recursive: true })
  linkOut()
  await laterCall()
  const later = await readThroughTool(file, 'sovereign')
  check('sovereign: Read tool dir/secret.txt (linked out) → allow, not ask', later.behavior === 'allow', shown(later))
  const shell = await decide('cat dir/secret.txt', 'sovereign')
  check('sovereign: Bash cat dir/secret.txt (linked out) → allow, not ask', shell.behavior === 'allow', shown(shell))
}

section("§5 Mercury's own folders hold only what lies in them: a folder beside one whose name begins like it asks")
{
  const containmentHint = 'readableInternalCategory in src/permissions/rules/filesystem.ts must hold the bundled-skill extraction root and the tool-results folder by whole path segments (pathHasSegmentContainment), never by a name prefix'
  const bundled = getBundledSkillsRoot()
  const results = getToolResultsDir()
  for (const dir of [join(bundled, 'skill'), `${bundled}-sibling`, results, `${results}-sibling`]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(bundled, 'skill', 'SKILL.md'), 'skill\n')
  writeFileSync(join(`${bundled}-sibling`, 'secret.txt'), 'sibling\n')
  writeFileSync(join(results, 'out.txt'), 'out\n')
  writeFileSync(join(`${results}-sibling`, 'secret.txt'), 'sibling\n')
  const skill = read(join(bundled, 'skill', 'SKILL.md'))
  check('a skill file under the bundled-skill extraction root reads without a question', skill.behavior === 'allow', shown(skill), containmentHint)
  const bundledSibling = read(join(`${bundled}-sibling`, 'secret.txt'))
  check('a folder beside the extraction root whose name begins like it asks', bundledSibling.behavior === 'ask', shown(bundledSibling), containmentHint)
  const elsewhere = (path: string): Decision => runWithCwdOverride(outside, () => read(path))
  const out = elsewhere(join(results, 'out.txt'))
  check('a saved tool result reads without a question after the session moved to another folder', out.behavior === 'allow', shown(out), containmentHint)
  const resultsSibling = elsewhere(join(`${results}-sibling`, 'secret.txt'))
  check('a folder beside the tool-results folder whose name begins like it asks', resultsSibling.behavior === 'ask', shown(resultsSibling), containmentHint)
}

section("§6 a link inside Mercury's own folders is judged where it leads: out of them it asks; within them, or through a linked Mercury home, it reads")
{
  const internalHint = "checkReadableInternalPath and checkEditableInternalPath in src/permissions/rules/filesystem.ts must allow a path only when every form getResolvedWorkingDirPaths gives it lies in one of Mercury's own folders, a form under the real folder of the Mercury home read back under the home's own spelling"
  const folderLink = process.platform === 'win32' ? 'junction' : 'dir'
  const scratchpad = getScratchpadDir()
  mkdirSync(scratchpad, { recursive: true })
  writeFileSync(join(scratchpad, 'notes.txt'), 'notes\n')
  symlinkSync(outside, join(scratchpad, 'door'), folderLink)
  const notes = read(join(scratchpad, 'notes.txt'))
  check('a file in the session scratchpad reads without a question', notes.behavior === 'allow', shown(notes), internalHint)
  const through = read(join(scratchpad, 'door', 'secret.txt'))
  check('a file reached through a folder link in the scratchpad that leads out asks', through.behavior === 'ask', shown(through), internalHint)
  const shellThrough = await decide(quote(['cat', join(scratchpad, 'door', 'secret.txt')]))
  check('Bash: cat through that folder link asks too', shellThrough.behavior === 'ask', shown(shellThrough), internalHint)
  if (accountLinks(scratch)) {
    symlinkSync(join(scratchpad, 'notes.txt'), join(scratchpad, 'inner'))
    symlinkSync(join(outside, 'secret.txt'), join(scratchpad, 'key'))
    const inner = read(join(scratchpad, 'inner'))
    check('a file link that stays in the scratchpad reads without a question', inner.behavior === 'allow', shown(inner), internalHint)
    const key = read(join(scratchpad, 'key'))
    check('a file link in the scratchpad that leads out asks', key.behavior === 'ask', shown(key), internalHint)
    const memory = join(scratch, 'home', 'agent-memory')
    mkdirSync(memory, { recursive: true })
    symlinkSync(join(outside, 'secret.txt'), join(memory, 'key'))
    const memoryKey = read(join(memory, 'key'))
    check('a link in the agent-memory folder that leads out asks', memoryKey.behavior === 'ask', shown(memoryKey), internalHint)
    mkdirSync(join(run, '.mercury'), { recursive: true })
    symlinkSync(join(outside, 'other.txt'), join(run, '.mercury', 'launch.json'))
    for (const mode of ['apollo', 'dontAsk']) {
      const launch = write(join(run, '.mercury', 'launch.json'), mode)
      check(`${mode}: a launch config that is a link out of the project is not written without a question`, launch.behavior !== 'allow', shown(launch), internalHint)
    }
  }
  const linkedHome = join(scratch, 'home-link')
  symlinkSync(join(scratch, 'home'), linkedHome, folderLink)
  process.env.MERCURY_CONFIG_DIR = linkedHome
  const linkedResults = getToolResultsDir()
  mkdirSync(linkedResults, { recursive: true })
  writeFileSync(join(linkedResults, 'out.txt'), 'out\n')
  const linkedOut = read(join(linkedResults, 'out.txt'))
  check('a saved tool result under a Mercury home reached through a link still reads without a question', linkedOut.behavior === 'allow', shown(linkedOut), internalHint)
  process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
}

process.chdir(previousCwd)
unlinkDir()
removeScratch(scratch)
console.log(`\n${checks - failures}/${checks} checks passed`)
if (failures > 0) {
  console.log(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('all checks passed')
