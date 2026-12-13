import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nodeBinPath } from './nodeBin.ts'

export type TailscaleShape = 'running' | 'stopped' | 'signed-out' | 'approval' | 'no-https' | 'other-login' | 'no-names' | 'consent' | 'busy' | 'silent' | 'status-timeout' | 'wrong-answer'

export type StandInPeer = 'none' | 'one' | 'two' | 'guest' | 'self' | 'tagged' | 'unreadable' | 'timeout' | 'rejoined'

export type StandInTailscale = {
  readonly address: string
  readonly proxy: string
  readonly consent: string
  readonly env: { readonly MERCURY_TAILSCALE_CMD: string }
  readonly absent: { readonly MERCURY_TAILSCALE_CMD: string }
  present(peer: StandInPeer): void
  withHttps(): string
  probes(): number
  probePending(): boolean
  answerProbe(): Promise<void>
  statusRuns(): readonly { command: string; ms: number; delivered: boolean; killed: boolean }[]
  peers(): readonly string[]
  calls(): number
  asked(): readonly string[]
  become(shape: TailscaleShape): void
}

const HOST = 'example.tail0000.ts.net'
const CONSENT = `https://login.tailscale.com/f/serve?node=n0000stand1n`

export function standInTailscale(scratch: string): StandInTailscale {
  const dir = join(scratch, 'stand-in-tailscale')
  mkdirSync(dir, { recursive: true })
  const proxy = join(dir, 'serve.json')
  const script = join(dir, 'tailscale.cjs')
  writeFileSync(script, `const fs = require('node:fs')
const path = ${JSON.stringify(proxy)}
const args = process.argv.slice(2)
fs.appendFileSync(path + (args[0] === 'whois' ? '.peers' : '.calls'), args.join(' ') + '\\n')
const host = ${JSON.stringify(HOST)}
const shape = fs.existsSync(path + '.shape') ? fs.readFileSync(path + '.shape', 'utf8') : 'running'
const out = value => console.log(JSON.stringify(value))
if (args[0] === 'whois') {
  if (args.slice(0,3).join(' ') !== 'whois --json --proto=tcp' || !/^127[.]0[.]0[.]1:[1-9][0-9]+$/.test(args[3])) process.exit(2)
  const peer = fs.existsSync(path+'.peer') ? fs.readFileSync(path+'.peer','utf8') : 'none'
  if (peer === 'none') process.exit(1)
  if (peer === 'timeout') fs.watch(require('node:path').dirname(path), () => {})
  else if (peer === 'unreadable') out({ Node:{} })
  else out({ Node:{StableID:'node-'+peer,Name:'phone-'+(peer==='rejoined'?'one':peer)+'.tail0000.ts.net.',Tags:peer==='tagged'?['tag:phone']:undefined},UserProfile:peer==='tagged'?null:{LoginName:peer==='guest'?'guest@example.test':'owner@example.test'} })
}
else if (args.join(' ') === 'status --json') {
  if (shape === 'stopped') { console.error('failed to connect to local tailscaled; it doesn’t appear to be running'); process.exit(1) }
  if (shape === 'approval') out({ BackendState:'NeedsMachineAuth' })
  else if (shape === 'signed-out') out({ BackendState:'NeedsLogin', Self:{ DNSName:'', UserID:0, TailscaleIPs:[] }, User:null })
  else out({ BackendState:'Running', Self:{ ID:'node-self', DNSName:shape === 'no-names' ? '' : host+'.', UserID:1, TailscaleIPs:fs.existsSync(path+'.https') ? ['100.64.0.1'] : [] }, User:{1:{LoginName:shape === 'other-login' ? 'other@example.test' : 'owner@example.test'}} })
}
else if (args.join(' ') === 'serve status --json') {
  if (shape === 'stopped') { console.error('failed to connect to local tailscaled'); process.exit(1) }
  if (fs.existsSync(path + '.started') && !fs.existsSync(path + '.resume')) fs.writeFileSync(path + '.verified', 'yes')
  if (shape === 'status-timeout') fs.watch(require('node:path').dirname(path), () => {})
  else if (shape === 'busy') out({ TCP:{443:{HTTPS:true}}, Web:{[host+':443']:{ Handlers:{'/':{Proxy:'http://127.0.0.1:3000'}} }} })
  else out(fs.existsSync(path) ? JSON.parse(fs.readFileSync(path)) : null)
}
else if (args.at(-1) === 'off') {
  if (args.length === 5 && args[3].startsWith('tcp://')) { console.error('The CLI for serve and funnel has changed.'); process.exit(1) }
  const tcp = args.join(' ') === 'serve --tls-terminated-tcp=443 off'
  const web = args.length === 5 && args.slice(0,3).join(' ') === 'serve --bg --https=443' && args[3].startsWith('http://127.0.0.1:')
  if (!tcp && !web) process.exit(2)
  if (fs.existsSync(path + '.hold') && fs.readFileSync(path + '.hold', 'utf8')) { console.error('refused'); process.exit(1) }
  if (Boolean(JSON.parse(fs.readFileSync(path, 'utf8'))?.TCP?.[443]?.TerminateTLS) !== tcp) process.exit(2)
  fs.unlinkSync(path)
}
else if (!['serve --bg --https=443','serve --bg --tls-terminated-tcp=443'].includes(args.slice(0,3).join(' '))) process.exit(2)
else if (shape === 'no-https') { console.error('HTTPS certificates are not enabled on this tailnet'); process.exit(1) }
else if (shape === 'consent') { console.log('Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ${CONSENT}\\n'); process.exit(1) }
else if (args[2] === '--tls-terminated-tcp=443') {
  if (!args[3].startsWith('tcp://127.0.0.1:') || fs.existsSync(path+'.no-tcp')) process.exit(1)
  fs.writeFileSync(path, JSON.stringify({TCP:{443:{TCPForward:args[3].slice(6),TerminateTLS:host}}}))
}
else fs.writeFileSync(path, JSON.stringify({ TCP:{443:{HTTPS:true}}, Web:{[host+':443']:{ Handlers:{'/':{Proxy:args[3]}} }} }))
if (args[1] === '--bg' && !args[4] && fs.existsSync(path + '.slow') && !fs.existsSync(path + '.resume')) {
  const watcher = fs.watch(require('node:path').dirname(path), () => {
    if (fs.existsSync(path + '.resume')) watcher.close()
  })
  fs.writeFileSync(path + '.started', 'waiting')
}
`)
  const asked = (): readonly string[] => (existsSync(`${proxy}.calls`) ? readFileSync(`${proxy}.calls`, 'utf8').split('\n').filter(line => line !== '') : [])
  return {
    address: `https://${HOST}`,
    proxy,
    consent: CONSENT,
    env: { MERCURY_TAILSCALE_CMD: JSON.stringify([nodeBinPath(), script]) },
    absent: { MERCURY_TAILSCALE_CMD: JSON.stringify([join(dir, 'no-tailscale-here')]) },
    present: peer => writeFileSync(`${proxy}.peer`, peer),
    withHttps() {
      const loader = join(dir, 'https.mjs')
      writeFileSync(loader, `import https from 'node:https'
import childProcess from 'node:child_process'
import { createServer } from 'node:net'
import { Readable } from 'node:stream'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
const path = ${JSON.stringify(proxy)}
const name = ${JSON.stringify(HOST)}
const spawn = childProcess.spawn
childProcess.spawn = (file, args, opts) => {
  const start = Date.now()
  const child = spawn(file, args, opts)
  if (Array.isArray(args) && args[0] === ${JSON.stringify(script)} && args.at(-2) === 'status') {
    const command = args.slice(1).join(' ')
    child.once('exit', code => {
      const run = { command, ms: Date.now() - start, delivered: code === 0, killed: child.killed }
      fs.appendFileSync(path+'.runs', JSON.stringify(run)+'\\n')
    })
  }
  return child
}
const get = https.get
https.get = (opts, receive) => {
  if (opts.hostname !== '100.64.0.1' && opts.servername !== name) return get(opts, receive)
  const port = Number(JSON.parse(fs.readFileSync(path, 'utf8')).TCP[443].TCPForward.split(':')[1])
  if (opts.hostname !== '100.64.0.1' || opts.servername !== name || opts.headers.Host !== name || Number(opts.port) !== 443 || opts.rejectUnauthorized === false || !opts.signal || !port) throw Error('wrong private address')
  fs.appendFileSync(path+'.probes', '1')
  const shape = fs.existsSync(path+'.shape') ? fs.readFileSync(path+'.shape','utf8') : 'running'
  const reply = () => {
    const response = Readable.from([shape === 'wrong-answer' ? 'Something else' : 'Open this address on your phone.\\n'])
    receive(Object.assign(response, { statusCode:403, complete:true }))
  }
  if (shape === 'silent') {
    const pending = new EventEmitter()
    const marker = path+'.pending'
    const gate = createServer(socket => {
      socket.end()
      if (opts.signal.aborted) return
      opts.signal.removeEventListener('abort', abort)
      close()
      reply()
    })
    const close = () => {
      gate.close()
      fs.rmSync(marker, { force:true })
    }
    const abort = () => {
      close()
      pending.emit('error', opts.signal.reason)
    }
    opts.signal.addEventListener('abort', abort, { once:true })
    gate.listen(0, '127.0.0.1', () => {
      if (opts.signal.aborted) return
      fs.writeFileSync(marker+'.opening', String(gate.address().port))
      fs.renameSync(marker+'.opening', marker)
    })
    return pending
  }
  queueMicrotask(reply)
  return new EventEmitter()
}
syncBuiltinESMExports()
fs.writeFileSync(path+'.https', 'ready')
`)
      return `--import=${pathToFileURL(loader).href}`
    },
    probes: () => existsSync(`${proxy}.probes`) ? readFileSync(`${proxy}.probes`).length : 0,
    probePending: () => existsSync(`${proxy}.pending`),
    async answerProbe() {
      const socket = connect(Number(readFileSync(`${proxy}.pending`, 'utf8')), '127.0.0.1')
      socket.resume()
      await once(socket, 'end')
    },
    statusRuns: () => existsSync(`${proxy}.runs`) ? readFileSync(`${proxy}.runs`, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    peers: () => existsSync(`${proxy}.peers`) ? readFileSync(`${proxy}.peers`, 'utf8').trim().split('\n') : [],
    calls: () => asked().length,
    asked,
    become: shape => writeFileSync(`${proxy}.shape`, shape),
  }
}
