const BOOT_SCRIPT =
  'set -eu\numask 077\ntest "$(uname -s)" = Linux\ntest "$(uname -m)" = x86_64\ncd -P /workspace/mercury-media\nIFS= read -r digest\nIFS= read -r token\nbundle="/workspace/mercury-media/bundles/$digest"\nif ! test -x node/bin/node; then\n  curl -fL --retry 3 \'https://nodejs.org/dist/v26.14.0/node-v26.14.0-linux-x64.tar.gz\' -o node.tar.gz\n  printf \'%s  %s\\n\' \'a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c\' node.tar.gz | sha256sum -c -\n  mkdir -p node\n  tar xzf node.tar.gz --strip-components=1 -C node\n  rm node.tar.gz\nfi\nfor bin in unzip ffmpeg setsid git cmake c++; do\n  if ! command -v "$bin" >/dev/null; then\n    test "$(id -u)" = 0\n    apt-get update\n    DEBIAN_FRONTEND=noninteractive apt-get install -y unzip ffmpeg util-linux git cmake build-essential\n    break\n  fi\ndone\nnode/bin/node --input-type=module -e \'import {readFileSync,writeFileSync} from "node:fs";import {createHash} from "node:crypto";const dir=process.argv[1];const {files}=JSON.parse(readFileSync(dir+"/manifest.json","utf8"));for(const [name,hash] of Object.entries(files)){if(createHash("sha256").update(readFileSync(dir+"/"+name)).digest("hex")!==hash)throw Error(name+" does not match its manifest")}writeFileSync("server.json",JSON.stringify({root:process.cwd()+"/data",port:30080,token:readFileSync(0,"utf8").trim()}),{mode:384})\' "$bundle" <<EOF\n$token\nEOF\nif test -s server.pid && kill -0 "$(cat server.pid)" 2>/dev/null; then exit 0; fi\nexport MEDIA_ROOT="$PWD/data"\nexport PATH=/workspace/mercury-media/node/bin:$PATH\nnohup nohup setsid node/bin/node "$(realpath "$bundle/remote-server.js")" /workspace/mercury-media/server.json </dev/null >server.log 2>&1 &\necho $! >server.pid\n'
const PROBE_SCRIPT =
  'import json, os, shutil, subprocess\np="/workspace" if os.path.isdir("/workspace") else "/"\ngpu=subprocess.check_output(["nvidia-smi","--query-gpu=memory.free","--format=csv,noheader,nounits"],text=True)\nprint(json.dumps({"totalMemoryBytes":os.sysconf("SC_PAGE_SIZE")*os.sysconf("SC_PHYS_PAGES"),"usableMemoryBytes":max(float(v)*1024**2 for v in gpu.splitlines()),"freeBytes":shutil.disk_usage(p).free}))'

