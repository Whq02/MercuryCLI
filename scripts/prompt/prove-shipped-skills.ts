#!/usr/bin/env bun
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { baseDirLine } from '../../src/integrations/skills/baseDirLine.ts'
import { bundledDocPages } from '../../src/integrations/skills/bundled/mercuryDocsPages.ts'
import { parseFrontmatter } from '../../src/platform/text/frontmatterParser.ts'
import { MAX_LISTING_DESC_CHARS } from '../../src/tools/kit/names/skill.ts'
import { FIXTURE_MODEL, builtDist, fixtureCli } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { checkSkill, renderSkill } from '../skills/gen-bundled.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const dist = builtDist()
const version = (JSON.parse(readFileSync(join(dirname(dist), 'manifest.json'), 'utf8')) as { version: string }).version

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || detail === '' ? '' : `: ${detail}`}`)
}

function filesUnder(dir: string, files = new Map<string, string>(), top = dir): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) filesUnder(path, files, top)
    else files.set(relative(top, path).split(sep).join('/'), readFileSync(path, 'utf8'))
  }
  return files
}

function difference(shipped: ReadonlyMap<string, string>, source: ReadonlyMap<string, string>): string {
  const names = [...new Set([...shipped.keys(), ...source.keys()])].sort()
  return names.flatMap(name => (!source.has(name) ? [`${name} is not in the source`] : !shipped.has(name) ? [`${name} is missing`] : shipped.get(name) !== source.get(name) ? [`${name} differs`] : [])).join('; ')
}

function sectionsOf(page: string): string[] {
  const sections: string[] = []
  let fenced = false
  for (const line of page.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced
    else if (!fenced && line.startsWith('## ')) sections.push(line.slice(3).trim())
  }
  return sections
}

const temp = mkdtempSync(join(tmpdir(), 'shipped-skills-'))

async function invoke(line: string): Promise<{ status: number | null; stderr: string; texts: string[] }> {
  const run = await fixtureCli([{ kind: 'text', text: 'Answered.' }, { kind: 'text', text: 'Answered.' }], ['run', '--model', FIXTURE_MODEL, '--format', 'rows', '--max-turns', '1', '--', line], { env: { MERCURY_TMPDIR: temp } })
  const texts = run.api.messageRequests().flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Array<{ text?: unknown }>) : [])).flatMap(block => (typeof block.text === 'string' ? [block.text] : [])))
  return { status: run.status, stderr: run.stderr, texts }
}

const listed = (texts: readonly string[], name: string): string | undefined => texts.flatMap(text => text.split('\n')).find(line => line.startsWith(`- ${name}: `))?.slice(name.length + 4)

function expansionOf(texts: readonly string[]): { base: string; text: string } | undefined {
  const text = texts.find(candidate => candidate.startsWith('Base directory for this skill: '))
  const base = text === undefined ? undefined : /^Base directory for this skill: (.+) \(read or grep/.exec(text)?.[1]
  return text !== undefined && base !== undefined && text.startsWith(baseDirLine(base)) ? { base, text } : undefined
}

try {
  const skill = renderSkill('provider-apis')
  const skillMd = skill.mirror.find(file => file.rel === 'SKILL.md')!.bytes.toString('utf8')
  const { frontmatter, content } = parseFrontmatter(skillMd)
  const references = new Map(skill.mirror.filter(file => file.rel !== 'SKILL.md').map(file => [file.rel, file.bytes.toString('utf8')] as const))
  const drift = checkSkill('provider-apis')
  check('provider-apis: src/integrations/skills/bundled holds the generator output of mercury-skills/provider-apis', drift.length === 0, drift.join('; '))

  const task = 'Add a built-in key host.'
  const apis = await invoke(`/provider-apis ${task}`)
  check('provider-apis: the built CLI completes the run', apis.status === 0, apis.stderr.slice(-400))
  check(`provider-apis: the skill listing carries its whole description, within ${MAX_LISTING_DESC_CHARS} characters`, typeof frontmatter.description === 'string' && frontmatter.description.length <= MAX_LISTING_DESC_CHARS && listed(apis.texts, 'provider-apis') === frontmatter.description, listed(apis.texts, 'provider-apis') ?? 'not listed')
  const apisExpansion = expansionOf(apis.texts)
  check('provider-apis: the slash command sends the base directory, the SKILL.md body and the task', apisExpansion?.text === `${baseDirLine(apisExpansion?.base ?? '')}${content.trimStart()}\n\n${task}`, apisExpansion?.text.slice(0, 300) ?? 'no expansion')
  if (apisExpansion !== undefined) {
    check(`provider-apis: the extraction folder is named for this build (${version}-…)`, basename(dirname(apisExpansion.base)).startsWith(`${version}-`), apisExpansion.base)
    const shipped = filesUnder(apisExpansion.base)
    check('provider-apis: the base directory holds exactly the reference pages of the source, byte for byte', difference(shipped, references) === '', difference(shipped, references))
    const named = [...content.matchAll(/`(references\/[^`]+)`/g)].map(match => match[1]!)
    check('provider-apis: every reference SKILL.md names is in the base directory', named.length > 0 && named.every(path => shipped.has(path)), named.filter(path => !shipped.has(path)).join(', '))
  }

  const pages = new Map([['SKILL.md', skillMd], ...references])
  const absent: string[] = []
  for (const [page, text] of pages) {
    const base = /relative to `([^`]+\/)`/.exec(text)?.[1] ?? ''
    for (const [, path] of text.matchAll(/`([\w.@-]+(?:\/[\w.@-]+)+\/?)`/g)) {
      if (path!.startsWith('references/')) continue
      const at = path!.startsWith('dist/') ? [join(dirname(dist), path!.slice('dist/'.length))] : [join(ROOT, base, path!), join(ROOT, path!)]
      if (!at.some(candidate => existsSync(candidate))) absent.push(`${page}: ${path}`)
    }
  }
  check('provider-apis: every repository path the skill names exists in this tree', absent.length === 0, absent.join('; '))
  const names = [...new Set([...[...pages.values()].join('\n').matchAll(/`([A-Za-z_][A-Za-z0-9_]{3,})`/g)].map(match => match[1]!).filter(word => /[a-z][A-Z]|^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(word)))]
  const seen = new Set<string>()
  const pattern = new RegExp(`\\b(?:${names.join('|')})\\b`, 'g')
  const scan = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) scan(path)
      else if (/\.(?:ts|tsx|py)$/.test(entry.name)) for (const match of readFileSync(path, 'utf8').matchAll(pattern)) seen.add(match[0])
    }
  }
  scan(join(ROOT, 'src'))
  check('provider-apis: every code name the skill names occurs in src', names.length > 0 && names.every(name => seen.has(name)), names.filter(name => !seen.has(name)).join(', '))

  const question = 'How do I switch Code mode?'
  const docs = await invoke(`/mercury-docs ${question}`)
  check('mercury-docs: the built CLI completes the run', docs.status === 0, docs.stderr.slice(-400))
  const docsListing = listed(docs.texts, 'mercury-docs')
  check(`mercury-docs: the skill listing carries its whole description, within ${MAX_LISTING_DESC_CHARS} characters`, docsListing !== undefined && docsListing.length <= MAX_LISTING_DESC_CHARS && !docsListing.endsWith('…'), docsListing ?? 'not listed')
  const docsExpansion = expansionOf(docs.texts)
  check('mercury-docs: the slash command sends the base directory, the page map and the question', docsExpansion !== undefined && docsExpansion.text.includes('\n\n## The pages\n') && docsExpansion.text.endsWith(`\n\n## The question\n${question}`), docsExpansion?.text.slice(0, 300) ?? 'no expansion')
  if (docsExpansion !== undefined) {
    check(`mercury-docs: the extraction folder is named for this build (${version}-…)`, basename(dirname(docsExpansion.base)).startsWith(`${version}-`), docsExpansion.base)
    const current = new Map(Object.entries(bundledDocPages()))
    const packed = filesUnder(docsExpansion.base)
    check('mercury-docs: the base directory holds exactly the README and docs pages of this tree, byte for byte, with no stale page', difference(packed, current) === '', difference(packed, current))
    const map = docsExpansion.text.split('\n\n## The pages\n')[1]?.split('\n\n## The question\n')[0]?.split('\n') ?? []
    const mapped = map.map(line => /^- (\S+) — \S/.exec(line)?.[1])
    check('mercury-docs: the page map lists every packed page once, each with its title', mapped.length === current.size && [...current.keys()].every(page => mapped.filter(path => path === page).length === 1), map.filter((_, index) => mapped[index] === undefined || !current.has(mapped[index]!)).join(' | '))
    const sections = sectionsOf(current.get('README.md') ?? '')
    check('mercury-docs: the guidance names the sections README.md has', sections.length > 0 && docsExpansion.text.includes(`README.md (${sections.join(', ')}) and docs/*.md`), sections.join(', '))
  }
} finally {
  removeScratch(temp)
}

console.log(failures === 0 ? '\nshipped skills: green' : `\nshipped skills: RED (${failures})`)
process.exit(failures === 0 ? 0 : 1)
