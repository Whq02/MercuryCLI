import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STAND_IN = `const [, , control, role, ...argv] = process.argv
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^modal_/i.test(name) || name === 'HOME' || name === 'COLUMNS'))
const reply = await fetch(control, { method: 'POST', body: JSON.stringify({ role, argv, env }) }).then(response => response.json())
if (reply.wait) await new Promise(resolve => setTimeout(resolve, reply.wait))
process.stdout.write(reply.out ?? '')
process.stderr.write(reply.err ?? '')
process.exit(reply.code ?? 0)
`
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
const letters = n => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('')
const stamp = at => new Date(at).toISOString().slice(0, 19).replace('T', ' ') + '+00:00'
const json = value => ({ out: JSON.stringify(value, null, 2) + '\n' })

export async function modalFixture(engineBaseUrl) {
  const dir = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR, 'modal-'))
  const tokenId = 'ak-' + letters(22), tokenSecret = 'as-' + letters(22)
  const state = { mode: '', oddShape: false, failPip: false, failVenv: false, holdStop: false, wakeMs: 40, containerErrors: 0, calls: [], pipCalls: [], constraints: [], venvs: 0, apps: new Map(), tokens: new Map(), volumes: new Map(), deploys: [], billing: [], serverRequests: [], coldStarts: 0 }
  const others = [{ app_id: 'ap-' + letters(22), description: 'my-own-app', state: 'deployed', tasks: '1', created_at: stamp(Date.now() - 86_400_000), stopped_at: null }]
  const bins = { full: join(dir, 'bin'), old: join(dir, 'old-bin'), none: join(dir, 'no-bin') }
  for (const bin of Object.values(bins)) mkdirSync(bin)
  const raise = (env, name, message) => ({ code: 1, err: env.MODAL_TRACEBACK === '1' ? 'Traceback (most recent call last):\n  File "modal/__main__.py", line 35, in main\n    entrypoint_cli()\n' + name + ': ' + message + '\n' : 'Error: ' + message + '\n' })
  const tokenOf = env => {
    if (env.MODAL_TOKEN_ID && env.MODAL_TOKEN_SECRET) return [env.MODAL_TOKEN_ID, env.MODAL_TOKEN_SECRET]
    const file = env.MODAL_CONFIG_PATH ?? join(env.HOME ?? '', '.modal.toml')
    const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    return [/token_id = "([^"]+)"/.exec(text)?.[1], /token_secret = "([^"]+)"/.exec(text)?.[1]]
  }
  const flags = argv => { const out = {}; for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('-')) { const next = argv[i + 1]; out[argv[i]] = next === undefined || next.startsWith('-') && !(argv[i] === '--cmd') ? true : (i++, next) } return out }
  const appNamed = name => [...state.apps.values()].filter(app => app.description === name).at(-1)
  const modal = (args, env) => {
    if (env.MODAL_SERVER_URL || state.mode === 'unreachable') return raise(env, 'ConnectionError', 'Could not connect to the Modal server.')
    if (state.mode === 'silent') return { wait: 120_000 }
    const [id, secret] = tokenOf(env)
    state.usedTokens = [...(state.usedTokens ?? []), id + ':' + secret]
    if (state.mode === 'refuse' || id !== tokenId || secret !== tokenSecret) return raise(env, 'AuthError', 'Token ID ' + id + ' with secret ' + secret + ' is not valid. Check your token.')
    if (state.mode === 'deny') return raise(env, 'PermissionDeniedError', 'Token ' + id + ' has no access to environment main.')
    const command = args.filter(arg => !arg.startsWith('-')).slice(0, 2).join(' ')
    const set = flags(args)
    if (command === 'token info') return { out: 'Token: ' + id + '\nWorkspace: fixture (ac-' + letters(22) + ')\nUser: fixture\n' }
    if (command === 'app list') return state.oddShape ? json({ apps: [] }) : json([...others, ...[...state.apps.values()].map(app => ({ app_id: app.app_id, description: app.description, state: app.state, tasks: String(app.tasks), created_at: app.created_at, stopped_at: app.stopped_at }))])
    if (command === 'server deploy') {
      const [host, , repository] = String(set['--image']).replace('/', '\n/\n').split('\n')
      if (!repository || !(host.includes('.') || host.includes(':') || host === 'localhost')) return { code: 2, err: "Usage: python -m modal server deploy [OPTIONS]\nError: Invalid value for --image: '" + set['--image'] + "' is not a published Modal Image or a registry reference such as 'docker.io/nginx'.\n" }
      state.deploys.push({ args, set })
      const volume = String(set['--volume']).split(':')[0]
      const created = !state.volumes.has(volume)
      if (created) state.volumes.set(volume, { created_at: stamp(Date.now()), files: [] })
      const name = set['--app-name']
      state.apps.set(name + ':' + state.deploys.length, { app_id: 'ap-' + letters(22), object_id: 'fu-' + letters(22), description: name, state: 'deployed', tasks: 0, created_at: stamp(Date.now()), stopped_at: null, startup_timeout: Number(set['--startup-timeout']), gpu: set['--gpu'], awakeAt: 0 })
      return { out: (created ? "Creating Volume '" + volume + "', which does not exist yet.\n" : '') + '✓ Created objects.\n✓ App deployed in 2.1s! 🎉\n' }
    }
    if (command === 'server info' || command === 'server stats' || command === 'server logs') {
      const app = appNamed(args[2].replace(/\/Server$/, ''))
      if (!app || app.state === 'stopped') return raise(env, 'NotFoundError', 'Server ' + args[2] + ' not found.')
      if (command === 'server info') return json({ name: 'Server', object_id: app.object_id, app_id: app.app_id, server_url: proxyOrigin, port: 30000, unauthenticated: false, h2_enabled: false, routing_region: 'us-east', sessioned: false, startup_timeout: app.startup_timeout, exit_grace_period: 0, image_info: { image_name: null, image_id: 'im-' + letters(22) }, cpu: null, memory_mib: null, gpus: [[app.gpu.split(':')[0], Number(app.gpu.split(':')[1])]], ephemeral_disk_mib: null, nonpreemptible: false, compute_regions: null, cloud: null, cluster_info: null, volumes: {}, cloud_bucket_mounts: {}, secrets: [] })
      if (command === 'server stats') return json({ object_id: app.object_id, since: set['--since'], until: new Date().toISOString(), request_count: state.serverRequests.length, request_count_by_status_code: {}, request_rate_per_second: 0, container_started_count: state.coldStarts, container_error_count: state.containerErrors, container_total_count: state.coldStarts, container_creating_at_end_count: 0, request_percentile_stats: {}, container_percentile_stats: {}, inference: null })
      return { out: 'MERCURY_STEP starting engine\nfixture engine ready on 0.0.0.0:30000\n' }
    }
    if (command === 'app stop') {
      const app = appNamed(args[2])
      if (!app) return raise(env, 'NotFoundError', "Could not find a deployed app named '" + args[2] + "'.")
      if (app.state === 'stopped') return { code: 1, err: 'App is already stopped. (Stopped at ' + app.stopped_at + ').\n' }
      app.tasks = 0
      if (state.holdStop) app.state = 'stopping...'
      else { app.state = 'stopped'; app.stopped_at = stamp(Date.now()) }
      return { out: '' }
    }
    if (command === 'workspace proxy-tokens') {
      const verb = args.filter(arg => !arg.startsWith('-'))[2]
      if (verb === 'create') { const key = 'wk-' + letters(22), value = 'ws-' + letters(22); state.tokens.set(key, { name: set['--name'], secret: value }); return json({ 'Modal-Key': key, 'Modal-Secret': value, Authorization: 'Bearer ' + key + '.' + value }) }
      if (verb === 'list') return json([...state.tokens].map(([key, row]) => ({ name: row.name, token_id: key, created_at: stamp(Date.now()), created_by: 'fixture', scoped: false })))
      if (verb === 'delete') { const key = args.filter(arg => !arg.startsWith('-'))[3]; if (!state.tokens.delete(key)) return raise(env, 'NotFoundError', 'Proxy token ' + key + ' not found.'); return { out: "✓ Deleted proxy token '" + key + "'\n" } }
    }
    if (command === 'billing report') return json(state.billing.filter(row => row.interval_start >= set['--start']))
    if (command === 'volume list') return json([{ name: 'my-own-volume', created_at: stamp(Date.now() - 86_400_000), created_by: 'fixture' }, ...[...state.volumes].map(([name, row]) => ({ name, created_at: row.created_at, created_by: 'fixture' }))])
    if (command === 'volume ls') {
      const volume = state.volumes.get(args[2])
      if (!volume) return raise(env, 'NotFoundError', "Volume '" + args[2] + "' not found in environment 'main'.")
      if (!volume.files.length) return raise(env, 'FileNotFoundError', 'No such file or directory: ' + args[3])
      return json(volume.files.map(file => ({ filename: 'weights/' + file.filename, type: 'file', created_modified: stamp(Date.now()), size: file.size })))
    }
    if (command === 'volume delete') return state.volumes.delete(args[2]) ? { out: '' } : raise(env, 'NotFoundError', "Volume '" + args[2] + "' not found in environment 'main'.")
    return { code: 2, err: "Usage: python -m modal [OPTIONS] COMMAND [ARGS]...\nError: No such command '" + args[0] + "'.\n" }
  }
  const answer = ({ role, argv, env }) => {
    state.calls.push({ role, argv, env })
    if (role !== 'venv') {
      if (argv[0] === '-I' && argv[1] === '-c') return { out: (role === 'python3' ? '3 9 ' : '3 15 ') + join(role === 'python3' ? bins.old : bins.full, role) + '\n' }
      if (argv[0] === '-I' && argv[1] === '-m' && argv[2] === 'venv') {
        if (state.failVenv) return { code: 1, err: 'Error: Command returned non-zero exit status 1.\n' }
        state.venvs++
        mkdirSync(join(argv[3], 'bin'), { recursive: true })
        writeFileSync(join(argv[3], 'bin', 'python'), shim('venv'), { mode: 0o755 })
        return { out: '' }
      }
      return { code: 2, err: 'unknown python call\n' }
    }
    if (argv.slice(0, 4).join(' ') === '-I -m pip install') {
      state.pipCalls.push(argv)
      const at = argv.indexOf('-c')
      state.constraints.push(at > 0 && existsSync(argv[at + 1]) ? readFileSync(argv[at + 1], 'utf8') : '')
      return state.failPip ? { code: 1, out: 'Collecting modal==1.7.0\n', err: 'ERROR: Could not find a version that satisfies the requirement modal==1.7.0 (from versions: none)\nERROR: No matching distribution found for modal==1.7.0\n' } : { out: 'Successfully installed modal-1.7.0\n' }
    }
    if (argv.slice(0, 3).join(' ') === '-I -m modal') return argv[3] === '--version' ? { out: 'modal client version: 1.7.0\n' } : modal(argv.slice(3), env)
    return { code: 2, err: 'unknown venv call\n' }
  }
  const control = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let reply
    try { reply = answer(JSON.parse(raw)) } catch (error) { reply = { code: 3, err: 'fixture failure: ' + String(error) + '\n' } }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(reply))
  })
  const proxy = createServer(async (req, res) => {
    const bearer = /^Bearer (wk-[A-Za-z0-9]+)\.(ws-[A-Za-z0-9]+)$/.exec(req.headers.authorization ?? '')
    const token = bearer && state.tokens.get(bearer[1])
    if (!token || token.secret !== bearer[2]) { res.writeHead(401); res.end('missing or invalid proxy token'); return }
    const app = [...state.apps.values()].filter(row => row.state === 'deployed').at(-1)
    if (!app) { res.writeHead(404); res.end('no Server'); return }
    state.serverRequests.push({ at: Date.now(), path: req.url, app: app.description })
    if (!app.tasks) {
      if (!app.awakeAt) { app.awakeAt = Date.now() + state.wakeMs; state.coldStarts++ }
      if (Date.now() < app.awakeAt) { res.writeHead(503); res.end('Server has no active containers; a container is starting'); return }
      app.tasks = 1
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const answer = await fetch(new URL(engineBaseUrl).origin + req.url, { method: req.method, headers: { 'content-type': req.headers['content-type'] ?? 'application/json' }, ...(raw ? { body: raw } : {}) })
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' }); res.end(Buffer.from(await answer.arrayBuffer()))
  })
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve))
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const controlUrl = 'http://127.0.0.1:' + control.address().port + '/cli'
  const proxyOrigin = 'http://127.0.0.1:' + proxy.address().port
  writeFileSync(join(dir, 'stand-in.mjs'), STAND_IN)
  const shim = role => '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(join(dir, 'stand-in.mjs')) + ' ' + quote(controlUrl) + ' ' + role + ' "$@"\n'
  writeFileSync(join(bins.full, 'python3.15'), shim('python3.15'), { mode: 0o755 })
  writeFileSync(join(bins.old, 'python3'), shim('python3'), { mode: 0o755 })
  const sleep = name => { const app = appNamed(name); app.tasks = 0; app.awakeAt = 0 }
  const close = () => Promise.all([control, proxy].map(server => new Promise(resolve => { server.close(resolve); server.closeAllConnections() })))
  return { dir, bins, state, tokenId, tokenSecret, key: tokenId + ':' + tokenSecret, proxyOrigin, appNamed, sleep, close }
}
