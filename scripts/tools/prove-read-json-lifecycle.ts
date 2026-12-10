import { fork, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const tree = resolve(dirname(script), '../..')
const node = join(tree, 'dist/vendor/node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const pack = join(tree, 'dist/vendor/json-query')
const processScript = join(pack, 'jsonQueryProcess.mjs')
const mode = process.argv[2]
if (mode === '--owner') {
  const home = process.env.READ_QUERY_HOME!
  if (homedir() !== home) throw new Error('The runtime did not take the proof home')
  const scenario = process.argv[3]
  const directory = join(home, 'query')
  mkdirSync(directory, { recursive: true })
  const child = fork(processScript, [], { execPath: node, execArgv: [], stdio: ['pipe', 'ignore', 'pipe', 'ipc'], env: { ...process.env, HOME: home, USERPROFILE: home } })
  let begun = 0, reply: any, started = false
  const say = (record: object, then?: () => void): void => { process.stdout.write(JSON.stringify(record) + '\n', then) }
  child.stderr?.on('data', chunk => process.stderr.write(chunk))
  child.on('message', (message: any) => {
    if (message.started && !started) {
      started = true
      begun = performance.now()
      say({ started: true, pid: child.pid }, scenario === 'exit' ? () => process.exit(0) : undefined)
      if (scenario === 'cancel') child.kill('SIGKILL')
      else if (scenario === 'disconnect') child.disconnect()
    } else if (message.result || message.error) reply = message
  })
  child.once('exit', code => {
    child.stdin?.destroy()
    child.stderr?.destroy()
    say({ ended: true, code, elapsed: performance.now() - begun, reply }, () => process.exit(started ? 0 : 1))
  })
  child.send({ pack, directory, query: scenario === 'success' ? '.' : 'until(false; .)', offset: 0, limit: 100, raw: false, compact: true })
  child.stdin!.end('{}')
} else {
  const { cannotStart, mustStart } = await import('./readViewMcp.ts')
  mustStart(node)
  let passed = 0, failed = 0
  const check = (name: string, ok: boolean, detail = '') => { ok ? passed++ : failed++; console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${ok ? '' : ` ${detail}`}`) }
  check('the disposable query process ships in the build', existsSync(processScript))
  check('the release Node is present for the lifecycle reading', existsSync(node))
  const base = process.env.RP_SCRATCH ?? process.env.MERCURY_TMPDIR ?? process.env.MERCURY_CONFIG_DIR
  if (!base) throw new Error('The proof needs its scratch root')
  if (existsSync(processScript) && existsSync(node)) {
    const gone = (pid: number): boolean => { try { process.kill(pid, 0); return false } catch { return true } }
    for (const scenario of ['success', 'cancel', 'disconnect', 'exit', 'killed']) {
      const home = realpathSync(mkdtempSync(join(base, 'query-life-')))
      let childPid: number | undefined, received: any, started = false, childGone: Promise<number> | undefined
      const owner = spawn(node, [script, '--owner', scenario], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home, USERPROFILE: home, READ_QUERY_HOME: home } })
      let stderr = ''
      let said = ''
      owner.once('error', cause => cannotStart(node, cause))
      owner.stderr?.on('data', chunk => { stderr += String(chunk) })
      const hear = (message: any): void => {
        if (message.started) {
          started = true
          childPid = message.pid
          const at = performance.now()
          childGone = (async () => { while (!gone(message.pid)) await new Promise(resolve => setTimeout(resolve, 20)); return performance.now() - at })()
          if (scenario === 'killed') owner.kill('SIGKILL')
        }
        if (message.ended) received = message
      }
      owner.stdout?.on('data', chunk => {
        said += String(chunk)
        for (let at = said.indexOf('\n'); at >= 0; at = said.indexOf('\n')) {
          hear(JSON.parse(said.slice(0, at)))
          said = said.slice(at + 1)
        }
      })
      await new Promise<void>(resolve => owner.once('close', () => resolve()))
      const goneAfter = childGone === undefined ? undefined : await childGone
      const result = scenario === 'success' ? received?.code === 0 && received?.reply?.result?.shown === 1 : scenario === 'cancel' || scenario === 'disconnect' ? goneAfter !== undefined && goneAfter < 2000 : true
      check(`release Node: ${scenario} starts the engine and leaves no child`, started && goneAfter !== undefined && result, JSON.stringify({ childPid, goneAfter, received, stderr }))
      rmSync(home, { recursive: true, force: true })
    }
  }
  console.log(`${passed}/${passed + failed} checks`)
  process.exitCode = failed ? 1 : 0
}
