import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export async function verifyRelease(payload, version, target) {
  const { verifyPayloadDir } = await import(pathToFileURL(join(payload, 'verify-artifact.mjs')).href)
  const checked = verifyPayloadDir(payload, { depth: 'deep' })
  if (checked.verdict.state !== 'signed') throw new Error(`release is ${checked.verdict.state}, not signed`)
  const statement = checked.verdict.statement
  if (statement.version !== version || statement.target !== target) throw new Error(`signed identity is ${statement.version} ${statement.target}, expected ${version} ${target}`)
  const manifest = JSON.parse(readFileSync(join(payload, 'manifest.json'), 'utf8'))
  if (manifest.version !== version || manifest.target?.release !== target) throw new Error('the manifest and signed release identity disagree')
  const layout = manifest.releaseLayout
  if (layout?.schema !== 1 || !Array.isArray(layout.members) || layout.members.length === 0) throw new Error('the release has no complete member record')
  for (const member of layout.members) {
    if (typeof member.path !== 'string' || member.path.includes('/') || member.path === '..' || !existsSync(join(payload, member.path))) throw new Error('a declared release member is missing or malformed')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [payload, version, target] = process.argv.slice(2)
  await verifyRelease(resolve(payload), version, target)
}
