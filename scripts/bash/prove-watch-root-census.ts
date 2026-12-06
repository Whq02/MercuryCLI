#!/usr/bin/env bun

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}${!cond && hint ? ' — ' + hint : ''}`)
}

console.log('============================================================')
console.log(' resolveWatchRoot: POSIX identity and the win32 arm')
console.log('============================================================')

{
  const { resolveWatchRoot } = await import('../../src/platform/processes/watchRoot.ts')
  const posixIn = '/tmp/some/root'
  check('POSIX identity is untouched (symlink contract preserved)', resolveWatchRoot(posixIn) === posixIn, '', 'resolveWatchRoot in src/platform/processes/watchRoot.ts must return a POSIX path unchanged')
  const desc = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  try {
    for (const p of ['\\\\server\\share\\proj\\sub', '\\\\?\\UNC\\server\\share\\x', 'Z:\\no\\such\\root']) {
      let threw = false
      try {
        resolveWatchRoot(p)
      } catch {
        threw = true
      }
      check(`win32 arm never throws for ${JSON.stringify(p)}`, !threw, '', 'resolveWatchRoot in src/platform/processes/watchRoot.ts threw on this win32 path; make it return the input instead of throwing')
    }
  } finally {
    Object.defineProperty(process, 'platform', desc)
  }
}

console.log(failures === 0 ? '\n ✅ WATCH-ROOT GREEN' : `\n ❌ ${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
