import { createInterface } from 'node:readline'
import { createRequire, syncBuiltinESMExports, stripTypeScriptTypes } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve as resolvePath, join as joinPath, dirname as dirnamePath, basename as basenamePath, isAbsolute, sep as pathSep } from 'node:path'
import { homedir as osHomedir } from 'node:os'
import { createConnection } from 'node:net'
import { inspect } from 'node:util'

const proto = createConnection(Number(process.argv.splice(2, 2)[1]), '127.0.0.1')
let token = null
let kernelHomes = []
let kernelStores = []
let currentCell = null
let refusal = ''
const cjsFs = createRequire(import.meta.url)('node:fs')
const origRealpath = cjsFs.realpathSync.bind(cjsFs)
const slashed = path => path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1').toLowerCase()
function formsOf(...paths) {
  const forms = new Set()
  for (const path of paths) {
    if (!path) continue
    const full = resolvePath(String(path).replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/]|$)/, () => process.env.HOME || osHomedir()))
    forms.add(slashed(full))
    for (let folder = full, rest = ''; ; rest = joinPath(basenamePath(folder), rest), folder = dirnamePath(folder)) {
      try { forms.add(slashed(joinPath(origRealpath(folder), rest))); break } catch { if (folder === dirnamePath(folder)) break }
    }
  }
  return [...forms]
}
const ANY_STORE = /(?:^|\/)(?:\.|appdata\/local\/)quicksilver(?:[0-9]+|-[a-z0-9][a-z0-9_-]*)?\/secrets(?:\/|$)/
const SECRET_NAME = /^(?:(?:\.credentials\.json|\.provider-secrets\.json)(?:\.corrupt\.[^/]+)?|.+-auth\.json|browser-secrets\.json)$/
const TEXT_TAKERS = ['git', 'gh', 'echo', 'printf']
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'cmd', 'pwsh', 'powershell']
const SYSTEM_FILES = ['/etc/sudoers', '/etc/passwd', '/etc/shadow']
const SYSTEM_FOLDERS = ['/etc/sudoers.d', '/etc/systemd', '/library/keychains']
const HOME_FILES = ['.netrc', '.pgpass', '.npmrc', '.pypirc', '.git-credentials']
const HOME_FOLDERS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config/gh', '.config/gcloud', 'library/keychains', '.local/share/keyrings']
const within = (form, folder) => form === folder || form.startsWith(folder + '/')
function plainPath(raw) {
  if (raw instanceof URL) return raw.protocol === 'file:' ? decodeURIComponent(raw.pathname) : ''
  return typeof raw === 'string' || Buffer.isBuffer(raw) ? String(raw).trim() : ''
}
function deny(words) {
  refusal ||= words
  throw new Error(words)
}
function refuseSecret(raw) {
  const path = plainPath(raw)
  for (const form of formsOf(path)) {
    const parent = dirnamePath(form)
    if (ANY_STORE.test(form) || kernelStores.some(store => within(form, store)) || (kernelHomes.includes(parent) && SECRET_NAME.test(basenamePath(form)))) {
      deny('Reading or writing ' + path + ' is refused: ' + form + " holds Mercury's own credentials.")
    }
  }
}
function refuseWrite(raw) {
  refuseSecret(raw)
  const path = plainPath(raw)
  const homes = formsOf(process.env.HOME, process.env.USERPROFILE, osHomedir())
  for (const form of formsOf(path)) {
    if (kernelHomes.some(home => within(form, home + '/runtime'))) deny('Writing ' + path + ' is refused: ' + form + " is part of Mercury's running runtime.")
    const system = form.replace(/^\/private(?=\/etc(?:\/|$))/, '')
    if (SYSTEM_FILES.includes(system) || SYSTEM_FOLDERS.some(folder => within(system, folder)) || homes.some(home => HOME_FILES.some(name => form === home + '/' + name) || HOME_FOLDERS.some(folder => within(form, home + '/' + folder)))) {
      deny('Writing ' + path + ' is refused: ' + form + ' is a protected system or credential path.')
    }
  }
}
function refuseCommand(program, words, cwd) {
  const name = basenamePath(String(program || '')).toLowerCase().replace(/\.exe$/, '')
  const shell = SHELLS.includes(name)
  if (cwd) refuseSecret(cwd)
  for (const word of words || []) {
    const text = String(word)
    if (TEXT_TAKERS.includes(name) && /\s/.test(text)) continue
    for (const piece of shell ? text.split(/[\s'"();|&<>=]+/) : [text, text.slice(text.indexOf('=') + 1), text.slice(text.indexOf('@') + 1)]) {
      if (/[\\/]/.test(piece)) refuseSecret(piece)
    }
  }
}
const writes = flags => typeof flags === 'number' ? (flags & 3) !== 0 : /[wa+]/.test(String(flags ?? 'r'))
function guarded(module, names, check) {
  for (const name of names) {
    if (typeof module[name] !== 'function') continue
    const original = module[name]
    const call = function (...args) {
      try { check(...args) } catch (refusal) {
        if (module === cjsFs.promises) return Promise.reject(refusal)
        throw refusal
      }
      return original.apply(this, args)
    }
    module[name] = Object.defineProperties(call, Object.getOwnPropertyDescriptors(original))
  }
}
function refuseTree(raw) {
  refuseSecret(raw)
  const path = plainPath(raw)
  if (formsOf(path).some(form => kernelStores.some(store => within(store, form)))) deny('Copying ' + path + " is refused: it holds Mercury's own credentials.")
}
const both = name => [name, name + 'Sync']
const READERS = ['readFile', 'readdir', 'opendir', 'openAsBlob']
const WRITERS = ['writeFile', 'appendFile', 'unlink', 'rm', 'rmdir', 'truncate', 'chmod', 'mkdir']
const COPIERS = ['copyFile', 'cp', 'link']
for (const [module, named] of [[cjsFs, names => names.flatMap(both)], [cjsFs.promises, names => names]]) {
  guarded(module, named(READERS), path => refuseSecret(path))
  guarded(module, named(WRITERS), path => refuseWrite(path))
  guarded(module, named(COPIERS), (from, to) => { refuseTree(from); refuseWrite(to) })
  guarded(module, named(['rename']), (from, to) => { refuseWrite(from); refuseWrite(to) })
  guarded(module, named(['open']), (path, flags) => writes(flags) ? refuseWrite(path) : refuseSecret(path))
}
guarded(cjsFs, ['createReadStream'], path => refuseSecret(path))
guarded(cjsFs, ['createWriteStream'], path => refuseWrite(path))
const cjsChild = createRequire(import.meta.url)('node:child_process')
guarded(cjsChild.ChildProcess.prototype, ['spawn'], options => refuseCommand(options.file, options.args, options.cwd))
guarded(cjsChild, ['spawnSync', 'execFileSync'], (file, args, options) => refuseCommand((Array.isArray(args) ? options : args)?.shell ? 'sh' : file, Array.isArray(args) ? [file, ...args] : [file], (Array.isArray(args) ? options : args)?.cwd))
guarded(cjsChild, ['execSync'], (command, options) => refuseCommand('sh', [command], options?.cwd))
syncBuiltinESMExports()
let execCount = 0
let bridgeSeq = 0
const bridgeWaits = new Map()
let cancelController = null

class KernelInterrupt extends Error {
  constructor() { super('cell interrupted') }
}

function emit(frame) {
  frame.token = token
  proto.write(JSON.stringify(frame) + '\n')
}

function display(obj, mime) {
  const id = currentCell || ''
  if (typeof mime === 'string') {
    emit({ t: 'display', id, mime, data: String(obj) })
    return
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj) &&
      Object.keys(obj).length > 0 && Object.keys(obj).every(k => k.includes('/'))) {
    for (const key of Object.keys(obj)) emit({ t: 'display', id, mime: key, data: String(obj[key]) })
    return
  }
  emit({ t: 'display', id, mime: 'text/plain', data: inspect(obj, { depth: 4 }).slice(0, 100000) })
}

function displayMarkdown(text) {
  emit({ t: 'display', id: currentCell || '', mime: 'text/markdown', data: String(text) })
}

function displayJson(obj) {
  emit({ t: 'display', id: currentCell || '', mime: 'application/json', data: JSON.stringify(obj) })
}

function displayImage(data, mime) {
  const payload = Buffer.isBuffer(data) || data instanceof Uint8Array
    ? Buffer.from(data).toString('base64')
    : String(data)
  emit({ t: 'display', id: currentCell || '', mime: mime || 'image/png', data: payload, b64: true })
}

function bridge(kind, payload) {
  bridgeSeq += 1
  const bridgeId = 'b' + bridgeSeq
  return new Promise((resolve, reject) => {
    bridgeWaits.set(bridgeId, { resolve, reject })
    emit({ t: 'bridge', bridgeId, id: currentCell || '', kind, payload })
  })
}

function attemptCall(name, input) {
  return bridge('tool', { name, input: input || {} }).then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error: String(error && error.message !== undefined ? error.message : error) }),
  )
}
const attempt = new Proxy(function () {}, {
  apply(_target, _thisArg, args) {
    return attemptCall(String(args[0]), args[1])
  },
  get(_target, name) {
    if (typeof name !== 'string' || name.startsWith('_') || name === 'then') return undefined
    return (input) => attemptCall(name, input)
  },
})
const tool = new Proxy(function () {}, {
  apply(_target, _thisArg, args) {
    return bridge('tool', { name: String(args[0]), input: args[1] || {} })
  },
  get(_target, name) {
    if (typeof name !== 'string' || name.startsWith('_') || name === 'then') return undefined
    if (name === 'attempt') return attempt
    return (input) => bridge('tool', { name, input: input || {} })
  },
})

