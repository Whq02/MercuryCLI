import { spawn, spawnSync } from 'node:child_process'

const [seconds, command, ...args] = process.argv.slice(2)
const limit = Number(seconds)
if (command === undefined || !Number.isFinite(limit) || limit <= 0) {
  process.stderr.write('usage: timeLimit.ts <seconds> <command> [argument ...]\n')
  process.exit(2)
}

const windows = process.platform === 'win32'
const child = spawn(command, args, { stdio: 'inherit', detached: !windows })
let late = false

function end(signal: NodeJS.Signals): void {
  if (child.pid === undefined) return
  if (windows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch {}
}

const timer = setTimeout(() => {
  late = true
  end('SIGTERM')
  setTimeout(() => end('SIGKILL'), 2000)
}, limit * 1000)

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    end('SIGKILL')
    process.exit(130)
  })
}

child.on('error', error => {
  process.stderr.write(`${command}: ${error.message}\n`)
  process.exit(127)
})

child.on('exit', code => {
  clearTimeout(timer)
  if (!late) process.exit(code ?? 1)
  end('SIGKILL')
  process.stderr.write(`over the ${limit} s limit: make it faster, or name the file prove-slow-… if it is slow by nature (bash scripts/test.sh --slow runs those)\n`)
  process.exit(124)
})
