import { wrapInSystemReminder } from '../message-shapes/text.js'

export const INSTRUCTIONS_CONTEXT_KEY = 'instructions'

export function userContextReminderBody(context: Record<string, string>): string | null {
  const entries = Object.entries(context)
  if (entries.length === 0) return null
  const rendered = entries.map(([key, value]) => `# ${key}\n${value}`).join('\n\n')
  return wrapInSystemReminder(rendered)
}
