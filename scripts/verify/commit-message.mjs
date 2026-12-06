#!/usr/bin/env node
import { readFileSync } from 'node:fs'

const kept = []
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (/^# -+ >8 -+$/.test(line)) break
  if (!line.startsWith('#')) kept.push(line.replace(/\r$/, ''))
}
while (kept.length > 0 && kept[0].trim() === '') kept.shift()
const subject = (kept[0] ?? '').trim()
const extra = kept.slice(1).filter(line => line.trim() !== '' && !/^This reverts commit [0-9a-f]{40}\.$/.test(line))
const length = [...subject].length
const faults = []
if (subject === '') faults.push('it is empty')
if (extra.length > 0) faults.push(`it has ${extra.length} more line(s) after the first`)
if (length > 100) faults.push(`its line is ${length} characters long (100 at most)`)
if (/[.!?]\s+\S/.test(subject)) faults.push('it holds more than one sentence')
if (faults.length > 0) {
  console.error(`commit refused: ${faults.join('; ')}.`)
  console.error('A commit message is one sentence of at most 100 characters that says what changed and where: git commit -m "scripts/gate/suites-for-diff.ts names every suite a diff reaches."')
  process.exit(1)
}
