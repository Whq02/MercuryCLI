export const AGENT_ROSTER_HEAD = 'Agents, by crewmate_type:'

export function agentRosterOf(fullPrompt: string): string {
  const start = fullPrompt.indexOf(AGENT_ROSTER_HEAD)
  if (start === -1) return ''
  const end = fullPrompt.indexOf('\n\n', start)
  return end === -1 ? fullPrompt.slice(start) : fullPrompt.slice(start, end)
}

export function withoutAgentRoster(fullPrompt: string): string {
  const roster = agentRosterOf(fullPrompt)
  return roster === '' ? fullPrompt : fullPrompt.replace(roster, '').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n')
}
