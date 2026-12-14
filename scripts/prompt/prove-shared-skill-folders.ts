#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseDirLine } from '../../src/integrations/skills/baseDirLine.ts'
import { FIXTURE_MODEL, builtRun } from '../lib/builtProduct.ts'
import { startFixtureApi, type CapturedRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || detail === '' ? '' : `: ${detail}`}`)
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'shared-skill-folders-')))

function skill(folder: string, name: string, description: string): string {
  const dir = join(folder, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\ndescription: ${description}\n---\nFollow the ${name} fixture steps.\n`)
  return dir
}

function world(name: string, trusted: boolean): { home: string; cwd: string; env: Record<string, string> } {
  const home = join(root, name, 'home')
  const config = join(home, '.mercury')
  const repo = join(root, name, 'repo')
  const cwd = join(repo, 'app')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(cwd, 'pkg'), { recursive: true })
  writeFileSync(join(cwd, 'pkg', 'notes.txt'), 'pkg notes\n')
  skill(join(config, 'skills'), 'home-own', 'Use for the home config fixture.')
  skill(join(home, '.agents', 'skills'), 'home-shared', 'Use for the home shared fixture.')
  skill(join(home, '.claude', 'skills'), 'home-claude', 'Use for the home Claude fixture.')
  skill(join(home, '.agents', 'skills'), 'clash', 'Use for the clash fixture, home copy.')
  symlinkSync(join(home, '.agents', 'skills'), join(home, '.agents', 'skills', 'cycle'), process.platform === 'win32' ? 'junction' : 'dir')
  skill(join(repo, '.agents', 'skills'), 'repo-shared', 'Use for the repository root fixture.')
  mkdirSync(join(repo, '.claude'), { recursive: true })
  symlinkSync(join(repo, '.agents', 'skills'), join(repo, '.claude', 'skills'), process.platform === 'win32' ? 'junction' : 'dir')
  skill(join(cwd, '.mercury', 'skills'), 'app-own', 'Use for the app Mercury fixture.')
  skill(join(cwd, '.agents', 'skills'), 'app-shared', 'Use for the app shared fixture.')
  skill(join(cwd, '.claude', 'skills'), 'app-claude', 'Use for the app Claude fixture.')
  skill(join(cwd, '.agents', 'skills'), 'same', 'Use for the identical copy fixture.')
  skill(join(cwd, '.claude', 'skills'), 'same', 'Use for the identical copy fixture.')
  skill(join(cwd, '.agents', 'skills'), 'differ', 'Use for the differing copy fixture, shared copy.')
  skill(join(cwd, '.claude', 'skills'), 'differ', 'Use for the differing copy fixture, Claude copy.')
  skill(join(cwd, '.mercury', 'skills'), 'clash', 'Use for the clash fixture, project copy.')
  skill(join(cwd, '.claude', 'skills'), 'code-review', 'Use for a custom code review that the bundled one shadows.')
  mkdirSync(join(cwd, '.claude', 'skills', 'broken'), { recursive: true })
  writeFileSync(join(cwd, '.claude', 'skills', 'broken', 'SKILL.md'), '---\ndescription: Never listed.\n  bad: indentation\n---\nNever loads.\n')
  const outside = skill(join(root, name, 'elsewhere'), 'linked', 'Use for the linked skill fixture.')
  symlinkSync(outside, join(cwd, '.claude', 'skills', 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  skill(join(cwd, 'pkg', '.claude', 'skills'), 'nested-skill', 'Use for the nested folder fixture.')
  skill(join(cwd, 'tools', '.agents', 'skills'), 'tool-skill', 'Use for the tool folder fixture.')
  seedFirstRun(config, trusted ? [cwd] : [])
  return { home, cwd, env: { HOME: home, USERPROFILE: home, TERM: 'dumb', MERCURY_CONFIG_DIR: config, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_LOCAL_PROBE_TARGETS: 'none' } }
}

type Blocks = Array<{ type?: string; text?: unknown; content?: unknown; tool_use_id?: string }>

function blocksOf(request: CapturedRequest): Blocks {
  return ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Blocks) : []))
}

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? (content as Blocks).map(item => (typeof item.text === 'string' ? item.text : '')).join('') : ''

