import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..', '..')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
}

function hintOnFail(ok: boolean, detail: string, hint: string): string {
  return ok ? detail : `${detail}${detail ? ' — ' : ''}${hint}`
}

function rawControlLines(source: Buffer): number[] {
  const hits: number[] = []
  let line = 1
  for (let i = 0; i < source.length; i++) {
    const b = source[i]!
    if (b === 0x0a) {
      line++
      continue
    }
    if (b < 0x20 && b !== 0x09 && b !== 0x0d) {
      if (hits[hits.length - 1] !== line) hits.push(line)
    }
  }
  return hits
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === 'fixtures') continue
      yield* walk(p)
    } else if (/\.(ts|py|sh)$/.test(name)) {
      yield p
    }
  }
}

console.log('L1 the tree law: drive sources spell every chord, never a raw control byte')
const offenders: string[] = []
let scanned = 0
for (const file of walk(join(REPO, 'scripts'))) {
  scanned++
  const lines = rawControlLines(readFileSync(file))
  if (lines.length > 0) offenders.push(`${file.slice(REPO.length + 1)}:${lines.join(',')}`)
}
check(`no scripts source carries a raw C0 control byte (${scanned} files scanned)`, offenders.length === 0, hintOnFail(offenders.length === 0, offenders.join(' · '), 'in each listed file:line replace the raw control byte with its escaped spelling such as \\x1b'))
const poison = Buffer.concat([Buffer.from("const DOWN = '"), Buffer.from([0x1b]), Buffer.from("[B'\nconst ok = '\\x1b[B'\n")])
check('poison: a source holding a raw ESC is flagged at its line', JSON.stringify(rawControlLines(poison)) === '[1]', hintOnFail(JSON.stringify(rawControlLines(poison)) === '[1]', JSON.stringify(rawControlLines(poison)), 'rawControlLines in this file must report the 1-based line of a raw ESC byte'))
check('control: the escaped spelling is clean', rawControlLines(Buffer.from("const DOWN = '\\x1b[B'\n")).length === 0, hintOnFail(rawControlLines(Buffer.from("const DOWN = '\\x1b[B'\n")).length === 0, '', 'rawControlLines in this file flags an escaped spelling; it must flag only bytes below 0x20'))

console.log(failures === 0 ? 'ESC-LED SEND LAWS HOLD' : `${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
