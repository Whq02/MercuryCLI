import { passedOver } from '../../platform/errors/passedOver.js'

const MAPPED_V4 = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/

function webFetchHostForm(host: string): string {
  let form = host.toLowerCase()
  if (!/[/?#@\\\s]/.test(form) && !/^[^[]*:/.test(form)) {
    try {
      form = new URL(`http://${form}`).hostname
    } catch (error) {
      passedOver(error)
    }
  }
  form = form.replace(/\.$/, '')
  const mapped = MAPPED_V4.exec(form)
  if (mapped === null) return form
  const high = Number.parseInt(mapped[1]!, 16)
  const low = Number.parseInt(mapped[2]!, 16)
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

export function webFetchRuleMatches(ruleContent: string, requestContent: string): boolean {
  if (ruleContent === requestContent) return true
  if (!ruleContent.startsWith('domain:') || !requestContent.startsWith('domain:')) return false
  const rule = webFetchHostForm(ruleContent.slice('domain:'.length))
  const host = webFetchHostForm(requestContent.slice('domain:'.length))
  if (!rule.includes('*')) return rule === host
  const pattern = rule
    .split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${pattern}$`).test(host)
}
