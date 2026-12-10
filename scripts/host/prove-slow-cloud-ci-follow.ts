import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { openCloudBox, until } from './cloudBox.ts'

type Row = {
  type: string
  runner?: string
  shard?: number
  step?: string
  stream?: string
  text?: string
  code?: number
  words?: string
  waitMs?: number
  reason?: string
  expiresAt?: string
}

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

const box = openCloudBox('cloud ci follow', {})
const config = join(box.work, 'config')
const home = join(box.work, 'home')
const repo = join(box.work, 'repo')
const proofTarget = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { host: string; port: number; user: string; key: string } }).target

let proxyOpen = true
const proxySockets = new Set<Socket>()
const proxy = createServer(client => {
  if (!proxyOpen) return void client.destroy()
  const upstream = connect(proofTarget.port, proofTarget.host)
  for (const sock of [client, upstream]) {
    proxySockets.add(sock)
    sock.on('error', () => {}).on('close', () => {
      proxySockets.delete(sock)
      client.destroy()
      upstream.destroy()
    })
  }
  client.pipe(upstream).pipe(client)
})
await new Promise<void>(listening => proxy.listen(0, '127.0.0.1', listening))
const proxyPort = (proxy.address() as { port: number }).port

const cutProxy = (): void => {
  for (const sock of [...proxySockets]) sock.destroy()
}

const onBox = async (script: string): Promise<string> => (await box.sh(script)).trim()

const signalFollowSshd = async (runner: string, sig: 'KILL' | 'STOP' | 'CONT'): Promise<string> =>
  onBox(`for f in /tmp/mercury-${runner}/group-follow-*; do
  [ -f "$f" ] || continue
  p=$(cat "$f" 2>/dev/null || true)
  while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
    comm=$(cat "/proc/$p/comm" 2>/dev/null || true)
    if [ "$comm" = sshd ] || [ "$comm" = sshd-session ]; then echo "$p"; break; fi
    p=$(sed 's/.*) //' "/proc/$p/stat" 2>/dev/null | cut -d' ' -f2 || true)
  done
done | sort -u | while read -r s; do [ -n "$s" ] && { kill -${sig} "$s" 2>/dev/null || true; echo "$s"; }; done`)

type LiveRun = {
  readonly rows: Row[]
  readonly ended: Promise<{ code: number | null; rows: Row[]; err: string }>
  runner(): Promise<string>
  textOf(type: string, shard?: number): string
}

const spawnMercury = (args: string[], extraEnv: Record<string, string> = {}): LiveRun => {
  const rows: Row[] = []
  let out = ''
  let err = ''
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmpdir(),
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    BROWSER: '/usr/bin/true',
    TERM: 'dumb',
    ...extraEnv,
  }
  const child = spawn(nodeBinPath(), [builtDist(), ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    out += text
    const lines = out.split('\n')
    out = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('{')) continue
      try { rows.push(JSON.parse(line) as Row) } catch {}
    }
  })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { err += text })
  const ended = new Promise<{ code: number | null; rows: Row[]; err: string }>(done => {
    child.on('close', code => {
      if (out.startsWith('{')) { try { rows.push(JSON.parse(out) as Row) } catch {} }
      done({ code, rows, err })
    })
  })
  return {
    rows,
    ended,
    runner: async () => {
      await until('the runner lease row', () => rows.some(row => typeof row.runner === 'string' && row.runner.startsWith('run-')))
      return rows.find(row => typeof row.runner === 'string' && row.runner.startsWith('run-'))!.runner!
    },
    textOf: (type, shard) =>
      rows.filter(row => row.type === type && (shard === undefined || row.shard === shard)).map(row => row.text ?? '').join(''),
  }
}

