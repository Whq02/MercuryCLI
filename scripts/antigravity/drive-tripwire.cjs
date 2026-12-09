'use strict'
const fs = require('node:fs')
const net = require('node:net')
const tls = require('node:tls')
const path = require('node:path')
const cp = require('node:child_process')
const { fileURLToPath } = require('node:url')
const { syncBuiltinESMExports } = require('node:module')
const log = process.env.AGY_DRIVE_TRIPLOG
const named = process.env.MERCURY_AGY_PATH
const write = row => fs.appendFileSync(log, JSON.stringify(row) + '\n')
const refuse = reason => { write({ refused: reason }); throw new Error('agy drive: ' + reason) }
const local = host => host === undefined || host === '' || ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(host)
function checkSocket(args) {
  if (Array.isArray(args[0])) return checkSocket(args[0])
  const opts = args[0] && typeof args[0] === 'object' ? args[0] : { host: typeof args[1] === 'string' ? args[1] : undefined }
  if (!opts.path && !local(opts.host ?? opts.hostname ?? opts.servername)) refuse('non-loopback socket')
}
function watch(receiver, method, before) {
  const original = receiver[method]
  receiver[method] = function (...args) { before(args); return original.apply(this, args) }
}
watch(net.Socket.prototype, 'connect', checkSocket)
watch(tls, 'connect', checkSocket)
watch(globalThis, 'fetch', ([input]) => {
  if (!local(new URL(input.url ?? input).hostname)) refuse('non-loopback fetch')
})
function checkProgram(file, args = []) {
  const base = path.basename(file)
  if (base === 'security' || (base === 'agy' && file !== named)) refuse('spawn ' + base)
  if (file === named && args[0] === 'acp' && args[1] === '--process-per-session') write({ startedAcp: true })
  if (['sh', 'bash', 'zsh'].includes(base) && args.includes('-c')) {
    const first = String(args[args.indexOf('-c') + 1]).trim().split(/\s+/)[0]
    if (['security', 'agy'].includes(path.basename(first))) checkProgram(first)
  }
}
watch(cp.ChildProcess.prototype, 'spawn', ([opts]) => checkProgram(opts.file, opts.args.slice(1)))
for (const method of ['spawnSync', 'execFileSync']) watch(cp, method, ([file, args]) => checkProgram(file, Array.isArray(args) ? args : []))
watch(cp, 'execSync', ([command]) => checkProgram('/bin/sh', ['-c', command]))
const gemini = path.join(process.env.HOME, '.gemini')
if (!(process.argv[1] === path.join(__dirname, 'stand-in-agy.mjs') && process.argv[2] === named)) {
  const checkFile = ([value]) => {
    const target = value instanceof URL ? fileURLToPath(value) : Buffer.isBuffer(value) ? value.toString() : value
    if (typeof target !== 'string') return
    const full = path.resolve(target)
    if (full === gemini || full.startsWith(gemini + path.sep)) refuse('Mercury opened ~/.gemini')
  }
  for (const method of ['open', 'readFile', 'writeFile', 'appendFile', 'stat', 'lstat', 'readdir', 'access']) {
    watch(fs, method, checkFile)
    watch(fs, method + 'Sync', checkFile)
    watch(fs.promises, method, checkFile)
  }
  for (const method of ['existsSync', 'createReadStream', 'createWriteStream']) watch(fs, method, checkFile)
}
syncBuiltinESMExports()
