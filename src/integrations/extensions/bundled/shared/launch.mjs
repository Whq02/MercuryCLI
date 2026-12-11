import { spawn } from 'node:child_process'

const LAUNCHER = `const { spawn } = require('node:child_process')
const [command, ...args] = JSON.parse(process.argv[1])
const app = spawn(command, args, { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: false })
app.once('spawn', () => process.send({ pid: app.pid }, () => process.exit(0)))
app.once('error', error => process.send({ error: error.message }, () => process.exit(1)))`

function running(pid) {
  try { process.kill(pid, 0); return true }
  catch (error) { return error.code === 'EPERM' }
}

export function launchApp(command, args, { cwd, env, output = 'ignore' } = {}) {
  const launcher = spawn(process.execPath, ['-e', LAUNCHER, JSON.stringify([command, ...args])], { cwd, env, stdio: ['ignore', output, output, 'ipc'], windowsHide: true })
  return new Promise((resolve, reject) => {
    launcher.once('error', reject)
    launcher.once('message', reply => {
      if (typeof reply?.pid === 'number') resolve({ pid: reply.pid, exited: () => !running(reply.pid) })
      else reject(new Error(typeof reply?.error === 'string' ? reply.error : 'The app could not be started.'))
    })
    launcher.once('close', (code, signal) => reject(new Error(`The app launcher ended ${signal === null ? `with code ${code}` : `by ${signal}`} before the app started.`)))
  })
}