try {
  const added = await box.mercuryIn(box.work, 'host', 'add', 'gated', '--ssh', '127.0.0.1', '--port', String(proxyPort), '--user', proofTarget.user, '--key', proofTarget.key, '--os', 'linux')
  if (added.status !== 0) throw new Error(`mercury host add gated failed: ${added.stdout}${added.stderr}`)

  const tag = `ci-follow-${process.pid}`

  {
    await onBox(`rm -f /tmp/${tag}-a1-*`)
    const script = [
      'set -eu',
      'emit_range() { i=$1; while [ "$i" -le "$2" ]; do printf "line-%03d\\n" "$i"; i=$((i + 1)); done; }',
      `emit_range 1 10; touch /tmp/${tag}-a1-p1; while [ ! -e /tmp/${tag}-a1-go-1 ]; do sleep 0.1; done`,
      `emit_range 11 20; touch /tmp/${tag}-a1-p2; while [ ! -e /tmp/${tag}-a1-go-2 ]; do sleep 0.1; done`,
      `emit_range 21 30; touch /tmp/${tag}-a1-p3; while [ ! -e /tmp/${tag}-a1-go-3 ]; do sleep 0.1; done`,
      'emit_range 31 40',
    ].join('; ')
    const run = spawnMercury(
      ['cloud', 'ci', '--json', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'sh', '-c', script],
      { MERCURY_RECONNECT_SCALE: '0.02' },
    )
    const runner = await run.runner()
    for (let cut = 1; cut <= 3; cut++) {
      const lastBeforeCut = `line-${String(cut * 10).padStart(3, '0')}\n`
      const reached = await Promise.race([
        until(`cut ${cut}: lines up to ${cut * 10} received`, () => run.textOf('log', 0).includes(lastBeforeCut), 60_000).then(() => 'ok' as const),
        run.ended.then(res => ({ endedEarly: res })),
      ])
      if (reached !== 'ok') throw new Error(`cut ${cut}: ci ended early: ${JSON.stringify(reached.endedEarly).slice(0, 1500)}`)
      while ((await onBox(`test -e /tmp/${tag}-a1-p${cut} && echo y || true`)) !== 'y') await new Promise(r => setTimeout(r, 100))
      const beforeReconnects = run.rows.filter(row => row.type === 'reconnecting').length
      await signalFollowSshd(runner, 'KILL')
      await until(`cut ${cut}: reconnecting row`, () => run.rows.filter(row => row.type === 'reconnecting').length > beforeReconnects, 30_000)
      await onBox(`touch /tmp/${tag}-a1-go-${cut}`)
    }
    const ended = await run.ended
    const lines = run.textOf('log', 0).split('\n').filter(Boolean)
    const expected = Array.from({ length: 40 }, (_, i) => `line-${String(i + 1).padStart(3, '0')}`)
    const reconnects = ended.rows.filter(row => row.type === 'reconnecting')
    const verdicts = ended.rows.filter(row => row.type === 'verdict')
    check(
      '(a1) killing the server-side sshd session 3 times mid-shard emits reconnecting rows, delivers all 40 numbered lines once in exact order, and ends with verdict 0',
      ended.code === 0
        && reconnects.length >= 3
        && JSON.stringify(lines) === JSON.stringify(expected)
        && verdicts.length === 1
        && verdicts[0]?.code === 0
        && ended.rows.some(row => row.type === 'finished' && row.reason === 'completed'),
      { code: ended.code, reconnects: reconnects.length, lineCount: lines.length, firstDiff: lines.findIndex((l, i) => l !== expected[i]), verdicts, err: ended.err.slice(-400) },
    )
  }

  {
    await onBox(`rm -f /tmp/${tag}-a2-*`)
    const script = `echo silent-before; touch /tmp/${tag}-a2-ready; while [ ! -e /tmp/${tag}-a2-go ]; do sleep 0.2; done; echo silent-after`
    const run = spawnMercury(
      ['cloud', 'ci', '--json', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'sh', '-c', script],
      { MERCURY_RECONNECT_SCALE: '0.02' },
    )
    const runner = await run.runner()
    await until('silent test: first line received', () => run.textOf('log', 0).includes('silent-before\n'), 60_000)
    while ((await onBox(`test -e /tmp/${tag}-a2-ready && echo y || true`)) !== 'y') await new Promise(r => setTimeout(r, 100))
    const stoppedPids = await signalFollowSshd(runner, 'STOP')
    await until('silent test: keepalive tripped and reconnecting row emitted', () => run.rows.some(row => row.type === 'reconnecting'), 90_000)
    await onBox(`touch /tmp/${tag}-a2-go; for s in ${stoppedPids.split('\n').filter(Boolean).join(' ')}; do kill -CONT "$s" 2>/dev/null || true; done`)
    const ended = await run.ended
    const text = run.textOf('log', 0)
    const verdicts = ended.rows.filter(row => row.type === 'verdict')
    check(
      '(a2) silencing the far-side sshd session past keepalive (45s) emits reconnecting, resumes once reachable, delivers output cleanly, and ends with verdict 0',
      ended.code === 0
        && ended.rows.some(row => row.type === 'reconnecting')
        && text === 'silent-before\nsilent-after\n'
        && verdicts.length === 1
        && verdicts[0]?.code === 0,
      { code: ended.code, text, verdicts, reconnects: ended.rows.filter(row => row.type === 'reconnecting'), err: ended.err.slice(-400) },
    )
  }

  {
    const run = spawnMercury(
      ['cloud', 'ci', '--json', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'sh', '-c', 'echo own-255; exit 255'],
      { MERCURY_RECONNECT_SCALE: '0.02' },
    )
    const ended = await run.ended
    const verdicts = ended.rows.filter(row => row.type === 'verdict')
    check(
      '(b) a command that exits 255 by itself produces verdict 255 with zero reconnecting or detached rows',
      ended.code === 1
        && run.textOf('log', 0) === 'own-255\n'
        && verdicts.length === 1
        && verdicts[0]?.code === 255
        && !ended.rows.some(row => row.type === 'reconnecting' || row.type === 'detached')
        && ended.rows.some(row => row.type === 'finished' && row.reason === 'failed'),
      { code: ended.code, text: run.textOf('log', 0), verdicts, rows: ended.rows.map(row => row.type), err: ended.err.slice(-400) },
    )
  }

  {
    await onBox(`rm -f /tmp/${tag}-c-go`)
    const script = `echo before-detach; while [ ! -e /tmp/${tag}-c-go ]; do sleep 0.2; done; echo after-attach`
    const run = spawnMercury(
      ['cloud', 'ci', '--json', '--target', 'box:gated', '--runtime', 'bare-ssh', '--', 'sh', '-c', script],
      { MERCURY_RECOVERY_BUDGET_MINUTES: '0.04', MERCURY_RECONNECT_SCALE: '0.02' },
    )
    const runner = await run.runner()
    await until('detach test: before-detach received', () => run.textOf('log', 0).includes('before-detach\n'), 60_000)
    proxyOpen = false
    cutProxy()
    const ended = await run.ended
    const detachedRow = ended.rows.find(row => row.type === 'detached')
    const groupAliveAfterDetach = await onBox(`p=$(cat /tmp/mercury-${runner}/group-shard-0-run 2>/dev/null || echo ''); [ -n "$p" ] && kill -0 -"$p" 2>/dev/null && echo alive || echo gone`)
    const folderAfterDetach = await onBox(`test -d /tmp/mercury-${runner} && echo present || echo gone`)

    proxyOpen = true
    const attached = spawnMercury(['cloud', 'attach', '--json', runner], { MERCURY_RECONNECT_SCALE: '0.02' })
    await until('attach test: attached row', () => attached.rows.some(row => row.type === 'attached'), 30_000)
    await onBox(`touch /tmp/${tag}-c-go`)
    const attachedEnded = await attached.ended
    const folderAfterAttach = await onBox(`test -d /tmp/mercury-${runner} && echo present || echo gone`)
    const recordAfterAttach = JSON.parse(readFileSync(join(config, 'host', 'runners', `${runner}.json`), 'utf8')) as { status: string; reason?: string }
    check(
      '(c) sshd stopped past the reconnect limit emits detached (exit 1) with remote group still alive, then sshd back + mercury cloud attach resumes from offset to verdict 0 and clean teardown',
      ended.code === 1
        && detachedRow !== undefined
        && !ended.rows.some(row => row.type === 'finished')
        && groupAliveAfterDetach === 'alive'
        && folderAfterDetach === 'present'
        && attachedEnded.code === 0
        && attached.textOf('log', 0) === 'after-attach\n'
        && attachedEnded.rows.some(row => row.type === 'verdict' && row.shard === 0 && row.code === 0)
        && attachedEnded.rows.some(row => row.type === 'finished' && row.reason === 'completed')
        && folderAfterAttach === 'gone'
        && recordAfterAttach.status === 'released'
        && recordAfterAttach.reason === 'completed',
      {
        detachCode: ended.code,
        detachedRow,
        groupAliveAfterDetach,
        folderAfterDetach,
        attachCode: attachedEnded.code,
        attachLog: attached.textOf('log', 0),
        attachRows: attachedEnded.rows,
        folderAfterAttach,
        recordAfterAttach,
        attachErr: attachedEnded.err.slice(-400),
      },
    )
  }

  {
    const run = spawnMercury(
      ['cloud', 'ci', '--json', '--target', 'box:gated', '--runtime', 'bare-ssh', '--', 'sh', '-c', 'echo down-started; sleep 300'],
      { MERCURY_RECONNECT_SCALE: '1' },
    )
    const runner = await run.runner()
    await until('down test: down-started received', () => run.textOf('log', 0).includes('down-started\n'), 60_000)
    const runPg = await onBox(`cat /tmp/mercury-${runner}/group-shard-0-run 2>/dev/null || echo ''`)
    cutProxy()
    await until('down test: ci entered reconnecting wait', () => run.rows.some(row => row.type === 'reconnecting'), 30_000)
    const downStarted = Date.now()
    const down = await box.mercury('cloud', 'down', runner)
    const ended = await run.ended
    const downMs = Date.now() - downStarted
    const leftFolder = await onBox(`test -d /tmp/mercury-${runner} && echo present || echo gone`)
    const leftGroup = runPg ? await onBox(`kill -0 -${runPg} 2>/dev/null && echo alive || echo gone`) : 'missing'
    const record = JSON.parse(readFileSync(join(config, 'host', 'runners', `${runner}.json`), 'utf8')) as { status: string; reason?: string }
    check(
      '(d) mercury cloud down during a reconnect wait wakes the follower, kills the remote group, and leaves no folder or process behind',
      down.status === 0
        && ended.code === 1
        && downMs < 15_000
        && leftFolder === 'gone'
        && leftGroup === 'gone'
        && record.status === 'released'
        && record.reason === 'operator',
      { downStatus: down.status, downOut: down.stdout + down.stderr, ciCode: ended.code, downMs, leftFolder, leftGroup, runPg, record },
    )
  }

  {
    await onBox(`rm -f /tmp/${tag}-e-*`)
    const setupScript = `echo x >> /tmp/${tag}-e-setup-count; echo setup-a; touch /tmp/${tag}-e-setup-ready; while [ ! -e /tmp/${tag}-e-setup-go ]; do sleep 0.1; done; echo setup-b`
    const shardScript = `echo x >> "/tmp/${tag}-e-shard-count-$CI_SHARD_INDEX"; echo "s\${CI_SHARD_INDEX}-a"; touch "/tmp/${tag}-e-shard-ready-$CI_SHARD_INDEX"; while [ ! -e /tmp/${tag}-e-shard-go ]; do sleep 0.1; done; echo "s\${CI_SHARD_INDEX}-b"`
    const run = spawnMercury(
      ['cloud', 'ci', '--json', '--target', 'box:proof', '--runtime', 'bare-ssh', '--shards', '4', '--parallel', '4', '--setup', setupScript, '--', 'sh', '-c', shardScript],
      { MERCURY_RECONNECT_SCALE: '0.02' },
    )
    const runner = await run.runner()
    await until('shard test: setup-a received', () => run.textOf('setup').includes('setup-a\n'), 60_000)
    while ((await onBox(`test -e /tmp/${tag}-e-setup-ready && echo y || true`)) !== 'y') await new Promise(r => setTimeout(r, 100))
    await signalFollowSshd(runner, 'KILL')
    await until('shard test: setup reconnecting', () => run.rows.some(row => row.type === 'reconnecting' && row.step === 'setup'), 30_000)
    await onBox(`touch /tmp/${tag}-e-setup-go`)
    await until('shard test: all 4 shards emitted their first line', () => [0, 1, 2, 3].every(s => run.textOf('log', s).includes(`s${s}-a\n`)), 60_000)
    while ((await onBox(`ls /tmp/${tag}-e-shard-ready-* 2>/dev/null | wc -l`)).trim() !== '4') await new Promise(r => setTimeout(r, 100))
    const beforeShardCut = run.rows.filter(row => row.type === 'reconnecting').length
    await signalFollowSshd(runner, 'KILL')
    await until(
      'shard test: all 4 shards emitted reconnecting',
      () => [0, 1, 2, 3].every(s => run.rows.slice(beforeShardCut).some(row => row.type === 'reconnecting' && row.shard === s)),
      30_000,
    )
    await onBox(`touch /tmp/${tag}-e-shard-go`)
    const ended = await run.ended
    const setupCount = await onBox(`wc -l < /tmp/${tag}-e-setup-count 2>/dev/null || echo 0`)
    const shardCounts = await Promise.all([0, 1, 2, 3].map(s => onBox(`wc -l < /tmp/${tag}-e-shard-count-${s} 2>/dev/null || echo 0`)))
    const shardOutputs = [0, 1, 2, 3].map(s => run.textOf('log', s))
    const verdicts = ended.rows.filter(row => row.type === 'verdict')
    const setupVerdicts = ended.rows.filter(row => row.type === 'setup-verdict')
    check(
      '(e) setup + 4 parallel shards each cut once: setup and each shard run exactly once, resume cleanly without loss or duplicates, and return 4 verdicts of 0',
      ended.code === 0
        && setupCount === '1'
        && run.textOf('setup') === 'setup-a\nsetup-b\n'
        && setupVerdicts.length === 1
        && setupVerdicts[0]?.code === 0
        && shardCounts.every(c => c === '1')
        && [0, 1, 2, 3].every(s => shardOutputs[s] === `s${s}-a\ns${s}-b\n`)
        && verdicts.length === 4
        && [0, 1, 2, 3].every(s => verdicts.some(v => v.shard === s && v.code === 0)),
      { code: ended.code, setupCount, setupText: run.textOf('setup'), setupVerdicts, shardCounts, shardOutputs, verdicts, err: ended.err.slice(-400) },
    )
  }

  await onBox(`rm -f /tmp/${tag}-*`)
} finally {
  proxyOpen = false
  cutProxy()
  proxy.close()
  box.close()
}

console.log(failures === 0 ? '✅ cloud ci follow: CI steps reconnect across drops, never turn SSH loss into a verdict, detach cleanly, and resume with attach' : `❌ cloud ci follow: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