;(async function () {
  const fs = require('node:fs')
  const path = require('node:path')
  const crypto = require('node:crypto')
  const { spawn } = require('node:child_process')
  const { createServer } = require('node:net')
  const { pathToFileURL } = require('node:url')
  const { action, id, name, ssh, scp, target, server, stateFile, root, args } =
    JSON.parse(process.argv[1])
  const base = path.dirname(stateFile),
    activity = path.join(base, 'activity.json'),
    dir = path.dirname(server)
  const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'))
  const publish = (p, x) => {
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 })
    const tmp = p + '.' + process.pid
    fs.writeFileSync(tmp, JSON.stringify(x) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, p)
  }
  let state = fs.existsSync(stateFile) ? read(stateFile) : null
  if (
    state &&
    (state.id !== id ||
      !/^[a-f0-9]{64}$/.test(state.token) ||
      !Number.isInteger(state.port) ||
      state.port < 1024 ||
      state.port > 65535)
  )
    throw Error('Invalid media host state.')
  let active = new Set()
  const run = (program, argv, input = '') =>
    new Promise((resolve, reject) => {
      let stdout = '',
        stderr = ''
      const child = spawn(program, argv, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      active.add(child)
      child.on('error', reject)
      child.on('close', (code) => {
        active.delete(child)
        if (code !== 0)
          reject(Error(stderr.trim() || program + ' exited ' + code))
        else resolve(stdout)
      })
      child.stdout.setEncoding('utf8').on('data', (x) => (stdout += x))
      child.stderr.setEncoding('utf8').on('data', (x) => (stderr += x))
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    })
  const emit = (x) => process.stdout.write(JSON.stringify(x) + '\n')
  const install = async () => {
    const manifest = fs.readFileSync(path.join(dir, 'manifest.json'))
    const { files } = JSON.parse(manifest)
    if (!files['remote-server.js'])
      throw Error('Media extension is missing. Reinstall Mercury.')
    const digest = crypto
      .createHash('sha256')
      .update(manifest)
      .digest('hex')
      .slice(0, 24)
    const originals = Object.entries(files).map(([file, sum]) => {
      if (!/^[a-zA-Z0-9._-]+$/.test(file))
        throw Error('Invalid media manifest.')
      const p = path.join(dir, file)
      if (
        crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') !==
        sum
      )
        throw Error(file + ' does not match its manifest')
      return p
    })
    state ??= {
      id,
      name,
      port: 30080,
      token: crypto.randomBytes(32).toString('hex'),
    }
    publish(stateFile, state)
    publish(activity, { at: Date.now() })
    await run(
      'ssh',
      [
        ...ssh,
        'umask 077; IFS= read -r digest; mkdir -p "/workspace/mercury-media/bundles/$digest"',
      ],
      digest + '\n',
    )
    await run('scp', [
      ...scp,
      ...originals,
      path.join(dir, 'manifest.json'),
      target + ':/workspace/mercury-media/bundles/' + digest + '/',
    ])
    await run('ssh', [...ssh, BOOT_SCRIPT], digest + '\n' + state.token + '\n')
  }
  const probe = async () => {
    const facts = JSON.parse(
      await run('ssh', [...ssh, 'python3 -'], PROBE_SCRIPT),
    )
    return {
      ...facts,
      catalogue: read(path.join(dir, 'catalog.json')),
      config: {},
      runtime: { installed: false },
      files: [],
    }
  }
  if (action === 'setup') await install()
  const saveSnapshot = (value) => {
    const p = path.join(root, 'config.json')
    const old = fs.existsSync(p) ? read(p) : {}
    const { imageModel, videoModel } = value.config
    if (value.catalogue) {
      const shipped = read(path.join(dir, 'catalog.json'))
      const models = new Set(shipped.models.map(item => item.id))
      const files = new Set(shipped.files.map(item => item.path))
      publish(path.join(root, 'catalog.json'), {
        models: value.catalogue.models.filter(item => !models.has(item.id)),
        files: value.catalogue.files.filter(item => !files.has(item.path)),
      })
    }
    publish(p, { ...old, imageModel, videoModel })
    publish(path.join(root, 'host.json'), {
      installed: value.runtime.installed,
      location: name,
    })
    emit(value)
  }
  if (!state && action === 'snapshot') return saveSnapshot(await probe())
  if (!state) throw Error('Media runtime missing · /imagesetup')
  const pending = new Set()
  const relay = createServer((socket) => {
    const child = spawn('ssh', ['-W', '127.0.0.1:' + state.port, ...ssh], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    active.add(child)
    pending.add(socket)
    child.stderr.resume()
    child.on('error', () => socket.destroy())
    child.stdin.on('error', () => socket.destroy())
    child.on('close', () => {
      active.delete(child)
      socket.end()
    })
    socket.on('error', () => child.kill())
    socket.on('close', () => {
      pending.delete(socket)
      child.kill()
    })
    socket.pipe(child.stdin)
    child.stdout.pipe(socket)
  })
  const end = () => {
    for (const socket of pending) socket.destroy()
    for (const child of active) child.kill()
    relay.close()
  }
  process.on('exit', end)
  process.once('SIGTERM', () => {
    end()
    process.exit(143)
  })
  await new Promise((resolve, reject) =>
    relay.on('error', reject).listen(0, '127.0.0.1', resolve),
  )
  const url = 'http://127.0.0.1:' + relay.address().port
  const file = path.join(base, 'link-' + process.pid + '.json')
  publish(file, { ...state, url })
  process.on('exit', () => fs.rmSync(file, { force: true }))
  const send = async (route, method = 'GET', data) => {
    const res = await fetch(url + route, {
      method,
      headers: {
        authorization: 'Bearer ' + state.token,
        'content-type': 'application/json',
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      redirect: 'error',
    })
    if (!res.ok) throw Error((await res.text()) || res.statusText)
    return res
  }
  if (action === 'serve') {
    process.stdin.once('end', end)
    process.env.MEDIA_REMOTE_STATE = file
    process.env.MEDIA_REMOTE_ID = id
    process.env.MEDIA_REMOTE_ACTIVITY = activity
    process.env.MEDIA_ROOT = root
    const client = path.join(dir, 'remote-client.js')
    process.argv[1] = client
    await import(pathToFileURL(client).href)
    return
  }
  try {
    if (action === 'snapshot') {
      let snap
      try {
        snap = await (await send('/snapshot')).json()
      } catch {
        snap = await probe()
      }
      saveSnapshot(snap)
    } else if (action === 'defaults') emit(await (await send('/config')).json())
    else if (action === 'set') {
      await send('/config', 'PUT', args)
      emit({})
    } else if (action === 'activity') {
      const { at, now } = await (await send('/activity')).json()
      if (!Number.isFinite(at) || !Number.isFinite(now))
        throw Error('Media setup returned an unreadable response.')
      if (at > 0) publish(activity, { at: Date.now() - Math.max(0, now - at) })
      emit({})
    } else if (action === 'setup') {
      const { setTimeout: pause } = require('node:timers/promises')
      let ready = false
      for (let i = 0; i < 60; i++) {
        try {
          await send('/health')
          ready = true
          break
        } catch (e) {
          if (i === 59) throw e
          await pause(500)
        }
      }
      if (
        ready &&
        args[0] === 'add-model' &&
        args[1] &&
        !/^https?:/.test(args[1])
      ) {
        const { RemoteMediaClient } = await import(
          pathToFileURL(path.join(dir, 'remote-client.js')).href,
        )
        const client = new RemoteMediaClient(root, file)
        try {
          args[1] = await client.upload(
            path.resolve(args[1]),
            undefined,
            new AbortController().signal,
          )
        } finally {
          client.close()
        }
      }
      const res = await send('/setup', 'POST', args)
      for await (const data of res.body) process.stdout.write(data)
    }
  } finally {
    end()
  }
})().catch((error) => {
  process.stderr.write(error.message + '\n')
  process.exit(1)
})
