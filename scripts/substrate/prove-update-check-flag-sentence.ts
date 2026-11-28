#!/usr/bin/env bun
import { mkdtempSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const VERSION = '9.9.9'
const FLAG = 'MERCURY_UPDATE_NOTICE'
const NAMED = ['accept', 'user-agent', 'x-github-api-version']
const TRANSPORT = /^(host|connection|accept-encoding|accept-language|sec-fetch-.*)$/

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
  if (!cond) failures++
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'update-check-sentence-')))
;(globalThis as Record<string, unknown>).MACRO = { VERSION }
process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
delete process.env.MERCURY_HOME
delete process.env.MERCURY_UPDATE_CHANNEL_REPO
process.env.MERCURY_GH_CMD = JSON.stringify([join(scratch, 'absent', 'gh')])

const asks: Array<{ url: string; headers: Record<string, string> }> = []
const github = createServer((req, res) => {
  asks.push({ url: req.url ?? '', headers: Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, String(value)])) })
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end('[]')
})
await new Promise<void>(done => github.listen(0, '127.0.0.1', done))
process.env.MERCURY_UPDATE_API_BASE_URL = `http://127.0.0.1:${(github.address() as AddressInfo).port}`

try {
  const { channelRepoSlug, listChannelReleases } = await import('../../src/platform/update-channel/channelTransport.ts')
  const { parsePrivateVersion } = await import('../../src/platform/update-channel/channelCore.ts')
  const { getFlagSpec } = await import('../../src/platform/substrate/flagRegistry.ts')
  const installed = parsePrivateVersion(VERSION)
  if (installed === null) throw new Error(`${VERSION} is not a channel version`)
  const listed = await listChannelReleases(channelRepoSlug(), installed)
  const own = asks.map(ask => Object.keys(ask.headers).filter(name => !TRANSPORT.test(name)).sort())
  const summary = getFlagSpec(FLAG)?.summary ?? ''
  const where = `the summary in the ${FLAG} row of the flag registry names what anonymousHeaders in src/platform/update-channel/channelTransport.ts sends`

  console.log('the update check: what each request carries, and what its flag says it carries')
  check('the newest-release redirect, then the release list, are each read once, anonymously', listed.state === 'ok' && JSON.stringify(asks.map(ask => ask.url)) === JSON.stringify([`/${channelRepoSlug()}/releases/latest`, `/repos/${channelRepoSlug()}/releases?per_page=50`]), JSON.stringify({ listed: listed.state, asks: asks.map(one => one.url) }))
  check('each request names Mercury and its version', asks.every(ask => ask.headers['user-agent'] === `mercury/${VERSION}`), JSON.stringify(asks.map(ask => ask.headers)))
  check('each request carries no sign-in and nothing else of its own making', own.every(names => JSON.stringify(names) === JSON.stringify(NAMED)) && asks.every(ask => ask.headers.authorization === undefined && ask.headers.cookie === undefined), JSON.stringify(own))
  check('the flag says the request carries user-agent: mercury/<version>', summary.includes('user-agent: mercury/<version>'), where)
} finally {
  github.close()
  removeScratch(scratch)
}

console.log(`\n${failures === 0 ? '✅' : '❌'} the update check and its flag's sentence: ${failures} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
