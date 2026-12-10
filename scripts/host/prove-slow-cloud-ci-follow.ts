import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { openCloudBox, until } from './cloudBox.ts'

type Row = { type: string; runner?: string; shard?: number; step?: string; text?: string; code?: number; words?: string; reason?: string }
type Ended = { code: number | null; rows: Row[]; said: string }
type Run = { readonly rows: Row[]; readonly ended: Promise<Ended>; runner(): Promise<string>; sees(what: string, ready: () => boolean): Promise<void>; said(type: string, shard?: number): string; count(type: string): number }

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

const box = openCloudBox('cloud ci follow', {})
const config = join(box.work, 'config'), home = join(box.work, 'home'), repo = join(box.work, 'repo')
const machine = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { host: string; port: number; user: string; key: string } }).target

let doorOpen = true
const through = new Set<Socket>()
const door = createServer(near => {
  if (!doorOpen) return void near.destroy()
  const far = connect(machine.port, machine.host)
  for (const end of [near, far]) {
    through.add(end)
    end.on('error', () => {}).on('close', () => { through.delete(end); near.destroy(); far.destroy() })
  }
  near.pipe(far).pipe(near)
})
await new Promise<void>(listening => door.listen(0, '127.0.0.1', listening))
const cutDoor = (): void => { for (const end of [...through]) end.destroy() }

const onBox = async (script: string): Promise<string> => (await box.sh(script)).trim()
const onceOnBox = async (what: string, script: string): Promise<void> => {
  const giveUp = Date.now() + 60_000
  while (await onBox(`${script} && echo yes || true`) !== 'yes') {
    if (Date.now() > giveUp) throw new Error(`waited 60 s for ${what}`)
    await new Promise(tick => setTimeout(tick, 100))
  }
}
const cutFollowers = (runner: string): Promise<string> => onBox(`for f in /tmp/mercury-${runner}/group-follow-*; do
  p=$(cat "$f" 2>/dev/null || true)
  while [ -n "$p" ] && [ "$p" -gt 1 ]; do
    case $(cat "/proc/$p/comm" 2>/dev/null || true) in sshd*) echo "$p"; break;; esac
    p=$(sed 's/.*) //' "/proc/$p/stat" 2>/dev/null | cut -d' ' -f2 || true)
  done
done | sort -u | while read -r session; do kill -KILL "$session" 2>/dev/null || true; done`)

const mercury = (args: string[], env: Record<string, string> = {}): Run => {
  const rows: Row[] = []
  let pending = '', said = ''
  const child = spawn(nodeBinPath(), [builtDist(), ...args], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true', TERM: 'dumb', MERCURY_RECONNECT_SCALE: '0.02', ...env } })
  const take = (line: string): void => {
    if (line.startsWith('{')) rows.push(JSON.parse(line) as Row)
    else said += line + '\n'
  }
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    const lines = (pending + text).split('\n')
    pending = lines.pop() ?? ''
    lines.forEach(take)
  })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { said += text })
  const ended = new Promise<Ended>(done => child.on('close', code => { if (pending !== '') take(pending); done({ code, rows, said }) }))
  const sees = async (what: string, ready: () => boolean): Promise<void> => {
    const first = await Promise.race([until(what, ready, 90_000).then(() => 'ready' as const), ended])
    if (first !== 'ready' && !ready()) throw new Error(`mercury ended before ${what}: ${JSON.stringify({ code: first.code, rows: first.rows.slice(-4), said: first.said.slice(-400) })}`)
  }
  return {
    rows,
    ended,
    sees,
    runner: async () => {
      await sees('the lease row', () => rows.some(row => row.type === 'lease'))
      return rows.find(row => row.type === 'lease')!.runner!
    },
    said: (type, shard) => rows.filter(row => row.type === type && (shard === undefined || row.shard === shard)).map(row => row.text ?? '').join(''),
    count: type => rows.filter(row => row.type === type).length,
  }
}
const ci = (flags: string[], script: string, env?: Record<string, string>, target = 'box:proof'): Run => mercury(['cloud', 'ci', '--json', '--target', target, '--runtime', 'bare-ssh', ...flags, '--', 'sh', '-c', script], env)
const verdicts = (ended: Ended): string => JSON.stringify(ended.rows.filter(row => row.type === 'verdict').map(row => [row.shard, row.code]).sort())
const record = (runner: string): { status: string; reason?: string } => JSON.parse(readFileSync(join(config, 'host', 'runners', `${runner}.json`), 'utf8')) as { status: string; reason?: string }
const kept = (runner: string, file: 'ci' | 'follower.lock'): boolean => existsSync(join(config, 'host', 'runners', `${runner}.${file}`))
const tag = `/tmp/ci-follow-${process.pid}`