function agent(prompt, opts) {
  const o = opts || {}
  return bridge('agent', {
    prompt,
    label: o.label ?? null,
    schema: o.schema ?? null,
    strict: o.strict !== false,
    worktree: Boolean(o.worktree),
  })
}

function completion(prompt, opts) {
  const o = opts || {}
  return bridge('completion', {
    prompt,
    system: o.system ?? null,
    model: o.model ?? null,
    tier: o.tier ?? null,
    schema: o.schema ?? null,
  })
}

async function parallel(thunks, opts) {
  const list = Array.from(thunks)
  const o = opts || {}
  if (list.length === 0) return o.settled ? (parallel.results = []) : []
  let width = o.width || (await bridge('width', {})) || 2
  width = Math.max(1, Math.min(Number(width) || 2, list.length))
  const results = new Array(list.length)
  const states = new Array(list.length)
  let next = 0
  async function worker() {
    for (;;) {
      const i = next
      next += 1
      if (i >= list.length) return
      try {
        results[i] = await list[i]()
        states[i] = 'ok'
      } catch (error) {
        states[i] = { error }
      }
    }
  }
  await Promise.all(Array.from({ length: width }, () => worker()))
  if (o.settled) {
    const failed = []
    parallel.results = states.map((state, i) => {
      if (state === 'ok') return { ok: true, value: results[i] }
      failed.push(i)
      const e = state.error
      return { ok: false, error: {
        kind: e instanceof KernelInterrupt || e?.name === 'AbortError' ? 'cancelled' : e?.kind || 'error',
        name: e?.name || 'Error', message: String(e?.message ?? e),
      } }
    })
    if (failed.length) console.log('Parallel failed indices (0-based): ' + failed.join(', ') + '; results remain in parallel.results.')
    return parallel.results
  }
  for (let i = 0; i < states.length; i++) {
    const s = states[i]
    if (s && s !== 'ok') throw s.error
  }
  return results
}

