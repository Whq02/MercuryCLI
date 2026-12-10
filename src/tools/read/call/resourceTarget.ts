import { resolveResource } from '../../../integrations/resources/registry.js'
import type { ResourceContext } from '../../../integrations/resources/contracts.js'
import type { RenderedTarget } from '../readTarget.js'

export async function renderResourceTarget(
  ref: string,
  ctx: ResourceContext,
): Promise<RenderedTarget> {
  const result = await resolveResource(ref, ctx)
  if (result.state !== 'ok') {
    const note = 'note' in result && result.note ? result.note : ''
    const lines = [
      `(target: resource · owner: resources · state: ${result.state})`,
      `${ref}: ${result.state}${note ? ` — ${note}` : ''}`,
    ]
    return { content: lines.join('\n'), numLines: lines.length }
  }
  const r = result.resource
  const lines: string[] = [
    `(target: resource · owner: resources · state: ok · kind: ${r.kind})`,
    `${r.title}${r.version ? ` [v ${r.version}]` : ''}`,
    r.summary,
  ]
  if (r.children?.length) {
    lines.push('', `children (${r.children.length}):`)
    for (const c of r.children) {
      lines.push(`  ${c.ref} — ${c.title} (${c.summary})`)
    }
  }
  if (r.text) lines.push('', r.text)
  if (r.page) {
    lines.push(
      '',
      `[page: cursor ${r.page.cursor}${r.page.total !== undefined ? ` of ${r.page.total} lines` : ''}${r.page.hasMore ? ' — more available' : ' — end'}]`,
    )
  }
  return { content: lines.join('\n'), numLines: lines.length }
}
