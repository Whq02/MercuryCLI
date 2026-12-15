import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function extractReleaseDocBullets(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex(line => line.trim() === '## What changed')
  if (start < 0) return []
  const bullets = []
  let current = null
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('## ') || line.startsWith('# ')) break
    if (line.startsWith('- ')) {
      if (current !== null) bullets.push(current)
      current = line.slice(2).trim()
    } else if (current !== null && /^\s+\S/.test(line)) {
      current = `${current} ${line.trim()}`
    } else if (line.trim() === '') {
      if (current !== null) {
        bullets.push(current)
        current = null
      }
    }
  }
  if (current !== null) bullets.push(current)
  return bullets.filter(note => note !== '')
}

export function releaseNotesFor(version, rootDir) {
  const docPath = join(rootDir, 'docs', 'releases', `${version}.md`)
  if (!existsSync(docPath)) return undefined
  const bullets = extractReleaseDocBullets(readFileSync(docPath, 'utf8'))
  if (bullets.length === 0) return undefined
  const body = bullets.map(bullet => `- ${bullet}`).join('\n')
  return `# Mercury ${version}\n\n${body}\n`
}

const invokedPath = process.argv[1] ? fileURLToPath(import.meta.url) : undefined
if (invokedPath && invokedPath === process.argv[1]) {
  const version = (process.argv[2] ?? '').replace(/^v/, '')
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const notes = version ? releaseNotesFor(version, root) : undefined
  if (!notes) {
    console.error(`no ## What changed section in docs/releases/${version || '<version>'}.md`)
    process.exit(1)
  }
  process.stdout.write(notes)
}
