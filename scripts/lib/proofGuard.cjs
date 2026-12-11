const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { types } = require('node:util')
const { syncBuiltinESMExports } = require('node:module')

const INSTALLED = Symbol.for('mercury.proof.guard')
const REFUSED = 'EPROOFGUARD'
const GUARDED_OPERATIONS = [
  { name: 'rm', acts: [0], lands: [] },
  { name: 'rmdir', acts: [0], lands: [] },
  { name: 'unlink', acts: [0], lands: [] },
  { name: 'rename', acts: [0], lands: [1] },
  { name: 'symlink', acts: [], lands: [1] },
  { name: 'link', acts: [], lands: [1] },
]
const ACCOUNT_RECORD_HOME_AT = { darwin: 48, linux: 32 }
const TOKEN_QUERY = 0x0008
const PROFILE_PATH_UNITS = 32768
const WINDOWS = process.platform === 'win32'
const WINDOWS_TEMP_ROOT = ['AppData', 'Local', 'Temp', 'mercury']
const CACHE_HOME = { darwin: ['Library', 'Caches', 'mercury-nodejs'], win32: ['AppData', 'Local', 'mercury-nodejs', 'Cache'] }[process.platform] ?? ['.cache', 'mercury-nodejs']
const NAMES_FOLD_CASE = process.platform === 'darwin' || WINDOWS
const NAMES_FOLD_FORM = process.platform === 'darwin'
const NO_ENTRY = ['ENOENT', 'ENOTDIR']
const LINKS_FOLLOWED = 40
const lstat = fs.lstatSync
const stat = fs.statSync
const realpath = fs.realpathSync
const readlink = fs.readlinkSync
let roots = []