async function pipeline(items, ...stages) {
  let current = Array.from(items)
  for (const stage of stages) {
    current = await parallel(current.map(item => () => stage(item)))
  }
  return current
}

async function readFile(path, extra) {
  const abs = isAbsolute(path) ? path : resolvePath(process.cwd(), path)
  const value = await bridge('read_file', Object.assign({ file_path: abs }, extra || {}))
  return extra && extra.bytes ? Buffer.from(value, 'base64') : value
}

function writeFile(path, content) {
  const abs = isAbsolute(path) ? path : resolvePath(process.cwd(), path)
  return bridge('tool', { name: 'Write', input: { file_path: abs, content } })
}

async function __mercuryImport(spec) {
  if (typeof spec !== 'string' || spec === '') throw new Error('import needs a specifier')
  if (spec.startsWith('node:')) return import(spec)
  if (spec.startsWith('./') || spec.startsWith('../') || isAbsolute(spec)) {
    const abs = resolvePath(process.cwd(), spec)
    return import(pathToFileURL(abs).href + '?mercuryEval=' + execCount)
  }
  try {
    const resolver = createRequire(joinPath(process.cwd(), '__mercury_resolver__.js'))
    const resolved = resolver.resolve(spec)
    if (isAbsolute(resolved)) return import(pathToFileURL(resolved).href)
    return import(resolved)
  } catch {
    return import(spec)
  }
}

