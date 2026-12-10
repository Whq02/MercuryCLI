import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudBox, until, WITH_DOCKER } from './cloudBox.ts'

const BUILDKIT = 'moby/buildkit:buildx-stable-1'
const STEP = `proof-${randomUUID()}`

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const box = openCloudBox('cloud ci builder', {}, {}, WITH_DOCKER)
try {
  const repo = join(box.work, 'repo')
  await box.sh('timeout 60 sh -c "until docker info >/dev/null 2>&1; do sleep 0.5; done"')
  if (spawnSync('docker', ['image', 'inspect', BUILDKIT], { stdio: 'ignore' }).status !== 0) execFileSync('docker', ['pull', '-q', BUILDKIT], { stdio: 'ignore' })
  const loaded = spawnSync('sh', ['-c', `docker save ${BUILDKIT} | docker exec -i ${box.container} docker load`], { encoding: 'utf8' })
  if (loaded.status !== 0) throw new Error(`the machine's Docker did not take the builder image: ${loaded.stderr}`)

  writeFileSync(join(repo, 'busybox'), Buffer.from(await box.sh('base64 /bin/busybox.static'), 'base64'))
  chmodSync(join(repo, 'busybox'), 0o755)
  writeFileSync(join(repo, 'Dockerfile'), `FROM scratch\nCOPY busybox /bin/busybox\nCOPY README.md /${STEP}\n`)
  execFileSync('git', ['add', 'busybox', 'Dockerfile'], { cwd: repo })
  execFileSync('git', ['commit', '-qm', 'a Dockerfile'], { cwd: repo })

  const left = async (): Promise<Record<string, string>> => Object.fromEntries((await box.sh(`
echo "builders=$(docker buildx ls --format '{{.Name}}' | grep -Ec '^mercury-run-[0-9a-f-]{36}$' || true)"
echo "containers=$(docker ps -aq | wc -l)"
echo "volumes=$(docker volume ls -q | wc -l)"
echo "images=$(docker image ls -q mercury-ci | wc -l)"
echo "records=$(docker buildx du --builder default --verbose | grep -c '^ID:' || true)"
echo "folders=$(ls -d /tmp/mercury-run-* 2>/dev/null | wc -l)"`)).trim().split('\n').map(line => line.replace(/\s+/g, '').split('=') as [string, string]))
  const nothing = { builders: '0', containers: '0', volumes: '0', images: '0', records: '0', folders: '0' }

  const ran = await box.mercury('cloud', 'ci', '--target', 'box:proof', '--', 'busybox', 'ls', '/')
  const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>)
  const said = rows.filter(row => row.type === 'log').map(row => String(row.text)).join('')
  check('with a Dockerfile in the repository, cloud ci builds its image on the machine and runs the command inside it', ran.status === 0 && rows.some(row => row.type === 'runtime' && row.mode === 'dockerfile') && rows.some(row => row.type === 'build') && rows.some(row => row.type === 'verdict' && row.code === 0) && said.includes(STEP), { code: ran.status, said, out: (ran.stdout + ran.stderr).slice(-900) })
  const after = await left()
  check('after the run the machine\'s Docker holds no builder, container, volume or image of the runner, and its own build cache holds no record of the build', JSON.stringify(after) === JSON.stringify(nothing), after)

  const held = box.mercury('cloud', 'ci', '--target', 'box:proof', '--', 'busybox', 'sleep', '600')
  await until('the command to start in its container', () => spawnSync('docker', ['exec', box.container, 'docker', 'ps', '-q', '--filter', 'label=mercury.runner'], { encoding: 'utf8' }).stdout.trim() !== '', 90_000)
  const during = await left()
  const id = (await box.sh('ls -d /tmp/mercury-run-*')).trim().split('/').pop()!.replace(/^mercury-/, '')
  const down = await box.mercury('cloud', 'down', id)
  const ended = await held
  const afterDown = await left()
  check('while the command runs the runner has a builder of its own on the machine', during.builders === '1' && during.volumes === '1' && during.records === '0', during)
  check('mercury cloud down ends the run and leaves the same: no builder, container, volume, image or build record', down.status === 0 && ended.status !== 0 && JSON.stringify(afterDown) === JSON.stringify(nothing), { down: down.stdout + down.stderr, code: ended.status, afterDown })
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ cloud ci builder: a Dockerfile is built by a builder made for the runner and removed with it, after the run and after down' : `❌ cloud ci builder: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
