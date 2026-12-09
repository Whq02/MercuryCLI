import { createConnection } from 'node:net'
import { basename, join } from 'node:path'

function pipePrefix(dir: string): string {
  const tag = basename(dir).replace(/[^A-Za-z0-9._-]/g, '_')
  return `\\\\.\\pipe\\mercury-cue-${tag}-`
}

export function cueEndpoint(dir: string, pid: number): string {
  return process.platform === 'win32' ? `${pipePrefix(dir)}${pid}` : join(dir, `${pid}.sock`)
}

export function cueListener(dir: string, handler: string): string {
  const endpointExpr =
    process.platform === 'win32'
      ? `${JSON.stringify(pipePrefix(dir))} + process.pid`
      : `require('node:path').join(${JSON.stringify(dir)}, process.pid + '.sock')`
  return [
    "const { createServer } = require('node:net')",
    `const endpoint = ${endpointExpr}`,
    'let fired = false',
    'const server = createServer(socket => {',
    "  socket.on('error', () => {})",
    '  socket.unref()',
    '  socket.end()',
    '  if (fired) return',
    '  fired = true',
    '  server.close()',
    `  ;(${handler})()`,
    '})',
    'server.listen(endpoint)',
    'server.unref()',
    '',
  ].join('\n')
}

export function fireCue(dir: string, pid: number): Promise<void> {
  const endpoint = cueEndpoint(dir, pid)
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const socket = createConnection(endpoint)
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`faultCue: timed out connecting to child ${pid} at ${endpoint} after 5000 ms`))
    }, 5_000)
    timer.unref()
    socket.once('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.removeAllListeners('error')
      socket.on('error', () => {})
      socket.end()
      resolve()
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      reject(
        new Error(
          `faultCue: could not connect to child ${pid} at ${endpoint} (${error.code ?? 'error'}: ${error.message}) — child was not listening on its cue socket`,
        ),
      )
    })
    socket.once('close', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`faultCue: cue connection to child ${pid} at ${endpoint} closed before connecting`))
    })
  })
}