function proofEntry() {
  const scripts = path.dirname(__dirname)
  const vendor = path.join(scripts, 'vendor')
  const entry = typeof globalThis.Bun?.main === 'string' ? globalThis.Bun.main : process.argv[1] || ''
  const under = folder => entry === folder || entry.startsWith(folder + path.sep)
  return under(scripts) && !under(vendor)
}
function systemLibraries() {
  if (process.env.MERCURY_SUITE_LIBC) return [process.env.MERCURY_SUITE_LIBC]
  return process.platform === 'darwin' ? ['libSystem.B.dylib'] : ['libc.so.6', `libc.musl-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}.so.1`]
}
function openSystemLibrary(symbols) {
  const { dlopen } = require('bun:ffi')
  const names = systemLibraries()
  for (const name of names) {
    try {
      return dlopen(name, symbols)
    } catch {}
  }
  throw new Error(`${names.join(', ')} did not open`)
}
function profileOfThisProcess() {
  const { dlopen, FFIType, ptr } = require('bun:ffi')
  const handle = FFIType.u64
  const { GetCurrentProcess, CloseHandle } = dlopen('kernel32.dll', { GetCurrentProcess: { args: [], returns: handle }, CloseHandle: { args: [handle], returns: FFIType.i32 } }).symbols
  const { OpenProcessToken } = dlopen('advapi32.dll', { OpenProcessToken: { args: [handle, FFIType.u32, FFIType.ptr], returns: FFIType.i32 } }).symbols
  const { GetUserProfileDirectoryW } = dlopen('userenv.dll', { GetUserProfileDirectoryW: { args: [handle, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } }).symbols
  const token = new BigUint64Array(1)
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, ptr(token))) throw new Error('the token of this process did not open')
  try {
    const units = new Uint32Array([PROFILE_PATH_UNITS])
    const text = new Uint16Array(PROFILE_PATH_UNITS)
    if (!GetUserProfileDirectoryW(token[0], ptr(text), ptr(units))) throw new Error('the token of this process names no profile folder')
    return Buffer.from(text.buffer, 0, (units[0] - 1) * 2).toString('utf16le')
  } finally {
    CloseHandle(token[0])
  }
}
function accountHome() {
  let home
  if (process.versions.bun && WINDOWS) {
    home = profileOfThisProcess()
  } else if (process.versions.bun) {
    const at = ACCOUNT_RECORD_HOME_AT[process.platform]
    if (at === undefined) throw new Error(`no account record is read on ${process.platform}`)
    const { FFIType, read, CString } = require('bun:ffi')
    const record = openSystemLibrary({ getpwuid: { args: [FFIType.u32], returns: FFIType.ptr } }).symbols.getpwuid(process.getuid())
    const text = record ? read.ptr(record, at) : 0
    if (!text) throw new Error(`uid ${process.getuid()} has no account record`)
    home = new CString(text).toString()
  } else {
    home = os.userInfo().homedir
  }
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw new Error(`the account record names no home: ${JSON.stringify(home)}`)
  return home
}
const STORE = '.mercury'
let stores = null
function accountRoots() {
  const found = []
  if (!WINDOWS) {
    let temp = '/tmp'
    try {
      temp = realpath(temp)
    } catch {}
    found.push({ label: "the account's temp root", path: path.join(temp, `mercury-${process.getuid()}`) })
  }
  try {
    const home = accountHome()
    const cache = path.join(home, ...CACHE_HOME)
    if (WINDOWS) found.push({ label: "the account's temp root", path: path.join(home, ...WINDOWS_TEMP_ROOT) })
    found.push({ label: "the account's config home", path: path.join(home, STORE) })
    found.push({ label: "the account's cache home", path: cache })
    if (!WINDOWS) found.push({ label: "the account's session folders in its cache home", path: path.join(cache, `mercury-${process.getuid()}`) })
    stores = { label: "one of the account's config homes", folder: home }
    try {
      for (const name of fs.readdirSync(home)) {
        if (name !== STORE && name.toLowerCase().startsWith(STORE)) found.push({ label: stores.label, path: path.join(home, name) })
      }
    } catch (error) {
      process.stderr.write(`proof guard: the account's home could not be listed (${error.message}); a config home beside ${STORE} is guarded by its name alone in this process\n`)
    }
  } catch (error) {
    process.stderr.write(`proof guard: the account's home could not be read (${error.message}); its ${WINDOWS ? 'temp root, ' : ''}config home and cache home are not guarded in this process\n`)
  }
  return found
}
function accountStore(place) {
  if (stores === null) return null
  const name = said(path.basename(place))
  if (!name.toLowerCase().startsWith(STORE)) return null
  const home = seen(stores.folder, true)
  const folder = seen(onDisk(path.dirname(place)), true)
  if (home === null || home.key === '' || folder === null || folder.key !== home.key) return null
  return { how: 'is', root: { label: stores.label, path: path.join(stores.folder, name) } }
}
function namedRoots() {
  return (process.env.MERCURY_SUITE_GUARDED || '').split(path.delimiter).filter(Boolean).map(entry => ({ label: 'a guarded root', path: path.resolve(entry) }))
}
function above(folder) {
  const chain = [folder]
  while (path.dirname(chain[chain.length - 1]) !== chain[chain.length - 1]) chain.push(path.dirname(chain[chain.length - 1]))
  return chain
}
function settled(root) {
  let folder = path.dirname(root.path)
  try {
    folder = realpath(folder)
  } catch {}
  const name = path.basename(root.path)
  return { label: root.label, path: path.join(folder, name), folder, name, held: above(folder) }
}
function seen(target, follow) {
  let found
  try {
    found = (follow ? stat : lstat)(target, { bigint: true, throwIfNoEntry: false })
  } catch (error) {
    if (NO_ENTRY.includes(error.code)) return null
    throw error
  }
  return found ? { key: found.ino ? `${found.dev}:${found.ino}` : '', folder: found.isDirectory(), link: found.isSymbolicLink() } : null
}
function onDisk(spelled) {
  return Buffer.from(spelled, 'latin1')
}
function said(spelled) {
  return onDisk(spelled).toString()
}
function folded(name) {
  if (!NAMES_FOLD_CASE) return name
  let word = NAMES_FOLD_FORM ? name.normalize('NFD') : name
  for (let round = 0; round < 2; round++) word = word.toUpperCase().toLowerCase()
  return NAMES_FOLD_FORM ? word.normalize('NFD') : word
}
function bare(place) {
  let end = place.length
  while (end > 1 && place[end - 1] === path.sep) end--
  return place.slice(0, end)
}
function behindLinks(place) {
  for (let followed = 0; followed < LINKS_FOLLOWED; followed++) {
    let to
    try {
      to = readlink(onDisk(place), { encoding: 'buffer' }).toString('latin1')
    } catch (error) {
      if (error.code === 'EINVAL' || NO_ENTRY.includes(error.code)) return place
      throw error
    }
    place = bare(path.isAbsolute(to) ? to : `${path.dirname(place)}${path.sep}${to}`)
  }
  return place
}
function landing(target) {
  const place = target.endsWith(path.sep) ? behindLinks(bare(target)) : target
  const last = path.basename(place)
  if (last === '' || last === '.' || last === '..') return null
  const folder = seen(onDisk(path.dirname(place)), true)
  if (folder === null || folder.key === '') return null
  const name = folded(said(last))
  for (const root of roots) {
    if (folded(root.name) === name && seen(root.folder, true)?.key === folder.key) return { how: 'is', root }
    for (const holder of root.held) {
      if (folded(path.basename(holder)) === name && seen(path.dirname(holder), true)?.key === folder.key) return { how: 'would hold', root }
    }
  }
  return accountStore(place)
}
function standing(target, lands) {
  const here = seen(onDisk(target), false)
  if (here === null) return lands ? landing(target) : null
  if (here.key === '') return null
  for (const root of roots) {
    const stands = seen(root.path, false)
    const behind = stands !== null && stands.link ? seen(root.path, true) : null
    if (stands?.key === here.key || behind?.key === here.key) return { how: 'is', root }
    if (!here.folder) continue
    let held = root.held
    if (behind !== null) {
      try {
        held = held.concat(above(path.dirname(realpath(root.path))))
      } catch {}
    }
    if (held.some(folder => seen(folder, true)?.key === here.key)) return { how: 'holds', root }
  }
  return accountStore(target)
}
function rootAt(place, lands) {
  const found = standing(Buffer.from(String(place)).toString('latin1'), lands === true)
  return found === null ? null : { how: found.how, label: found.root.label, path: found.root.path }
}
function bytes(raw) {
  if (typeof raw === 'string') return Buffer.from(raw)
  if (ArrayBuffer.isView(raw)) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  if (types.isAnyArrayBuffer(raw)) return Buffer.from(raw)
  if (types.isStringObject(raw)) return Buffer.from(String(raw))
  if (typeof raw === 'object' && raw !== null) return Buffer.from(fileURLToPath(raw))
  return null
}
function kind(raw) {
  if (raw === null) return 'null'
  return typeof raw === 'object' ? Object.prototype.toString.call(raw).slice(8, -1) : typeof raw
}
function denied(operation, target, why, rule) {
  const error = new Error(`proof guard: ${operation} refused: ${why}; ${rule}`)
  error.code = REFUSED
  error.syscall = operation
  error.path = target
  process.stderr.write(`${error.message}\n`)
  return error
}
function refusal(operation, raw, lands) {
  const unjudged = 'a call whose path the guard cannot judge does not go through'
  let read = null
  try {
    read = bytes(raw)
  } catch {}
  if (read === null) return denied(operation, undefined, `its path is a value the guard does not read (${kind(raw)})`, unjudged)
  if (read.length === 0) return null
  const target = read.toString()
  let found
  try {
    found = standing(read.toString('latin1'), lands)
  } catch (error) {
    return denied(operation, target, `${target} could not be checked (${error.message})`, unjudged)
  }
  if (found === null) return null
  return denied(operation, target, `${target} ${found.how} ${found.root.label} (${found.root.path})`, 'a proof removes, renames and links over only what its own run made')
}
function refused(operation, shape, words) {
  for (const [indexes, lands] of [[shape.acts, false], [shape.lands, true]]) {
    for (const index of indexes) {
      const error = refusal(operation, words[index], lands)
      if (error) return error
    }
  }
  return null
}
function replace(holder, said, name, guarded) {
  holder[name] = guarded
  if (holder[name] !== guarded) throw new Error(`${said}.${name} could not be replaced`)
}
function carryProofGuard(env) {
  const options = { NODE_OPTIONS: `--require=${JSON.stringify(__filename)}`, BUN_OPTIONS: `"--preload=${WINDOWS ? __filename.replaceAll('\\', '/') : __filename}"` }
  for (const [name, option] of Object.entries(options)) {
    if (!(env[name] || '').includes(option)) env[name] = env[name] ? `${env[name]} ${option}` : option
  }
}
function installProofGuard() {
  if (globalThis[INSTALLED]) return
  if (!process.env.MERCURY_SUITE_TMPDIR && !process.env.MERCURY_SUITE_OF_ONE && !proofEntry()) return
  try {
    roots = accountRoots().concat(namedRoots()).map(settled)
    for (const shape of GUARDED_OPERATIONS) {
      const sync = fs[`${shape.name}Sync`]
      const callback = fs[shape.name]
      const promised = fs.promises[shape.name]
      replace(fs, 'fs', `${shape.name}Sync`, function() {
        const error = refused(`${shape.name}Sync`, shape, arguments)
        if (error) throw error
        return sync.apply(this, arguments)
      })
      replace(fs, 'fs', shape.name, function() {
        const error = refused(shape.name, shape, arguments)
        if (!error) return callback.apply(this, arguments)
        const done = arguments[arguments.length - 1]
        if (typeof done !== 'function') throw error
        process.nextTick(done, error)
      })
      replace(fs.promises, 'fs.promises', shape.name, async function() {
        const error = refused(`promises.${shape.name}`, shape, arguments)
        if (error) throw error
        return promised.apply(this, arguments)
      })
    }
    syncBuiltinESMExports()
    globalThis[INSTALLED] = roots.map(root => root.path)
  } catch (error) {
    process.stderr.write(`proof guard: not installed (${error.message}); this process can remove, rename and link over the account's own temp root, config home and cache home\n`)
  }
}
module.exports = { proofEntry, openSystemLibrary, carryProofGuard, accountHome, rootAt }
installProofGuard()