Object.assign(globalThis, {
  display,
  display_markdown: displayMarkdown,
  displayMarkdown,
  display_json: displayJson,
  displayJson,
  display_image: displayImage,
  displayImage,
  tool,
  sample: spec => bridge('sample', spec),
  agent,
  completion,
  parallel,
  pipeline,
  readFile,
  writeFile,
  read_file: readFile,
  write_file: writeFile,
  __mercuryImport,
})

const { transformJsCell, splitTopLevelSegments } = (function Zwi(){let t=/^(?:\s+|\/\/[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)*/,n=/^(const|let|var)\b/,s=/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,a=/^class\s+([A-Za-z_$][\w$]*)/,f=/^import\s+([\s\S]+?)\s+from\s*(['"])([^'"\n]+)\2\s*;?$/,p=/^import\s*(['"])([^'"\n]+)\1\s*;?$/,y=/^[ \t]*(?:var|let|const|function|async[ \t]+function|class|import|export)\b/,I=/^(?:const|let|var|function|class|if|for|while|do|switch|try|throw|return|break|continue|import|export|async\s+function|debugger)\b/,R=/^(?:return|throw|case|yield|await|typeof|void|delete|in|of)$/;function M(Ge,Ye){let ot=Ye-1;while(ot>=0&&/\s/.test(Ge[ot]))ot--;if(ot<0)return!0;let ut=Ge[ot];if((ut==="+"||ut==="-")&&Ge[ot-1]===ut)return!1;if("=(:,!&|?;[{}+-*%^~<>".includes(ut))return!0;if(!/[\w$]/.test(ut))return!1;let vt=ot;while(vt>0&&/[\w$]/.test(Ge[vt-1]))vt--;return R.test(Ge.slice(vt,ot+1))}function P(Ge){let Ye=[],ot=0;for(let ut of U(Ge)){let vt=Ge[ut];if(vt===";"||vt===`
`||vt==="}"&&y.test(Ge.slice(ut+1,ut+41)))Ye.push({text:Ge.slice(ot,ut+1)}),ot=ut+1}if(ot<Ge.length)Ye.push({text:Ge.slice(ot)});return Ye}function U(Ge){return X(Ge,!1)}function*X(Ge,Ye){let ot=0,ut=0,vt=Ge.length,Ct="code",gt=!1,dt=[];while(ut<vt){let bt=Ge[ut],Rt=ut+1<vt?Ge[ut+1]:"";switch(Ct){case"line":if(bt===`
`){if(Ct="code",ot===0)yield ut}ut++;continue;case"regex":if(bt==="\\"){ut+=2;continue}if(bt==="[")gt=!0;if(bt==="]")gt=!1;if(bt==="/"&&!gt||bt===`
`)Ct="code";ut++;continue;case"block":if(bt==="*"&&Rt==="/"){Ct="code",ut+=2;continue}ut++;continue;case"single":if(bt==="\\"){ut+=2;continue}if(bt==="'"||bt===`
`)Ct="code";ut++;continue;case"double":if(bt==="\\"){ut+=2;continue}if(bt==='"'||bt===`
`)Ct="code";ut++;continue;case"template":if(bt==="\\"){ut+=2;continue}if(bt==="`"){Ct="code",ut++;continue}if(bt==="$"&&Rt==="{"){dt.push(ot),ot++,Ct="code",ut+=2;continue}ut++;continue;case"code":break}if(bt==="/"&&Rt==="/"){Ct="line",ut+=2;continue}if(bt==="/"&&Rt==="*"){Ct="block",ut+=2;continue}if(bt==="/"&&M(Ge,ut)){Ct="regex",gt=!1,ut++;continue}if(bt==="'"){Ct="single",ut++;continue}if(bt==='"'){Ct="double",ut++;continue}if(bt==="`"){Ct="template",ut++;continue}if(bt==="("||bt==="["||bt==="{"){if(ot++,Ye)yield ut;ut++;continue}if(bt===")"||bt==="]"||bt==="}"){if(ot=Math.max(0,ot-1),bt==="}"&&dt.length>0&&ot===dt[dt.length-1]){dt.pop(),Ct="template",ut++;continue}if(Ye||ot===0)yield ut;ut++;continue}if(Ye||ot===0)yield ut;ut++}}function re(Ge){let Ye=[],ot=new Set(X(Ge,!0)),ut=0,vt=null;for(let Ct=0;Ct<Ge.length;Ct++){if(!ot.has(Ct))continue;let gt=Ge[Ct];if(gt==="("||gt==="["||gt==="{"){ut++;continue}if(gt===")"||gt==="]"||gt==="}"){if(ut--,vt!==null&&ut<vt)vt=null;continue}if(vt!==null){if(gt===","&&ut===vt)vt=null;continue}if(gt==="="){vt=ut;continue}if(!/[A-Za-z_$]/.test(gt))continue;let dt=Ct+1;while(dt<Ge.length&&/[\w$]/.test(Ge[dt]))dt++;let bt=Ge.slice(Ct,dt);if(Ct=dt-1,bt==="const"||bt==="let"||bt==="var")continue;if(/^\s*:/.test(Ge.slice(dt)))continue;Ye.push(bt)}return Ye}function ie(Ge){let Ye=Ge.replace(n,""),ot=[],ut=0,vt=(Ct)=>{let gt=Ye.slice(ut,Ct),dt=ye(gt);ot.push(...re(dt>=0?gt.slice(0,dt):gt)),ut=Ct+1};for(let Ct of U(Ye))if(Ye[Ct]===",")vt(Ct);return vt(Ye.length),ot}function ce(Ge){let Ye=[],ot=[...X(Ge,!0)],ut=0,vt=null,Ct=[];for(let gt=0;gt<ot.length;gt++){let dt=ot[gt],bt=Ge[dt];if(bt==="("||bt==="["||bt==="{"){if(bt==="{"&&vt===ut)Ct.push(ut+1),vt=null;ut++;continue}if(bt===")"||bt==="]"||bt==="}"){if(Ct[Ct.length-1]===ut)Ct.pop();ut--;continue}if(bt==="="&&Ge[dt+1]===">"){if(/^=>\s*\{/.test(Ge.slice(dt)))vt=ut;continue}if(!/[A-Za-z_$]/.test(bt)||dt>0&&/[\w$.]/.test(Ge[dt-1]))continue;let Rt=dt+1;while(Rt<Ge.length&&/[\w$]/.test(Ge[Rt]))Rt++;let Mt=Ge.slice(dt,Rt);if(gt+=Rt-dt-1,Mt==="function"||Mt==="class"){vt=ut;continue}if(Mt!=="var"||Ct.length>0)continue;let Pt=Ge.length,Kt=ut,Qt=!1;for(let qt=gt+1;qt<ot.length;qt++){let cn=ot[qt],yr=Ge[cn];if(yr==="("||yr==="["||yr==="{")Kt++;else if(yr===")"||yr==="]"||yr==="}"){if(Kt===ut){Pt=cn;break}Kt--}else if(Kt!==ut)continue;else if(yr===";"||yr===`
`){Pt=cn;break}else if(yr==="=")Qt=!0;else if(!Qt&&/^(?:of|in)(?![\w$])/.test(Ge.slice(cn,cn+3))&&!/[\w$]/.test(Ge[cn-1]??"")){Pt=cn;break}}Ye.push(...ie(`var ${Ge.slice(Rt,Pt)}`))}return Ye}function le(Ge){let Ye=[];for(let vt of X(Ge,!0)){if(Ge[vt]!=="i"||!Ge.startsWith("import",vt))continue;if(vt>0&&/[\w$.]/.test(Ge[vt-1]))continue;let Ct=vt+6;while(Ct<Ge.length&&/\s/.test(Ge[Ct]))Ct++;if(Ge[Ct]==="(")Ye.push(vt)}if(Ye.length===0)return Ge;let ot="",ut=0;for(let vt of Ye)ot+=`${Ge.slice(ut,vt)}__mercuryImport`,ut=vt+6;return ot+Ge.slice(ut)}function ye(Ge){for(let Ye of U(Ge))if(Ge[Ye]==="="){let ot=Ye>0?Ge[Ye-1]:"",ut=Ye+1<Ge.length?Ge[Ye+1]:"";if(ot==="="||ot==="!"||ot==="<"||ot===">")continue;if(ut==="="||ut===">")continue;return Ye}return-1}function be(Ge){let Ye=Ge.trim(),ot=p.exec(Ye);if(ot)return{code:`await __mercuryImport(${JSON.stringify(ot[2])});`,names:[]};let ut=f.exec(Ye);if(!ut)return null;let vt=ut[1].trim(),Ct=ut[3],gt=`__mercuryModule${Math.abs(Ie(Ct+vt))%1e5}`,dt=[],bt=[],Rt=vt,Mt=/^([A-Za-z_$][\w$]*)\s*(,)?\s*/.exec(Rt);if(Mt&&!Rt.startsWith("{")&&!Rt.startsWith("*")){let Pt=Mt[1];dt.push(`const ${Pt} = ${gt}.default !== undefined ? ${gt}.default : ${gt};`),bt.push(Pt),Rt=Rt.slice(Mt[0].length)}if(Rt.startsWith("*")){let Pt=/^\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(Rt);if(!Pt)return null;dt.push(`const ${Pt[1]} = ${gt};`),bt.push(Pt[1])}else if(Rt.startsWith("{")){let Kt=Rt.slice(1,Rt.lastIndexOf("}")).split(",").map((qt)=>qt.trim()).filter(Boolean),Qt=[];for(let qt of Kt){let cn=/^([A-Za-z_$][\w$]*|default)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(qt);if(cn)Qt.push(`${cn[1]}: ${cn[2]}`),bt.push(cn[2]);else if(/^[A-Za-z_$][\w$]*$/.test(qt))Qt.push(qt),bt.push(qt);else return null}dt.push(`const { ${Qt.join(", ")} } = ${gt};`)}else if(Rt.trim()!=="")return null;return{code:`const ${gt} = await __mercuryImport(${JSON.stringify(Ct)});
${dt.join(`
`)}`,names:bt}}function Ie(Ge){let Ye=0;for(let ot=0;ot<Ge.length;ot++)Ye=Ye*31+Ge.charCodeAt(ot)|0;return Ye}function Oe(Ge,Ye){let ot=Ge.trim().replace(/;+$/,"");if(!ot)return!1;if(I.test(ot))return!1;if(/^[.+\-*/%&|^<>?:,)\]}]/.test(ot))return!1;if(!Ye&&/^[([]/.test(ot))return!1;try{return Function(`return async () => (${ot}
);`),!0}catch{return!1}}function Me(Ge){let Ye=t,ot=0,ut=0;while(ot<Ge.length){ot+=Ye.exec(Ge.slice(ot))[0].length;let vt=/^(?:"(?:[^"\\\r\n]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*')/.exec(Ge.slice(ot));if(vt===null)break;let Ct=ot+vt[0].length,gt=Ye.exec(Ge.slice(Ct))[0],dt=Ge.slice(Ct+gt.length);if(dt.startsWith(";"))ot=Ct+gt.length+1;else if(dt===""||/[\r\n\u2028\u2029]/.test(gt)&&(/^(?:\+\+|--)/.test(dt)||!/^(?:[.(\[`+\-*/%<>=?&|^,]|!=|in\b|instanceof\b)/.test(dt)))ot=Ct;else break;ut=ot}return Ge.slice(0,ut)}function Ke(Ge){let Ye=le(Ge),ot=P(Ye),ut=[],vt=[],Ct=-1,gt=-1;for(let Cr=0;Cr<ot.length;Cr++)if(ot[Cr].text.replace(t,"").trim())gt=Ct,Ct=Cr;let dt=gt>=0?ot[gt].text.trim():"",bt=gt<0||!(/[=+\-*/%&|^<>?:,.([{]$/.test(dt)||/=>$/.test(dt)||/\b(?:return|typeof|instanceof|in|of|new|await|yield|case|else|do)$/.test(dt)),Rt=[...U(dt)].map((Cr)=>dt[Cr]).join("").replace(/\s/g,""),Mt=/^(?:(?:for(?:await)?|while|switch)\)\}|if\)\}(?:elseif\)\})*(?:else\})?|try\}(?:catch(?:\))?\})?(?:finally\})?)$/.test(Rt),Pt=!1;for(let Cr=0;Cr<ot.length;Cr++){let Er=ot[Cr].text,Pn=t.exec(Er)[0],Jn=Er.slice(Pn.length).trim();if(Jn.startsWith("export ")){let br=Jn.slice(7);if(/^(?:const|let|var|function|class|async\s+function)\b/.test(br))Er=Pn+br}let Nn=Er.slice(Pn.length).trim();if(/^import\b/.test(Nn)){let br=be(Nn);if(br){ut.push(...br.names),vt.push(Pn+br.code+`
`);continue}}if(n.test(Nn)){ut.push(...ie(Nn)),vt.push(Er);continue}let An=s.exec(Nn);if(An?.[1]){ut.push(An[1]),vt.push(Er);continue}let ir=a.exec(Nn);if(ir?.[1]){ut.push(ir[1]),vt.push(Er);continue}if(ut.push(...ce(Nn)),Cr===Ct&&bt&&!(Nn.startsWith("`")&&gt>=0&&!dt.endsWith(";"))&&Oe(Nn,gt<0||dt.endsWith(";")||Mt)){let br=Nn.replace(/;+\s*$/,"");vt.push(`${Pn}globalThis.__mercuryResult = (${br}
);`),Pt=!0;continue}vt.push(Er)}let Kt=[...new Set(ut)].filter((Cr)=>/^[A-Za-z_$][\w$]*$/.test(Cr)&&tt(`let ${Cr};`)),Qt=Kt.map((Cr)=>`try { const __mercuryValue = ${Cr}; if (!(__mercuryThrew && __mercuryValue === undefined)) { globalThis.${Cr} = __mercuryValue; globalThis.__mercuryPersistedNames.push(${JSON.stringify(Cr)}); } } catch {}`).join(" "),qt=Math.abs(Ie(Ge)),cn=`__mercuryPersist${qt}`,yr=`__mercuryThrew${qt}`,Dn=`${Me(Ye)}
let ${cn}, ${yr} = false;
try {
${cn} = (__mercuryThrew) => { globalThis.__mercuryPersistedNames = []; ${Qt} };
${vt.join("")}
} catch (__mercuryError) { ${yr} = true; throw __mercuryError } finally { ${cn}(${yr}); }`;if(!tt(Dn)){if(tt(Ye))return{code:Ye,persistedNames:[],capturesResult:!1};if(tt(Ge))return{code:Ge,persistedNames:[],capturesResult:!1}}return{code:Dn,persistedNames:Kt,capturesResult:Pt}}function tt(Ge){try{return Function(`return (async () => {
${Ge}
})`),!0}catch{return!1}}return{transformJsCell:Ke,splitTopLevelSegments:P}})()

