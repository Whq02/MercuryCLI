import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { anthropicReply, openCloudBox, rowsOf, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const OWN = 'proof-model'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

type Address = { url: string; calls: number; waiting: number; shells: string[]; holdNext(): void; release(): void; close(): void }
const address = async (): Promise<Address> => {
  let holding = false
  let open: (() => void) | undefined
  const self: Address = { url: '', calls: 0, waiting: 0, shells: [], holdNext: () => { holding = true }, release: () => open?.(), close: () => { server.closeAllConnections(); server.close() } }
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', async () => {
      const path = (request.url ?? '').split('?')[0]!
      const chat = path.endsWith('/chat/completions')
      if (!chat && !path.startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: OWN, object: 'model' }] }))
      self.calls++
      if (holding) {
        holding = false
        self.waiting++
        await new Promise<void>(released => { open = released })
        self.waiting--
      }
      const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean }
      const shell = self.shells.shift()
      if (!chat) return anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(shell === undefined ? {} : { shell }) })
      const chunk = (delta: object, finish: string | null, usage?: object): string => `data: ${JSON.stringify({ id: 'chatcmpl-proof', object: 'chat.completion.chunk', created: 0, model: asked.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) })}\n\n`
      const said = shell === undefined ? { role: 'assistant', content: 'Done.' } : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${self.calls}`, type: 'function', function: { name: 'Bash', arguments: JSON.stringify({ command: shell, description: 'proof step' }) } }] }
      response.writeHead(200, { 'content-type': 'text/event-stream' }).end(chunk(said, null) + chunk({}, shell === undefined ? 'stop' : 'tool_calls', { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 }) + 'data: [DONE]\n\n')
    })
  })
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
  self.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return self
}
const [users, flags, later] = [await address(), await address(), await address()]
const sends = (to: Address): { environment: { values: { ANTHROPIC_BASE_URL: string } } } => ({ environment: { values: { ANTHROPIC_BASE_URL: to.url } } })

const box = openCloudBox('cloud settings', { ANTHROPIC_API_KEY: 'proof-key', MERCURY_COMPAT_API_KEY: 'proof-compat-key' }, sends(users))
try {
  const config = join(box.work, 'config'), file = join(box.work, 'flag-settings.json')
  const userSettings = (to: Address): void => writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'auto' }, ...sends(to) }))
  const flagSettings = (to: Address): void => writeFileSync(file, JSON.stringify(sends(to)))
  const runners = (): number => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')).length : 0
  const counts = (): number[] => [users.calls, flags.calls, later.calls]
  const agent = async (extra: string[], served: Address, change: () => void | Promise<void>): Promise<{ code: number | null; completed: boolean; said: string }> => {
    served.holdNext()
    served.shells.push('true')
    const run = box.agent(['--model-budget', '5', ...(extra.includes('--model') ? [] : ['--model', MODEL]), ...extra], 'Say the word.')
    const ended = run.ended
    await Promise.race([until('its first model call to be in flight', () => served.waiting === 1), ended])
    await change()
    served.release()
    const done = await ended
    return { code: done.code, completed: rowsOf(done, 'finished').some(row => row.reason === 'completed'), said: (done.stray.join('\n') + done.err).slice(-400) }
  }

  flagSettings(flags)
  const ran = await box.mercury('run', '--model', MODEL, '--config', file, 'Say the word.')
  check('mercury run --config FILE sends its request where the file says and not where the user settings say', ran.status === 0 && JSON.stringify(counts()) === '[0,1,0]', { code: ran.status, counts: counts(), err: ran.stderr.slice(-300) })

  const before = counts()
  const flagged = await agent(['--config', file], flags, () => { flagSettings(later); userSettings(later) })
  userSettings(users)
  check('mercury cloud agent --config FILE does the same: both of the agent\'s model calls go where the file said when the command started, though the file and the user settings were both changed to another address while the first call was in flight', flagged.code === 0 && flagged.completed && JSON.stringify(counts()) === JSON.stringify([before[0], before[1]! + 2, 0]), { flagged, before, counts: counts() })

  const beforeUser = counts()
  const plain = await agent([], users, () => userSettings(later))
  userSettings(users)
  check('without the flag the calls go where the user settings said at the start, and a change to them with a call in flight moves no later call', plain.code === 0 && plain.completed && JSON.stringify(counts()) === JSON.stringify([beforeUser[0]! + 2, beforeUser[1], 0]), { plain, beforeUser, counts: counts() })

  const globalConfig = ['.config.json', '.mercury.json'].map(name => join(config, name)).find(existsSync) ?? join(config, '.mercury.json')
  const endpoint = (to: Address): void => writeFileSync(globalConfig, JSON.stringify({ ...(existsSync(globalConfig) ? JSON.parse(readFileSync(globalConfig, 'utf8')) as object : {}), compatProvider: { baseUrl: `${to.url}/v1`, models: [OWN] } }))
  endpoint(users)
  const beforeOwn = counts()
  const own = await agent(['--model', `compat/${OWN}`, '--max-calls', '6'], users, async () => {
    endpoint(later)
    await new Promise(polled => setTimeout(polled, 2500))
  })
  check('a custom endpoint kept in the global config file is read once too: its address there is changed while the first call is held, two and a half seconds pass, and the second call goes where the first went', own.code === 0 && own.completed && JSON.stringify(counts()) === JSON.stringify([beforeOwn[0]! + 2, beforeOwn[1], 0]), { own, beforeOwn, counts: counts() })

  const inline = await box.mercury('cloud', '--config', '{"view":{}}', 'ci', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'echo', '--config', 'is the command\'s own')
  const echoed = inline.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { type: string; text?: string }).filter(row => row.type === 'log').map(row => row.text).join('')
  check('the flag is taken anywhere before --, inline JSON included, and what follows -- stays the command\'s own', inline.status === 0 && echoed === '--config is the command\'s own\n', { code: inline.status, echoed, out: (inline.stdout + inline.stderr).slice(-400) })

  const kept = runners()
  const missing = await box.mercury('cloud', 'agent', '--config', join(box.work, 'no-such-file.json'), '--target', 'box:proof', '--model-budget', '5', '--model', MODEL, '--', 'Say the word.')
  check('a --config file that is not there ends the command before anything starts, as it does for mercury run', missing.status === 2 && missing.stderr.includes('Settings file not found') && runners() === kept, { code: missing.status, said: (missing.stdout + missing.stderr).slice(-300), runners: runners() - kept })
} finally {
  for (const each of [users, flags, later]) { each.release(); each.close() }
  box.close()
}

console.log(failures === 0 ? '✅ cloud settings: mercury cloud takes --config as mercury run does, and reads its settings once, so a change made while a runner is followed moves none of its model calls' : `❌ cloud settings: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