const textsOf = (request: CapturedRequest): string[] =>
  blocksOf(request).flatMap(block => (typeof block.text === 'string' ? [block.text] : block.type === 'tool_result' ? [textOf(block.content)] : []))

const resultOf = (request: CapturedRequest, id: string): string =>
  textOf(blocksOf(request).find(item => item.type === 'tool_result' && item.tool_use_id === id)?.content)

function listed(texts: readonly string[], name: string): string[] {
  return texts.flatMap(text => text.split('\n')).filter(line => line.startsWith(`- ${name}: `)).map(line => line.slice(name.length + 4))
}

async function drive(scene: ReturnType<typeof world>, turns: ScriptedTurn[], line: string, argv: string[] = []): Promise<{ status: number | null; stderr: string; requests: CapturedRequest[] }> {
  const api = await startFixtureApi(turns)
  try {
    const run = await builtRun(['run', '--model', FIXTURE_MODEL, '--format', 'rows', '--max-turns', '8', ...argv, '--', line], { world: scene, env: { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: api.url } })
    return { status: run.status, stderr: run.stderr, requests: api.messageRequests() }
  } finally {
    await api.close()
  }
}

try {
  const trusted = world('trusted', true)
  const first = await drive(trusted, [{ kind: 'text', text: 'Done.' }, { kind: 'text', text: 'Done.' }], '/app-claude Run the fixture.')
  check('trusted: the built CLI completes the slash run', first.status === 0, first.stderr.slice(-400))
  const opening = textsOf(first.requests[0]!)
  const expected: Array<[string, string]> = [
    ['home-own', 'Use for the home config fixture.'],
    ['home-shared', 'Use for the home shared fixture.'],
    ['home-claude', 'Use for the home Claude fixture.'],
    ['repo-shared', 'Use for the repository root fixture.'],
    ['app-own', 'Use for the app Mercury fixture.'],
    ['app-shared', 'Use for the app shared fixture.'],
    ['app-claude', 'Use for the app Claude fixture.'],
    ['same', 'Use for the identical copy fixture.'],
    ['differ', 'Use for the differing copy fixture, shared copy.'],
    ['clash', 'Use for the clash fixture, home copy.'],
    ['linked', 'Use for the linked skill fixture.'],
  ]
  for (const [name, description] of expected) {
    const lines = listed(opening, name)
    check(`trusted: the model's skill listing names ${name} once, from the folder that wins`, lines.length === 1 && lines[0] === description, JSON.stringify(lines))
  }
  check('trusted: the bundled code-review wins over .claude/skills/code-review', listed(opening, 'code-review').length === 1 && !listed(opening, 'code-review')[0]!.includes('custom code review'), JSON.stringify(listed(opening, 'code-review')))
  for (const name of ['broken', 'nested-skill', 'tool-skill', 'cycle']) check(`trusted: ${name} is not in the opening listing`, listed(opening, name).length === 0, JSON.stringify(listed(opening, name)))
  const appClaude = join(trusted.cwd, '.claude', 'skills', 'app-claude')
  const expansion = opening.find(text => text.startsWith(baseDirLine(appClaude)))
  check('trusted: /app-claude expands from .claude/skills with its base directory, body and arguments', expansion === `${baseDirLine(appClaude)}Follow the app-claude fixture steps.\n\n\nARGUMENTS: Run the fixture.`, (expansion ?? opening.filter(text => text.startsWith('Base directory')).join(' | ')).slice(0, 400))

  const second = await drive(trusted, [
    { kind: 'tool_use', id: 'toolu_find_skill', name: 'ToolSearch', input: { query: 'select:Skill' } },
    { kind: 'tool_use', id: 'toolu_read_pkg', name: 'Read', input: { file_path: join(trusted.cwd, 'pkg', 'notes.txt') } },
    { kind: 'tool_use', id: 'toolu_write_tools', name: 'Write', input: { file_path: join(trusted.cwd, 'tools', 'new.txt'), content: 'tool notes\n' } },
    { kind: 'tool_use', id: 'toolu_shared_skill', name: 'Skill', input: { skill: 'home-shared', args: 'by the model' } },
    { kind: 'text', text: 'Done.' },
    { kind: 'text', text: 'Done.' },
  ], 'Read pkg/notes.txt, write tools/new.txt, then use the home-shared skill.', ['--mode', 'implement'])
  check('trusted: the built CLI completes the tool run', second.status === 0, second.stderr.slice(-400))
  const firstRequest = (holds: (request: CapturedRequest) => boolean): number => second.requests.findIndex(holds)
  const joins = (id: string, name: string, description: string, label: string): void => {
    const returned = firstRequest(request => resultOf(request, id) !== '')
    const shown = firstRequest(request => listed(textsOf(request), name).length > 0)
    check(label, returned > 0 && shown === returned && listed(textsOf(second.requests[shown]!), name)[0] === description, `the tool result returns in request ${returned}; ${name} is first listed in request ${shown}`)
  }
  joins('toolu_read_pkg', 'nested-skill', 'Use for the nested folder fixture.', 'trusted: the request that returns the Read of pkg/notes.txt is the first to list pkg/.claude/skills/nested-skill')
  joins('toolu_write_tools', 'tool-skill', 'Use for the tool folder fixture.', 'trusted: the request that returns the Write of tools/new.txt is the first to list tools/.agents/skills/tool-skill')
  check('trusted: the Write landed', readFileSync(join(trusted.cwd, 'tools', 'new.txt'), 'utf8') === 'tool notes\n')
  const launched = second.requests.find(request => resultOf(request, 'toolu_shared_skill') !== '')
  check('trusted: the Skill tool launches home-shared', launched !== undefined && resultOf(launched, 'toolu_shared_skill').startsWith('Launching skill: home-shared'), launched === undefined ? 'no Skill result' : resultOf(launched, 'toolu_shared_skill').slice(0, 300))
  const sharedRoot = join(trusted.home, '.agents', 'skills', 'home-shared')
  const body = launched === undefined ? undefined : textsOf(launched).find(text => text.startsWith(baseDirLine(sharedRoot)))
  check('trusted: the Skill tool expands home-shared from ~/.agents/skills with its base directory, body and arguments', body === `${baseDirLine(sharedRoot)}Follow the home-shared fixture steps.\n\n\nARGUMENTS: by the model`, (body ?? (launched === undefined ? [] : textsOf(launched)).filter(text => text.startsWith('Base directory')).join(' | ')).slice(0, 400))

  const untrusted = world('untrusted', false)
  const third = await drive(untrusted, [{ kind: 'text', text: 'Done.' }, { kind: 'text', text: 'Done.' }], '/home-claude Run the fixture.')
  check('untrusted: the built CLI completes the slash run', third.status === 0, third.stderr.slice(-400))
  const closed = textsOf(third.requests[0]!)
  for (const name of ['home-own', 'home-shared', 'home-claude']) check(`untrusted: ${name} from the home folder is listed`, listed(closed, name).length === 1, JSON.stringify(listed(closed, name)))
  for (const name of ['repo-shared', 'app-own', 'app-shared', 'app-claude', 'differ', 'linked']) check(`untrusted: the project's ${name} is not listed`, listed(closed, name).length === 0, JSON.stringify(listed(closed, name)))
  const homeClaude = join(untrusted.home, '.claude', 'skills', 'home-claude')
  check('untrusted: /home-claude expands from ~/.claude/skills', closed.some(text => text.startsWith(baseDirLine(homeClaude))), closed.filter(text => text.startsWith('Base directory')).join(' | ').slice(0, 300))
  check('the fixture skill files are unchanged', readFileSync(join(trusted.cwd, '.claude', 'skills', 'broken', 'SKILL.md'), 'utf8').includes('  bad: indentation'))
} finally {
  removeScratch(root)
}

console.log(failures === 0 ? '\nshared skill folders: green' : `\nshared skill folders: RED (${failures})`)
process.exit(failures === 0 ? 0 : 1)