const AsyncFunction = (async () => {}).constructor

function stripCellTypes(code) {
  try { return stripTypeScriptTypes(code) } catch (error) {
    const prefix = 'async function __mercury_cell__() {\n'
    const suffix = '\n}'
    try {
      const imports = []
      let offset = 0
      const body = splitTopLevelSegments(code).map(({ text }) => {
        const start = offset
        offset += text.length
        if (!/^\s*import\s*(?!\s*\()[{'"*\w]/.test(text)) return text
        imports.push({ start, length: text.length, text: stripTypeScriptTypes(text) })
        return text.replace(/[^\r\n]/g, ' ')
      }).join('')
      let stripped = stripTypeScriptTypes(prefix + body + suffix).slice(prefix.length, -suffix.length)
      for (const item of imports.reverse()) stripped = stripped.slice(0, item.start) + item.text + stripped.slice(item.start + item.length)
      return stripped
    } catch { throw error }
  }
}

async function runCell(id, code) {
  let names = []
  currentCell = id
  execCount += 1
  emit({ t: 'started', id })
  let status = 'ok'
  let cancelled = false
  let told = ''
  refusal = ''
  cancelController = new AbortController()
  const signal = cancelController.signal
  try {
    const require = createRequire(joinPath(process.cwd(), '__mercury_eval__.js'))
    for (const path of Object.keys(require.cache)) {
      if (!path.split(pathSep).includes('node_modules')) delete require.cache[path]
    }
    globalThis.require = require
    globalThis.__mercuryPersistedNames = []
    let transformed
    try { transformed = transformJsCell(code); new AsyncFunction(transformed.code) } catch { transformed = transformJsCell(stripCellTypes(code)) }
    names = transformed.persistedNames
    const fn = new AsyncFunction(transformed.code)
    const returned = await Promise.race([
      fn.call(globalThis),
      new Promise((_resolve, reject) => {
        if (signal.aborted) reject(new KernelInterrupt())
        else signal.addEventListener('abort', () => reject(new KernelInterrupt()), { once: true })
      }),
    ])
    const result = globalThis.__mercuryResult !== undefined ? globalThis.__mercuryResult : returned
    if (result !== undefined) {
      emit({ t: 'result', id, repr: inspect(result, { depth: 4 }).slice(0, 10000) })
    }
  } catch (error) {
    if (error instanceof KernelInterrupt) {
      status = 'cancelled'
      cancelled = true
      emit({ t: 'error', id, name: 'Interrupt', value: 'cell interrupted', traceback: '' })
    } else {
      status = 'error'
      const survived = (Array.isArray(names) ? names : []).filter(n => globalThis.__mercuryPersistedNames.includes(n))
      const header = error && error.message ? String(error.name) + ': ' + String(error.message) : String(error && error.name)
      let stack = String((error && error.stack) || '')
      told = header + '\n' + stack
      if (stack === header) stack = ''
      else if (stack.startsWith(header + '\n')) stack = stack.slice(header.length + 1)
      emit({
        t: 'error',
        id,
        name: (error && error.constructor && error.constructor.name) || 'Error',
        value: String((error && error.message) !== undefined ? error.message : error).slice(0, 2000),
        traceback: stack.slice(0, 8000),
        declared: names,
        survived,
      })
    }
  } finally {
    delete globalThis.__mercuryResult
    currentCell = null
    cancelController = null
  }
  if (!told.includes(refusal)) process.stderr.write(refusal + '\n')
  await endMarks(id)
  emit({ t: 'done', id, status, cancelled })
}

function endMarks(id) {
  const mark = '\x1fmercury-eval-end ' + id + ' ' + token + '\x1f'
  return new Promise(resolve => {
    let pending = 2
    const one = () => { if (--pending === 0) resolve() }
    for (const stream of [process.stdout, process.stderr]) {
      try {
        stream.write(mark, one)
      } catch {
        one()
      }
    }
  })
}

process.on('SIGINT', () => {
  if (currentCell === null) return
  for (const [bridgeId, wait] of bridgeWaits) {
    bridgeWaits.delete(bridgeId)
    wait.reject(new KernelInterrupt())
  }
  if (cancelController) cancelController.abort()
})

const queue = []
let running = false
async function pump() {
  if (running) return
  running = true
  while (queue.length > 0) {
    const msg = queue.shift()
    if (msg.t === 'hello') {
      token = msg.token
      kernelHomes = formsOf(...(msg.homes || []), '~/.' + 'mercury')
      kernelStores = formsOf(...(msg.stores || []))
      if (msg.cwd) {
        try { process.chdir(msg.cwd) } catch {}
      }
      globalThis.env = Object.freeze(Object.assign({}, process.env))
      emit({ t: 'ready' })
    } else if (msg.t === 'exec') {
      await runCell(String(msg.id), String(msg.code))
    } else if (msg.t === 'bye') {
      process.exit(0)
    }
  }
  running = false
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.t === 'interrupt' && msg.token === token && msg.id === currentCell) return process.emit('SIGINT')
  if (msg.t === 'bridge_result') {
    const wait = bridgeWaits.get(msg.bridgeId)
    if (wait) {
      bridgeWaits.delete(msg.bridgeId)
      if (msg.ok) wait.resolve(msg.value)
      else wait.reject(Object.assign(new Error(String(msg.error || 'bridge call failed')), { kind: msg.errorKind || 'error' }))
    }
    return
  }
  queue.push(msg)
  void pump()
})
rl.on('close', () => process.exit(0))
