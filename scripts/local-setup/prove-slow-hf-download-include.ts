import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { hfVenvSteps } from '../../src/models/hosting/bank.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform !== 'win32') {
  const probe = spawnSync('python3', ['-I', '-c', 'import ensurepip'], { encoding: 'utf8', timeout: 15_000 })
  if (probe.status !== 0) {
    skipProof('hf-download-include', `python3 ensurepip/venv is unavailable on this host (${(probe.stderr || probe.stdout || String(probe.error ?? '')).trim().split('\n')[0] ?? 'no ensurepip'})`)
  }
}

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const rev = '1111111111111111111111111111111111111111'

const repos: Record<string, Record<string, Buffer>> = {
  'proof/two-file-gguf': {
    'Qwen3.5-0.8B-Q4_K_M.gguf': Buffer.from('GGUF_MODEL_PAYLOAD_' + 'A'.repeat(8192)),
    'mmproj-F16.gguf': Buffer.from('GGUF_MMPROJ_PAYLOAD_' + 'B'.repeat(4096)),
    'Qwen3.5-0.8B-Q8_0.gguf': Buffer.from('DECOY_NOT_REQUESTED_' + 'Z'.repeat(1024)),
  },
  'proof/three-shard-gguf': {
    'Q4_K_M/model-00001-of-00003.gguf': Buffer.from('SHARD_ONE_' + '1'.repeat(4096)),
    'Q4_K_M/model-00002-of-00003.gguf': Buffer.from('SHARD_TWO_' + '2'.repeat(4096)),
    'Q4_K_M/model-00003-of-00003.gguf': Buffer.from('SHARD_THREE_' + '3'.repeat(4096)),
    'Q8_0/decoy.gguf': Buffer.from('DECOY_SHARD_' + '9'.repeat(1024)),
  },
  'proof/single-gguf': {
    'single-model.gguf': Buffer.from('SINGLE_FILE_PAYLOAD_' + 'S'.repeat(4096)),
    'unused-other.gguf': Buffer.from('DECOY_SINGLE_' + 'X'.repeat(1024)),
  },
}

const hub = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const treeMatch = /^\/api\/models\/([^/]+\/[^/]+)\/tree\/[^/]+$/.exec(url.pathname)
  if (treeMatch && repos[treeMatch[1]!]) {
    const repoFiles = repos[treeMatch[1]!]!
    const items = Object.entries(repoFiles).map(([path, buf]) => ({
      type: 'file',
      path,
      size: buf.length,
      oid: sha256(buf),
    }))
    const body = JSON.stringify(items)
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }).end(body)
    return
  }
  const infoMatch = /^\/api\/models\/([^/]+\/[^/]+)(?:\/revision\/[^/]+)?$/.exec(url.pathname)
  if (infoMatch && repos[infoMatch[1]!]) {
    const repoFiles = repos[infoMatch[1]!]!
    const body = JSON.stringify({
      id: infoMatch[1]!,
      sha: rev,
      siblings: Object.keys(repoFiles).map(rfilename => ({ rfilename })),
    })
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }).end(body)
    return
  }
  const fileMatch = /^\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/.exec(url.pathname)
  if (fileMatch && repos[fileMatch[1]!]?.[fileMatch[2]!]) {
    const buf = repos[fileMatch[1]!]![fileMatch[2]!]!
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(buf.length),
      etag: `"${sha256(buf)}"`,
      'x-repo-commit': rev,
    })
    if (req.method === 'HEAD') res.end()
    else res.end(buf)
    return
  }
  res.writeHead(404).end('not found')
})

const work = mkdtempSync(join(tmpdir(), 'prove-hf-include-'))
const config = join(work, 'config')
const home = join(work, 'home')
const repoDir = join(work, 'repo')
const bankDir = join(work, 'bank')
const stubDir = join(work, 'first-python')
const stubLog = join(work, 'first-python.log')
const STUB_WORDS = 'Error: the stand-in Python cannot make an environment'
const stubbed = process.platform !== 'win32'
const stubVenvAsks = (): number => (existsSync(stubLog) ? readFileSync(stubLog, 'utf8').split('\n').filter(line => line === 'venv').length : 0)

