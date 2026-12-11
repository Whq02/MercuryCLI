#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { promptOutcome } from '../lib/rows.ts'
import { hostRunner } from '../lib/runnerHost.ts'

const [dist, , , cwd, node, home, url, command] = process.argv.slice(2)
if (dist === undefined || cwd === undefined || node === undefined || home === undefined || url === undefined || command === undefined) {
  console.error('usage: host-that-grants.ts <mercury.mjs> daemon run <folder> <node> <home> <model address> <command to grant>')
  process.exit(2)
}
const host = hostRunner({
  dist,
  node,
  cwd,
  home,
  env: { HOME: home, MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'own-key', ANTHROPIC_BASE_URL: url },
})
host.onAsk(() => ({ outcome: 'allow', rules: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: command }], behavior: 'allow', destination: 'localSettings' }] }))
await host.initialize({ holds_asks: true })
const prompt = randomUUID()
await host.prompt('run the command', { id: prompt })
await host.waitFor('the hosted turn ends', () => promptOutcome(host.rows, prompt) !== undefined, 90_000)
await Bun.sleep(1500)
const code = await host.stop()
console.log(`hosted runner: ${host.asks.length} ask(s) answered with a rule, exit ${code}`)
