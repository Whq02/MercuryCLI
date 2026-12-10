import { join } from 'node:path'
import { openCloudBox, proofMark } from './cloudBox.ts'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

type Row = { type: string; shard?: number; code?: number; stream?: string; text?: string; reason?: string; runner?: string }
const rowsOf = (out: string): Row[] => out.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Row)

const SETUP_RUNS = proofMark('setup-runs')
const SETUP_FAIL_RUNS = proofMark('setup-fail-runs')
const SHARDS_RAN = proofMark('shards-ran')
const box = openCloudBox('cloud ci setup once', {})
try {
  const repo = join(box.work, 'repo')
  const ci = ['cloud', 'ci', '--json', '--target', 'box:proof', '--runtime', 'bare-ssh', '--shards', '4', '--parallel', '4']

  const ok = await box.mercury(
    ...ci,
    '--setup',
    `echo ran >> ${SETUP_RUNS}; printf built-once > built.txt; echo setup-ready`,
    '--',
    'sh',
    '-c',
    'test "$(cat built.txt)" = built-once; printf "s%s" "$CI_SHARD_INDEX" > "shard-$CI_SHARD_INDEX.out"; echo "shard=$CI_SHARD_INDEX/$CI_SHARD_TOTAL"',
  )
  const okRows = rowsOf(ok.stdout)
  const setupCount = (await box.sh(`wc -l < ${SETUP_RUNS} 2>/dev/null || echo 0`)).trim()
  const setupStartIdx = okRows.findIndex(row => row.type === 'setup-start')
  const setupVerdictIdx = okRows.findIndex(row => row.type === 'setup-verdict')
  const firstShardStartIdx = okRows.findIndex(row => row.type === 'start')
  const verdicts = okRows.filter(row => row.type === 'verdict')
  check(
    'with 4 parallel shards on one machine, --setup runs once in the synced tree before any shard copies it, emits setup-start/setup/setup-verdict before start, and every shard sees its output',
    ok.status === 0
      && setupCount === '1'
      && setupStartIdx >= 0
      && setupVerdictIdx > setupStartIdx
      && firstShardStartIdx > setupVerdictIdx
      && okRows.filter(row => row.type === 'setup-verdict').length === 1
      && okRows[setupVerdictIdx]?.code === 0
      && okRows.some(row => row.type === 'setup' && (row.text ?? '').includes('setup-ready'))
      && verdicts.length === 4
      && verdicts.every(row => row.code === 0)
      && okRows.some(row => row.type === 'finished' && row.reason === 'completed'),
    { status: ok.status, setupCount, setupStartIdx, setupVerdictIdx, firstShardStartIdx, verdicts, okRows, err: ok.stderr.slice(-300) },
  )

  const broke = await box.mercury(
    ...ci,
    '--setup',
    `echo fail >> ${SETUP_FAIL_RUNS}; echo setup-broke >&2; exit 7`,
    '--',
    'sh',
    '-c',
    `echo shard-ran >> ${SHARDS_RAN}`,
  )
  const brokeRows = rowsOf(broke.stdout)
  const failCount = (await box.sh(`wc -l < ${SETUP_FAIL_RUNS} 2>/dev/null || echo 0`)).trim()
  const shardsRan = (await box.sh(`test -e ${SHARDS_RAN} && echo yes || echo no`)).trim()
  const brokeVerdicts = brokeRows.filter(row => row.type === 'setup-verdict')
  check(
    'a failing --setup runs once, fails the run with its own setup-verdict row (exit 7), starts zero shards, and finishes failed',
    broke.status === 1
      && failCount === '1'
      && shardsRan === 'no'
      && brokeVerdicts.length === 1
      && brokeVerdicts[0]?.code === 7
      && brokeRows.some(row => row.type === 'setup' && row.stream === 'stderr' && (row.text ?? '').includes('setup-broke'))
      && !brokeRows.some(row => row.type === 'start' || row.type === 'verdict')
      && brokeRows.some(row => row.type === 'finished' && row.reason === 'failed'),
    { status: broke.status, failCount, shardsRan, brokeRows, err: broke.stderr.slice(-300) },
  )

  const term = await box.atTerminal(
    repo,
    '',
    'cloud',
    'ci',
    '--target',
    'box:proof',
    '--runtime',
    'bare-ssh',
    '--shards',
    '4',
    '--parallel',
    '4',
    '--setup',
    'echo setup-broke >&2; exit 7',
    '--',
    'true',
  )
  check(
    'at a terminal, a failing multi-shard setup reports setup failed · exit 7 and setup failed rather than 0 of 4 parts passed',
    term.status === 1 && term.stdout.includes('setup failed · exit 7') && term.stdout.includes('box:proof · setup failed ·') && !term.stdout.includes('0 of 4 parts passed'),
    { status: term.status, out: term.stdout },
  )
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ cloud ci setup once: --setup runs once before parallel shards copy the tree and fails once with its own row when broken' : `❌ cloud ci setup once: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