try {
  const added = await box.mercuryIn(box.work, 'host', 'add', 'gated', '--ssh', '127.0.0.1', '--port', String((door.address() as { port: number }).port), '--user', machine.user, '--key', machine.key, '--os', 'linux')
  if (added.status !== 0) throw new Error(`mercury host add through the door failed: ${added.stdout}${added.stderr}`)

  const numbered = (from: number, to: number): string => `i=${from}; while [ $i -le ${to} ]; do printf 'line-%03d\\n' $i; i=$((i + 1)); done`
  const thrice = ci([], [1, 2, 3].map(part => `${numbered(part * 10 - 9, part * 10)}; touch ${tag}-at-${part}; while [ ! -e ${tag}-go-${part} ]; do sleep 0.1; done`).join('; ') + `; ${numbered(31, 40)}`)
  const cutRunner = await thrice.runner()
  for (const part of [1, 2, 3]) {
    await thrice.sees(`line ${part * 10}`, () => thrice.said('log', 0).includes(`line-0${part}0\n`))
    await onceOnBox(`part ${part} to wait`, `test -e ${tag}-at-${part}`)
    const before = thrice.count('reconnecting')
    await cutFollowers(cutRunner)
    await thrice.sees(`the cut after part ${part} to be told`, () => thrice.count('reconnecting') > before)
    await onBox(`touch ${tag}-go-${part}`)
  }
  const cut = await thrice.ended
  const lines = thrice.said('log', 0).split('\n').filter(Boolean)
  check('a command whose following ssh session is killed on the machine three times ends as it ended there: every line once and in order, each cut told as reconnecting and then reconnected, verdict 0, finished completed',
    cut.code === 0 && JSON.stringify(lines) === JSON.stringify(Array.from({ length: 40 }, (_, at) => `line-${String(at + 1).padStart(3, '0')}`)) && thrice.count('reconnecting') >= 3 && thrice.count('reconnected') >= 3 && verdicts(cut) === '[[0,0]]' && cut.rows.at(-1)?.type === 'finished' && cut.rows.at(-1)?.reason === 'completed',
    { code: cut.code, lines: lines.length, reconnecting: thrice.count('reconnecting'), reconnected: thrice.count('reconnected'), tail: cut.rows.slice(-3), said: cut.said.slice(-400) })

  const own = await ci([], 'echo mine; exit 255').ended
  check('a command that itself exits 255 has the verdict 255 and is never taken for a lost connection: no reconnecting row, no detached row',
    own.code === 1 && verdicts(own) === '[[0,255]]' && !own.rows.some(row => row.type === 'reconnecting' || row.type === 'detached') && own.rows.at(-1)?.reason === 'failed',
    { code: own.code, tail: own.rows.slice(-4) })

  const left = ci([], `echo before; while [ ! -e ${tag}-back ]; do sleep 0.2; done; echo after`, { MERCURY_RECOVERY_BUDGET_MINUTES: '0.04' }, 'box:gated')
  const leftRunner = await left.runner()
  await left.sees('the first line', () => left.said('log', 0) === 'before\n')
  doorOpen = false
  cutDoor()
  const detached = await left.ended
  const goesOn = await onBox(`kill -0 -"$(cat /tmp/mercury-${leftRunner}/group-shard-0-run)" 2>/dev/null && echo runs || echo gone`)
  check('with the machine out of reach past the limit the command ends 1 on a detached row that names attach, tears nothing down and gives no verdict, and the command goes on there',
    detached.code === 1 && detached.rows.at(-1)?.type === 'detached' && (detached.rows.at(-1)?.words ?? '').includes(`mercury cloud attach ${leftRunner}`) && !detached.rows.some(row => row.type === 'finished' || row.type === 'verdict') && goesOn === 'runs' && record(leftRunner).status === 'running' && kept(leftRunner, 'ci') && !kept(leftRunner, 'follower.lock'),
    { code: detached.code, tail: detached.rows.slice(-3), goesOn, record: record(leftRunner), state: kept(leftRunner, 'ci'), lock: kept(leftRunner, 'follower.lock') })
  doorOpen = true
  const attach = mercury(['cloud', 'attach', '--json', leftRunner])
  await attach.sees('the attached row', () => attach.count('attached') > 0)
  await onBox(`touch ${tag}-back`)
  const attached = await attach.ended
  check('mercury cloud attach then follows it from where the log stopped to the command’s own verdict and ends the run as a finished run ends: folder removed, record released',
    attached.code === 0 && attach.said('log', 0) === 'after\n' && verdicts(attached) === '[[0,0]]' && attached.rows.at(-1)?.reason === 'completed' && await onBox(`test -d /tmp/mercury-${leftRunner} && echo there || echo gone`) === 'gone' && record(leftRunner).status === 'released' && record(leftRunner).reason === 'completed' && !kept(leftRunner, 'ci') && !kept(leftRunner, 'follower.lock'),
    { code: attached.code, log: attach.said('log', 0), tail: attached.rows.slice(-3), record: record(leftRunner), said: attached.said.slice(-400) })

  const waiting = ci([], 'echo up; sleep 300', { MERCURY_RECONNECT_SCALE: '1' }, 'box:gated')
  const downRunner = await waiting.runner()
  await waiting.sees('the first line', () => waiting.said('log', 0) === 'up\n')
  const group = await onBox(`cat /tmp/mercury-${downRunner}/group-shard-0-run`)
  cutDoor()
  await waiting.sees('the reconnect wait', () => waiting.count('reconnecting') > 0)
  const down = await box.mercury('cloud', 'down', downRunner)
  const downed = await waiting.ended
  check('mercury cloud down during a reconnect wait ends the follower through its own cleanup, once: one finished row, reason operator, no failed row, its lock let go, the command’s process group killed and the folder gone',
    down.status === 0 && down.stdout.includes(`Runner ${downRunner} is down.`) && downed.code === 1 && downed.rows.filter(row => row.type === 'finished').length === 1 && downed.rows.at(-1)?.reason === 'operator' && !downed.rows.some(row => row.type === 'failed') && !kept(downRunner, 'follower.lock') && !kept(downRunner, 'ci') && record(downRunner).status === 'released' && record(downRunner).reason === 'operator' && await onBox(`kill -0 -${group} 2>/dev/null && echo runs || echo gone; test -d /tmp/mercury-${downRunner} && echo there || echo gone`) === 'gone\ngone',
    { down: down.stdout + down.stderr, code: downed.code, tail: downed.rows.slice(-3), record: record(downRunner), lock: kept(downRunner, 'follower.lock') })

  const four = ci(['--shards', '4', '--parallel', '4', '--setup', `echo ran >> ${tag}-setup; echo setup-a; touch ${tag}-setup-at; while [ ! -e ${tag}-setup-go ]; do sleep 0.1; done; echo setup-b`],
    `echo ran >> ${tag}-shard-$CI_SHARD_INDEX; echo "a$CI_SHARD_INDEX"; touch ${tag}-shard-at-$CI_SHARD_INDEX; while [ ! -e ${tag}-shards-go ]; do sleep 0.1; done; echo "b$CI_SHARD_INDEX"`)
  const fourRunner = await four.runner()
  await four.sees('setup’s first line', () => four.said('setup') === 'setup-a\n')
  await onceOnBox('setup to wait', `test -e ${tag}-setup-at`)
  await cutFollowers(fourRunner)
  await four.sees('the cut in setup to be told', () => four.rows.some(row => row.type === 'reconnecting' && row.step === 'setup'))
  await onBox(`touch ${tag}-setup-go`)
  await four.sees('each shard’s first line', () => [0, 1, 2, 3].every(shard => four.said('log', shard) === `a${shard}\n`))
  await onceOnBox('each shard to wait', `test "$(ls ${tag}-shard-at-* | wc -l)" -eq 4`)
  await cutFollowers(fourRunner)
  await four.sees('each shard’s cut to be told', () => [0, 1, 2, 3].every(shard => four.rows.some(row => row.type === 'reconnecting' && row.shard === shard)))
  await onBox(`touch ${tag}-shards-go`)
  const shards = await four.ended
  const ranOnce = await onBox(`cat ${tag}-setup ${tag}-shard-0 ${tag}-shard-1 ${tag}-shard-2 ${tag}-shard-3 | wc -l`)
  check('setup and four shards, each cut once: setup and every shard ran once on the machine, each has its whole output once, and there are four verdicts of 0',
    shards.code === 0 && ranOnce === '5' && four.said('setup') === 'setup-a\nsetup-b\n' && [0, 1, 2, 3].every(shard => four.said('log', shard) === `a${shard}\nb${shard}\n`) && verdicts(shards) === '[[0,0],[1,0],[2,0],[3,0]]' && JSON.stringify(shards.rows.filter(row => row.type === 'setup-verdict').map(row => row.code)) === '[0]',
    { code: shards.code, ranOnce, setup: four.said('setup'), logs: [0, 1, 2, 3].map(shard => four.said('log', shard)), verdicts: verdicts(shards), said: shards.said.slice(-400) })

  const killed = ci([], 'echo alive; sleep 300')
  const killedRunner = await killed.runner()
  await killed.sees('the first line', () => killed.said('log', 0) === 'alive\n')
  await onBox(`cd /tmp/mercury-${killedRunner}; kill -KILL -"$(cat group-shard-0)" -"$(cat group-shard-0-run)"`)
  const lost = await killed.ended
  check('a command killed on the machine together with Mercury’s own process around it, so that no exit status was left, is told as that and given no verdict',
    lost.code === 1 && verdicts(lost) === '[]' && lost.rows.some(row => row.type === 'failed' && (row.words ?? '').includes('ended without leaving its exit status')) && lost.rows.at(-1)?.reason === 'failed',
    { code: lost.code, tail: lost.rows.slice(-3), said: lost.said.slice(-400) })
} finally {
  await onBox(`rm -f ${tag}-*`).catch(() => undefined)
  cutDoor()
  door.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud ci follow: a part’s verdict is what its command returned on the machine, a lost connection is followed again from the byte it stopped at, and past the limit the run is left running for mercury cloud attach' : `❌ cloud ci follow: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
