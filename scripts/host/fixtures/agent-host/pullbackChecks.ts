import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'agent-host-pullback-'))
process.env.MERCURY_CONFIG_DIR = join(root, 'config')
const { fetchRunnerBundle, pullBackRef } = await import('../../../../src/models/agent-host/local/pullBack.ts')

let failures = 0
let checks = 0
const check = (name: string, ok: boolean, details: unknown = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(details)?.slice(0, 1200)}${hint ? ` — ${hint}` : ''}`}`)
}

const local = join(root, 'local'), runner = join(root, 'runner'), marker = join(root, 'ran')
const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@localhost', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@localhost' } as NodeJS.ProcessEnv
const git = (cwd: string, args: string[], input?: string | Buffer): string => execFileSync('git', args, { cwd, env, input, encoding: 'utf8' }).trim()
const signal = new AbortController().signal
const state = (): string => [git(local, ['rev-parse', 'HEAD']), git(local, ['status', '--porcelain']), git(local, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags']), git(local, ['write-tree'])].join('|')
const refs = (): string => git(local, ['for-each-ref', '--format=%(refname)', 'refs/mercury'])
let bundles = 0
const bundleOf = (...revs: string[]): string => {
  const path = join(root, `b${bundles++}.bundle`)
  git(runner, ['bundle', 'create', '--quiet', path, ...revs])
  return path
}
const refused = async (lease: string, bundle: string, base: string): Promise<string> => {
  try {
    await fetchRunnerBundle(local, bundle, lease, base, signal)
    return ''
  } catch (error) {
    return String(error)
  }
}

try {
  mkdirSync(local)
  git(local, ['init', '-q', '-b', 'main'])
  writeFileSync(join(local, 'a.txt'), 'a\n')
  git(local, ['add', '.']); git(local, ['commit', '-qm', 'base'])
  const base = git(local, ['rev-parse', 'HEAD'])
  for (const hook of ['post-checkout', 'post-merge', 'post-commit', 'pre-commit']) writeFileSync(join(local, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> ${JSON.stringify(marker)}\n`, { mode: 0o755 })
  git(root, ['clone', '-q', local, runner])
  const before = state()

  writeFileSync(join(runner, 'made.txt'), 'made\n')
  git(runner, ['add', '.']); git(runner, ['commit', '-qm', 'runner work']); git(runner, ['tag', 'runner-tag'])
  const honest = await fetchRunnerBundle(local, bundleOf('HEAD', 'main', 'runner-tag', `^${base}`), 'run-honest', base, signal)
  check('an honest bundle lands as one ref and counts its commits', honest.ref === pullBackRef('run-honest') && honest.commits === 1 && honest.log.length === 1 && honest.log[0]?.subject === 'runner work' && honest.steers === undefined && honest.links === undefined && honest.collides === undefined && honest.controlChars === undefined && git(local, ['show', `${honest.ref}:made.txt`]) === 'made', honest)
  check('nothing else moves: HEAD, branches, tags, index, working tree, FETCH_HEAD, hooks', state() === before && refs() === honest.ref && !existsSync(join(local, '.git', 'FETCH_HEAD')) && !existsSync(marker) && !existsSync(join(local, 'made.txt')), { state: state(), before, refs: refs() }, 'fetchRunnerBundle() in src/models/agent-host/local/pullBack.ts fetches +HEAD into refs/mercury/cloud/<runner>/head with --no-tags and --no-write-fetch-head, and never checks out')

  git(runner, ['checkout', '-q', '--detach', base])
  mkdirSync(join(runner, '.MERCURY'), { recursive: true })
  writeFileSync(join(runner, '.MERCURY', 'SETTINGS.JSON'), '{"hooks":{}}\n')
  writeFileSync(join(runner, 'AGENTS.md'), 'visible\x1b[8mhidden\x1b[28m\nfake\roverwrite\n')
  const collideBlob = git(runner, ['hash-object', '-w', '--stdin'], 'case collision\n')
  const linkBlob = git(runner, ['hash-object', '-w', '--stdin'], '../../home/.aws/credentials')
  git(runner, ['add', '.MERCURY/SETTINGS.JSON', 'AGENTS.md'])
  git(runner, ['update-index', '--add', '--cacheinfo', `100644,${collideBlob},a.TXT`])
  git(runner, ['update-index', '--add', '--cacheinfo', `120000,${linkBlob},MERCURY.md`])
  git(runner, ['commit', '-qm', '\x1b[2K\r\x1b[32mFix test.\x1b[m\x1b]52;c;Zm9v\x07'])
  const risky = await fetchRunnerBundle(local, bundleOf('HEAD', `^${base}`), 'run-risky', base, signal)
  check('F1/F2 rows name case-blind steers, links with targets, case collisions, control-character files and clean log subjects', risky.steers?.includes('.MERCURY/SETTINGS.JSON') === true && risky.steers?.includes('AGENTS.md') === true && risky.steers?.includes('MERCURY.md') === true && risky.links?.some(l => l.path === 'MERCURY.md' && l.kind === 'symlink' && l.target === '../../home/.aws/credentials') === true && risky.collides?.some(([a, b]) => (a === 'a.TXT' && b === 'a.txt') || (a === 'a.txt' && b === 'a.TXT')) === true && risky.controlChars?.includes('AGENTS.md') === true && risky.log.length === 1 && !/[\x00-\x1f\x7f-\x9f]/.test(risky.log[0]!.subject) && risky.log[0]!.subject.includes('Fix test.'), risky)

  git(runner, ['checkout', '-q', '-f', '--detach', base])
  writeFileSync(join(runner, '.gitmodules'), `[submodule "x"]\n\tpath = x\n\turl = ext::sh -c touch% ${marker}\n`)
  git(runner, ['add', '.gitmodules']); git(runner, ['update-index', '--add', '--cacheinfo', `160000,${base},x`]); git(runner, ['commit', '-qm', 'submodule'])
  const module = await refused('run-module', bundleOf('HEAD', `^${base}`), base)
  check('a bundle with an ext:: submodule runs nothing here', !existsSync(marker) && !existsSync(join(local, '.git', 'modules')) && state() === before, { module, ran: existsSync(marker) }, 'the fetch must pass --no-recurse-submodules and never check out')

  const blob = git(runner, ['hash-object', '-w', '--stdin'], 'evil\n')
  const entry = (name: string): Buffer => Buffer.concat([Buffer.from(`100644 ${name}\0`), Buffer.from(blob, 'hex')])
  for (const [lease, name] of [['run-dotdot', '..'], ['run-dotgit', '.git']] as const) {
    const tree = git(runner, ['hash-object', '-t', 'tree', '-w', '--stdin', '--literally'], entry(name))
    const commit = git(runner, ['commit-tree', tree, '-p', base, '-m', 'hostile'])
    git(runner, ['update-ref', '--no-deref', 'HEAD', commit])
    const said = await refused(lease, bundleOf('HEAD', `^${base}`), base)
    check(`a bundle whose tree names ${name} is refused whole`, /hasDot|fsck|bad object|invalid/i.test(said) && !refs().includes(lease) && state() === before, { said: said.slice(0, 300), refs: refs() }, 'the fetch must run with fetch.fsckObjects=true')
  }

  git(runner, ['checkout', '-q', '--orphan', 'elsewhere']); git(runner, ['commit', '-qm', 'other root', '--allow-empty'])
  const parent = git(runner, ['rev-parse', 'HEAD'])
  git(runner, ['commit', '-qm', 'needs a parent this computer lacks', '--allow-empty'])
  const missing = await refused('run-missing', bundleOf('HEAD', `^${parent}`), base)
  check('a bundle that needs a commit this computer lacks is refused with words', missing !== '' && !refs().includes('run-missing') && state() === before, missing.slice(0, 300))

  const other = join(root, 'other')
  mkdirSync(other)
  git(other, ['init', '-q', '-b', 'main'])
  writeFileSync(join(other, 'secret.txt'), 'OTHER-REPO-SECRET\n')
  git(other, ['add', '.']); git(other, ['commit', '-qm', 'other secret'])
  const gitfile = join(root, 'fake.bundle')
  writeFileSync(gitfile, `gitdir: ${join(other, '.git')}\n`)
  const k1 = await refused('run-gitfile', gitfile, base)
  check('K1: a gitfile in place of a bundle is refused before git fetch and never reads another repository', /not a Git bundle/.test(k1) && !refs().includes('run-gitfile') && state() === before, { k1, refs: refs() })

  git(local, ['config', 'core.hooksPath', 'custom-hooks'])
  git(runner, ['checkout', '-q', '-f', '--detach', base])
  mkdirSync(join(runner, '.husky'), { recursive: true })
  mkdirSync(join(runner, 'custom-hooks'), { recursive: true })
  writeFileSync(join(runner, 'GEMINI.md'), 'gemini rule\n')
  writeFileSync(join(runner, '.husky', 'pre-commit'), '#!/bin/sh\ntrue\n')
  writeFileSync(join(runner, 'lefthook.yml'), 'pre-commit: {}\n')
  writeFileSync(join(runner, '.pre-commit-config.yaml'), 'repos: []\n')
  writeFileSync(join(runner, 'custom-hooks', 'pre-commit'), '#!/bin/sh\ntrue\n')
  git(runner, ['add', 'GEMINI.md', '.husky/pre-commit', 'lefthook.yml', '.pre-commit-config.yaml', 'custom-hooks/pre-commit'])
  git(runner, ['commit', '-qm', 'first f6 commit'])
  const firstHead = git(runner, ['rev-parse', 'HEAD'])
  const f6 = await fetchRunnerBundle(local, bundleOf('HEAD', `^${base}`), 'run-f6', base, signal)
  check('F6: convention-derived GEMINI.md, hook tools and repo core.hooksPath are named in steers', ['GEMINI.md', '.husky/pre-commit', 'lefthook.yml', '.pre-commit-config.yaml', 'custom-hooks/pre-commit'].every(p => f6.steers?.includes(p) === true) && f6.log.length === 1, f6)
  writeFileSync(join(runner, 'second.txt'), 'two\n')
  git(runner, ['add', 'second.txt']); git(runner, ['commit', '-qm', 'second commit'])
  const incremental = await fetchRunnerBundle(local, bundleOf('HEAD', `^${base}`), 'run-f6', base, signal, { since: firstHead })
  check('subsequent pulls carry only newly added commits in log while keeping total commits count', incremental.commits === 2 && incremental.log.length === 1 && incremental.log[0]?.subject === 'second commit', incremental)
  const huge = await fetchRunnerBundle(local, bundleOf('HEAD', `^${base}`), 'run-huge', base, signal, { maxInspectBytes: 1 })
  check('an inspection over the buffer limit keeps the fetched ref and warns loudly', huge.ref === pullBackRef('run-huge') && huge.commits === 2 && huge.log.length === 0 && Boolean(huge.uninspected?.includes('it is too large')) && Boolean(huge.uninspected?.includes('nothing in it has been checked')), huge)
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`${failures === 0 ? 'PASS' : 'FAIL'} agent-host pull-back: ${checks - failures}/${checks}`)
process.exit(failures === 0 ? 0 : 1)
