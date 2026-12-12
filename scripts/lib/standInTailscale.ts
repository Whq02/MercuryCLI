import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { nodeBinPath } from './nodeBin.ts'

export type TailscaleShape = 'running' | 'stopped' | 'signed-out' | 'other-login' | 'no-names' | 'consent' | 'busy'

export type StandInTailscale = {
  readonly address: string
  readonly proxy: string
  readonly consent: string
  readonly env: { readonly MERCURY_TAILSCALE_CMD: string }
  readonly absent: { readonly MERCURY_TAILSCALE_CMD: string }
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
fs.appendFileSync(path + '.calls', args.join(' ') + '\\n')
const host = ${JSON.stringify(HOST)}
const shape = fs.existsSync(path + '.shape') ? fs.readFileSync(path + '.shape', 'utf8') : 'running'
const out = value => console.log(JSON.stringify(value))
if (args.join(' ') === 'status --json') {
  if (shape === 'stopped') { console.error('failed to connect to local tailscaled; it doesn’t appear to be running'); process.exit(1) }
  if (shape === 'signed-out') out({ BackendState:'NeedsLogin', Self:{ DNSName:'', UserID:0, TailscaleIPs:[] }, User:null })
  else out({ BackendState:'Running', Self:{ DNSName:shape === 'no-names' ? '' : host+'.', UserID:1, TailscaleIPs:['100.64.0.1'] }, User:{1:{LoginName:shape === 'other-login' ? 'other@example.test' : 'owner@example.test'}} })
}
else if (args.join(' ') === 'serve status --json') {
  if (fs.existsSync(path + '.started') && !fs.existsSync(path + '.resume')) fs.writeFileSync(path + '.verified', 'yes')
  if (shape === 'busy') out({ TCP:{443:{HTTPS:true}}, Web:{[host+':443']:{ Handlers:{'/':{Proxy:'http://127.0.0.1:3000'}} }} })
  else out(fs.existsSync(path) ? JSON.parse(fs.readFileSync(path)) : null)
}
else if (args.slice(0,3).join(' ') !== 'serve --bg --https=443') process.exit(2)
else if (args[4] === 'off') {
  if (fs.existsSync(path + '.hold') && fs.readFileSync(path + '.hold', 'utf8')) process.exit(1)
  fs.unlinkSync(path)
}
else if (shape === 'consent') { console.log('Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         ${CONSENT}\\n'); process.exit(1) }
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
    calls: () => asked().length,
    asked,
    become: shape => writeFileSync(`${proxy}.shape`, shape),
  }
}
