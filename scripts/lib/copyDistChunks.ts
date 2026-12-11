import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

export function readDistCliChunks(distDir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(distDir, 'manifest.json'), 'utf8')) as { chunks?: { file: string }[] }
  return (manifest.chunks ?? []).map(chunk => chunk.file)
}

export function readDistCliText(distDir: string): string {
  return ['mercury.mjs', ...readDistCliChunks(distDir)].map(name => readFileSync(join(distDir, name), 'utf8')).join('\n')
}

export function copyDistCli(distDir: string, target: string): void {
  const sessionJob = process.platform === 'win32' ? ['session-job.mjs'] : []
  for (const name of ['mercury.mjs', ...sessionJob, ...readDistCliChunks(distDir)]) copyFileSync(join(distDir, name), join(target, name))
}

export function copyDistChunks(source: string, target: string): void {
  mkdirSync(target, { recursive: true })
  const chunks = readdirSync(source).filter(name => name.endsWith('.mjs'))
  for (const name of chunks) copyFileSync(join(source, name), join(target, name))
  for (const name of chunks) {
    const tree = ts.createSourceFile(name, readFileSync(join(target, name), 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node) && /^\.\/[^/\\]+\.mjs$/.test(node.text) && !existsSync(join(target, node.text))) throw new Error(`Fixture chunk ${name} references missing sibling ${node.text}`)
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
}