try {
  for (const dir of [config, home, repoDir, bankDir, stubDir, join(config, 'host', 'pods'), join(config, 'host', 'logs')]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(stubDir, 'python3'), `#!/bin/sh\ncase " $* " in\n  *" -m venv "*) echo venv >> '${stubLog}'; echo '${STUB_WORDS}' >&2; exit 1;;\n  *sys.executable*) echo "$0"; exit 0;;\nesac\nexit 2\n`)
  chmodSync(join(stubDir, 'python3'), 0o755)
  seedFirstRun(config, [repoDir])
  await new Promise<void>(resolve => hub.listen(0, '127.0.0.1', resolve))
  const hubPort = (hub.address() as { port: number }).port
  const hubUrl = `http://127.0.0.1:${hubPort}`

  const dist = builtDist()
  const node = nodeBinPath()
  const hostHome = process.env.HOME ?? ''
  const pipCache = process.env.PIP_CACHE_DIR || [join(hostHome, 'Library', 'Caches', 'pip'), join(hostHome, '.cache', 'pip')].find(p => hostHome !== '' && existsSync(p))
  const env: Record<string, string> = {
    PATH: stubbed ? `${stubDir}${delimiter}${process.env.PATH ?? ''}` : (process.env.PATH ?? ''),
    HOME: home,
    TMPDIR: tmpdir(),
    ...(pipCache ? { PIP_CACHE_DIR: pipCache } : {}),
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_HOST_HF_API_BASE: hubUrl,
    HF_ENDPOINT: hubUrl,
    HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
  }

  const runBankJob = async (
    id: string,
    model: string,
    wanted: string[],
    opts: { weightFile: string; mmproj?: string; include?: string },
  ): Promise<{ exitCode: number | null; out: string; bankEntry: Record<string, unknown> | undefined; modelDir: string }> => {
    const repoFiles = repos[model]!
    const manifestFiles = wanted.map(path => ({
      path,
      size: repoFiles[path]!.length,
      sha256: sha256(repoFiles[path]!),
    }))
    const totalBytes = manifestFiles.reduce((sum, f) => sum + f.size, 0)
    const recipe = {
      id: `proof-${id}`,
      label: `Proof ${id} · Q4_K_M`,
      model,
      gpu: 'RTX 4090',
      count: 1,
      vramGb: 24,
      diskGb: 30,
      weightsGb: totalBytes / 1e9,
      engine: 'llamacpp',
      image: 'ghcr.io/whq02/mercury-llamacpp:latest',
      cuda: '13.0',
      flags: [],
      source: `https://huggingface.co/${model}`,
      verification: 'documented · proof',
      verified: { by: 'documented', on: '2026-12-09', source: `https://huggingface.co/${model}` },
      weightFile: opts.weightFile,
      ...(opts.mmproj ? { mmproj: opts.mmproj } : {}),
      ...(opts.include ? { include: opts.include } : {}),
      weightManifest: {
        model,
        include: opts.include ?? '',
        revision: rev,
        files: manifestFiles,
      },
    }
    const now = Date.now()
    const gen = `gen-${id}`
    writeFileSync(join(config, 'host', 'pods', `${id}.json`), JSON.stringify({
      vendor: 'runpod',
      id,
      name: `bank-${id}`,
      recipe: recipe.id,
      recipeRow: recipe,
      price: 0,
      startedAt: new Date(now).toISOString(),
      status: 'RUNNING',
      workspace: repoDir,
      jobKind: 'bank',
      bankFolder: bankDir,
      generation: gen,
      jobState: 'queued',
      jobStartedAt: now,
      advancedAt: now,
      step: 'queued',
      log: join(config, 'host', 'logs', `${id}.log`),
      steps: [{ step: 'queued', at: now }],
    }))

    const child = spawn(node, [dist, '--mercury-host-job', id, gen], { cwd: repoDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    const exitCode = await new Promise<number | null>(resolve => {
      const timer = setTimeout(() => { child.kill('SIGTERM'); resolve(null) }, 300_000)
      child.once('close', code => { clearTimeout(timer); resolve(code) })
    })
    const bankJsonPath = join(config, 'host', 'bank.json')
    const registry = existsSync(bankJsonPath) ? JSON.parse(readFileSync(bankJsonPath, 'utf8')) as { models?: Record<string, Record<string, unknown>> } : {}
    const modelDir = join(bankDir, model.replaceAll('/', '--'))
    const bankEntry = Object.values(registry.models ?? {}).find(entry => entry.path === modelDir)
    return { exitCode, out, bankEntry, modelDir }
  }

  const verifyPulled = (model: string, modelDir: string, wanted: string[], decoys: string[]): { ok: boolean; detail: Record<string, unknown> } => {
    const repoFiles = repos[model]!
    const missing: string[] = []
    const badBytes: string[] = []
    const leakedDecoys: string[] = []
    for (const rel of wanted) {
      const full = join(modelDir, ...rel.split('/'))
      if (!existsSync(full)) { missing.push(rel); continue }
      if (!readFileSync(full).equals(repoFiles[rel]!)) badBytes.push(rel)
    }
    for (const rel of decoys) {
      if (existsSync(join(modelDir, ...rel.split('/')))) leakedDecoys.push(rel)
    }
    const hasSums = existsSync(join(modelDir, 'SHA256SUMS'))
    return { ok: missing.length === 0 && badBytes.length === 0 && leakedDecoys.length === 0 && hasSums, detail: { missing, badBytes, leakedDecoys, hasSums } }
  }

  const twoFileWanted = ['Qwen3.5-0.8B-Q4_K_M.gguf', 'mmproj-F16.gguf']
  const twoFile = await runBankJob('two-file', 'proof/two-file-gguf', twoFileWanted, {
    weightFile: 'Qwen3.5-0.8B-Q4_K_M.gguf',
    mmproj: 'mmproj-F16.gguf',
  })
  const twoFileCheck = verifyPulled('proof/two-file-gguf', twoFile.modelDir, twoFileWanted, ['Qwen3.5-0.8B-Q8_0.gguf'])
  check(
    'two-file GGUF + vision projector pull delivers both files with exact bytes and seals SHA256SUMS',
    twoFile.exitCode === 0 && twoFileCheck.ok && !twoFile.bankEntry?.error && Boolean(twoFile.bankEntry?.verifiedAt),
    { exitCode: twoFile.exitCode, bankEntry: twoFile.bankEntry, twoFileCheck, out: twoFile.out.slice(-400) },
  )

  const venvPy = join(home, '.local', 'share', 'mercury-host', 'hf', 'bin', 'python')
  if (stubbed) {
    check(
      'the first python3 on PATH cannot make an environment: it is asked once and passed over, and the pull is made with the next python3',
      twoFile.exitCode === 0 && twoFileCheck.ok && stubVenvAsks() === 1 && existsSync(venvPy),
      { exitCode: twoFile.exitCode, asks: stubVenvAsks(), venv: existsSync(venvPy), out: twoFile.out.slice(-400) },
    )
  }

  const threeShardWanted = [
    'Q4_K_M/model-00001-of-00003.gguf',
    'Q4_K_M/model-00002-of-00003.gguf',
    'Q4_K_M/model-00003-of-00003.gguf',
  ]
  const threeShard = await runBankJob('three-shard', 'proof/three-shard-gguf', threeShardWanted, {
    weightFile: 'Q4_K_M/model-00001-of-00003.gguf',
    include: '*Q4_K_M*',
  })
  const threeShardCheck = verifyPulled('proof/three-shard-gguf', threeShard.modelDir, threeShardWanted, ['Q8_0/decoy.gguf'])
  check(
    'three-shard GGUF pull delivers all 3 shards with exact bytes and seals SHA256SUMS',
    threeShard.exitCode === 0 && threeShardCheck.ok && !threeShard.bankEntry?.error && Boolean(threeShard.bankEntry?.verifiedAt),
    { exitCode: threeShard.exitCode, bankEntry: threeShard.bankEntry, threeShardCheck, out: threeShard.out.slice(-400) },
  )

  const singleWanted = ['single-model.gguf']
  const single = await runBankJob('single', 'proof/single-gguf', singleWanted, {
    weightFile: 'single-model.gguf',
  })
  const singleCheck = verifyPulled('proof/single-gguf', single.modelDir, singleWanted, ['unused-other.gguf'])
  check(
    'single-file GGUF pull delivers the file with exact bytes and seals SHA256SUMS',
    single.exitCode === 0 && singleCheck.ok && !single.bankEntry?.error && Boolean(single.bankEntry?.verifiedAt),
    { exitCode: single.exitCode, bankEntry: single.bankEntry, singleCheck, out: single.out.slice(-400) },
  )

  if (stubbed) {
    check('an environment that works is kept: the two later pulls ask no Python to make it again', stubVenvAsks() === 1, { asks: stubVenvAsks() })
    const tools = join(work, 'tools')
    mkdirSync(tools)
    for (const tool of ['mkdir', 'tail']) symlinkSync(Bun.which(tool)!, join(tools, tool))
    const own = join(work, 'no-python')
    const none = spawnSync('/bin/sh', ['-c', 'set -eu\n' + hfVenvSteps(own, join(own, 'hf')).join('\n')], { encoding: 'utf8', timeout: 60_000, env: { PATH: `${stubDir}${delimiter}${tools}` } })
    check(
      'where no python3 on PATH can make the environment the pull stops there, and its words name the Python, the step and what that Python said',
      none.status === 1 && none.stderr.includes(`${join(stubDir, 'python3')} -I -m venv failed:\n${STUB_WORDS}\n`) && none.stderr.trimEnd().endsWith(`-m venv failed with every python3 on PATH: ${join(stubDir, 'python3')}`),
      { status: none.status, stderr: none.stderr.slice(-600) },
    )
  }
  const pyInfo = existsSync(venvPy)
    ? execFileSync(venvPy, ['-c', 'import importlib.metadata, sys; print(f"{sys.version_info[0]}.{sys.version_info[1]} {importlib.metadata.version(\'huggingface_hub\')}")'], { encoding: 'utf8' }).trim()
    : 'missing'
  const [pyVer, hfVer] = pyInfo.split(' ')
  const [maj, min] = (pyVer ?? '0.0').split('.').map(Number)
  const expectedHfVer = (maj ?? 0) > 3 || ((maj ?? 0) === 3 && (min ?? 0) >= 10) ? '2.2.0' : '1.8.0'
  check(
    `installed hf venv pins huggingface_hub==${expectedHfVer} for Python ${pyVer ?? 'unknown'}`,
    hfVer === expectedHfVer,
    { pyInfo, expectedHfVer },
  )
} finally {
  hub.close()
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ hf download include: two-file model+projector, three-shard GGUF, single-file pull, and pinned huggingface_hub all pass' : `❌ hf download include: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
